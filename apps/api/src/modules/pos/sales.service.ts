import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import {
  type Currency,
  discountCapCents,
  formatMoney,
  localCalendarDate,
  lotExpiryToday,
  PAYMENT_METHODS,
  type PaymentMethod,
  type PosLineKind,
  prorateDiscountCents,
  type SaleChannelBrief,
  shortName,
} from "@sellpoint/shared";
import { Prisma } from "../../generated/prisma/client";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";
import type { UserScope } from "../../infrastructure/warehouse-scope/request-warehouse-scope";
import { AuditService } from "../audit/audit.service";
import type { AuthUser } from "../auth/types/auth-user";
import { EntitlementsService } from "../billing/entitlements.service";
import { SalesPlanGate } from "../billing/sales-plan.gate";
import { netUnitCost } from "../cost/cost-tax";
import { WeightedCostService } from "../cost/weighted-cost.service";
import { expandComposition } from "../inventory/composition-expander";
import { nextFolio, nextSequenceValue } from "../inventory/folio";
import type { ResolvedLine } from "../inventory/line-resolver";
import { resolveLotsFefo } from "../inventory/lot-fefo";
import { StockLedgerService } from "../inventory/stock-ledger.service";
import { assertRecordInScope } from "../inventory/warehouse-scope.helpers";
import { AuthorizationCodeService } from "./authorization-code.service";
import { CashboxService, type TurnoDelArqueo } from "./cashbox.service";
import { type ChargeAsIsLine, sameLinesAsQuote } from "./charge-as-is";
import { dailyTicketCode } from "./daily-code";
import type { CreateSaleDto, SaleLineDto } from "./dto/create-sale.dto";
import type { CancelSaleDto, ListSalesQuery } from "./dto/list-sales.dto";
import { assertLineAmountNotZero } from "./line-amount";
import { channelBriefOf, channelsById, toSaleChannelBrief } from "./sale-channels.service";
import { hooksReadItems, runSaleHooks, SaleHooksRegistry } from "./sale-hooks";
import { assertHasSalePrice, notSellable } from "./sale-price";
import { buildSalesWhere } from "./sales-where";
import { assertServiceWholeUnits } from "./service-quantity";
import { allowNegativeStock } from "./stock-policy";
import { contextoFiscal, grupoCongelado, grupoDe, snapshotDeTasas } from "./tax-resolver";
import { armarTotales, type GrupoResuelto, type LineaTotalizada } from "./totals";

/** Lo que el catálogo dice que cuesta una línea. NUNCA lo que mandó el POST. */
interface PrecioResuelto {
  unitPrice: Prisma.Decimal;
  /**
   * El costo de CATÁLOGO en la unidad vendida (Carlos, 2026-09-01): el de la
   * presentación para productos, el del servicio para servicios. Es la
   * PRIMERA fuente del snapshot — es el número que el dueño ve y edita. El
   * promedio de compras queda de red para catálogos sin costo.
   */
  catalogCost: Prisma.Decimal | null;
  /** Cuánto vale en unidad BASE, ya multiplicado por el factor. */
  quantityBase: Prisma.Decimal;
  presentationId: string | null;
  sku: string;
  /**
   * Un compuesto se ARMA al venderlo: no tiene saldo propio, así que su línea
   * hay que expandirla en componentes antes de tocar el ledger. Viaja acá
   * porque es en la resolución de precios donde ya se consultó el producto —
   * preguntarlo de nuevo más abajo sería una consulta por línea.
   */
  isComposite: boolean;
  /** F4-CONCEPT-06: la forma de la línea; el CHECK por kind la cierra en la base. */
  kind: PosLineKind;
  /** Solo en conceptos: el texto que la fila guarda, porque no hay catálogo que leer. */
  conceptDescription: string | null;
  sourceModule: string | null;
  sourceRef: string | null;
  /** F4-TAX-07: el grupo del CATÁLOGO (producto o servicio); null = el default del negocio. */
  taxGroupId: string | null;
  /** F4-TAX-07: el impuesto CONGELADO de un concepto, reconstruido de la línea cotizada. */
  taxFrozen: GrupoResuelto | null;
}

/**
 * F10-CHANNEL-04 — la venta como la devuelve el cobro: la fila con sus líneas
 * e impuestos, más su canal (`null` = sin canal). Tipo con nombre porque lo
 * devuelve un método público (TS4053 en `nest build`).
 */
export type SaleWithChannel = Prisma.SaleGetPayload<{
  include: { items: true; taxes: true; payments: true };
}> & { channel: SaleChannelBrief | null };

/**
 * F10-SPLITPAY — los pagos de una venta, en el orden del catálogo (efectivo,
 * tarjeta, transferencia: Postgres ordena un enum por su declaración). Toda
 * lectura que devuelve una venta al cliente los trae con este mismo orden.
 */
const PAGOS_EN_ORDEN = { orderBy: { method: "asc" } } as const;

/**
 * F10-CHANNEL-04 — lo que la consulta del turno trae de los canales: el que
 * pidió la caja (con su estado), el de la cotización que se cobra y el canal
 * por omisión del negocio. Llegan en la MISMA sentencia que bloquea la fila
 * del turno: un negocio sin canales no paga ni una consulta más por vender.
 */
interface CanalesDelCobro {
  requested: (SaleChannelBrief & { isActive: boolean }) | null;
  quote: SaleChannelBrief | null;
  fallback: SaleChannelBrief | null;
}

/**
 * Lo que trae la sentencia que sostiene el turno: los canales y, de la
 * cotización que se cobra, si se cobra tal cual (F9-RESTO-39). Una venta sin
 * cotización, o de una sin la marca, no paga ni una consulta más por saberlo.
 */
interface TurnoDelCobro {
  canales: CanalesDelCobro;
  cotizacionTalCual: boolean;
}

/**
 * F4-SALE-01 — la transacción del cobro.
 *
 * ── La venta NO escribe stock ───────────────────────────────────────────
 *
 * Es LLAMADORA de `StockLedgerService.apply`, nunca escritora. Eso no es una
 * formalidad: significa que hereda de F3, sin una línea nueva, el `FOR UPDATE`
 * ordenado anti-deadlock, el reparto FEFO, la expansión de compuestos y el
 * bloqueo de lotes vencidos. El día que el ledger cambie una regla, la venta
 * cambia con él.
 *
 * ── Los precios los pone el SERVIDOR ────────────────────────────────────
 *
 * El carrito manda ids y cantidades. Si el precio viajara en el POST, alterarlo
 * sería cambiar lo que se cobra, y no habría forma de distinguir un descuento
 * legítimo de una manipulación. Se lee del catálogo y se COPIA a la línea:
 * un ticket de hace tres meses tiene que seguir diciendo lo que cobró.
 *
 * ── Una sola transacción ────────────────────────────────────────────────
 *
 * Folio, venta, líneas y movimientos van juntos. Si algo falla —stock que se
 * acabó entre que se armó el carrito y se cobró— no queda ni un folio gastado
 * ni media venta.
 */
@Injectable()
export class SalesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: StockLedgerService,
    private readonly cashbox: CashboxService,
    private readonly entitlements: EntitlementsService,
    private readonly salesPlanGate: SalesPlanGate,
    private readonly weightedCost: WeightedCostService,
    private readonly authorizationCode: AuthorizationCodeService,
    private readonly saleHooks: SaleHooksRegistry,
    private readonly auditService: AuditService,
  ) {}

  private readonly logger = new Logger(SalesService.name);

  /**
   * F4-DISC — el descuento del ticket se AUTORIZA antes de abrir la
   * transacción: leer el hash y verificar argon2 (~50 ms) no tiene por qué
   * alargar el lock de la serie. Sin PIN configurado no hay descuento que
   * autorizar (422); cinco intentos fallidos seguidos bloquean al usuario
   * quince minutos (429) — es una credencial y se defiende como tal; un PIN
   * equivocado es 403 y se cuenta. El acierto borra la cuenta.
   *
   * F10-CASHMOV-02: la verificación vive en `AuthorizationCodeService`, que
   * también usan los retiros de efectivo con la MISMA cuenta de intentos. El
   * descuento se comporta igual que antes: mismos mensajes, mismos estados y
   * el aviso en el log con el contexto de este service.
   */
  private async autorizarDescuento(
    user: AuthUser,
    descuento: NonNullable<CreateSaleDto["discount"]>,
  ): Promise<{ amountCents: number; maxPercent: number | null; reason: string | null }> {
    const tenant = await this.prisma.tenant.findUnique({
      where: { id: user.tenantId },
      select: { discountCodeHash: true, discountMaxPercent: true },
    });
    if (tenant?.discountCodeHash == null) {
      throw new UnprocessableEntityException({ message: "pos.discount_not_configured" });
    }
    await this.authorizationCode.verify(user, tenant.discountCodeHash, descuento.code, this.logger);
    return {
      amountCents: Math.round(descuento.amount * 100),
      maxPercent: tenant.discountMaxPercent === null ? null : Number(tenant.discountMaxPercent),
      reason: descuento.reason?.trim() || null,
    };
  }

  /**
   * ── La idempotencia, y por qué se resuelve ANTES de la transacción ──────
   *
   * Se busca primero: el 99% de los reintentos llegan cuando la primera venta
   * YA terminó, así que devolverla sin abrir transacción ni tomar locks es lo
   * barato y lo correcto. Lo que esa búsqueda NO cubre es la carrera —dos
   * toques casi simultáneos, ninguno terminado— y por eso NO se confía en
   * ella: abajo, el UNIQUE parcial de la base atrapa al segundo y ahí se
   * vuelve a leer. Chequeo optimista arriba, garantía de la base abajo.
   */
  async create(
    user: AuthUser,
    dto: CreateSaleDto,
    idempotencyKey?: string,
  ): Promise<SaleWithChannel> {
    if (idempotencyKey !== undefined) {
      const previa = await this.buscarPorClave(user, idempotencyKey);
      if (previa !== null) {
        return previa;
      }
    }

    return this.crearVenta(user, dto, idempotencyKey);
  }

  /**
   * La venta ya cobrada con esa clave, con el canal QUE YA TENÍA (invariante 6
   * de F10-CHANNEL): la reintentada no vuelve a resolver el canal ni mira el
   * por omisión de hoy. El canal se lee solo si la venta tiene uno.
   */
  private async buscarPorClave(
    user: AuthUser,
    idempotencyKey: string,
  ): Promise<SaleWithChannel | null> {
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      const venta = await tx.sale.findFirst({
        where: { tenantId: user.tenantId, idempotencyKey },
        include: {
          items: { orderBy: { lineNo: "asc" } },
          taxes: { orderBy: { sortOrder: "asc" } },
          payments: PAGOS_EN_ORDEN,
        },
      });
      if (venta === null) {
        return null;
      }
      return { ...venta, channel: await channelBriefOf(tx, user.tenantId, venta.channelId) };
    });
  }

  private async crearVenta(
    user: AuthUser,
    dto: CreateSaleDto,
    idempotencyKey?: string,
  ): Promise<SaleWithChannel> {
    const sesion = await this.cashbox.current(user);
    if (sesion === null) {
      // Antes de abrir la transacción: sin turno no hay almacén del que
      // descontar, así que no hay nada que intentar.
      throw new ConflictException({ message: "pos.no_session" });
    }

    // La zona del negocio, ANTES de abrir la transacción: es una lectura
    // barata y meterla adentro alargaría el lock de la serie sin motivo.
    // El "día" del código de barras es el del NEGOCIO — cortado en UTC, el
    // consecutivo reiniciaría a las 6 PM de CDMX (la lección del filtro de
    // fechas, aplicada aquí de nacimiento).
    const zona = await this.zonaDelNegocio(user.tenantId);

    // F7-POS-03/04: el plan efectivo (cacheado en Redis) y el toggle del
    // negocio, ANTES de abrir la transacción — lecturas baratas que deciden
    // la regla de stock y el límite diario. La regla de stock vive en
    // `stock-policy.ts`: la comparten el buscador y la cotización, y si
    // difirieran el toggle mentiría.
    const entitlements = await this.entitlements.resolve(user.tenantId);
    const allowNegative = await allowNegativeStock(this.entitlements, this.prisma, user.tenantId);

    // F5-DASH-01: el costo promedio ponderado se CONGELA en la línea al
    // cobrar — es lo que vuelve calculable la utilidad de esta venta para
    // siempre, sin depender del promedio del futuro. Se consulta ANTES de la
    // transacción: es historial de compras, no estado de esta venta (y el
    // servicio abre su propio contexto de tenant). Un producto sin compras
    // queda AUSENTE del mapa — su línea guarda null, jamás un 0 fingido.
    const productosVendidos = [
      ...new Set(dto.lines.flatMap((line) => (line.productId ? [line.productId] : []))),
    ];
    const costosBase = await this.weightedCost.averageCosts(user.tenantId, productosVendidos);

    // F4-DISC: el PIN se verifica ANTES de la transacción (ver `autorizarDescuento`).
    const descuentoTicket =
      dto.discount === undefined ? null : await this.autorizarDescuento(user, dto.discount);

    // Lo que los ganchos agendan para después de confirmar la venta (F10-SEC2-17).
    const despuesDelCommit: Array<() => void> = [];

    return this.prisma
      .withTenantContext(user.tenantId, async (tx) => {
        const { canales, cotizacionTalCual } = await this.sostenerTurnoAbierto(
          tx,
          user,
          sesion.id,
          dto,
        );
        const canal = resolverCanal(dto, canales);
        const precios = await this.resolverPrecios(tx, user, dto.lines, dto.quoteId);

        // F4-DISC: el descuento del ticket se PRORRATEA entre las líneas por
        // su importe bruto, en centavos exactos, antes de que el motor calcule
        // el impuesto sobre la base ya descontada. Más que el subtotal o que
        // el tope del negocio, rebota: el cliente no decide cuánto vale el
        // ticket.
        const brutosCents = dto.lines.map((line, i) =>
          (precios[i] as PrecioResuelto).unitPrice
            .times(new Prisma.Decimal(line.quantity))
            .toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP)
            .times(100)
            .toNumber(),
        );
        let partesCents: number[] = dto.lines.map(() => 0);
        if (descuentoTicket !== null) {
          const subtotalCents = brutosCents.reduce((acc, c) => acc + c, 0);
          if (descuentoTicket.amountCents > subtotalCents) {
            throw new UnprocessableEntityException({ message: "pos.discount_exceeds_subtotal" });
          }
          const tope = discountCapCents(subtotalCents, descuentoTicket.maxPercent);
          if (tope !== null && descuentoTicket.amountCents > tope) {
            throw new UnprocessableEntityException({
              message: "pos.discount_exceeds_limit",
              args: { max: descuentoTicket.maxPercent },
            });
          }
          partesCents = prorateDiscountCents(descuentoTicket.amountCents, brutosCents);
        }

        // F4-TAX-06: UN motor suma el documento (venta, cotización y la orden
        // médica llaman al mismo). Redondea cada línea a centavos ANTES del
        // descuento y reclama por línea si el descuento la deja en negativo.
        // F4-TAX-07: producto y servicio cobran el impuesto VIGENTE de su
        // grupo (o el default del negocio), igual que releen el precio; el
        // concepto cobra el CONGELADO en la cotización, jamás el default.
        const fiscal = await contextoFiscal(
          tx,
          user.tenantId,
          precios.map((p) => p.taxGroupId),
        );
        const totales = armarTotales(
          dto.lines.map((line, i) => {
            const precio = precios[i] as PrecioResuelto;
            return {
              unitPrice: precio.unitPrice,
              quantity: new Prisma.Decimal(line.quantity),
              // Solo la parte del descuento del ticket (F10-SEC2-04): ya no
              // hay descuento por renglón.
              discount: new Prisma.Decimal(partesCents[i] ?? 0).dividedBy(100),
              grupo:
                precio.kind === "concept" ? precio.taxFrozen : grupoDe(fiscal, precio.taxGroupId),
            };
          }),
          fiscal.mode,
        );
        const { subtotal, discount: descuento } = totales;

        // F10-SPLITPAY: cómo se pagó, como lista de pagos. La forma de siempre
        // (`paymentMethod` + `cashReceived`) es un pago por el total que
        // calculó el SERVIDOR; la de varios métodos trae sus importes, y tienen
        // que sumar ese total al centavo: si no, alguien cobró de más o de menos
        // en la terminal. Va antes del folio, como toda regla que rechaza: una
        // venta rechazada no gasta numeración.
        const pagos = pagosDelCobro(dto, totales.total);
        const pagado = pagos.reduce((suma, p) => suma.plus(p.amount), new Prisma.Decimal(0));
        if (!pagado.equals(totales.total)) {
          throw new UnprocessableEntityException({ message: "pos.payments_total_mismatch" });
        }

        // F10-MANFIX-15: lo recibido en efectivo, si vino, tiene que cubrir lo
        // que se paga en efectivo (con un solo método, el total). Menos no es
        // un pago: el cajón quedaría debiendo el cambio.
        const efectivo = pagos.find((p) => p.method === "cash") ?? null;
        if (efectivo?.received?.lessThan(efectivo.amount)) {
          throw new UnprocessableEntityException({
            message:
              pagos.length === 1
                ? "pos.cash_received_below_total"
                : "pos.cash_received_below_cash_part",
          });
        }

        // F10-TIPS-REG: la propina va APARTE de la venta (no suma al total, no
        // lleva impuestos). Se valida con el total que calculó el SERVIDOR y
        // antes del folio, como toda regla que rechaza. El ajuste del negocio
        // se lee en esta misma transacción: apagarlo no deja pasar una propina
        // que ya venía en camino.
        const propina = dto.tip === undefined ? null : new Prisma.Decimal(dto.tip.amount);
        if (dto.tip !== undefined && propina !== null) {
          const negocio = await tx.tenant.findUnique({
            where: { id: user.tenantId },
            select: { showsTipCalculator: true },
          });
          if (negocio?.showsTipCalculator !== true) {
            throw new UnprocessableEntityException({ message: "pos.tips_disabled" });
          }
          if (propina.greaterThan(totales.total)) {
            throw new UnprocessableEntityException({ message: "pos.tip_exceeds_total" });
          }
          // Propina en efectivo y algo pagado en efectivo con lo recibido: lo
          // recibido cubre esa parte más la propina (con un solo método en
          // efectivo, el total más la propina).
          if (
            efectivo?.received != null &&
            dto.tip.method === "cash" &&
            efectivo.received.lessThan(efectivo.amount.plus(propina))
          ) {
            throw new UnprocessableEntityException({ message: "pos.cash_received_below_tip" });
          }
        }

        // ── F4-QUOTE-02: la cotización se marca CARGADA ────────────────────
        //
        // **Va ANTES del `create`, y eso importa.** `sales.quote_id` es UNIQUE,
        // así que un segundo cobro del mismo folio también rebotaría — pero con
        // un P2002 crudo que sale como 500 y no dice nada. Chequear primero
        // convierte esa colisión en un 409 con mensaje. (Lo cazó el e2e "una
        // cotización ya cargada no se cobra de nuevo".)
        //
        // `updateMany … WHERE status='open'` con `count = 1` y no un `update` a
        // secas: dos cajeros con el mismo papel en la mano llegan los dos hasta
        // acá, y el lock de fila los ordena — el segundo encuentra `loaded` y
        // no toma nada.
        //
        // `loadedAt` no es decorado: el CHECK `quotes_status_coherent` exige
        // que cada estado traiga SU marca de tiempo. Un `loaded` sin cuándo es
        // una cotización usada que nadie puede rastrear.
        if (dto.quoteId !== undefined) {
          const cargadas = await tx.quote.updateMany({
            where: { id: dto.quoteId, tenantId: user.tenantId, status: "open" },
            data: { status: "loaded", loadedAt: new Date() },
          });
          if (cargadas.count !== 1) {
            throw new ConflictException({ message: "pos.quote_not_open" });
          }
          // F9-RESTO-39: ya tomada, la cotización tal cual se compara con lo
          // que se cobra. Una sin la marca no lee nada más.
          if (cotizacionTalCual) {
            await this.exigirTalCual(tx, user, dto, dto.quoteId, precios, canales);
          }
        }

        // F7-POS-04: el límite diario del free tier se valida ANTES del
        // folio — una venta rechazada no gasta numeración.
        await this.salesPlanGate.assertDailySaleAllowed(
          tx,
          user.tenantId,
          entitlements.dailySalesLimit,
          zona,
          new Date(),
        );

        const folio = await nextFolio(tx, user.tenantId, "sale");

        // El código de barras del ticket (Carlos, 2026-08-24): 12 dígitos,
        // fecha del negocio + consecutivo diario. El «reinicio» de cada día
        // no es un reset: cada fecha es una serie NUEVA de tenant_sequences,
        // así que la unicidad es estructural y no hay carrera que perder.
        // padStart(4) promete 9999 por día; la venta 10,000 crece a 5 dígitos
        // en vez de romper el cobro — el mismo principio del folio.
        // UN solo instante para la serie y el código: con dos `new Date()`,
        // una venta a las 23:59:59.999 tomaría el consecutivo del día 24 y
        // imprimiría la fecha del 25 — el consecutivo equivocado una vez al
        // año, imposible de reproducir.
        const instanteDeCobro = new Date();
        const fechaCompacta = localCalendarDate(zona, instanteDeCobro).replaceAll("-", "");
        const consecutivo = await nextSequenceValue(
          tx,
          user.tenantId,
          `sale_barcode:${fechaCompacta}`,
        );
        const barcode = dailyTicketCode(zona, instanteDeCobro, consecutivo);

        const venta = await tx.sale.create({
          data: {
            tenantId: user.tenantId,
            barcode,
            folio,
            warehouseId: sesion.warehouseId,
            cashboxSessionId: sesion.id,
            ...(dto.quoteId !== undefined && { quoteId: dto.quoteId }),
            ...(idempotencyKey !== undefined && { idempotencyKey }),
            ...(canal !== null && { channelId: canal.id }),
            ...(dto.channelRef !== undefined && { channelRef: dto.channelRef }),
            // F10-SPLITPAY: el método y lo recibido de `sales` solo describen
            // una venta de UN método (espejo para regresar de versión); con
            // varios van en NULL. La verdad es `payments`, con el turno
            // copiado de la venta para los totales.
            paymentMethod: pagos.length === 1 ? (pagos[0]?.method ?? null) : null,
            ...(pagos.length === 1 &&
              efectivo?.received != null && { cashReceived: efectivo.received }),
            payments: {
              create: pagos.map((p) => ({
                tenantId: user.tenantId,
                cashboxSessionId: sesion.id,
                method: p.method,
                amount: p.amount,
                ...(p.received !== null && { received: p.received }),
              })),
            },
            ...(dto.tip !== undefined &&
              propina !== null && { tipAmount: propina, tipMethod: dto.tip.method }),
            subtotal,
            discount: descuento,
            ...(descuentoTicket?.reason != null && { discountReason: descuentoTicket.reason }),
            total: totales.total,
            taxMode: fiscal.mode,
            taxTotal: totales.taxTotal,
            taxes: {
              create: totales.byComponent.map((c) => ({
                tenantId: user.tenantId,
                code: c.code,
                name: c.name,
                rate: new Prisma.Decimal(c.rate),
                base: c.base,
                amount: c.amount,
                sortOrder: c.sortOrder,
              })),
            },
            createdBy: user.userId,
            items: {
              create: dto.lines.map((line, i) => {
                const precio = precios[i] as PrecioResuelto;
                const cantidad = new Prisma.Decimal(line.quantity);
                const desc = new Prisma.Decimal(partesCents[i] ?? 0).dividedBy(100);
                // El costo viaja en la MISMA unidad que unitPrice. Fuente
                // PRIMERA: el catálogo (presentación o servicio — el número
                // que el dueño ve y edita; Carlos, 2026-09-01). De red, el
                // promedio ponderado de compras × factor (quantityBase /
                // quantity — exacto, porque quantityBase nació de esa
                // multiplicación). Sin ninguno: null, jamás 0.
                const costoPromedio = line.productId ? costosBase.get(line.productId) : undefined;
                // F9-COSTMODE-08: `sale_items.unit_cost` es NETO por construcción.
                // El catálogo guarda el costo como se captura (la base del
                // negocio, `cost_tax_mode`); si el negocio captura «con
                // impuesto», se desimpuesta con el grupo del ítem ANTES de
                // congelarlo — la utilidad resta el impuesto del precio y
                // necesita el costo en la misma base. El promedio ponderado ya
                // es neto (viene de `stock_movements`): no se toca.
                const costoBase =
                  precio.catalogCost !== null
                    ? netUnitCost(
                        precio.catalogCost,
                        snapshotDeTasas(grupoDe(fiscal, precio.taxGroupId)),
                        fiscal.costMode,
                      )
                    : costoPromedio !== undefined
                      ? costoPromedio
                          .times(precio.quantityBase)
                          .dividedBy(new Prisma.Decimal(line.quantity))
                      : undefined;
                return {
                  tenantId: user.tenantId,
                  lineNo: i + 1,
                  // F4-CONCEPT-02: la forma de la línea la cierra el CHECK por kind.
                  kind: precio.kind,
                  ...(line.productId !== undefined && { productId: line.productId }),
                  ...(line.serviceId !== undefined && { serviceId: line.serviceId }),
                  // El texto es del concepto (no hay catálogo del que leerlo);
                  // el ORIGEN es de cualquier línea que venga de una cotización
                  // con módulo detrás (F4-CONCEPT-10). El CHECK de la base pide
                  // los dos campos o ninguno.
                  ...(precio.kind === "concept" && {
                    conceptDescription: precio.conceptDescription,
                  }),
                  ...(precio.sourceModule !== null && {
                    sourceModule: precio.sourceModule,
                    sourceRef: precio.sourceRef,
                  }),
                  presentationId: precio.presentationId,
                  quantity: cantidad,
                  unitPrice: precio.unitPrice,
                  ...(costoBase !== undefined && costoBase !== null && { unitCost: costoBase }),
                  discount: desc,
                  lineTotal: (totales.lines[i] as LineaTotalizada).lineTotal,
                  taxAmount: (totales.lines[i] as LineaTotalizada).taxAmount,
                  taxGroupCode: (totales.lines[i] as LineaTotalizada).taxGroupCode,
                };
              }),
            },
          },
        });

        // ── El stock: SOLO las líneas de producto ──────────────────────────
        //
        // Un SERVICIO no tiene existencias — no aparece en entradas, salidas,
        // conteos ni kardex (F3-SVC). Que no pase por acá es la forma de
        // decirlo: no hay un `if` que lo salte, simplemente no está en la lista.
        const deProducto: ResolvedLine[] = dto.lines
          .map((line, i) => ({ line, precio: precios[i] as PrecioResuelto, i }))
          .filter((x) => x.line.productId !== undefined)
          .map(({ line, precio, i }) => ({
            lineIndex: i,
            productId: line.productId as string,
            sku: precio.sku,
            presentationId: precio.presentationId,
            quantityBase: precio.quantityBase,
            quantityInput: new Prisma.Decimal(line.quantity),
            unitCost: null,
            // ── El compuesto se EXPANDE (criterio 1 de F4) ────────────────
            //
            // Estaba clavado en `false`, así que vender un compuesto intentaba
            // descontar el compuesto mismo y respondía 422 «no hay suficiente
            // existencia» de algo que por definición nunca tiene saldo: se
            // arma al venderlo. Lo encontró la verificación de cierre de la
            // fase contra producción (2026-08-25).
            //
            // El comentario de abajo ya prometía «el MISMO camino que una
            // salida de F3: expandir compuestos»; el flag es lo que lo hace
            // cierto.
            expand: precio.isComposite,
          }));

        if (deProducto.length > 0) {
          // El MISMO camino que una salida de F3: expandir compuestos, repartir
          // FEFO —que ya se niega a tomar lotes vencidos para `sale`— y asentar.
          const expandidas = await expandComposition(tx, user.tenantId, deProducto);
          const conLotes = await resolveLotsFefo(
            tx,
            user.tenantId,
            sesion.warehouseId,
            expandidas,
            "sale",
            // El «hoy» de la caducidad sale de la zona que ya se leyó arriba.
            { allowNegative, today: lotExpiryToday(zona) },
          );

          await this.ledger.apply(tx, {
            tenantId: user.tenantId,
            userId: user.userId,
            direction: "exit",
            reasonCode: "sale",
            warehouseId: sesion.warehouseId,
            lines: conLotes,
            header: { saleId: venta.id, reference: folio },
            allowNegative,
          });
        }

        // ── Los ganchos de los módulos (F9-RECEP-23, ley 31) ──────────────
        //
        // Un módulo vertical reacciona a la venta SIN que el POS lo importe:
        // se registró en `SaleHooksRegistry`. Solo corren los de los módulos
        // ACTIVOS del negocio —sin Recepción, ni una consulta más— y dentro de
        // ESTA transacción: si uno falla, la venta entera se deshace. Lo que
        // devuelven son anotaciones genéricas («Turno: 7») que se guardan para
        // que el ticket las imprima también al reimprimirse.
        //
        // F9-RESTO-16: un gancho que solo mira la cotización de la venta
        // (`readsItems: false`) no hace que la caja lea `sale_items`: una
        // venta sin cotización no le cuesta ni una consulta.
        const ganchos = this.saleHooks.activeFor(entitlements.modules);
        if (ganchos.length > 0) {
          const lineas = hooksReadItems(ganchos)
            ? await tx.saleItem.findMany({
                where: { saleId: venta.id, tenantId: user.tenantId },
                select: {
                  lineNo: true,
                  kind: true,
                  productId: true,
                  serviceId: true,
                  quantity: true,
                },
                orderBy: { lineNo: "asc" },
              })
            : [];
          const anotaciones = await runSaleHooks(ganchos, {
            tx,
            tenantId: user.tenantId,
            userId: user.userId,
            timeZone: zona,
            sale: {
              id: venta.id,
              folio,
              createdAt: venta.createdAt,
              warehouseId: sesion.warehouseId,
              quoteId: dto.quoteId ?? null,
            },
            items: lineas.map((l) => ({ ...l, quantity: l.quantity.toString() })),
            afterCommit: (task) => despuesDelCommit.push(task),
          });
          if (anotaciones.length > 0) {
            await tx.sale.update({ where: { id: venta.id }, data: { annotations: anotaciones } });
          }
        }

        const guardada = await tx.sale.findUniqueOrThrow({
          where: { id: venta.id },
          include: {
            items: { orderBy: { lineNo: "asc" } },
            taxes: { orderBy: { sortOrder: "asc" } },
            payments: PAGOS_EN_ORDEN,
          },
        });
        // El canal ya se leyó con el turno: no hace falta otra consulta.
        return { ...guardada, channel: canal };
      })
      .then((guardada) => {
        // La venta ya está confirmada: corre lo que agendaron los ganchos. Un
        // fallo aquí no deshace un cobro que ya quedó: se registra y sigue.
        for (const task of despuesDelCommit) {
          try {
            task();
          } catch (error) {
            this.logger.warn(
              `Falló una tarea de después de confirmar la venta ${guardada.folio}: ${
                error instanceof Error ? error.message : String(error)
              }`,
            );
          }
        }
        return guardada;
      })
      .catch(async (error) => {
        // La CARRERA: dos toques casi simultáneos, ninguno terminado cuando el
        // otro consultó. El UNIQUE parcial `(tenant_id, idempotency_key)` deja
        // pasar a uno solo; el segundo llega acá con su transacción ya deshecha
        // —sin folio gastado, sin stock movido— y se lleva la venta del primero.
        //
        // Esto es lo que hace que la idempotencia sea REAL y no una comodidad:
        // sin el UNIQUE, dos taps rápidos cobran dos veces por más `findFirst`
        // que se ponga arriba.
        if (
          idempotencyKey !== undefined &&
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === "P2002"
        ) {
          const ganadora = await this.buscarPorClave(user, idempotencyKey);
          if (ganadora !== null) {
            return ganadora;
          }
        }
        throw error;
      });
  }

  /**
   * F4-SALE-04 — el historial.
   *
   * Las anuladas **se ven marcadas, no desaparecen**. Esconderlas por defecto
   * sería tentador —"ruido"— y sería justo lo contrario de lo que necesita
   * quien busca una venta que no cuadra: encontrarla precisamente cuando está
   * anulada.
   */
  /**
   * La zona horaria del negocio, para traducir días del calendario a
   * instantes. Una fila por clave primaria: lo más barato que hace Postgres.
   * No se cachea a propósito — un valor viejo daría un rango equivocado justo
   * cuando el tenant cambia de zona, y en silencio.
   */
  private async zonaDelNegocio(tenantId: string): Promise<string> {
    const tenant = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { timezone: true },
    });
    return tenant?.timezone ?? "UTC";
  }

  async list(user: AuthUser, query: ListSalesQuery) {
    const zona = await this.zonaDelNegocio(user.tenantId);
    // SIN `warehouseIds`: el historial del mostrador no aplica alcance A
    // PROPÓSITO — la cajera tiene que encontrar el ticket que el cliente trae
    // en la mano, sin importar de qué caja salió. El reporte de F5 sí lo
    // aplica, y esa diferencia de contrato es el motivo de que sean dos
    // endpoints sobre los mismos datos.
    const where = buildSalesWhere({ ...query, tenantId: user.tenantId, timeZone: zona });

    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      const [total, rows] = await Promise.all([
        tx.sale.count({ where }),
        tx.sale.findMany({
          where,
          // Desempate por `id`: sin él, dos ventas del MISMO instante quedan en
          // un orden que Postgres decide y que cambia entre consultas — una
          // fila podría salir en dos páginas o en ninguna. Mismo criterio que
          // el listado de traspasos.
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          skip: (query.page - 1) * query.pageSize,
          take: query.pageSize,
          include: {
            items: { orderBy: { lineNo: "asc" } },
            payments: PAGOS_EN_ORDEN,
            warehouse: { select: { id: true, name: true } },
            seller: { select: { id: true, firstName: true, lastName: true } },
          },
        }),
      ]);

      // F10-CHANNEL-07: los canales de la página, en una consulta y solo si
      // alguna venta tiene canal.
      const canales = await channelsById(
        tx,
        user.tenantId,
        rows.map((r) => r.channelId),
      );

      return {
        rows: rows.map((sale) => ({
          ...sale,
          seller: {
            id: sale.seller.id,
            name: shortName(sale.seller),
          },
          channel: sale.channelId === null ? null : (canales.get(sale.channelId) ?? null),
        })),
        total,
        page: query.page,
        pageSize: query.pageSize,
      };
    });
  }

  async detail(user: AuthUser, id: string) {
    const venta = await this.prisma.withTenantContext(user.tenantId, async (tx) => {
      const fila = await tx.sale.findFirst({
        where: { id, tenantId: user.tenantId },
        include: {
          items: { orderBy: { lineNo: "asc" } },
          payments: PAGOS_EN_ORDEN,
          warehouse: { select: { id: true, name: true } },
        },
      });
      return fila === null
        ? null
        : { ...fila, channel: await channelBriefOf(tx, user.tenantId, fila.channelId) };
    });
    if (venta === null) {
      // 404 y no 403: una venta de otro tenant no es "prohibida", NO EXISTE
      // para este. Distinguirlas filtraría información por el código de error.
      throw new NotFoundException({ message: "pos.sale_not_found" });
    }
    return venta;
  }

  /**
   * F4-SALE-03 — anular.
   *
   * **No borra: revierte.** El sistema es append-only, así que deshacer una
   * venta es asentar su contrario con motivo `sale_return` — el kardex muestra
   * la salida y su reverso, y quien audita ve qué pasó. Borrar la venta
   * dejaría el saldo correcto y la historia muda.
   *
   * El lock es LÓGICO y va primero: `updateMany … WHERE status='completed'`
   * con `count = 1`. Leer el estado y después actualizar deja una ventana
   * donde dos anulaciones simultáneas devolverían el stock DOS veces — el
   * mismo patrón de `markConfirmed` en F3.
   *
   * F10-PEND-03: una venta en EFECTIVO devuelve su dinero del cajón de su
   * turno, y si el turno sigue abierto la cancelación no puede dejar el
   * esperado debajo de cero, la misma regla que un retiro (F10-CASHMOV-02).
   * F10-SPLITPAY: con varios métodos, lo que vuelve del cajón es la parte en
   * efectivo.
   * Sin esto, un retiro a la caja fuerte seguido de una cancelación dejaba el
   * esperado en negativo. La fila del turno se toma ANTES que la de la venta,
   * en el mismo orden que el cierre y los movimientos.
   */
  async cancel(user: AuthUser, id: string, dto: CancelSaleDto, scope?: UserScope) {
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      // F10-SEC2-09 — la venta de una sucursal fuera del alcance responde
      // igual que una que no existe. Ver una venta sigue abierto (el ticket se
      // reimprime desde cualquier caja); anularla no.
      const deLaVenta = await tx.sale.findFirst({
        where: { id, tenantId: user.tenantId },
        select: { warehouseId: true },
      });
      if (deLaVenta === null) {
        throw new NotFoundException({ message: "pos.sale_not_found" });
      }
      assertRecordInScope(scope, deLaVenta.warehouseId, "pos.sale_not_found");
      if ((await this.anularParaModulo(tx, user, id, dto)) === "already_canceled") {
        throw new ConflictException({ message: "pos.sale_already_canceled" });
      }
      return tx.sale.findUniqueOrThrow({
        where: { id },
        include: {
          items: { orderBy: { lineNo: "asc" } },
          taxes: { orderBy: { sortOrder: "asc" } },
          payments: PAGOS_EN_ORDEN,
        },
      });
    });
  }

  /**
   * F10-RESTO-CUENTAS — anular una venta DENTRO de la transacción de quien
   * llama: lo mismo que `cancel` (de donde sale, y que lo reusa), para que un
   * módulo anule y corrija lo suyo en un solo paso. Si algo falla después, en
   * el módulo, la anulación se deshace con todo lo demás: no queda nada a
   * medias. Es genérico: la caja no sabe quién la llama (ley 16).
   *
   * Los candados, en el orden de la caja: el turno (`FOR UPDATE`, solo en
   * efectivo), la venta (`updateMany … status = 'completed'`) y el
   * inventario (`ledger.apply`). Quien llama toma lo suyo DESPUÉS.
   *
   * Devuelve `already_canceled` (sin escribir nada) si la venta ya estaba
   * anulada, también si otra petición la anuló mientras esta esperaba el
   * turno: `cancel` lo convierte en su 409 de siempre, y un módulo decide qué
   * hacer con eso (el restaurante sigue y solo re-emite la cuenta). Una venta
   * que no existe es 404; el cajón que no alcanza, 422, como en `cancel`.
   */
  async anularParaModulo(
    tx: Prisma.TransactionClient,
    user: AuthUser,
    saleId: string,
    dto: CancelSaleDto,
  ): Promise<"canceled" | "already_canceled"> {
    const venta = await tx.sale.findFirst({
      where: { id: saleId, tenantId: user.tenantId },
      include: { items: true, payments: { select: { method: true, amount: true } } },
    });
    if (venta === null) {
      throw new NotFoundException({ message: "pos.sale_not_found" });
    }
    // F10-SPLITPAY: del cajón sale solo lo que entró en efectivo. Una venta
    // pagada con tarjeta y efectivo devuelve del cajón su parte en efectivo;
    // lo de la tarjeta o la transferencia se devuelve fuera del sistema.
    const enEfectivo = venta.payments.find((p) => p.method === "cash")?.amount ?? null;
    const turno =
      enEfectivo === null ? null : await this.tomarTurnoDeLaVenta(tx, user, venta.cashboxSessionId);
    // Con el turno de la venta ya cerrado, su cuadre no se toca: el efectivo
    // sale del turno ABIERTO de quien cancela, que es de donde sale el dinero
    // (2026-12-17). Se toma aquí, después del turno de la venta y antes de la
    // venta: nadie toma un turno cerrado después de uno abierto, así que el
    // orden no se cruza con el cierre ni con los movimientos. Sin turno
    // abierto, 409. Una venta ya cancelada no lo pide: sigue a su 409 de siempre.
    const turnoQueDevuelve =
      turno?.status === "closed" && venta.status === "completed"
        ? await this.tomarTurnoAbiertoDeQuienCancela(tx, user)
        : null;

    const tomadas = await tx.sale.updateMany({
      where: { id: saleId, tenantId: user.tenantId, status: "completed" },
      data: {
        status: "canceled",
        canceledBy: user.userId,
        canceledAt: new Date(),
        cancelReason: dto.reason,
      },
    });
    if (tomadas.count !== 1) {
      return "already_canceled";
    }
    // Sin efectivo no se tomó el turno; su estado se lee solo para la bitácora.
    const estadoDelTurno =
      turno?.status ??
      (
        await tx.cashboxSession.findFirst({
          where: { id: venta.cashboxSessionId, tenantId: user.tenantId },
          select: { status: true },
        })
      )?.status ??
      null;
    // F10-SEC2-10 — toda anulación deja rastro en la bitácora: quién (el
    // usuario), cuándo (la fecha de la fila), antes y después. Va aquí, en la
    // función común, para que también lo deje la corrección de una cuenta del
    // restaurante. `afterShiftClose` marca la que llega con el turno cerrado.
    await this.auditService.record(tx, {
      tenantId: user.tenantId,
      userId: user.userId,
      action: "pos.sale_canceled",
      resourceType: "sale",
      resourceId: venta.id,
      before: {
        status: venta.status,
        folio: venta.folio,
        total: venta.total.toFixed(2),
        cashboxSessionId: venta.cashboxSessionId,
      },
      after: {
        status: "canceled",
        reason: dto.reason,
        afterShiftClose: estadoDelTurno === "closed",
        cashRefund: enEfectivo === null ? null : enEfectivo.toFixed(2),
        refundSessionId: turnoQueDevuelve?.id ?? null,
      },
    });
    if (turno?.status === "open" && enEfectivo !== null) {
      await this.assertCajonAlcanza(tx, user, turno, enEfectivo);
    }
    if (turnoQueDevuelve !== null && enEfectivo !== null) {
      // El retiro «Devolución de venta» va primero y el arqueo después: así
      // el arqueo ya lo cuenta y dice lo que quedaría, con la misma regla (y
      // el mismo mensaje) que una cancelación con el turno abierto.
      await tx.cashMovement.create({
        data: {
          tenantId: user.tenantId,
          cashboxSessionId: turnoQueDevuelve.id,
          type: "out",
          reason: "sale_refund",
          amount: enEfectivo,
          note: venta.folio,
          saleId: venta.id,
          createdBy: user.userId,
        },
      });
      await this.assertCajonAlcanza(tx, user, turnoQueDevuelve, enEfectivo);
    }

    // El reverso sale de los MOVIMIENTOS asentados, no de las líneas de la
    // venta. Es la diferencia que importa: una línea de compuesto se expandió
    // en componentes y una con lotes se repartió por FEFO, así que devolver
    // "lo que decía la línea" dejaría el stock en otro lado del que salió.
    // Los movimientos son lo que REALMENTE pasó.
    const movimientos = await tx.stockMovement.findMany({
      where: { saleId, tenantId: user.tenantId },
      select: {
        productId: true,
        presentationId: true,
        quantity: true,
        lotId: true,
        location: true,
        parentProductId: true,
        product: { select: { sku: true } },
      },
    });

    if (movimientos.length > 0) {
      await this.ledger.apply(tx, {
        tenantId: user.tenantId,
        userId: user.userId,
        direction: "entry",
        reasonCode: "sale_return",
        warehouseId: venta.warehouseId,
        lines: movimientos.map((m, index) => ({
          lineIndex: index,
          productId: m.productId,
          sku: m.product.sku,
          presentationId: m.presentationId,
          quantityBase: m.quantity,
          quantityInput: m.quantity,
          unitCost: null,
          expand: false,
          ...(m.lotId !== null && { lotId: m.lotId }),
          ...(m.location !== null && { location: m.location }),
          ...(m.parentProductId !== null && { parentProductId: m.parentProductId }),
        })),
        header: { saleId, reference: venta.folio, reasonNote: dto.reason },
      });
    }
    return "canceled";
  }

  /**
   * F10-PEND-08 — el turno se revisa OTRA VEZ dentro de la transacción del
   * cobro, con su fila tomada. `current()` lo leyó abierto antes de empezar,
   * pero el cierre pudo llegar mientras se armaban precios e impuestos: la
   * venta se guardaba en un turno cerrado cuyo esperado ya no la contaba.
   *
   * `FOR SHARE` y no `FOR UPDATE`: dos cobros del mismo turno (dos pestañas)
   * pueden ir a la vez, pero el cierre, los movimientos y la cancelación
   * (`FOR UPDATE`) se forman detrás. Va ANTES del stock, en el mismo orden que
   * la cancelación (turno, luego venta y stock), para no abrir un interbloqueo.
   */
  /**
   * El turno sigue abierto (`FOR SHARE`: el cierre espera a esta venta) y, en
   * la MISMA sentencia, los canales que el cobro puede necesitar.
   *
   * F10-CHANNEL-04: el canal por omisión no se busca aparte. Buscarlo en su
   * propia consulta haría pagar una consulta más a TODA venta, también a la de
   * un negocio que nunca dio de alta un canal; aquí viaja en tres subconsultas
   * que, sin canales, no encuentran nada en el índice y cuestan casi cero. El
   * `tenant_id` va en cada una además de la RLS, como en todo el servicio.
   */
  private async sostenerTurnoAbierto(
    tx: Prisma.TransactionClient,
    user: AuthUser,
    sessionId: string,
    dto: Pick<CreateSaleDto, "channelId" | "quoteId">,
  ): Promise<TurnoDelCobro> {
    const channelId = dto.channelId ?? null;
    const quoteId = dto.quoteId ?? null;
    const filas = await tx.$queryRaw<
      {
        status: string;
        requested: CanalesDelCobro["requested"];
        quote: CanalesDelCobro["quote"];
        fallback: CanalesDelCobro["fallback"];
        quote_charge_as_is: boolean | null;
      }[]
    >`
      SELECT s.status,
             (SELECT json_build_object('id', c.id, 'name', c.name, 'kind', c.kind,
                                       'isActive', c.is_active)
                FROM sale_channels c
               WHERE c.id = ${channelId}::uuid AND c.tenant_id = s.tenant_id) AS requested,
             (SELECT json_build_object('id', c.id, 'name', c.name, 'kind', c.kind)
                FROM quotes q
                JOIN sale_channels c ON c.id = q.channel_id AND c.tenant_id = q.tenant_id
               WHERE q.id = ${quoteId}::uuid AND q.tenant_id = s.tenant_id) AS quote,
             (SELECT json_build_object('id', c.id, 'name', c.name, 'kind', c.kind)
                FROM sale_channels c
               WHERE c.tenant_id = s.tenant_id AND c.is_default AND c.is_active) AS fallback,
             (SELECT q.charge_as_is
                FROM quotes q
               WHERE q.id = ${quoteId}::uuid AND q.tenant_id = s.tenant_id) AS quote_charge_as_is
        FROM cashbox_sessions s
       WHERE s.id = ${sessionId}::uuid AND s.tenant_id = ${user.tenantId}::uuid
       FOR SHARE OF s`;
    const fila = filas[0];
    if (fila?.status !== "open") {
      throw new ConflictException({ message: "pos.no_session" });
    }
    return {
      canales: { requested: fila.requested, quote: fila.quote, fallback: fila.fallback },
      // Sin cotización (o con una que no es del negocio) la subconsulta no
      // encuentra nada: NULL, que es «no se cobra tal cual».
      cotizacionTalCual: fila.quote_charge_as_is === true,
    };
  }

  /**
   * F9-RESTO-39 — la venta de una cotización «tal cual» trae exactamente sus
   * renglones y ningún descuento.
   *
   * La marca la pone el módulo que creó la cotización (el restaurante, en cada
   * cuenta a pagar) y la caja la obedece sin conocerlo: lo que falte o sobre
   * se corrige en su origen, donde queda anotado a quién va. Se compara el
   * mismo número de renglones y, emparejados por tipo + producto o servicio +
   * presentación (la que resolvió el catálogo) + el renglón de la cotización
   * que cada uno dice ser (B6-FIX-1), la misma cantidad, en cualquier orden.
   * El PRECIO no se compara: la caja cobra el de hoy.
   *
   * B6-FIX-2: el canal tampoco se cambia. Un `channelId` distinto del que la
   * venta heredaría sin él (el de la cotización o, si no trae, el por omisión
   * del negocio) se rechaza; sin `channelId`, la venta hereda como siempre.
   *
   * Corre DESPUÉS de tomar la cotización (el `updateMany … status='open'`):
   * una cancelada o ya cobrada responde su 409 de siempre. Cuesta UNA lectura
   * (los renglones), y ninguna si trae descuento, otro canal o un renglón sin
   * rastro; la excepción deshace la venta entera, con la cotización todavía
   * abierta.
   */
  private async exigirTalCual(
    tx: Prisma.TransactionClient,
    user: AuthUser,
    dto: CreateSaleDto,
    quoteId: string,
    precios: PrecioResuelto[],
    canales: CanalesDelCobro,
  ): Promise<void> {
    const rechazo = new UnprocessableEntityException({ message: "pos.quote_charge_as_is" });
    if (dto.discount !== undefined) {
      throw rechazo;
    }
    const heredado = canales.quote ?? canales.fallback;
    if (dto.channelId !== undefined && dto.channelId !== heredado?.id) {
      throw rechazo;
    }
    // Cada renglón cotizado tiene su id: uno vendido sin rastro nunca hace
    // pareja, y se rechaza sin leer nada.
    if (dto.lines.some((line) => line.quoteLineId === undefined)) {
      throw rechazo;
    }
    const cotizados = await tx.quoteLine.findMany({
      where: { quoteId, tenantId: user.tenantId },
      select: {
        id: true,
        kind: true,
        productId: true,
        serviceId: true,
        presentationId: true,
        quantity: true,
      },
    });
    const deLaCotizacion: ChargeAsIsLine[] = cotizados.map((l) => ({
      kind: l.kind as ChargeAsIsLine["kind"],
      productId: l.productId,
      serviceId: l.serviceId,
      presentationId: l.presentationId,
      quoteLineId: l.id,
      quantity: l.quantity,
    }));
    const deLaVenta: ChargeAsIsLine[] = dto.lines.map((line, i) => {
      const precio = precios[i] as PrecioResuelto;
      return {
        kind: precio.kind,
        productId: line.productId ?? null,
        serviceId: line.serviceId ?? null,
        presentationId: precio.presentationId,
        quoteLineId: line.quoteLineId ?? null,
        quantity: new Prisma.Decimal(line.quantity),
      };
    });
    if (!sameLinesAsQuote(deLaCotizacion, deLaVenta)) {
      throw rechazo;
    }
  }

  /**
   * El turno abierto de quien cancela, con su fila tomada (`FOR UPDATE`): de
   * ahí sale el efectivo de una venta cuyo turno ya cerró. Se revisa otra vez
   * ya con la fila tomada, porque el cierre pudo ganar entre la lectura y el
   * candado. Sin turno abierto, 409: cada peso devuelto queda en un cajón.
   */
  private async tomarTurnoAbiertoDeQuienCancela(
    tx: Prisma.TransactionClient,
    user: AuthUser,
  ): Promise<TurnoDelArqueo> {
    const sinTurno = new ConflictException({ message: "pos.sale_cancel_needs_open_session" });
    const abierto = await tx.cashboxSession.findFirst({
      where: { tenantId: user.tenantId, openedBy: user.userId, status: "open" },
      select: { id: true },
    });
    if (abierto === null) {
      throw sinTurno;
    }
    const turno = await this.tomarTurnoDeLaVenta(tx, user, abierto.id);
    if (turno.status !== "open") {
      throw sinTurno;
    }
    return turno;
  }

  /** La fila del turno de la venta, con `FOR UPDATE`: el cierre y los movimientos la esperan. */
  private async tomarTurnoDeLaVenta(
    tx: Prisma.TransactionClient,
    user: AuthUser,
    sessionId: string,
  ): Promise<TurnoDelArqueo & { status: string }> {
    await tx.$queryRaw`
      SELECT 1 FROM cashbox_sessions
       WHERE id = ${sessionId}::uuid AND tenant_id = ${user.tenantId}::uuid
       FOR UPDATE`;
    return tx.cashboxSession.findUniqueOrThrow({
      where: { id: sessionId },
      select: { id: true, status: true, openingCash: true },
    });
  }

  /**
   * Que devolver la venta no deje el cajón debajo de cero. La venta ya va
   * cancelada en esta transacción, así que el arqueo (el MISMO del cierre) ya
   * no la cuenta: lo que da es lo que quedaría. Si no alcanza, la excepción
   * deshace la cancelación entera.
   */
  private async assertCajonAlcanza(
    tx: Prisma.TransactionClient,
    user: AuthUser,
    turno: TurnoDelArqueo,
    devuelve: Prisma.Decimal,
  ): Promise<void> {
    const queda = new Prisma.Decimal(
      (await this.cashbox.arqueo(tx, user.tenantId, turno)).expectedCash,
    );
    if (queda.greaterThanOrEqualTo(0)) {
      return;
    }
    const tenant = await tx.tenant.findUnique({
      where: { id: user.tenantId },
      select: { currency: true },
    });
    const moneda = tenant?.currency as Currency | undefined;
    // Un esperado que ya era negativo se dice como $0, como en el retiro.
    const hay = Prisma.Decimal.max(queda.plus(devuelve), 0).toNumber();
    throw new UnprocessableEntityException({
      message: "pos.sale_cancel_exceeds_drawer",
      args: {
        amount: formatMoney(devuelve.toNumber(), moneda, user.locale),
        available: formatMoney(hay, moneda, user.locale),
      },
    });
  }

  /**
   * Los precios, del CATÁLOGO.
   *
   * Un producto se cobra por su PRESENTACIÓN: la elegida, o la de factor 1 si
   * el carrito no mandó ninguna. El `factor` es también lo que convierte la
   * cantidad a unidad base — vender "2 cajas ×12" descuenta 24, no 2.
   */
  private async resolverPrecios(
    tx: Prisma.TransactionClient,
    user: AuthUser,
    lines: SaleLineDto[],
    quoteId?: string,
  ): Promise<PrecioResuelto[]> {
    const resueltos: PrecioResuelto[] = [];
    const sinConcepto = { conceptDescription: null, sourceModule: null, sourceRef: null };

    // ── Las líneas de la cotización que se está cobrando ─────────────────
    //
    // Se leen una vez, antes del flip a `loaded` (que viene después en
    // `crearVenta`). La pertenencia se valida por (id, quoteId, tenantId):
    // una línea de otra cotización o de otro negocio da el MISMO 422, sin
    // revelar que existe.
    //
    // F4-CONCEPT-06: para un CONCEPTO esta línea es la identidad — de acá
    // salen su descripción y su precio, y la cantidad no puede superar la
    // cotizada (cobrar parcial se puede, de más no).
    //
    // F4-CONCEPT-10: para un producto o un servicio es solo el RASTRO
    // (`source_module`/`source_ref`). Por eso ya no se filtra por
    // `kind: "concept"`: si se filtrara, un medicamento recetado perdería al
    // cobrarse de qué orden vino, y no habría «top de lo recetado» posible.
    const lineasCotizadas =
      quoteId === undefined || !lines.some((l) => l.quoteLineId !== undefined)
        ? new Map<
            string,
            {
              kind: string;
              productId: string | null;
              serviceId: string | null;
              description: string;
              unitPrice: Prisma.Decimal;
              quantity: Prisma.Decimal;
              sourceModule: string | null;
              sourceRef: string | null;
              taxGroupCode: string | null;
              taxRates: unknown;
            }
          >()
        : new Map(
            (
              await tx.quoteLine.findMany({
                where: { quoteId, tenantId: user.tenantId },
                select: {
                  id: true,
                  kind: true,
                  productId: true,
                  serviceId: true,
                  description: true,
                  unitPrice: true,
                  quantity: true,
                  sourceModule: true,
                  sourceRef: true,
                  taxGroupCode: true,
                  taxRates: true,
                },
              })
            ).map((l) => [l.id, l]),
          );

    /**
     * El origen de una línea de catálogo (F4-CONCEPT-10).
     *
     * Devuelve el par `source_module`/`source_ref` de la línea cotizada, tras
     * comprobar que es de ESTA cotización y del MISMO ítem. Sin `quoteLineId`
     * no hay rastro y la venta queda como una de mostrador.
     */
    const origenDe = (line: SaleLineDto, i: number) => {
      if (line.quoteLineId === undefined) {
        return { sourceModule: null, sourceRef: null };
      }
      if (quoteId === undefined) {
        throw new UnprocessableEntityException({
          message: "pos.quote_line_requires_quote",
          args: { lineIndex: i },
        });
      }
      const cotizada = lineasCotizadas.get(line.quoteLineId);
      const mismoItem =
        cotizada !== undefined &&
        (line.productId !== undefined
          ? cotizada.productId === line.productId
          : cotizada.serviceId === line.serviceId);
      if (!mismoItem) {
        throw new UnprocessableEntityException({
          message: "pos.quote_line_mismatch",
          args: { lineIndex: i },
        });
      }
      return { sourceModule: cotizada.sourceModule, sourceRef: cotizada.sourceRef };
    };

    for (const [i, line] of lines.entries()) {
      // Un CONCEPTO es la línea que NO nombra catálogo: su `quoteLineId` es
      // su identidad. En un producto o un servicio ese mismo campo es solo el
      // rastro, y la línea se resuelve por su catálogo como siempre.
      const esConcepto =
        line.quoteLineId !== undefined &&
        line.productId === undefined &&
        line.serviceId === undefined;
      if (esConcepto) {
        if (quoteId === undefined) {
          throw new UnprocessableEntityException({
            message: "pos.concept_requires_quote",
            args: { lineIndex: i },
          });
        }
        const cotizada = lineasCotizadas.get(line.quoteLineId as string);
        if (cotizada === undefined || cotizada.kind !== "concept") {
          throw new UnprocessableEntityException({
            message: "pos.concept_line_not_in_quote",
            args: { lineIndex: i },
          });
        }
        if (new Prisma.Decimal(line.quantity).greaterThan(cotizada.quantity)) {
          throw new UnprocessableEntityException({
            message: "pos.concept_quantity_exceeds_quote",
            args: { lineIndex: i },
          });
        }
        // F10-SEC2-04: menos piezas enteras se cobran, pero una fracción solo
        // si es la cantidad exacta cotizada. Si no, cobrar 0.01 de un concepto
        // de $300 sería otro descuento sin código ni tope.
        if (
          !Number.isInteger(line.quantity) &&
          !new Prisma.Decimal(line.quantity).equals(cotizada.quantity)
        ) {
          throw new UnprocessableEntityException({
            message: "pos.concept_quantity_fraction",
            args: { lineIndex: i },
          });
        }
        assertLineAmountNotZero(
          cotizada.description,
          cotizada.unitPrice,
          line.quantity,
          i,
          cotizada.quantity,
        );
        resueltos.push({
          kind: "concept",
          unitPrice: cotizada.unitPrice,
          // Un concepto no tiene costo de catálogo: la utilidad de F5 lo ignora.
          catalogCost: null,
          quantityBase: new Prisma.Decimal(line.quantity),
          presentationId: null,
          isComposite: false,
          sku: "",
          conceptDescription: cotizada.description,
          sourceModule: cotizada.sourceModule,
          sourceRef: cotizada.sourceRef,
          taxGroupId: null,
          taxFrozen: grupoCongelado(cotizada.taxGroupCode, cotizada.taxRates),
        });
        continue;
      }

      if (line.serviceId !== undefined) {
        const servicio = await tx.service.findFirst({
          where: { id: line.serviceId, tenantId: user.tenantId, isActive: true },
          select: { code: true, name: true, price: true, cost: true, taxGroupId: true },
        });
        if (servicio === null) {
          throw new UnprocessableEntityException({
            message: "pos.service_not_sellable",
            args: { lineIndex: i },
          });
        }
        const origen = origenDe(line, i);
        const servicioCotizado =
          line.quoteLineId === undefined
            ? undefined
            : lineasCotizadas.get(line.quoteLineId)?.quantity;
        assertServiceWholeUnits(servicio.name, line.quantity, i, servicioCotizado);
        assertLineAmountNotZero(
          servicio.name,
          servicio.price ?? new Prisma.Decimal(0),
          line.quantity,
          i,
          servicioCotizado,
        );
        resueltos.push({
          kind: "service",
          ...sinConcepto,
          ...origen,
          unitPrice: servicio.price ?? new Prisma.Decimal(0),
          catalogCost: servicio.cost,
          quantityBase: new Prisma.Decimal(line.quantity),
          presentationId: null,
          // Un servicio no se compone de nada: no tiene existencias que armar.
          isComposite: false,
          sku: servicio.code,
          taxGroupId: servicio.taxGroupId,
          taxFrozen: null,
        });
        continue;
      }

      const producto = await tx.product.findFirst({
        where: { id: line.productId, tenantId: user.tenantId, isActive: true },
        select: {
          id: true,
          sku: true,
          name: true,
          isComposite: true,
          taxGroupId: true,
          presentations: {
            where: { isActive: true, isSellable: true },
            select: {
              id: true,
              factor: true,
              price: true,
              cost: true,
              isDefaultSale: true,
              name: true,
              allowFractionalInput: true,
            },
            orderBy: { factor: "asc" },
          },
        },
      });
      if (producto === null) {
        throw new UnprocessableEntityException({
          message: "pos.product_not_sellable",
          args: { lineIndex: i },
        });
      }

      const presentacion =
        line.presentationId !== undefined
          ? producto.presentations.find((p) => p.id === line.presentationId)
          : (producto.presentations.find((p) => p.isDefaultSale) ?? producto.presentations[0]);

      if (presentacion === undefined) {
        throw await notSellable(tx, producto, line.presentationId, i);
      }
      assertHasSalePrice(producto, presentacion, i);

      // ── Media pieza no existe (criterio 11 de F4) ────────────────────
      //
      // El numpad ya esconde el punto en las presentaciones enteras, pero
      // esconder un botón NO es validar: un `curl` o un bug del cliente
      // mandan 1.5 igual, y el saldo queda en decimales que ningún conteo
      // físico puede cuadrar. F3 revalida esto en su `line-resolver`; el POS
      // no lo hacía, y lo encontró la verificación de cierre de la fase
      // (2026-08-25).
      if (!presentacion.allowFractionalInput && !Number.isInteger(line.quantity)) {
        throw new UnprocessableEntityException({
          message: "pos.integer_only_presentation",
          args: { presentationName: presentacion.name, lineIndex: i },
        });
      }
      // F10-SEC2: con precio, el renglón no puede redondear a $0 (ver
      // `line-amount.ts`); lo cotizado con esa misma cantidad pasa.
      assertLineAmountNotZero(
        producto.name,
        presentacion.price,
        line.quantity,
        i,
        line.quoteLineId === undefined
          ? undefined
          : lineasCotizadas.get(line.quoteLineId)?.quantity,
      );

      resueltos.push({
        kind: "product",
        ...sinConcepto,
        ...origenDe(line, i),
        unitPrice: presentacion.price,
        catalogCost: presentacion.cost,
        quantityBase: new Prisma.Decimal(line.quantity).times(presentacion.factor),
        presentationId: presentacion.id,
        sku: producto.sku,
        isComposite: producto.isComposite,
        taxGroupId: producto.taxGroupId,
        taxFrozen: null,
      });
    }

    return resueltos;
  }
}

/**
 * F10-CHANNEL-04/05 — el canal de la venta, en este orden: el que mandó la
 * caja (tiene que ser del negocio y estar activo), el de la cotización que se
 * cobra, el canal por omisión del negocio y, si no hay ninguno, sin canal. El
 * canal nunca es obligatorio; el número de pedido solo existe con canal.
 *
 * El de la cotización se hereda aunque después lo hayan desactivado: la cuenta
 * se abrió con ese canal, y frenar el cobro de una mesa por un ajuste del
 * catálogo dejaría a la cajera sin forma de cobrarla.
 */
function resolverCanal(
  dto: Pick<CreateSaleDto, "channelId" | "channelRef">,
  canales: CanalesDelCobro,
): SaleChannelBrief | null {
  let canal: SaleChannelBrief | null;
  if (dto.channelId !== undefined) {
    if (canales.requested === null || !canales.requested.isActive) {
      throw new UnprocessableEntityException({ message: "pos.channel_not_available" });
    }
    canal = toSaleChannelBrief(canales.requested);
  } else {
    canal = canales.quote ?? canales.fallback;
  }
  if (dto.channelRef !== undefined && canal === null) {
    throw new UnprocessableEntityException({ message: "pos.channel_ref_requires_channel" });
  }
  return canal;
}

/** F10-SPLITPAY — un pago del cobro, ya en decimales. */
interface PagoDelCobro {
  method: PaymentMethod;
  amount: Prisma.Decimal;
  received: Prisma.Decimal | null;
}

/**
 * F10-SPLITPAY — el cobro como lista de pagos, en el orden del catálogo. La
 * forma de siempre es UN pago por el total del servidor, con lo recibido si
 * vino; la de varios métodos se toma tal cual (el DTO ya garantizó un renglón
 * por método y lo recibido solo en efectivo).
 */
function pagosDelCobro(dto: CreateSaleDto, total: Prisma.Decimal): PagoDelCobro[] {
  if (dto.payments === undefined) {
    return [
      {
        // El DTO garantiza una de las dos formas: sin `payments` viene el método.
        method: dto.paymentMethod as PaymentMethod,
        amount: total,
        received: dto.cashReceived === undefined ? null : new Prisma.Decimal(dto.cashReceived),
      },
    ];
  }
  return [...dto.payments]
    .sort((a, b) => PAYMENT_METHODS.indexOf(a.method) - PAYMENT_METHODS.indexOf(b.method))
    .map((p) => ({
      method: p.method,
      amount: new Prisma.Decimal(p.amount),
      received: p.received === undefined ? null : new Prisma.Decimal(p.received),
    }));
}
