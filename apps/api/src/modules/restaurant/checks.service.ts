import { randomUUID } from "node:crypto";
import {
  ConflictException,
  HttpException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import {
  findCustomSplitProblem,
  type ModuleKey,
  RESTAURANT_CHECKS_MAX,
  type RestaurantOrderDetail,
  SALE_LINES_MAX,
} from "@sellpoint/shared";
import { Prisma } from "../../generated/prisma/client";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";
import type { UserScope } from "../../infrastructure/warehouse-scope/request-warehouse-scope";
import { AuditService } from "../audit/audit.service";
import type { RequestMeta } from "../auth/auth.service";
import type { AuthUser } from "../auth/types/auth-user";
import { EntitlementsService } from "../billing/entitlements.service";
import { nextFolio } from "../inventory/folio";
import type { QuoteLineDto } from "../pos/dto/quote.dto";
import { type LineaResuelta, QuotesService } from "../pos/quotes.service";
import { allowNegativeStock } from "../pos/stock-policy";
import { contextoFiscal, grupoDe, taxRatesJson } from "../pos/tax-resolver";
import { armarTotales, type LineaTotalizada } from "../pos/totals";
import type { SplitDto } from "./dto/orders.dto";
import { assertAbierta, bloquearCuenta, detalleDeCuenta, tomarCotizaciones } from "./order-detail";
import { assertComensal } from "./order-lines.service";
import { lineState } from "./order-state";
import { RestaurantSettingsService } from "./settings.service";

type Tx = Prisma.TransactionClient;

/** El origen que la caja guarda en la cotización y en cada renglón, sin saber qué es. */
const SOURCE_MODULE = "restaurant" as const satisfies ModuleKey;

/** Un renglón PENDIENTE de la cuenta: lo que una división reparte. */
interface RenglonPendiente {
  id: string;
  kind: string;
  productId: string | null;
  serviceId: string | null;
  presentationId: string | null;
  quantity: Prisma.Decimal;
  seat: number | null;
}

/** Una cuenta a pagar por armar: su etiqueta y sus renglones, en el orden de la división. */
interface Grupo {
  label: string | null;
  lines: RenglonPendiente[];
}

/**
 * F9-RESTO-14 — pedir la cuenta: el puente de la cuenta abierta a la caja.
 *
 * ── Una cuenta a pagar es UNA cotización ────────────────────────────────
 *
 * La mesa pide la cuenta y el módulo emite una cotización por cada cuenta a
 * pagar (invariante 6): `single` junta todo lo pendiente en una; `by_seat`
 * arma una por persona, y lo de compartir va a la de `sharedToSeat` (sin él,
 * 422 `restaurant.unassigned_lines`); `custom` arma las que el mesero dijo,
 * con su etiqueta, y cada pendiente va en exactamente una
 * (`findCustomSplitProblem`). La caja cobra cada cotización por su folio, y
 * el estado de cobro de la cuenta a pagar se DERIVA de ella (ley 28).
 *
 * La cotización lleva el origen (`source_module = 'restaurant'`, `source_ref`
 * = la cuenta a pagar) y cada renglón el suyo (`source_ref` = el renglón de la
 * cuenta abierta): por ahí la venta deja el rastro que lee la vista de lo
 * vendido (F9-RESTO-18) y el gancho de la venta sabe qué cerrar (F9-RESTO-16).
 * Su canal es el de mesa de la configuración (`dineInChannelId`): la venta lo
 * hereda si la cajera no elige otro (F10-CHANNEL-05).
 *
 * ── Todo en UNA transacción, y los folios al final ──────────────────────
 *
 * Medido en F9-RESTO-01(b): los renglones de TODAS las cuentas se resuelven
 * con UNA llamada a `resolverLineasParaModulo` (las mismas reglas con que la
 * caja cotiza: producto activo, presentación vendible, existencias) y se
 * reparten después. Los folios `quote` se piden seguidos, justo antes de los
 * `tx.quote.create`: el candado de la serie dura hasta el COMMIT y todas las
 * cotizaciones del negocio esperan en él, así que lo que pueda fallar va
 * ANTES. Si algo falla, no queda cotización huérfana ni folio gastado.
 *
 * El número de cada cuenta a pagar es el más bajo libre entre las vivas de la
 * cuenta abierta: rehacer la «Cuenta 2» (F9-RESTO-15) y volver a dividir deja
 * otra «Cuenta 2», no una «Cuenta 4 de 3».
 *
 * ── Rehacer la división (F9-RESTO-15) ───────────────────────────────────
 *
 * Una cuenta a pagar cuya cotización sigue `open` se rehace: la cotización se
 * cancela y sus renglones vuelven a estar pendientes (su estado se DERIVA de
 * la cotización, invariante 6), listos para la siguiente división junto con
 * lo que se pida después. Una ya cobrada no se toca (409): lo cobrado se
 * deshace anulando la venta en caja.
 */
@Injectable()
export class ChecksService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly quotes: QuotesService,
    private readonly settings: RestaurantSettingsService,
    private readonly entitlements: EntitlementsService,
    private readonly auditService: AuditService,
  ) {}

  async split(
    user: AuthUser,
    scope: UserScope,
    orderId: string,
    dto: SplitDto,
    meta: RequestMeta,
  ): Promise<RestaurantOrderDetail> {
    const allowNegative = await allowNegativeStock(this.entitlements, this.prisma, user.tenantId);
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      const cuenta = await bloquearCuenta(tx, user.tenantId, scope, orderId);
      assertAbierta(cuenta);
      const pendientes = await renglonesPendientes(tx, user.tenantId, cuenta.id);
      if (pendientes.length === 0) {
        throw new UnprocessableEntityException({ message: "restaurant.no_pending_lines" });
      }
      const grupos = agrupar(dto, pendientes, cuenta.guests);
      if (grupos.length > RESTAURANT_CHECKS_MAX) {
        throw new UnprocessableEntityException({
          message: "restaurant.too_many_checks",
          args: { max: RESTAURANT_CHECKS_MAX },
        });
      }
      // F10-SEC2: cada cuenta es una cotización que cobra la caja, y la venta
      // acepta hasta 500 renglones. Una mesa que pasa de ahí se divide en más
      // cuentas; sin esto, la cuenta nacería y la caja nunca podría cobrarla.
      if (grupos.some((g) => g.lines.length > SALE_LINES_MAX)) {
        throw new UnprocessableEntityException({
          message: "restaurant.check_too_many_lines",
          args: { max: SALE_LINES_MAX },
        });
      }

      // ── Lo que puede fallar, antes de tocar la serie ──────────────────
      const todos = grupos.flatMap((g) => g.lines);
      const resueltas = await this.resolver(tx, user, cuenta.warehouseId, todos);
      const config = await this.settings.leer(tx, user.tenantId);
      const fiscal = await contextoFiscal(
        tx,
        user.tenantId,
        resueltas.map((r) => r.taxGroupId),
      );
      const numeros = await numerosLibres(tx, user.tenantId, cuenta.id, grupos.length);

      let desde = 0;
      const cuentas = grupos.map((grupo, i) => {
        const lineas = grupo.lines.map((renglon, j) => ({
          renglon,
          resuelta: resueltas[desde + j] as LineaResuelta,
        }));
        desde += grupo.lines.length;
        const impuestos = lineas.map((l) => grupoDe(fiscal, l.resuelta.taxGroupId));
        const totales = armarTotales(
          lineas.map((l, j) => ({
            unitPrice: l.resuelta.unitPrice,
            quantity: l.renglon.quantity,
            discount: new Prisma.Decimal(0),
            grupo: impuestos[j] ?? null,
          })),
          fiscal.mode,
        );
        return {
          checkId: randomUUID(),
          checkNo: numeros[i] as number,
          label: grupo.label,
          lineas,
          impuestos,
          totales,
        };
      });

      // ── Los folios, seguidos, y las cotizaciones ──────────────────────
      const folios: string[] = [];
      for (const _ of cuentas) {
        folios.push(await nextFolio(tx, user.tenantId, "quote"));
      }
      const quoteIds: string[] = [];
      for (const [i, c] of cuentas.entries()) {
        const cotizacion = await tx.quote.create({
          data: {
            tenantId: user.tenantId,
            folio: folios[i] as string,
            warehouseId: cuenta.warehouseId,
            total: c.totales.total,
            taxMode: fiscal.mode,
            taxTotal: c.totales.taxTotal,
            taxes: {
              create: c.totales.byComponent.map((x) => ({
                tenantId: user.tenantId,
                code: x.code,
                name: x.name,
                rate: new Prisma.Decimal(x.rate),
                base: x.base,
                amount: x.amount,
                sortOrder: x.sortOrder,
              })),
            },
            ...(config.dineInChannelId !== null && { channelId: config.dineInChannelId }),
            // F9-RESTO-38: la cuenta a pagar se cobra TAL CUAL. Lo que falte o
            // sobre se corrige aquí, en la cuenta de la mesa, donde queda
            // anotado a qué persona va; la caja obedece la marca sin saber que
            // la cotización es del restaurante (F9-RESTO-39 la hace cumplir).
            chargeAsIs: true,
            createdBy: user.userId,
            sourceModule: SOURCE_MODULE,
            sourceRef: c.checkId,
            lines: {
              create: c.lineas.map((l, j) => {
                const total = c.totales.lines[j] as LineaTotalizada;
                return {
                  tenantId: user.tenantId,
                  lineNo: j + 1,
                  kind: l.resuelta.kind,
                  ...(l.resuelta.productId !== null && { productId: l.resuelta.productId }),
                  ...(l.resuelta.serviceId !== null && { serviceId: l.resuelta.serviceId }),
                  presentationId: l.resuelta.presentationId,
                  description: l.resuelta.description,
                  quantity: l.renglon.quantity,
                  unitPrice: l.resuelta.unitPrice,
                  lineTotal: total.lineTotal,
                  taxAmount: total.taxAmount,
                  taxGroupCode: total.taxGroupCode,
                  taxRates: taxRatesJson(c.impuestos[j] ?? null),
                  sourceModule: SOURCE_MODULE,
                  sourceRef: l.renglon.id,
                };
              }),
            },
          },
          select: { id: true },
        });
        quoteIds.push(cotizacion.id);
      }

      await tx.restaurantCheck.createMany({
        data: cuentas.map((c, i) => ({
          id: c.checkId,
          tenantId: user.tenantId,
          orderId: cuenta.id,
          checkNo: c.checkNo,
          label: c.label,
          quoteId: quoteIds[i] as string,
          createdBy: user.userId,
        })),
      });
      for (const c of cuentas) {
        await tx.restaurantOrderLine.updateMany({
          where: { id: { in: c.lineas.map((l) => l.renglon.id) }, tenantId: user.tenantId },
          data: { checkId: c.checkId },
        });
      }

      await this.auditService.record(tx, {
        tenantId: user.tenantId,
        userId: user.userId,
        action: "restaurant.order.split",
        resourceType: "restaurant_order",
        resourceId: cuenta.id,
        after: {
          folio: cuenta.folio,
          mode: dto.mode,
          checks: cuentas.map((c, i) => ({
            checkId: c.checkId,
            checkNo: c.checkNo,
            quoteId: quoteIds[i],
            folio: folios[i],
            lines: c.lineas.length,
          })),
        },
        ip: meta.ip,
        userAgent: meta.userAgent,
      });
      return detalleDeCuenta(tx, user.tenantId, cuenta.id, null, { allowNegative });
    });
  }

  /**
   * F9-RESTO-15 — rehacer una cuenta a pagar pendiente. Cobrada → 409
   * `restaurant.check_already_charged`, también si la caja la cobra en ese
   * instante: la cotización se toma antes que la cuenta abierta, como la toma
   * la venta, así que el mesero espera a que la venta termine y la encuentra
   * cobrada (sin ese orden, los dos se esperarían y uno recibiría un 500).
   * Una ya cancelada no tiene nada que rehacer: responde el detalle sin
   * cambiar nada. F10-RESTO-CUENTAS: eso se revisa ANTES del 409, porque una
   * cuenta cuyo cobro se anuló queda cancelada con su cotización `loaded`.
   */
  async undo(
    user: AuthUser,
    scope: UserScope,
    orderId: string,
    checkId: string,
    meta: RequestMeta,
  ): Promise<RestaurantOrderDetail> {
    const allowNegative = await allowNegativeStock(this.entitlements, this.prisma, user.tenantId);
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      // La cotización ANTES que la cuenta abierta, en el orden de la venta
      // (`tomarCotizaciones`): si la caja ya la tomó, aquí se espera a que
      // termine y la relectura de abajo la encuentra cobrada. Una cuenta a
      // pagar nunca cambia de cotización, así que leerla sin candado basta.
      const suya = await tx.restaurantCheck.findFirst({
        where: { id: checkId, orderId, tenantId: user.tenantId },
        select: { quoteId: true },
      });
      if (suya !== null) {
        await tomarCotizaciones(tx, user.tenantId, [suya.quoteId]);
      }
      const cuenta = await bloquearCuenta(tx, user.tenantId, scope, orderId);
      assertAbierta(cuenta);
      const aPagar = await tx.restaurantCheck.findFirst({
        where: { id: checkId, orderId: cuenta.id, tenantId: user.tenantId },
        select: {
          id: true,
          checkNo: true,
          canceledAt: true,
          quoteId: true,
          quote: { select: { folio: true, status: true } },
        },
      });
      if (aPagar === null) {
        throw new NotFoundException({ message: "restaurant.check_not_found" });
      }
      if (aPagar.canceledAt !== null) {
        return detalleDeCuenta(tx, user.tenantId, cuenta.id, null, { allowNegative });
      }
      if (aPagar.quote.status === "loaded") {
        throw new ConflictException({ message: "restaurant.check_already_charged" });
      }

      const ahora = new Date();
      if (aPagar.quote.status === "open") {
        const { count } = await tx.quote.updateMany({
          where: { id: aPagar.quoteId, tenantId: user.tenantId, status: "open" },
          data: { status: "canceled", canceledAt: ahora, canceledBy: user.userId },
        });
        if (count !== 1) {
          throw new ConflictException({ message: "restaurant.check_already_charged" });
        }
      }
      await tx.restaurantCheck.update({
        where: { id: aPagar.id },
        data: { canceledAt: ahora },
      });
      await this.auditService.record(tx, {
        tenantId: user.tenantId,
        userId: user.userId,
        action: "restaurant.check.cancel",
        resourceType: "restaurant_check",
        resourceId: aPagar.id,
        before: { orderFolio: cuenta.folio, checkNo: aPagar.checkNo, folio: aPagar.quote.folio },
        after: { quoteCanceled: aPagar.quote.status === "open" },
        ip: meta.ip,
        userAgent: meta.userAgent,
      });
      return detalleDeCuenta(tx, user.tenantId, cuenta.id, null, { allowNegative });
    });
  }

  /**
   * Los renglones de todas las cuentas, en UNA llamada a la caja. Un 422 de
   * la caja nombra el renglón por su índice en la lista que recibió, que aquí
   * no le dice nada a la pantalla: se le agrega el id del renglón de la cuenta.
   */
  private async resolver(
    tx: Tx,
    user: AuthUser,
    warehouseId: string,
    renglones: readonly RenglonPendiente[],
  ): Promise<LineaResuelta[]> {
    try {
      return await this.quotes.resolverLineasParaModulo(
        tx,
        user,
        warehouseId,
        renglones.map(aLineaDeCaja),
      );
    } catch (error) {
      throw conRenglon(error, renglones);
    }
  }
}

/**
 * Lo que una división reparte: los renglones PENDIENTES (ni anulados, ni
 * cobrados, ni en una cuenta a pagar que espera la caja), en el orden en que
 * se pidieron.
 */
async function renglonesPendientes(
  tx: Tx,
  tenantId: string,
  orderId: string,
): Promise<RenglonPendiente[]> {
  const renglones = await tx.restaurantOrderLine.findMany({
    where: { orderId, tenantId, voidedAt: null },
    orderBy: { lineNo: "asc" },
    select: {
      id: true,
      kind: true,
      productId: true,
      serviceId: true,
      presentationId: true,
      quantity: true,
      seat: true,
      voidedAt: true,
      check: { select: { canceledAt: true, quote: { select: { status: true } } } },
    },
  });
  return renglones
    .filter((r) => lineState(r) === "pending")
    .map((r) => ({
      id: r.id,
      kind: r.kind,
      productId: r.productId,
      serviceId: r.serviceId,
      presentationId: r.presentationId,
      quantity: r.quantity,
      seat: r.seat,
    }));
}

/** Reparte los pendientes en cuentas a pagar según el modo de la división. */
function agrupar(dto: SplitDto, pendientes: RenglonPendiente[], guests: number): Grupo[] {
  if (dto.mode === "single") {
    return [{ label: null, lines: pendientes }];
  }

  if (dto.mode === "by_seat") {
    const compartidos = pendientes.filter((r) => r.seat === null);
    if (compartidos.length > 0 && dto.sharedToSeat === undefined) {
      throw new UnprocessableEntityException({
        message: "restaurant.unassigned_lines",
        lineIds: compartidos.map((r) => r.id),
      });
    }
    assertComensal(dto.sharedToSeat, guests);
    const porPersona = new Map<number, RenglonPendiente[]>();
    for (const r of pendientes) {
      const seat = r.seat ?? (dto.sharedToSeat as number);
      porPersona.set(seat, [...(porPersona.get(seat) ?? []), r]);
    }
    return [...porPersona.entries()]
      .sort(([a], [b]) => a - b)
      .map(([, lines]) => ({ label: null, lines }));
  }

  const problema = findCustomSplitProblem(
    dto.checks,
    pendientes.map((r) => r.id),
  );
  if (problema !== null) {
    throw new UnprocessableEntityException({
      message: `restaurant.${problema.problem}`,
      lineIds: problema.lineIds,
    });
  }
  const porId = new Map(pendientes.map((r) => [r.id, r]));
  return dto.checks.map((check) => ({
    label: check.label ?? null,
    lines: check.lineIds.map((id) => porId.get(id) as RenglonPendiente),
  }));
}

/**
 * Los números más bajos libres entre las cuentas a pagar VIVAS de la cuenta
 * abierta. Una cuyo papel la caja ya canceló (`quotes.status = 'canceled'`)
 * está muerta aunque nadie la haya rehecho: se marca cancelada para que su
 * número quede libre, como lo exige el índice único parcial de `check_no`.
 */
async function numerosLibres(
  tx: Tx,
  tenantId: string,
  orderId: string,
  cuantos: number,
): Promise<number[]> {
  const vivas = await tx.restaurantCheck.findMany({
    where: { orderId, tenantId, canceledAt: null },
    select: { id: true, checkNo: true, quote: { select: { status: true } } },
  });
  const muertas = vivas.filter((c) => c.quote.status === "canceled").map((c) => c.id);
  if (muertas.length > 0) {
    await tx.restaurantCheck.updateMany({
      where: { id: { in: muertas }, tenantId },
      data: { canceledAt: new Date() },
    });
  }
  const usados = new Set(vivas.filter((c) => c.quote.status !== "canceled").map((c) => c.checkNo));
  const libres: number[] = [];
  for (let n = 1; libres.length < cuantos; n++) {
    if (!usados.has(n)) libres.push(n);
  }
  return libres;
}

/** El renglón de la cuenta, como lo resuelve la caja: la presentación que ya se resolvió al pedirlo. */
function aLineaDeCaja(renglon: RenglonPendiente): QuoteLineDto {
  const quantity = renglon.quantity.toNumber();
  return renglon.serviceId !== null
    ? { serviceId: renglon.serviceId, quantity }
    : {
        productId: renglon.productId as string,
        ...(renglon.presentationId !== null && { presentationId: renglon.presentationId }),
        quantity,
      };
}

/** El 422 de la caja con el id del renglón de la cuenta que lo causó. */
function conRenglon(error: unknown, renglones: readonly RenglonPendiente[]): unknown {
  if (!(error instanceof HttpException)) return error;
  const cuerpo = error.getResponse();
  if (typeof cuerpo !== "object" || cuerpo === null) return error;
  const args = (cuerpo as { args?: { lineIndex?: unknown } }).args;
  const renglon = typeof args?.lineIndex === "number" ? renglones[args.lineIndex] : undefined;
  return renglon === undefined
    ? error
    : new HttpException({ ...cuerpo, lineId: renglon.id }, error.getStatus());
}
