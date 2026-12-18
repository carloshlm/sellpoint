import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from "@nestjs/common";
import { Prisma } from "../../generated/prisma/client";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";
import { AuditService } from "../audit/audit.service";
import type { RequestMeta } from "../auth/auth.service";
import type { AuthUser } from "../auth/types/auth-user";
import { AuthorizationCodeService } from "./authorization-code.service";
import { CashDrawerGuardService } from "./cash-drawer-guard.service";
import {
  CASH_MOVEMENT_ROW_INCLUDE,
  type CashMovementCategory,
  type CashMovementRow,
  movimientosDeSesion,
  toCashMovementRow,
} from "./cash-movements";
import { CashboxService } from "./cashbox.service";
import { type CashboxPayment, pagosDelCajon } from "./cashbox-expenses";
import type {
  CancelCashMovementDto,
  CashMovementReasonCode,
  CashMovementTypeCode,
  CreateCashMovementDto,
  StoredCashMovementReasonCode,
} from "./dto/cash-movement.dto";

// La fila vive en `cash-movements.ts` (F10-CASHMOV-06): la comparte el detalle
// de «Cierres de turno». Se reexporta para quien ya la importaba de aquí.
export type { CashMovementCategory, CashMovementPerson, CashMovementRow } from "./cash-movements";

/**
 * `GET /pos/session/movements`: los del turno abierto propio, del más nuevo al
 * más viejo. F10-CASHREASON-07: con los PAGOS desde la caja del mismo turno
 * (gastos en efectivo, activos y anulados), también del más nuevo al más viejo.
 */
export interface CashMovementList {
  movements: CashMovementRow[];
  payments: CashboxPayment[];
}

/**
 * F10-CASHREASON-05 — un movimiento con motivo del catálogo, como lo manda
 * Gastos: la categoría YA validada (del negocio, activa, con «Desde la caja»
 * y de la clase del movimiento), el importe y la nota (Gastos ya exigió la del
 * «Otro» sembrado).
 *
 * F10-CASHCAT-01 — y el motivo fijo que guarda: el de la categoría sembrada
 * (`expense_categories.cash_reason`, «A la caja fuerte» → `safe`) u `other`
 * en una propia. Así el motivo sigue diciendo qué fue aunque el negocio
 * renombre la categoría.
 *
 * F10-CASHCAT-03 — y «Afecta la utilidad» de la categoría al registrar: el
 * movimiento guarda esta COPIA (cuenta desde que se marca; desmarcar después
 * no reescribe meses pasados).
 */
export interface CategorizedCashMovement {
  category: CashMovementCategory;
  reason: CashMovementReasonCode;
  amount: number;
  note?: string | null;
  affectsProfit: boolean;
}

/** F10-CASHCAT-01 — un retiro con motivo del catálogo: además, el código del negocio. */
export interface CategorizedCashWithdrawal extends CategorizedCashMovement {
  code?: string | null;
}

/** Lo que se registra: un movimiento del DTO del POS o una entrada del catálogo. */
type MovimientoNuevo = {
  type: CashMovementTypeCode;
  reason: CreateCashMovementDto["reason"];
  amount: number;
  note?: string | null;
  code?: string | null;
  categoryId: string | null;
  /** F10-CASHCAT-03 — la copia de «Afecta la utilidad»; la lista fija, siempre false. */
  affectsProfit: boolean;
};

/** Lo que hace falta saber de un movimiento para decidir si se puede anular. */
type MovimientoAAnular = {
  type: CashMovementTypeCode;
  reason: StoredCashMovementReasonCode;
  status: "active" | "canceled";
  amount: Prisma.Decimal;
  cashboxSessionId: string;
  cashboxSession: { status: "open" | "closed" };
};

/**
 * F10-CASHMOV-02 — las ENTRADAS y los RETIROS de efectivo del turno: el fondo
 * que se trae para dar cambio, el efectivo que se lleva a la caja fuerte o al
 * banco, lo que se lleva el dueño. No es un gasto: toca el efectivo esperado
 * del turno (lo cuenta `efectivoEsperado`, F10-CASHMOV-03) y no toca la
 * utilidad, salvo con «Afecta la utilidad» (F10-CASHCAT-03): un movimiento con
 * una categoría marcada guarda la copia y el Panel lo suma (entrada) o lo
 * resta (retiro) de la utilidad neta. La lista fija nunca cuenta.
 *
 * ── Las reglas ──────────────────────────────────────────────────────────
 *
 * · Lo registra quien tiene el turno abierto, en SU turno, con `pos:sell`: el
 *   Cajero también. No hay forma de mandar el turno: es el abierto de quien
 *   llama.
 * · Un retiro pide el código de autorización del negocio, si el negocio lo
 *   tiene; sin código configurado, pasa y queda quién lo hizo. Anular una
 *   ENTRADA también lo pide, porque también baja el esperado. Anular un retiro,
 *   nunca: sube el esperado.
 * · Un retiro, o la anulación de una entrada, no puede dejar el esperado
 *   debajo de cero: así un dedazo (10,000 por 1,000) no pasa sin que se vea.
 * · Se anula mientras el turno está abierto, con motivo, y nunca se borra.
 *
 * ── El cierre al mismo tiempo ───────────────────────────────────────────
 *
 * Registrar y anular toman la fila del turno con `FOR UPDATE`, como el gasto
 * en efectivo (`ExpensesService.assertSesionElegible`). El cierre aparta el
 * turno con un `UPDATE` sobre esa misma fila, así que los dos se forman: si el
 * movimiento llega primero, el cierre lo espera y lo cuenta; si llega el
 * cierre, el movimiento encuentra el turno cerrado y rebota.
 *
 * ── Las protecciones, en otro lado ──────────────────────────────────────
 *
 * F10-CASHREASON-03: el código, el turno con `FOR UPDATE` y «no debajo de
 * cero» viven en `CashDrawerGuardService`, que también usa el pago desde la
 * caja de Gastos: una sola fórmula para los dos. Se arma aquí con las mismas
 * dependencias que ya recibía este servicio (no guarda estado), así que su
 * constructor no cambió.
 */
@Injectable()
export class CashMovementsService {
  private readonly logger = new Logger(CashMovementsService.name);
  private readonly drawer: CashDrawerGuardService;

  constructor(
    private readonly prisma: PrismaService,
    private readonly cashbox: CashboxService,
    authorizationCode: AuthorizationCodeService,
    private readonly audit: AuditService,
  ) {
    this.drawer = new CashDrawerGuardService(prisma, cashbox, authorizationCode);
  }

  /**
   * Los movimientos y los pagos del turno abierto propio. Sin turno, las
   * listas vacías: no es un error. Los pagos se leen de la tabla de gastos sin
   * importar Gastos (`pagosDelCajon`); con el turno abierto, los propios se
   * pueden anular.
   */
  async list(user: AuthUser): Promise<CashMovementList> {
    const sesion = await this.cashbox.current(user);
    if (sesion === null) {
      return { movements: [], payments: [] };
    }
    return this.prisma.withTenantContext(user.tenantId, async (tx) => ({
      movements: await movimientosDeSesion(tx, user.tenantId, sesion.id, "desc"),
      payments: await pagosDelCajon(tx, user.tenantId, sesion.id, {
        userId: user.userId,
        sessionOpen: true,
      }),
    }));
  }

  async create(
    user: AuthUser,
    dto: CreateCashMovementDto,
    meta: RequestMeta,
  ): Promise<CashMovementRow> {
    // F10-CASHCAT-03: la lista fija no tiene categoría, así que nunca cuenta
    // en la utilidad.
    return this.registrar(user, { ...dto, categoryId: null, affectsProfit: false }, meta);
  }

  /**
   * F10-CASHREASON-05 — una ENTRADA cuyo motivo es una categoría del catálogo
   * de Gastos (clase «entrada de efectivo»). La pide `POST
   * /expenses/cashbox/entries`: Gastos valida la categoría y la manda aquí,
   * porque el POS no importa Gastos (ley 16) y el movimiento es del POS.
   *
   * Sigue siendo un movimiento y nunca un gasto: sube el esperado y no toca
   * la utilidad (invariante 3), salvo con «Afecta la utilidad» de la categoría
   * (F10-CASHCAT-03), que llega copiada. El nombre lo da la categoría y el motivo, la
   * que manda Gastos (F10-CASHCAT-01). Como toda entrada, no pide el código
   * del negocio. `POST /pos/session/movements` no acepta categoría.
   */
  async createCategorizedEntry(
    user: AuthUser,
    entry: CategorizedCashMovement,
    meta: RequestMeta,
  ): Promise<CashMovementRow> {
    return this.registrar(
      user,
      {
        type: "in",
        reason: entry.reason,
        amount: entry.amount,
        note: entry.note,
        categoryId: entry.category.id,
        affectsProfit: entry.affectsProfit,
      },
      meta,
    );
  }

  /**
   * F10-CASHCAT-01 — un RETIRO cuyo motivo es una categoría del catálogo de
   * Gastos (clase «retiro de efectivo»): un traslado, como «A la caja fuerte».
   * Lo pide `POST /expenses/cashbox/withdrawals`, hermano de
   * `createCategorizedEntry`: el mismo `registrar` que el retiro de `POST
   * /pos/session/movements`, así que las protecciones son las mismas y en el
   * mismo orden (turno abierto, código del negocio, «no debajo de cero»).
   * Nunca es un gasto: baja el esperado y no toca la utilidad, salvo con
   * «Afecta la utilidad» de la categoría (F10-CASHCAT-03), que llega copiada.
   */
  async createCategorizedWithdrawal(
    user: AuthUser,
    withdrawal: CategorizedCashWithdrawal,
    meta: RequestMeta,
  ): Promise<CashMovementRow> {
    return this.registrar(
      user,
      {
        type: "out",
        reason: withdrawal.reason,
        amount: withdrawal.amount,
        note: withdrawal.note,
        code: withdrawal.code,
        categoryId: withdrawal.category.id,
        affectsProfit: withdrawal.affectsProfit,
      },
      meta,
    );
  }

  private async registrar(
    user: AuthUser,
    dto: MovimientoNuevo,
    meta: RequestMeta,
  ): Promise<CashMovementRow> {
    const sesion = await this.cashbox.current(user);
    if (sesion === null) {
      throw new ConflictException({ message: "pos.no_session" });
    }
    // El código se verifica ANTES de la transacción, como el del descuento:
    // argon2 (~50 ms) no tiene por qué alargar el lock del turno.
    const authorized =
      dto.type === "out" ? await this.drawer.authorize(user, dto.code, this.logger) : false;
    const importe = new Prisma.Decimal(dto.amount);

    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      await this.drawer.lockOpenSession(tx, user, sesion.id, "pos.no_session");
      if (dto.type === "out") {
        await this.drawer.assertDrawerCovers(tx, user, sesion, importe);
      }
      const creado = await tx.cashMovement.create({
        data: {
          tenantId: user.tenantId,
          cashboxSessionId: sesion.id,
          type: dto.type,
          reason: dto.reason,
          amount: importe,
          note: dto.note ? dto.note : null,
          authorized,
          ...(dto.categoryId !== null && { categoryId: dto.categoryId }),
          affectsProfit: dto.affectsProfit,
          createdBy: user.userId,
        },
        include: CASH_MOVEMENT_ROW_INCLUDE,
      });
      await this.audit.record(tx, {
        tenantId: user.tenantId,
        userId: user.userId,
        action: "pos.cash_movement.create",
        resourceType: "cash_movement",
        resourceId: creado.id,
        after: {
          cashboxSessionId: sesion.id,
          type: creado.type,
          reason: creado.reason,
          amount: creado.amount.toString(),
          note: creado.note,
          authorized,
          ...(dto.categoryId !== null && { categoryId: dto.categoryId }),
          affectsProfit: dto.affectsProfit,
        },
        ip: meta.ip,
        userAgent: meta.userAgent,
      });
      return toCashMovementRow(creado);
    });
  }

  async cancel(
    user: AuthUser,
    id: string,
    dto: CancelCashMovementDto,
    meta: RequestMeta,
  ): Promise<CashMovementRow> {
    const sesion = await this.cashbox.current(user);
    if (sesion === null) {
      throw new ConflictException({ message: "pos.no_session" });
    }
    // Primero lo barato: si no se puede anular, ni se pide el código ni se
    // gasta un intento.
    const previo = await this.prisma.withTenantContext(user.tenantId, (tx) =>
      this.buscarParaAnular(tx, user, id),
    );
    assertAnulable(previo, sesion.id);
    const authorized =
      previo.type === "in" ? await this.drawer.authorize(user, dto.code, this.logger) : false;

    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      await this.drawer.lockOpenSession(tx, user, sesion.id, "pos.cash_movement_session_closed");
      // Otra vez, ya con la fila del turno tomada: otra pestaña pudo anularlo.
      const actual = await this.buscarParaAnular(tx, user, id);
      assertAnulable(actual, sesion.id);
      if (actual.type === "in") {
        await this.drawer.assertDrawerCovers(tx, user, sesion, actual.amount);
      }
      const anulado = await tx.cashMovement.update({
        where: { id },
        data: {
          status: "canceled",
          canceledBy: user.userId,
          canceledAt: new Date(),
          cancelReason: dto.reason,
        },
        include: CASH_MOVEMENT_ROW_INCLUDE,
      });
      await this.audit.record(tx, {
        tenantId: user.tenantId,
        userId: user.userId,
        action: "pos.cash_movement.cancel",
        resourceType: "cash_movement",
        resourceId: id,
        before: { status: "active" },
        after: { status: "canceled", reason: dto.reason, authorized },
        ip: meta.ip,
        userAgent: meta.userAgent,
      });
      return toCashMovementRow(anulado);
    });
  }

  private buscarParaAnular(
    tx: Prisma.TransactionClient,
    user: AuthUser,
    id: string,
  ): Promise<MovimientoAAnular | null> {
    return tx.cashMovement.findFirst({
      where: { id, tenantId: user.tenantId },
      select: {
        type: true,
        reason: true,
        status: true,
        amount: true,
        cashboxSessionId: true,
        cashboxSession: { select: { status: true } },
      },
    });
  }
}

/**
 * Lo que impide anular, en orden: que no exista; que sea una «Devolución de
 * venta» (su venta ya quedó cancelada: anularla regresaría al cajón un
 * efectivo que se le devolvió al cliente); que su turno ya cerró (con el
 * turno cerrado, ya no se toca); que sea del turno de otra persona; que ya
 * esté anulado.
 */
function assertAnulable(
  movimiento: MovimientoAAnular | null,
  sesionPropia: string,
): asserts movimiento is MovimientoAAnular {
  if (movimiento === null) {
    throw new NotFoundException({ message: "pos.cash_movement_not_found" });
  }
  if (movimiento.reason === "sale_refund") {
    throw new ConflictException({ message: "pos.cash_movement_refund_not_cancelable" });
  }
  if (movimiento.cashboxSession.status !== "open") {
    throw new ConflictException({ message: "pos.cash_movement_session_closed" });
  }
  if (movimiento.cashboxSessionId !== sesionPropia) {
    throw new ForbiddenException({ message: "pos.cash_movement_not_own" });
  }
  if (movimiento.status === "canceled") {
    throw new ConflictException({ message: "pos.cash_movement_already_canceled" });
  }
}
