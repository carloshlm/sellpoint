import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import type { RestaurantOrderDetail, RestaurantOrderLineInput } from "@sellpoint/shared";
import { Prisma } from "../../generated/prisma/client";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";
import type { UserScope } from "../../infrastructure/warehouse-scope/request-warehouse-scope";
import { AuditService } from "../audit/audit.service";
import type { AuthUser } from "../auth/types/auth-user";
import { EntitlementsService } from "../billing/entitlements.service";
import type { QuoteLineDto } from "../pos/dto/quote.dto";
import { assertLineAmountNotZero } from "../pos/line-amount";
import { QuotesService } from "../pos/quotes.service";
import { assertServiceWholeUnits } from "../pos/service-quantity";
import { allowNegativeStock } from "../pos/stock-policy";
import { assertAlcanza } from "./committed-stock";
import type { OrderRoundDto, ReasonDto, UpdateOrderLineDto } from "./dto/orders.dto";
import { assertAbierta, bloquearCuenta, detalleDeCuenta } from "./order-detail";
import { lineState } from "./order-state";

type Tx = Prisma.TransactionClient;

/**
 * F9-RESTO-10 — pedir: una RONDA de renglones a la cuenta abierta.
 *
 * ── Todo o nada ─────────────────────────────────────────────────────────
 *
 * La ronda es lo que la mesa pidió de un jalón, y se guarda entera o no se
 * guarda: un renglón inválido (producto inactivo, presentación no vendible,
 * sin existencias, una persona que no está en la mesa) rechaza la ronda
 * completa, en la misma transacción. Guardar «los que sí» dejaría al mesero
 * creyendo que la cocina recibió lo que no recibió.
 *
 * ── La caja decide qué se puede pedir ───────────────────────────────────
 *
 * Los renglones se resuelven con `QuotesService.resolverLineasParaModulo`
 * en la sucursal de la MESA: el mismo código con que la caja cotiza, así que
 * lo que la caja rechazaría (vencidos, presentaciones no vendibles, sin
 * existencias) aquí tampoco entra, con su mismo 422 del POS. Y, como en la
 * venta, una presentación de piezas enteras no acepta decimales (R1). Se guarda la
 * instantánea (`description`, `unit_price`, la presentación resuelta); el
 * precio que se cobra es el de la caja al cobrar (invariante 4).
 *
 * ── Numeración sin huecos ───────────────────────────────────────────────
 *
 * `line_no` sigue al último renglón de la cuenta, leído bajo el `FOR UPDATE`
 * de la cuenta: dos meseros que piden a la vez se forman y el segundo
 * numera después del primero.
 *
 * ── Lo que ya no alcanza (F9-RESTO-11) ──────────────────────────────────
 *
 * Como el inventario baja al cobrar, lo pedido en las cuentas abiertas de la
 * sucursal está COMPROMETIDO: la ronda que pida más de lo vendible menos lo
 * comprometido rebota con 422 `restaurant.not_enough_stock`, nombrando el
 * componente que falta (`committed-stock.ts`). Salvo que el negocio venda sin
 * existencias: la misma regla que la caja (`allowNegativeStock`), leída
 * fuera de la transacción como en la venta.
 *
 * Pedir no escribe inventario: lo pedido baja del almacén al cobrar
 * (invariante 3).
 */
@Injectable()
export class OrderLinesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly quotes: QuotesService,
    private readonly entitlements: EntitlementsService,
    private readonly auditService: AuditService,
  ) {}

  async addRound(
    user: AuthUser,
    scope: UserScope,
    orderId: string,
    dto: OrderRoundDto,
  ): Promise<RestaurantOrderDetail> {
    const allowNegative = await allowNegativeStock(this.entitlements, this.prisma, user.tenantId);
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      const cuenta = await bloquearCuenta(tx, user.tenantId, scope, orderId);
      assertAbierta(cuenta);
      for (const [i, linea] of dto.lines.entries()) {
        assertComensal(linea.seat, cuenta.guests, i);
      }

      const resueltas = await this.quotes.resolverLineasParaModulo(
        tx,
        user,
        cuenta.warehouseId,
        dto.lines.map(aLineaDeCaja),
      );
      await assertPiezasEnteras(
        tx,
        user.tenantId,
        resueltas.map((r, i) => ({
          presentationId: r.presentationId,
          quantity: (dto.lines[i] as RestaurantOrderLineInput).quantity,
        })),
      );
      // Un servicio se pide en enteros, y ningún renglón con precio redondea
      // a $0: las reglas y los mensajes de la caja (Carlos, 2026-12-19).
      for (const [i, r] of resueltas.entries()) {
        const cantidad = (dto.lines[i] as RestaurantOrderLineInput).quantity;
        if (r.serviceId !== null) {
          assertServiceWholeUnits(r.description, cantidad, i);
        }
        assertLineAmountNotZero(r.description, r.unitPrice, cantidad, i);
      }
      if (!allowNegative) {
        await assertAlcanza(
          tx,
          user.tenantId,
          cuenta.warehouseId,
          resueltas.flatMap((r) =>
            r.productId === null ? [] : [{ productId: r.productId, quantityBase: r.quantityBase }],
          ),
        );
      }

      const ultimo = await tx.restaurantOrderLine.aggregate({
        where: { orderId: cuenta.id },
        _max: { lineNo: true },
      });
      const desde = (ultimo._max.lineNo ?? 0) + 1;
      await tx.restaurantOrderLine.createMany({
        data: resueltas.map((r, i) => {
          const pedida = dto.lines[i] as RestaurantOrderLineInput;
          return {
            tenantId: user.tenantId,
            orderId: cuenta.id,
            lineNo: desde + i,
            kind: r.kind,
            productId: r.productId,
            serviceId: r.serviceId,
            presentationId: r.presentationId,
            quantity: new Prisma.Decimal(pedida.quantity),
            seat: pedida.seat ?? null,
            note: notaLimpia(pedida.note),
            description: r.description,
            unitPrice: r.unitPrice,
            createdBy: user.userId,
          };
        }),
      });
      return detalleDeCuenta(tx, user.tenantId, cuenta.id, null, { allowNegative });
    });
  }

  /**
   * F9-RESTO-12 — corregir un renglón: la cantidad, la nota o a quién va.
   * Solo uno que todavía no va en una cuenta a pagar (ver `renglonEditable`).
   * Subir la cantidad vuelve a pasar por lo comprometido, sin contar la
   * cantidad vieja del mismo renglón; bajarla no tiene nada que revisar.
   */
  async update(
    user: AuthUser,
    scope: UserScope,
    orderId: string,
    lineId: string,
    dto: UpdateOrderLineDto,
  ): Promise<RestaurantOrderDetail> {
    const allowNegative = await allowNegativeStock(this.entitlements, this.prisma, user.tenantId);
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      const cuenta = await bloquearCuenta(tx, user.tenantId, scope, orderId);
      assertAbierta(cuenta);
      const renglon = await renglonEditable(tx, user.tenantId, cuenta.id, lineId);
      if (dto.seat !== undefined) {
        assertComensal(dto.seat, cuenta.guests);
      }
      if (
        dto.quantity !== undefined &&
        renglon.presentation !== null &&
        !renglon.presentation.allowFractionalInput &&
        !Number.isInteger(dto.quantity)
      ) {
        throw piezaEntera(renglon.presentation.name);
      }
      // Solo una cantidad NUEVA tiene que ser entera: un servicio que quedó
      // pedido con decimales antes de la regla conserva la suya si solo se
      // cambia la nota o la persona.
      if (dto.quantity !== undefined && renglon.serviceId !== null) {
        assertServiceWholeUnits(renglon.description, dto.quantity);
      }
      if (dto.quantity !== undefined) {
        assertLineAmountNotZero(renglon.description, renglon.unitPrice, dto.quantity);
      }
      const cantidad = dto.quantity === undefined ? undefined : new Prisma.Decimal(dto.quantity);
      const sube = cantidad?.greaterThan(renglon.quantity) === true;
      if (cantidad !== undefined && sube && renglon.productId !== null && !allowNegative) {
        await assertAlcanza(
          tx,
          user.tenantId,
          cuenta.warehouseId,
          [
            {
              productId: renglon.productId,
              quantityBase: cantidad.times(renglon.presentation?.factor ?? 1),
            },
          ],
          [renglon.id],
        );
      }
      // F10-SEC2-10 — bajar una cantidad baja el total de la cuenta: deja
      // rastro en la bitácora (quién, cuándo, antes y después). Subirla o
      // cambiar la nota o la persona no lo necesita.
      if (cantidad?.lessThan(renglon.quantity) === true) {
        await this.auditService.record(tx, {
          tenantId: user.tenantId,
          userId: user.userId,
          action: "restaurant.line_quantity_decreased",
          resourceType: "restaurant_order_line",
          resourceId: renglon.id,
          before: {
            orderId: cuenta.id,
            description: renglon.description,
            unitPrice: renglon.unitPrice.toFixed(2),
            quantity: renglon.quantity.toString(),
          },
          after: { quantity: cantidad.toString() },
        });
      }
      await tx.restaurantOrderLine.update({
        where: { id: renglon.id },
        data: {
          ...(cantidad !== undefined && { quantity: cantidad }),
          ...(dto.seat !== undefined && { seat: dto.seat }),
          ...(dto.note !== undefined && { note: notaLimpia(dto.note) }),
        },
      });
      return detalleDeCuenta(tx, user.tenantId, cuenta.id, null, { allowNegative });
    });
  }

  /**
   * F9-RESTO-12 — anular un renglón. No lo borra: deja quién, cuándo y por
   * qué (la base exige los tres), y sale del estimado y de lo comprometido.
   * El motivo es obligatorio (422). Lo anulado no va en ninguna cuenta a
   * pagar: si apuntaba a una ya cancelada, se suelta de ella.
   */
  async void(
    user: AuthUser,
    scope: UserScope,
    orderId: string,
    lineId: string,
    dto: ReasonDto,
  ): Promise<RestaurantOrderDetail> {
    const motivo = dto.reason?.trim() ?? "";
    if (motivo === "") {
      throw new UnprocessableEntityException({ message: "restaurant.void_reason_required" });
    }
    const allowNegative = await allowNegativeStock(this.entitlements, this.prisma, user.tenantId);
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      const cuenta = await bloquearCuenta(tx, user.tenantId, scope, orderId);
      assertAbierta(cuenta);
      const renglon = await renglonEditable(tx, user.tenantId, cuenta.id, lineId);
      await tx.restaurantOrderLine.update({
        where: { id: renglon.id },
        data: {
          voidedAt: new Date(),
          voidedBy: user.userId,
          voidReason: motivo,
          checkId: null,
        },
      });
      return detalleDeCuenta(tx, user.tenantId, cuenta.id, null, { allowNegative });
    });
  }
}

/**
 * El renglón de la cuenta que todavía se puede tocar: uno PENDIENTE. Ya
 * anulado → 409; ya cobrado → 409 `restaurant.line_already_charged` (lo
 * cobrado no se toca, invariante 5); en una cuenta a pagar que espera la caja
 * → 409 hasta rehacer la división (F9-RESTO-15), porque su cotización ya dice
 * otra cosa. De otra cuenta → 404.
 */
async function renglonEditable(tx: Tx, tenantId: string, orderId: string, lineId: string) {
  const renglon = await tx.restaurantOrderLine.findFirst({
    where: { id: lineId, orderId, tenantId },
    select: {
      id: true,
      productId: true,
      serviceId: true,
      description: true,
      quantity: true,
      unitPrice: true,
      voidedAt: true,
      presentation: { select: { factor: true, name: true, allowFractionalInput: true } },
      check: { select: { canceledAt: true, quote: { select: { status: true } } } },
    },
  });
  if (renglon === null) {
    throw new NotFoundException({ message: "restaurant.line_not_found" });
  }
  const estado = lineState(renglon);
  if (estado === "voided") {
    throw new ConflictException({ message: "restaurant.line_voided" });
  }
  if (estado === "charged") {
    throw new ConflictException({ message: "restaurant.line_already_charged" });
  }
  if (estado === "billing") {
    throw new ConflictException({ message: "restaurant.line_in_pending_check" });
  }
  return renglon;
}

/**
 * R1 (2026-11-28) — media pieza no existe, tampoco en la mesa: la MISMA regla
 * y el mismo 422 que la caja (`pos.integer_only_presentation`, criterio 11 de
 * F4). La resolución de la cotización no la revisa, así que sin esto la ronda
 * guardaba 1.5 refrescos que la venta rechazaría al cobrar. Una sola lectura
 * para la ronda entera, solo de las presentaciones de piezas enteras.
 */
async function assertPiezasEnteras(
  tx: Tx,
  tenantId: string,
  renglones: readonly { presentationId: string | null; quantity: number }[],
): Promise<void> {
  const conDecimales = renglones.filter(
    (r) => r.presentationId !== null && !Number.isInteger(r.quantity),
  );
  if (conDecimales.length === 0) return;
  const enteras = await tx.productPresentation.findMany({
    where: {
      tenantId,
      id: { in: conDecimales.map((r) => r.presentationId as string) },
      allowFractionalInput: false,
    },
    select: { id: true, name: true },
  });
  const nombre = new Map(enteras.map((p) => [p.id, p.name]));
  for (const [lineIndex, r] of renglones.entries()) {
    const presentacion = r.presentationId === null ? undefined : nombre.get(r.presentationId);
    if (presentacion !== undefined && !Number.isInteger(r.quantity)) {
      throw piezaEntera(presentacion, lineIndex);
    }
  }
}

function piezaEntera(presentationName: string, lineIndex?: number): UnprocessableEntityException {
  return new UnprocessableEntityException({
    message: "pos.integer_only_presentation",
    args: { presentationName, ...(lineIndex !== undefined && { lineIndex }) },
  });
}

/** La persona del renglón tiene que estar en la mesa: de la 1 a la de `guests`. */
export function assertComensal(
  seat: number | null | undefined,
  guests: number,
  lineIndex?: number,
): void {
  if (seat !== null && seat !== undefined && seat > guests) {
    throw new UnprocessableEntityException({
      message: "restaurant.seat_out_of_range",
      args: { seat, guests, ...(lineIndex !== undefined && { lineIndex }) },
    });
  }
}

/** Una nota vacía no es nota. */
export function notaLimpia(note: string | null | undefined): string | null {
  return note === undefined || note === null || note === "" ? null : note;
}

/** El renglón de la cuenta, como lo resuelve la caja: sin persona ni nota, que son del módulo. */
function aLineaDeCaja(linea: RestaurantOrderLineInput): QuoteLineDto {
  return linea.serviceId !== undefined
    ? { serviceId: linea.serviceId, quantity: linea.quantity }
    : {
        productId: linea.productId,
        ...(linea.presentationId !== undefined && { presentationId: linea.presentationId }),
        quantity: linea.quantity,
      };
}
