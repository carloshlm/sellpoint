import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import { type TaxMode } from "@sellpoint/shared";
import type { Redis } from "ioredis";
import { hoyDelNegocio } from "../../common/business-today";
import { Prisma } from "../../generated/prisma/client";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";
import { REDIS_CLIENT } from "../../infrastructure/redis/redis.tokens";
import type { UserScope } from "../../infrastructure/warehouse-scope/request-warehouse-scope";
import { AuditService } from "../audit/audit.service";
import type { RequestMeta } from "../auth/auth.service";
import type { AuthUser } from "../auth/types/auth-user";
import { nextFolio } from "../inventory/folio";
import {
  assertActiveWarehouse,
  assertRecordInScope,
  assertWarehouseInScope,
} from "../inventory/warehouse-scope.helpers";
import { CashDrawerGuardService } from "../pos/cash-drawer-guard.service";
import { type CashMovementRow, CashMovementsService } from "../pos/cash-movements.service";
import { CashboxService } from "../pos/cashbox.service";
import {
  CASHBOX_PAYMENT_SELECT,
  type CashboxPayment,
  toCashboxPayment,
} from "../pos/cashbox-expenses";
import type { CashMovementReasonCode } from "../pos/dto/cash-movement.dto";
import { contextoFiscal, grupoDe } from "../pos/tax-resolver";
import { armarTotales, type GrupoResuelto } from "../pos/totals";
import { isVisibleAtCashbox } from "./cashbox-visibility";
import type {
  CancelExpenseDto,
  CreateExpenseDto,
  ListExpensesQuery,
  PayExpenseDto,
  UpdateExpenseDto,
} from "./dto/expense.dto";
import type {
  CancelCashboxPaymentDto,
  CreateCashboxEntryDto,
  CreateCashboxPaymentDto,
  CreateCashboxWithdrawalDto,
} from "./dto/expense-cashbox.dto";

/** El snapshot de un componente de impuesto: la FORMA EXACTA de `sale_taxes`. */
export interface ExpenseTaxRate {
  code: string;
  name: string;
  rate: string;
  base: string;
  amount: string;
  sortOrder: number;
}

/** Lo que sale al cliente. El dinero viaja como texto decimal; las fechas DATE como `YYYY-MM-DD`. */
export interface ExpenseSummary {
  id: string;
  folio: string;
  warehouseId: string;
  warehouseName: string;
  expenseDate: string;
  categoryId: string;
  categoryName: string;
  supplierId: string | null;
  supplierName: string | null;
  beneficiary: string | null;
  description: string;
  reference: string | null;
  amount: string;
  discount: string;
  taxGroupCode: string | null;
  /**
   * F10-MANFIX-05b: el NOMBRE del grupo («IVA 16 %»), para mostrar —
   * `taxGroupCode` («VAT16») queda para lo que ya lo usa. Se resuelve por
   * CÓDIGO contra el catálogo VIGENTE del negocio (`nombresPorCodigo`), no
   * un snapshot: un grupo que el negocio borró (sin artículos que lo usen,
   * único caso en que se deja borrar) cae al código, igual que antes.
   */
  taxGroupName: string | null;
  taxRates: ExpenseTaxRate[];
  taxAmount: string;
  total: string;
  taxMode: TaxMode;
  status: string;
  paymentStatus: string;
  paymentMethod: string | null;
  paidAt: string | null;
  dueDate: string | null;
  cashboxSessionId: string | null;
  accountRef: string | null;
  notes: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  canceledAt: string | null;
  cancelReason: string | null;
}

const INCLUDE = {
  warehouse: { select: { name: true } },
  category: { select: { name: true } },
  supplier: { select: { name: true } },
} as const;

type ExpenseRow = Prisma.ExpenseGetPayload<{ include: typeof INCLUDE }>;

/**
 * F10-CASHREASON-04 — cuánto vive la llave contra el doble clic de un pago
 * desde la caja: la repetida dentro de este plazo devuelve el MISMO gasto.
 */
export const CASHBOX_PAYMENT_IDEMPOTENCY_SECONDS = 60;

/** Cuánto espera una repetida a que termine la primera antes de rendirse con 409. */
const ESPERA_DE_LA_PRIMERA_MS = 5_000;

/** Lo que guarda la llave mientras la primera petición sigue en curso. */
const EN_CURSO = "pending";

/** La categoría de un traslado ya validada, con el motivo fijo que guarda su movimiento. */
type CategoriaDeTraslado = {
  id: string;
  name: string;
  reason: CashMovementReasonCode;
  /** El «Otro» sembrado (`cash_reason = 'other'`): pide nota, como el «Otro» fijo. */
  needsNote: boolean;
  /**
   * F10-CASHCAT-03 — «Afecta la utilidad» de la categoría AL REGISTRAR: el
   * movimiento guarda esta copia, así que desmarcarla después no reescribe la
   * utilidad de lo que ya se registró.
   */
  affectsProfit: boolean;
};

/**
 * F10-CASHCAT-01 — la nota de un traslado con categoría: recortada (una de
 * puros espacios no es nota) y obligatoria con el «Otro» sembrado, con el
 * MISMO error que el «Otro» de `POST /pos/session/movements` (el 400
 * `pos.cash_movement_note_required` de su DTO, con el campo marcado).
 */
function notaDelTraslado(categoria: CategoriaDeTraslado, note?: string | null): string | null {
  const nota = note?.trim() ?? "";
  if (nota === "" && categoria.needsNote) {
    throw new BadRequestException({
      message: "pos.cash_movement_note_required",
      errors: [{ key: "note", message: "pos.cash_movement_note_required" }],
    });
  }
  return nota !== "" ? nota : null;
}

/** La llave de Redis de un pago desde la caja: por negocio, persona y la llave del diálogo. */
export function cashboxPaymentIdempotencyKey(
  tenantId: string,
  userId: string,
  idempotencyKey: string,
): string {
  return `expenses:cashbox-payment:${tenantId}:${userId}:${idempotencyKey}`;
}

/** Los campos que MUEVEN dinero: en un gasto pagado no se tocan (corregir = anular y recargar). */
const CAMPOS_DE_DINERO = ["amount", "discount", "taxGroupId"] as const;

/**
 * F9-EXP-05/06 — el registro de gastos.
 *
 * Un gasto es UNA línea y sus totales salen de `armarTotales` con
 * `quantity: 1`: el mismo sumador que la venta y la cotización, con el modo
 * fiscal del negocio (`included`: el monto ya trae el impuesto; `excluded`:
 * se suma). El 422 del descuento mayor al monto se relanza con la clave de
 * este módulo. `tax_rates` guarda los componentes con la forma de
 * `sale_taxes`, para que el IVA acreditable de mañana no recalcule nada.
 *
 * El gasto en EFECTIVO puede salir del cajón de un turno abierto: se liga a
 * una sesión ELEGIBLE (abierta, del mismo almacén, en alcance) tomada con
 * `FOR UPDATE` para que un cierre simultáneo no la deje fuera del arqueo. La
 * caja lo resta del efectivo esperado (F9-EXP-09).
 *
 * Dos hechos ortogonales: `status` (existe o se anuló) y `payment_status`.
 * Pagado ⇒ los campos de dinero quedan inmutables; anular uno ligado a una
 * sesión CERRADA es 409 (libro cerrado: la corrección es un gasto de ajuste).
 *
 * F10-CASHREASON-04 — el cajero también registra gastos, solo de una forma:
 * PAGAR DESDE LA CAJA (`createFromCashbox`), con las protecciones del retiro
 * que presta el POS (`CashDrawerGuardService`). Gastos importa al POS, nunca
 * al revés (ley 16).
 *
 * F10-CASHREASON-05 — y la ENTRADA con motivo del catálogo
 * (`createEntryFromCashbox`): Gastos valida la categoría de entrada y el POS
 * registra el movimiento (`CashMovementsService.createCategorizedEntry`). Una
 * entrada nunca es un gasto.
 *
 * F10-CASHCAT-01 — y el RETIRO con motivo del catálogo
 * (`createWithdrawalFromCashbox`), igual: Gastos valida la categoría de retiro
 * y el POS lo registra (`createCategorizedWithdrawal`). Un traslado nunca es
 * un gasto.
 *
 * F10-CASHCAT-03 — los dos le pasan al POS la marca «Afecta la utilidad» de la
 * categoría, que el movimiento guarda como copia.
 *
 * F10-CASHREASON-06 — el cajero anula SU pago mientras su turno siga abierto
 * (`cancelFromCashbox`). El dueño lo sigue anulando desde Gastos (`cancel`).
 */
@Injectable()
export class ExpensesService {
  private readonly logger = new Logger(ExpensesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    private readonly cashbox: CashboxService,
    private readonly drawer: CashDrawerGuardService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    private readonly cashMovements: CashMovementsService,
  ) {}

  async create(
    user: AuthUser,
    scope: UserScope,
    input: CreateExpenseDto,
    meta: RequestMeta,
  ): Promise<ExpenseSummary> {
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      const warehouseId = input.warehouseId ?? (await this.almacenAsignado(tx, user));
      assertWarehouseInScope(scope, warehouseId);
      await assertActiveWarehouse(tx, user.tenantId, warehouseId);
      await this.assertCategoriaActiva(tx, user.tenantId, input.categoryId);
      await this.assertProveedor(tx, user.tenantId, input.supplierId);
      await this.assertFechasCoherentes(tx, user.tenantId, {
        expenseDate: input.expenseDate,
        dueDate: input.dueDate ?? null,
      });

      const { totales, fiscal, grupo } = await this.totalizar(
        tx,
        user.tenantId,
        input.amount,
        input.discount,
        input.taxGroupId,
      );
      const pagado = input.paymentMethod !== undefined;
      if (pagado && input.cashboxSessionId !== undefined) {
        await this.assertSesionElegible(tx, user, scope, input.cashboxSessionId, warehouseId);
      }

      const folio = await nextFolio(tx, user.tenantId, "expense");
      const creado = await tx.expense.create({
        data: {
          tenantId: user.tenantId,
          folio,
          warehouseId,
          expenseDate: new Date(input.expenseDate),
          categoryId: input.categoryId,
          supplierId: input.supplierId ?? null,
          beneficiary: input.beneficiary ?? null,
          description: input.description,
          reference: input.reference ?? null,
          amount: new Prisma.Decimal(input.amount),
          discount: new Prisma.Decimal(input.discount),
          taxGroupCode: grupo?.code ?? null,
          taxRates: snapshotDeTasas(totales.byComponent) as unknown as Prisma.InputJsonValue,
          taxAmount: totales.taxTotal,
          total: totales.total,
          taxMode: fiscal.mode,
          paymentStatus: pagado ? "paid" : "pending",
          paymentMethod: input.paymentMethod ?? null,
          paidAt: pagado ? (input.paidAt ? new Date(input.paidAt) : new Date()) : null,
          accountRef: input.accountRef ?? null,
          cashboxSessionId: pagado ? (input.cashboxSessionId ?? null) : null,
          dueDate: input.dueDate ? new Date(input.dueDate) : null,
          notes: input.notes ?? null,
          createdBy: user.userId,
        },
        include: INCLUDE,
      });
      await this.auditService.record(tx, {
        tenantId: user.tenantId,
        userId: user.userId,
        action: "expenses.create",
        resourceType: "expense",
        resourceId: creado.id,
        after: { folio, total: creado.total.toString(), paymentStatus: creado.paymentStatus },
        ip: meta.ip,
        userAgent: meta.userAgent,
      });
      return toSummary(
        creado,
        await this.nombresPorCodigo(tx, user.tenantId, [creado.taxGroupCode]),
      );
    });
  }

  /**
   * F10-CASHREASON-04 — PAGAR DESDE LA CAJA: el cajero saca efectivo de su
   * turno para pagar algo de una categoría de gasto que el dueño marcó
   * («Hielo»). Es un gasto de verdad, pagado, en efectivo y ligado al turno, así
   * que el esperado ya lo resta (`gastosEnEfectivoPorSesion`) y baja la
   * utilidad; nunca crea un movimiento de efectivo: no hay doble conteo.
   *
   * ── El orden, como el retiro ────────────────────────────────────────────
   *
   * El turno abierto propio (sin él, 409 `pos.no_session`); el código de
   * autorización ANTES de la transacción; y en UNA transacción: el turno con
   * `FOR UPDATE`, la categoría, «no deja el cajón debajo de cero», el folio y
   * el gasto. Con el turno tomado, dos pagos simultáneos se forman: el segundo
   * hace la cuenta con el primero ya restado.
   *
   * ── El doble clic ───────────────────────────────────────────────────────
   *
   * `idempotencyKey` es la cabecera `Idempotency-Key` que el diálogo genera al
   * abrirse. Se toma en Redis con `SET NX` por 60 s: la repetida devuelve el
   * MISMO gasto, sin gastar otro folio ni restar dos veces. Si la primera
   * rebota (no alcanza, falta el código), la llave se suelta: el diálogo sigue
   * abierto con ella y el reintento corregido tiene que poder pasar.
   */
  async createFromCashbox(
    user: AuthUser,
    input: CreateCashboxPaymentDto,
    idempotencyKey: string,
    meta: RequestMeta,
  ): Promise<CashboxPayment> {
    const llave = cashboxPaymentIdempotencyKey(user.tenantId, user.userId, idempotencyKey);
    const previo = await this.tomarLlave(llave);
    if (previo !== null) {
      return this.pagoDeCaja(user, previo);
    }
    let pago: CashboxPayment;
    try {
      pago = await this.registrarPagoDeCaja(user, input, meta);
    } catch (error) {
      await this.redis.del(llave).catch((fallo: unknown) => {
        this.logger.warn({ fallo, llave }, "expenses.cashbox_idempotency_release_failed");
      });
      throw error;
    }
    // El gasto ya existe: si Redis falla aquí, el cajero recibe su pago igual.
    await this.redis
      .set(llave, pago.id, "EX", CASHBOX_PAYMENT_IDEMPOTENCY_SECONDS)
      .catch((fallo: unknown) => {
        this.logger.warn({ fallo, llave }, "expenses.cashbox_idempotency_store_failed");
      });
    return pago;
  }

  /**
   * F10-CASHREASON-05 — una ENTRADA al cajón con motivo del catálogo: «Fondo
   * para cambio», «Abono de un cliente». La categoría tiene que ser del
   * negocio (si no, 404), de entrada de efectivo, activa, con «Desde la caja»
   * y para alguno de los roles de quien la registra (F10-CASHCAT-02) (si no,
   * 422 `expenses.category_not_for_cashbox`); el «Otro» sembrado pide
   * nota (F10-CASHCAT-01). Ya validada, el POS registra el movimiento en el
   * turno abierto del cajero (sin turno, 409 `pos.no_session`) con el motivo
   * fijo de la categoría. No crea un gasto y sube el esperado. No toca la
   * utilidad, salvo con «Afecta la utilidad» (F10-CASHCAT-03): entonces
   * suma como otro ingreso, con la marca copiada al movimiento.
   */
  async createEntryFromCashbox(
    user: AuthUser,
    input: CreateCashboxEntryDto,
    meta: RequestMeta,
  ): Promise<CashMovementRow> {
    const categoria = await this.prisma.withTenantContext(user.tenantId, (tx) =>
      this.categoriaDeTraslado(tx, user, input.categoryId, "cash_in"),
    );
    return this.cashMovements.createCategorizedEntry(
      user,
      {
        category: { id: categoria.id, name: categoria.name },
        reason: categoria.reason,
        amount: input.amount,
        note: notaDelTraslado(categoria, input.note),
        affectsProfit: categoria.affectsProfit,
      },
      meta,
    );
  }

  /**
   * F10-CASHCAT-01 — un RETIRO del cajón con motivo del catálogo: «A la caja
   * fuerte», «Depósito al banco». Un traslado: el efectivo sale del cajón y
   * sigue siendo del negocio, así que nunca es un gasto. No toca la utilidad,
   * salvo con «Afecta la utilidad» en una propia o el «Otro» (F10-CASHCAT-03):
   * entonces resta como otro egreso, con la marca copiada al movimiento.
   *
   * La categoría, como en la entrada: del negocio (si no, 404), de retiro de
   * efectivo, activa, con «Desde la caja» y para alguno de los roles de quien
   * retira (si no, 422), y el «Otro» sembrado pide nota. Lo demás lo protege el POS con el MISMO `registrar` del retiro
   * de `POST /pos/session/movements`, en su orden: el turno abierto (409
   * `pos.no_session`), el código del negocio (422
   * `pos.cash_movement_code_required` o el error del código) y «no debajo de
   * cero» (422 `pos.cash_out_exceeds_drawer`).
   */
  async createWithdrawalFromCashbox(
    user: AuthUser,
    input: CreateCashboxWithdrawalDto,
    meta: RequestMeta,
  ): Promise<CashMovementRow> {
    const categoria = await this.prisma.withTenantContext(user.tenantId, (tx) =>
      this.categoriaDeTraslado(tx, user, input.categoryId, "cash_out"),
    );
    return this.cashMovements.createCategorizedWithdrawal(
      user,
      {
        category: { id: categoria.id, name: categoria.name },
        reason: categoria.reason,
        amount: input.amount,
        note: notaDelTraslado(categoria, input.note),
        code: input.code,
        affectsProfit: categoria.affectsProfit,
      },
      meta,
    );
  }

  /**
   * F10-CASHREASON-06 — EL CAJERO ANULA SU PAGO desde la caja, mientras su
   * turno siga abierto. Solo un gasto que él registró y ligado a SU turno
   * abierto; si no, 404 (el de otro cajero no existe para él). Con el turno ya
   * cerrado, 409 `expenses.session_closed`: el arqueo es un libro cerrado.
   * Activo, o 409 `expenses.already_canceled`.
   *
   * No pide código: anular devuelve el dinero al esperado, como anular un
   * retiro. El turno se toma con `FOR UPDATE` antes de anular (el `cancel` de
   * Gastos lo lee sin candado): un cierre simultáneo espera y cuenta el pago
   * ya anulado, o gana y la anulación rebota con su 409. Dos anulaciones a la
   * vez se forman detrás del turno, y la segunda encuentra el pago anulado.
   */
  async cancelFromCashbox(
    user: AuthUser,
    id: string,
    input: CancelCashboxPaymentDto,
    meta: RequestMeta,
  ): Promise<CashboxPayment> {
    const sesion = await this.cashbox.current(user);
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      const previo = await tx.expense.findFirst({
        where: { id, tenantId: user.tenantId, createdBy: user.userId },
        select: {
          status: true,
          total: true,
          cashboxSessionId: true,
          cashboxSession: { select: { status: true } },
        },
      });
      if (previo === null || previo.cashboxSessionId === null) {
        throw new NotFoundException({ message: "expenses.not_found" });
      }
      if (previo.cashboxSession?.status !== "open") {
        throw new ConflictException({ message: "expenses.session_closed" });
      }
      if (previo.cashboxSessionId !== sesion?.id) {
        throw new NotFoundException({ message: "expenses.not_found" });
      }
      if (previo.status === "canceled") {
        throw new ConflictException({ message: "expenses.already_canceled" });
      }
      await this.drawer.lockOpenSession(
        tx,
        user,
        previo.cashboxSessionId,
        "expenses.session_closed",
      );
      const tomados = await tx.expense.updateMany({
        where: { id, tenantId: user.tenantId, status: "active" },
        data: {
          status: "canceled",
          canceledAt: new Date(),
          canceledBy: user.userId,
          cancelReason: input.reason,
        },
      });
      if (tomados.count !== 1) {
        throw new ConflictException({ message: "expenses.already_canceled" });
      }
      await this.auditService.record(tx, {
        tenantId: user.tenantId,
        userId: user.userId,
        action: "expenses.cancel",
        resourceType: "expense",
        resourceId: id,
        before: { status: "active", total: previo.total.toString() },
        after: { status: "canceled", reason: input.reason, source: "cashbox" },
        ip: meta.ip,
        userAgent: meta.userAgent,
      });
      const fila = await tx.expense.findUniqueOrThrow({
        where: { id },
        select: CASHBOX_PAYMENT_SELECT,
      });
      return toCashboxPayment(fila, { userId: user.userId, sessionOpen: true });
    });
  }

  async get(user: AuthUser, id: string, scope?: UserScope): Promise<ExpenseSummary> {
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      const fila = await this.buscar(tx, user, id, scope);
      return toSummary(fila, await this.nombresPorCodigo(tx, user.tenantId, [fila.taxGroupCode]));
    });
  }

  async list(
    user: AuthUser,
    scope: UserScope,
    query: ListExpensesQuery,
  ): Promise<{ rows: ExpenseSummary[]; total: number; page: number; pageSize: number }> {
    const where = this.where(user, scope, query);
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      const [total, rows] = await Promise.all([
        tx.expense.count({ where }),
        tx.expense.findMany({
          where,
          include: INCLUDE,
          // Del más reciente al más viejo; los del mismo día, del último
          // capturado al primero (el id es aleatorio: solo desempata un lote
          // capturado en la misma transacción).
          orderBy: [{ expenseDate: "desc" }, { createdAt: "desc" }, { id: "desc" }],
          skip: (query.page - 1) * query.pageSize,
          take: query.pageSize,
        }),
      ]);
      const nombres = await this.nombresPorCodigo(
        tx,
        user.tenantId,
        rows.map((r) => r.taxGroupCode),
      );
      return {
        rows: rows.map((row) => toSummary(row, nombres)),
        total,
        page: query.page,
        pageSize: query.pageSize,
      };
    });
  }

  /** Sin paginar, para el export (pasa antes por `count` y el tope de filas). */
  async all(user: AuthUser, scope: UserScope, query: ListExpensesQuery): Promise<ExpenseSummary[]> {
    const where = this.where(user, scope, query);
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      const filas = await tx.expense.findMany({
        where,
        include: INCLUDE,
        orderBy: [{ expenseDate: "desc" }, { createdAt: "desc" }, { id: "desc" }],
      });
      const nombres = await this.nombresPorCodigo(
        tx,
        user.tenantId,
        filas.map((f) => f.taxGroupCode),
      );
      return filas.map((row) => toSummary(row, nombres));
    });
  }

  /** La zona del negocio: el día de pago del Excel se escribe en su hora. */
  async timeZone(user: AuthUser): Promise<string> {
    const tenant = await this.prisma.tenant.findUnique({
      where: { id: user.tenantId },
      select: { timezone: true },
    });
    return tenant?.timezone ?? "UTC";
  }

  async count(user: AuthUser, scope: UserScope, query: ListExpensesQuery): Promise<number> {
    const where = this.where(user, scope, query);
    return this.prisma.withTenantContext(user.tenantId, (tx) => tx.expense.count({ where }));
  }

  /** El `where` compartido por listado, conteo, export y resumen. */
  where(user: AuthUser, scope: UserScope, query: ListExpensesQuery): Prisma.ExpenseWhereInput {
    const texto = query.query?.trim();
    return {
      tenantId: user.tenantId,
      ...(scope.warehouseIds !== "all" && { warehouseId: { in: [...scope.warehouseIds] } }),
      // F10-SEC2-09 — la sucursal pedida NO pisa el alcance: si queda fuera,
      // el listado sale vacío en vez de mostrar lo de otra sucursal.
      ...(query.warehouseId !== undefined && {
        warehouseId:
          scope.warehouseIds === "all" || scope.warehouseIds.includes(query.warehouseId)
            ? query.warehouseId
            : { in: [] },
      }),
      ...(query.status !== undefined && { status: query.status }),
      ...(query.paymentStatus !== undefined && { paymentStatus: query.paymentStatus }),
      ...(query.paymentMethod !== undefined && { paymentMethod: query.paymentMethod }),
      ...(query.categoryId !== undefined && { categoryId: query.categoryId }),
      ...(query.supplierId !== undefined && { supplierId: query.supplierId }),
      // DATE con DATE: `expense_date` es un día del calendario del negocio,
      // y un `YYYY-MM-DD` parseado en UTC es exactamente ese día.
      ...((query.from !== undefined || query.to !== undefined) && {
        expenseDate: {
          ...(query.from !== undefined && { gte: new Date(query.from) }),
          ...(query.to !== undefined && { lte: new Date(query.to) }),
        },
      }),
      ...(texto
        ? {
            OR: [
              { folio: { contains: texto, mode: "insensitive" as const } },
              { description: { contains: texto, mode: "insensitive" as const } },
              { reference: { contains: texto, mode: "insensitive" as const } },
              { beneficiary: { contains: texto, mode: "insensitive" as const } },
              { supplier: { name: { contains: texto, mode: "insensitive" as const } } },
            ],
          }
        : {}),
    };
  }

  /**
   * Marca un gasto pendiente como pagado, ENTERO (sin pagos parciales). El
   * lock es lógico: `updateMany … WHERE payment_status='pending' AND
   * status='active'` con `count = 1`; dos clics simultáneos no pagan dos veces.
   */
  async pay(
    user: AuthUser,
    scope: UserScope,
    id: string,
    input: PayExpenseDto,
    meta: RequestMeta,
  ): Promise<ExpenseSummary> {
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      const actual = await this.buscar(tx, user, id, scope);
      if (actual.status === "canceled") {
        throw new ConflictException({ message: "expenses.already_canceled" });
      }
      if (input.paymentMethod === "cash" && input.cashboxSessionId !== undefined) {
        await this.assertSesionElegible(
          tx,
          user,
          scope,
          input.cashboxSessionId,
          actual.warehouseId,
        );
      }
      const paidAt = input.paidAt ? new Date(input.paidAt) : new Date();
      const tomados = await tx.expense.updateMany({
        where: { id, tenantId: user.tenantId, paymentStatus: "pending", status: "active" },
        data: {
          paymentStatus: "paid",
          paymentMethod: input.paymentMethod,
          paidAt,
          accountRef: input.accountRef ?? actual.accountRef,
          cashboxSessionId:
            input.paymentMethod === "cash" ? (input.cashboxSessionId ?? null) : null,
        },
      });
      if (tomados.count !== 1) {
        throw new ConflictException({ message: "expenses.already_paid" });
      }
      await this.auditService.record(tx, {
        tenantId: user.tenantId,
        userId: user.userId,
        action: "expenses.pay",
        resourceType: "expense",
        resourceId: id,
        before: { paymentStatus: "pending" },
        after: {
          paymentStatus: "paid",
          paymentMethod: input.paymentMethod,
          paidAt: paidAt.toISOString(),
          cashboxSessionId: input.cashboxSessionId ?? null,
        },
        ip: meta.ip,
        userAgent: meta.userAgent,
      });
      const fila = await this.buscar(tx, user, id);
      return toSummary(fila, await this.nombresPorCodigo(tx, user.tenantId, [fila.taxGroupCode]));
    });
  }

  /**
   * Anula. Un gasto ligado a una sesión ya CERRADA no se anula: el arqueo de
   * ese turno es un libro cerrado, y la corrección es un gasto de ajuste.
   */
  async cancel(
    user: AuthUser,
    id: string,
    input: CancelExpenseDto,
    meta: RequestMeta,
    scope?: UserScope,
  ): Promise<ExpenseSummary> {
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      const actual = await this.buscar(tx, user, id, scope);
      if (actual.cashboxSessionId !== null) {
        const sesion = await tx.cashboxSession.findFirst({
          where: { id: actual.cashboxSessionId, tenantId: user.tenantId },
          select: { status: true },
        });
        if (sesion?.status === "closed") {
          throw new ConflictException({ message: "expenses.session_closed" });
        }
      }
      const ahora = new Date();
      const tomados = await tx.expense.updateMany({
        where: { id, tenantId: user.tenantId, status: "active" },
        data: {
          status: "canceled",
          canceledAt: ahora,
          canceledBy: user.userId,
          cancelReason: input.reason,
        },
      });
      if (tomados.count !== 1) {
        throw new ConflictException({ message: "expenses.already_canceled" });
      }
      await this.auditService.record(tx, {
        tenantId: user.tenantId,
        userId: user.userId,
        action: "expenses.cancel",
        resourceType: "expense",
        resourceId: id,
        before: { status: "active", total: actual.total.toString() },
        after: { status: "canceled", reason: input.reason },
        ip: meta.ip,
        userAgent: meta.userAgent,
      });
      const fila = await this.buscar(tx, user, id);
      return toSummary(fila, await this.nombresPorCodigo(tx, user.tenantId, [fila.taxGroupCode]));
    });
  }

  /**
   * Edita. Pendiente: todo. Pagado: solo lo que NO mueve dinero (fecha,
   * categoría, a quién, descripción, referencia, cuenta, vencimiento, notas).
   * Anulado: nada.
   */
  async update(
    user: AuthUser,
    id: string,
    input: UpdateExpenseDto,
    meta: RequestMeta,
    scope?: UserScope,
  ): Promise<ExpenseSummary> {
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      const actual = await this.buscar(tx, user, id, scope);
      if (actual.status === "canceled") {
        throw new ConflictException({ message: "expenses.already_canceled" });
      }
      const mueveDinero = CAMPOS_DE_DINERO.some((campo) => input[campo] !== undefined);
      if (actual.paymentStatus === "paid" && mueveDinero) {
        throw new ConflictException({ message: "expenses.paid_immutable" });
      }
      if (input.categoryId !== undefined) {
        await this.assertCategoriaActiva(tx, user.tenantId, input.categoryId);
      }
      if (input.supplierId != null) {
        await this.assertProveedor(tx, user.tenantId, input.supplierId);
      }
      // La pareja EFECTIVA, no solo lo que viene: editar UNA de las dos fechas
      // tiene que medirse contra la que ya está guardada, o mover el gasto al
      // futuro «por partes» pasaría sin que nadie lo note.
      await this.assertFechasCoherentes(tx, user.tenantId, {
        expenseDate: input.expenseDate ?? (fechaIso(actual.expenseDate) as string),
        dueDate: input.dueDate === undefined ? fechaIso(actual.dueDate) : input.dueDate,
      });
      // A quién se le pagó es UNA respuesta: poner uno limpia al otro.
      const data: Prisma.ExpenseUncheckedUpdateInput = {
        ...(input.expenseDate !== undefined && { expenseDate: new Date(input.expenseDate) }),
        ...(input.categoryId !== undefined && { categoryId: input.categoryId }),
        ...(input.supplierId !== undefined && {
          supplierId: input.supplierId,
          ...(input.supplierId !== null && { beneficiary: null }),
        }),
        ...(input.beneficiary !== undefined && {
          beneficiary: input.beneficiary,
          ...(input.beneficiary !== null && { supplierId: null }),
        }),
        ...(input.description !== undefined && { description: input.description }),
        ...(input.reference !== undefined && { reference: input.reference }),
        ...(input.accountRef !== undefined && { accountRef: input.accountRef }),
        ...(input.dueDate !== undefined && {
          dueDate: input.dueDate === null ? null : new Date(input.dueDate),
        }),
        ...(input.notes !== undefined && { notes: input.notes }),
      };
      if (mueveDinero) {
        const amount = input.amount ?? actual.amount.toNumber();
        const discount = input.discount ?? actual.discount.toNumber();
        // El grupo: el que viene, o el congelado (por código) si no se toca.
        const grupoIdActual = await this.grupoIdPorCodigo(tx, user.tenantId, actual.taxGroupCode);
        const taxGroupId =
          input.taxGroupId !== undefined ? input.taxGroupId : (grupoIdActual ?? null);
        const { totales, fiscal, grupo } = await this.totalizar(
          tx,
          user.tenantId,
          amount,
          discount,
          taxGroupId,
        );
        Object.assign(data, {
          amount: new Prisma.Decimal(amount),
          discount: new Prisma.Decimal(discount),
          taxGroupCode: grupo?.code ?? null,
          taxRates: snapshotDeTasas(totales.byComponent) as unknown as Prisma.InputJsonValue,
          taxAmount: totales.taxTotal,
          total: totales.total,
          taxMode: fiscal.mode,
        });
      }
      const despues = await tx.expense.update({ where: { id }, data, include: INCLUDE });
      await this.auditService.record(tx, {
        tenantId: user.tenantId,
        userId: user.userId,
        action: "expenses.update",
        resourceType: "expense",
        resourceId: id,
        before: { total: actual.total.toString(), description: actual.description },
        after: JSON.parse(JSON.stringify(data)) as Prisma.InputJsonValue,
        ip: meta.ip,
        userAgent: meta.userAgent,
      });
      return toSummary(
        despues,
        await this.nombresPorCodigo(tx, user.tenantId, [despues.taxGroupCode]),
      );
    });
  }

  /** El pago desde la caja, ya validado lo que no necesita la transacción. */
  private async registrarPagoDeCaja(
    user: AuthUser,
    input: CreateCashboxPaymentDto,
    meta: RequestMeta,
  ): Promise<CashboxPayment> {
    const sesion = await this.cashbox.current(user);
    if (sesion === null) {
      throw new ConflictException({ message: "pos.no_session" });
    }
    // Antes de la transacción, como el retiro: argon2 no alarga el candado.
    const authorized = await this.drawer.authorize(user, input.code, this.logger);

    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      await this.drawer.lockOpenSession(tx, user, sesion.id, "pos.no_session");
      const categoria = await this.categoriaDeCaja(tx, user, input.categoryId);
      // `null` = sin impuesto: el total es el efectivo que salió del cajón. Con
      // el impuesto por omisión, un negocio que lo cobra aparte guardaría
      // $92.80 por un pago de $80 (decisión 6).
      const { totales, fiscal } = await this.totalizar(tx, user.tenantId, input.amount, 0, null);
      await this.drawer.assertDrawerCovers(tx, user, sesion, totales.total);
      const folio = await nextFolio(tx, user.tenantId, "expense");
      // El DTO ya la recorta; aquí otra vez, porque una nota de puros espacios
      // dejaría el gasto sin descripción legible.
      const nota = input.note?.trim() ?? "";
      const creado = await tx.expense.create({
        data: {
          tenantId: user.tenantId,
          folio,
          warehouseId: sesion.warehouseId,
          expenseDate: new Date(await hoyDelNegocio(tx, user.tenantId)),
          categoryId: categoria.id,
          description: nota !== "" ? nota : categoria.name,
          amount: new Prisma.Decimal(input.amount),
          discount: new Prisma.Decimal(0),
          taxGroupCode: null,
          taxRates: [],
          taxAmount: totales.taxTotal,
          total: totales.total,
          taxMode: fiscal.mode,
          paymentStatus: "paid",
          paymentMethod: "cash",
          paidAt: new Date(),
          cashboxSessionId: sesion.id,
          createdBy: user.userId,
        },
        select: CASHBOX_PAYMENT_SELECT,
      });
      await this.auditService.record(tx, {
        tenantId: user.tenantId,
        userId: user.userId,
        action: "expenses.create",
        resourceType: "expense",
        resourceId: creado.id,
        after: {
          folio,
          total: creado.total.toString(),
          paymentStatus: "paid",
          paymentMethod: "cash",
          cashboxSessionId: sesion.id,
          source: "cashbox",
          authorized,
        },
        ip: meta.ip,
        userAgent: meta.userAgent,
      });
      return toCashboxPayment(creado, { userId: user.userId, sessionOpen: true });
    });
  }

  /**
   * La llave contra el doble clic. La primera petición la toma con `SET NX` y
   * sigue (`null`). Una repetida encuentra el id del gasto, y lo devuelve, o la
   * marca de la primera, que todavía no termina: espera a que termine o a que
   * suelte la llave (rebotó, y entonces esta lo intenta de nuevo). Si la
   * primera tarda más de lo razonable, 409.
   */
  private async tomarLlave(llave: string): Promise<string | null> {
    const limite = Date.now() + ESPERA_DE_LA_PRIMERA_MS;
    for (;;) {
      // F10-SEC2-05: sin Redis no hay llave que tomar, y el pago sigue sin la
      // protección contra el doble clic. Detener el pago sería dejar a la caja
      // sin registrar un gasto que ya salió del cajón. Si el negocio pide el
      // código de autorización para pagar desde la caja, ese paso sí espera a
      // que Redis vuelva (503): aquí solo sigue el pago que no lo pide.
      let tomada: string | null;
      let valor: string | null;
      try {
        tomada = await this.redis.set(
          llave,
          EN_CURSO,
          "EX",
          CASHBOX_PAYMENT_IDEMPOTENCY_SECONDS,
          "NX",
        );
        valor = tomada === "OK" ? null : await this.redis.get(llave);
      } catch (fallo) {
        this.logger.warn({ fallo, llave }, "expenses.cashbox_idempotency_unavailable");
        return null;
      }
      if (tomada === "OK") {
        return null;
      }
      if (valor !== null && valor !== EN_CURSO) {
        return valor;
      }
      if (Date.now() >= limite) {
        throw new ConflictException({ message: "expenses.cashbox_payment_in_progress" });
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  /** El pago que ya registró esta llave, como lo devolvió la primera vez. */
  private async pagoDeCaja(user: AuthUser, id: string): Promise<CashboxPayment> {
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      const fila = await tx.expense.findFirst({
        where: { id, tenantId: user.tenantId, createdBy: user.userId },
        select: { ...CASHBOX_PAYMENT_SELECT, cashboxSession: { select: { status: true } } },
      });
      if (fila === null) {
        throw new NotFoundException({ message: "expenses.not_found" });
      }
      return toCashboxPayment(fila, {
        userId: user.userId,
        sessionOpen: fila.cashboxSession?.status === "open",
      });
    });
  }

  /**
   * La categoría de un pago desde la caja: del negocio (si no, 404), de GASTO
   * y que QUIEN PAGA vería en su lista: activa, con «Desde la caja» y para
   * alguno de sus roles (F10-CASHCAT-02, `isVisibleAtCashbox`); si no, 422.
   * Es lo que el dueño decidió que ese cajero puede pagar.
   */
  private async categoriaDeCaja(
    tx: Prisma.TransactionClient,
    user: AuthUser,
    categoryId: string,
  ): Promise<{ id: string; name: string }> {
    const categoria = await tx.expenseCategory.findFirst({
      where: { id: categoryId, tenantId: user.tenantId },
      select: { id: true, name: true, kind: true },
    });
    if (categoria === null) {
      throw new NotFoundException({ message: "expenses.category_not_found" });
    }
    if (categoria.kind !== "expense" || !(await isVisibleAtCashbox(tx, user, categoria.id))) {
      throw new UnprocessableEntityException({ message: "expenses.category_not_for_cashbox" });
    }
    return { id: categoria.id, name: categoria.name };
  }

  /**
   * La categoría de un traslado desde la caja (una entrada o un retiro): del
   * negocio (si no, 404), de la CLASE del movimiento y que QUIEN REGISTRA
   * vería en su lista: activa, con «Desde la caja» y para alguno de sus roles
   * (F10-CASHCAT-02); si no, 422. Es la MISMA regla que ofrece `GET
   * /expenses/cashbox/categories` (`isVisibleAtCashbox`): lo que el cajero no
   * ve, tampoco lo manda.
   *
   * Devuelve el motivo fijo que guarda el movimiento: el de la categoría
   * sembrada, u `other` en una propia (F10-CASHCAT-01). Y «Afecta la
   * utilidad» tal como está AHORA (F10-CASHCAT-03): el movimiento la copia.
   */
  private async categoriaDeTraslado(
    tx: Prisma.TransactionClient,
    user: AuthUser,
    categoryId: string,
    kind: "cash_in" | "cash_out",
  ): Promise<CategoriaDeTraslado> {
    const categoria = await tx.expenseCategory.findFirst({
      where: { id: categoryId, tenantId: user.tenantId },
      select: { id: true, name: true, kind: true, cashReason: true, affectsProfit: true },
    });
    if (categoria === null) {
      throw new NotFoundException({ message: "expenses.category_not_found" });
    }
    if (categoria.kind !== kind || !(await isVisibleAtCashbox(tx, user, categoria.id))) {
      throw new UnprocessableEntityException({ message: "expenses.category_not_for_cashbox" });
    }
    return {
      id: categoria.id,
      name: categoria.name,
      // Una categoría nunca guarda `sale_refund`: su CHECK
      // `expense_categories_cash_reason_check` no lo admite. Ese motivo solo lo
      // escribe la cancelación de una venta, nunca una categoría de la caja.
      reason:
        categoria.cashReason === null || categoria.cashReason === "sale_refund"
          ? "other"
          : categoria.cashReason,
      needsNote: categoria.cashReason === "other",
      affectsProfit: categoria.affectsProfit,
    };
  }

  private async buscar(
    tx: Prisma.TransactionClient,
    user: AuthUser,
    id: string,
    scope?: UserScope,
  ) {
    const fila = await tx.expense.findFirst({
      where: { id, tenantId: user.tenantId },
      include: INCLUDE,
    });
    if (fila === null) {
      throw new NotFoundException({ message: "expenses.not_found" });
    }
    // F10-SEC2-09 — el gasto de una sucursal fuera del alcance responde igual
    // que uno que no existe: al verlo, editarlo, pagarlo o anularlo.
    assertRecordInScope(scope, fila.warehouseId, "expenses.not_found");
    return fila;
  }

  /** UNA línea por `armarTotales`; el 422 del descuento se relanza con la clave del módulo. */
  private async totalizar(
    tx: Prisma.TransactionClient,
    tenantId: string,
    amount: number,
    discount: number,
    taxGroupId: string | null | undefined,
  ) {
    const fiscal = await contextoFiscal(tx, tenantId, [taxGroupId]);
    // `null` explícito = sin impuesto; ausente = el default del negocio.
    const grupo: GrupoResuelto | null = taxGroupId === null ? null : grupoDe(fiscal, taxGroupId);
    if (taxGroupId != null && grupo?.id !== taxGroupId) {
      throw new UnprocessableEntityException({ message: "catalogs.tax_group_unknown" });
    }
    try {
      const totales = armarTotales(
        [
          {
            unitPrice: new Prisma.Decimal(amount),
            quantity: new Prisma.Decimal(1),
            discount: new Prisma.Decimal(discount),
            grupo,
          },
        ],
        fiscal.mode,
      );
      return { totales, fiscal, grupo };
    } catch (error) {
      if (
        error instanceof UnprocessableEntityException &&
        (error.getResponse() as { message?: string }).message === "pos.line_discount_exceeds_line"
      ) {
        throw new UnprocessableEntityException({ message: "expenses.discount_exceeds_amount" });
      }
      throw error;
    }
  }

  private async grupoIdPorCodigo(
    tx: Prisma.TransactionClient,
    tenantId: string,
    code: string | null,
  ): Promise<string | null> {
    if (code === null) return null;
    const grupo = await tx.taxGroup.findFirst({ where: { tenantId, code }, select: { id: true } });
    return grupo?.id ?? null;
  }

  /**
   * F10-MANFIX-05b — el NOMBRE de cada grupo, por su CÓDIGO, en UNA sola
   * query (nunca una por fila: `list`/`all` pueden traer decenas de gastos).
   * Un código sin grupo vigente (borrado) simplemente no entra al mapa;
   * `toSummary` cae al código en ese caso.
   */
  private async nombresPorCodigo(
    tx: Prisma.TransactionClient,
    tenantId: string,
    codes: (string | null)[],
  ): Promise<Map<string, string>> {
    const unicos = [...new Set(codes.filter((c): c is string => c !== null))];
    if (unicos.length === 0) return new Map();
    const grupos = await tx.taxGroup.findMany({
      where: { tenantId, code: { in: unicos } },
      select: { code: true, name: true },
    });
    return new Map(grupos.map((g) => [g.code, g.name]));
  }

  /**
   * La sesión ELEGIBLE para un gasto en efectivo: abierta, del mismo almacén
   * y en alcance. Tomada con `FOR UPDATE` para que un cierre que corra al
   * mismo tiempo la vea después de este gasto, no antes.
   */
  private async assertSesionElegible(
    tx: Prisma.TransactionClient,
    user: AuthUser,
    scope: UserScope,
    sessionId: string,
    warehouseId: string,
  ): Promise<void> {
    const filas = await tx.$queryRaw<{ status: string; warehouse_id: string; opened_by: string }[]>`
      SELECT status, warehouse_id, opened_by FROM cashbox_sessions
       WHERE id = ${sessionId}::uuid AND tenant_id = ${user.tenantId}::uuid
       FOR UPDATE`;
    const sesion = filas[0];
    if (sesion === undefined || sesion.status !== "open" || sesion.warehouse_id !== warehouseId) {
      throw new ConflictException({ message: "expenses.session_not_open" });
    }
    assertWarehouseInScope(scope, sesion.warehouse_id);
    // El turno de OTRO cajero solo lo toca quien supervisa la caja (Carlos,
    // 2026-11-01): «Ver reportes», como el Encargado y el Administrador. La
    // pantalla ya escondía los turnos ajenos; sin esta guarda, una petición
    // directa le cargaba un gasto al cajón de cualquiera.
    if (sesion.opened_by !== user.userId && !user.permissions.includes("reports:read")) {
      throw new ForbiddenException({ message: "expenses.session_not_own" });
    }
  }

  /**
   * La categoría de un gasto: del negocio, de GASTO y activa. F10-CASHREASON-01:
   * una de entrada de efectivo (`cash_in`) es el motivo de una entrada al
   * cajón, no un egreso; si se colara aquí, bajaría la utilidad.
   */
  private async assertCategoriaActiva(
    tx: Prisma.TransactionClient,
    tenantId: string,
    categoryId: string,
  ): Promise<void> {
    const categoria = await tx.expenseCategory.findFirst({
      where: { id: categoryId, tenantId },
      select: { isActive: true, kind: true },
    });
    if (categoria === null) {
      throw new NotFoundException({ message: "expenses.category_not_found" });
    }
    if (categoria.kind !== "expense") {
      throw new UnprocessableEntityException({ message: "expenses.category_wrong_kind" });
    }
    if (!categoria.isActive) {
      throw new UnprocessableEntityException({ message: "expenses.category_inactive" });
    }
  }

  /**
   * Las dos fechas de un gasto, en orden (Carlos, 2026-09-13).
   *
   * «Fecha del gasto» es CUÁNDO ocurrió: un gasto es un papel que ya existe,
   * así que no puede ser de mañana — una fecha futura corre el resumen del
   * rango y el total del mes a un período que todavía no pasó. Es la misma
   * regla que Compras y Órdenes de compra (2026-09-11) y usa el MISMO «hoy»:
   * el del calendario del negocio, no el UTC del servidor, porque a las 11 de
   * la noche en Ciudad de México «hoy» en UTC ya es mañana.
   *
   * «Vence» es CUÁNDO hay que pagarlo, así que no puede ser ANTERIOR al
   * gasto: se debe después de gastar, nunca antes. El MISMO día sí vale
   * (Carlos, 2026-09-13): una factura que se recibe y vence el mismo día es
   * un caso real, y rebotarla sería un rechazo falso.
   */
  private async assertFechasCoherentes(
    tx: Prisma.TransactionClient,
    tenantId: string,
    fechas: { expenseDate: string; dueDate: string | null },
  ): Promise<void> {
    // ISO `YYYY-MM-DD`: el orden lexicográfico ES el cronológico.
    if (fechas.expenseDate > (await hoyDelNegocio(tx, tenantId))) {
      throw new UnprocessableEntityException({ message: "expenses.date_in_future" });
    }
    if (fechas.dueDate !== null && fechas.dueDate < fechas.expenseDate) {
      throw new UnprocessableEntityException({ message: "expenses.due_before_expense" });
    }
  }

  private async assertProveedor(
    tx: Prisma.TransactionClient,
    tenantId: string,
    supplierId: string | undefined,
  ): Promise<void> {
    if (supplierId === undefined) return;
    const existe = await tx.supplier.count({ where: { id: supplierId, tenantId } });
    if (existe === 0) {
      throw new NotFoundException({ message: "expenses.supplier_not_found" });
    }
  }

  /** El almacén asignado del usuario (F3-HOME); sin él, el cliente manda `warehouseId`. */
  private async almacenAsignado(tx: Prisma.TransactionClient, user: AuthUser): Promise<string> {
    const fila = await tx.user.findFirst({
      where: { id: user.userId, tenantId: user.tenantId },
      select: { defaultWarehouseId: true },
    });
    if (fila?.defaultWarehouseId == null) {
      throw new UnprocessableEntityException({ message: "expenses.warehouse_required" });
    }
    return fila.defaultWarehouseId;
  }
}

function snapshotDeTasas(
  componentes: {
    code: string;
    name: string;
    rate: string;
    base: Prisma.Decimal;
    amount: Prisma.Decimal;
    sortOrder: number;
  }[],
): ExpenseTaxRate[] {
  return componentes.map((c) => ({
    code: c.code,
    name: c.name,
    rate: c.rate,
    base: c.base.toString(),
    amount: c.amount.toString(),
    sortOrder: c.sortOrder,
  }));
}

const fechaIso = (d: Date | null): string | null =>
  d === null ? null : d.toISOString().slice(0, 10);

export function toSummary(row: ExpenseRow, taxGroupNames: Map<string, string>): ExpenseSummary {
  return {
    id: row.id,
    folio: row.folio,
    warehouseId: row.warehouseId,
    warehouseName: row.warehouse.name,
    expenseDate: fechaIso(row.expenseDate) as string,
    categoryId: row.categoryId,
    categoryName: row.category.name,
    supplierId: row.supplierId,
    supplierName: row.supplier?.name ?? null,
    beneficiary: row.beneficiary,
    description: row.description,
    reference: row.reference,
    amount: row.amount.toString(),
    discount: row.discount.toString(),
    taxGroupCode: row.taxGroupCode,
    taxGroupName:
      row.taxGroupCode === null ? null : (taxGroupNames.get(row.taxGroupCode) ?? row.taxGroupCode),
    taxRates: row.taxRates as unknown as ExpenseTaxRate[],
    taxAmount: row.taxAmount.toString(),
    total: row.total.toString(),
    taxMode: row.taxMode as TaxMode,
    status: row.status,
    paymentStatus: row.paymentStatus,
    paymentMethod: row.paymentMethod,
    paidAt: row.paidAt?.toISOString() ?? null,
    dueDate: fechaIso(row.dueDate),
    cashboxSessionId: row.cashboxSessionId,
    accountRef: row.accountRef,
    notes: row.notes,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    canceledAt: row.canceledAt?.toISOString() ?? null,
    cancelReason: row.cancelReason,
  };
}
