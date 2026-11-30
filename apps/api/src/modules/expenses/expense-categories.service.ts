import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import type { ExpenseCategoryKind } from "@sellpoint/shared";
import { Prisma } from "../../generated/prisma/client";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";
import { AuditService } from "../audit/audit.service";
import type { RequestMeta } from "../auth/auth.service";
import type { AuthUser } from "../auth/types/auth-user";
import { cashboxVisibleWhere } from "./cashbox-visibility";
import {
  type CreateExpenseCategoryDto,
  categoryCodeFromName,
  type ListExpenseCategoriesQuery,
  type UpdateExpenseCategoryDto,
} from "./dto/expense-category.dto";

export interface ExpenseCategorySummary {
  id: string;
  code: string;
  name: string;
  isActive: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
  /**
   * F10-CASHREASON-01: de gasto, de entrada o (F10-CASHCAT-01) de retiro de
   * efectivo. Al final: un web anterior la ignora.
   */
  kind: ExpenseCategoryKind;
  /** F10-CASHREASON-01: «Desde la caja». F10-CASHCAT-01: en las tres clases se pone y se quita. */
  cashboxEnabled: boolean;
  /**
   * F10-CASHCAT-02 — `true`: la ven en la caja todos los roles (lo de antes).
   * Este campo y el siguiente van al final: un web anterior los ignora.
   */
  cashboxAllRoles: boolean;
  /**
   * F10-CASHCAT-02 — los roles que la ven en la caja cuando no son todos, por
   * nombre. Vacía con `cashboxAllRoles`; vacía SIN él si se borró su único rol
   * (entonces no la ve nadie).
   */
  cashboxRoles: CategoryRole[];
  /**
   * F10-CASHCAT-03 — «Afecta la utilidad»: el movimiento de una entrada o un
   * retiro con esta categoría suma o resta en la utilidad neta del Panel. Este
   * campo y el siguiente van al final: un web anterior los ignora.
   */
  affectsProfit: boolean;
  /**
   * F10-CASHCAT-03 — si se puede marcar: solo una de entrada o de retiro
   * propia o el «Otro» sembrado. Una de gasto (siempre cuenta) y un traslado
   * sembrado (nunca cuenta) no. El web lo usa para deshabilitar la casilla.
   */
  canAffectProfit: boolean;
}

/** F10-CASHCAT-02 — un rol del negocio, lo justo para elegirlo y mostrarlo. */
export interface CategoryRole {
  id: string;
  name: string;
}

/** F10-CASHREASON-04 — una categoría como la ve la caja: lo justo para elegirla. */
export interface CashboxCategory {
  id: string;
  code: string;
  name: string;
  /**
   * F10-CASHCAT-01 — si el movimiento pide nota: el «Otro» sembrado
   * (`cash_reason = 'other'`), como el «Otro» de la lista fija. Una propia no.
   */
  needsNote: boolean;
  /**
   * F10-CASHCAT-09 — la marca «Afecta la utilidad» de la categoría, para la
   * leyenda debajo de «Motivo» («No es una venta, pero sube la utilidad.»).
   * En una de gasto siempre es `false`: un gasto baja la utilidad por ser
   * gasto, y la leyenda lo dice por su clase.
   */
  affectsProfit: boolean;
}

/** `GET /expenses/cashbox/categories`: con qué se paga, con qué entra y con qué sale el efectivo. */
export interface CashboxCategories {
  /** De gasto, activas y con «Desde la caja». */
  payments: CashboxCategory[];
  /** De entrada de efectivo, activas y con «Desde la caja». */
  entries: CashboxCategory[];
  /** F10-CASHCAT-01 — de retiro de efectivo, activas y con «Desde la caja». */
  withdrawals: CashboxCategory[];
}

type CategoryRow = {
  id: string;
  code: string;
  name: string;
  isActive: boolean;
  sortOrder: number;
  createdAt: Date;
  updatedAt: Date;
  kind: string;
  cashboxEnabled: boolean;
  cashboxAllRoles: boolean;
  cashboxRoles: { role: CategoryRole }[];
  cashReason: string | null;
  affectsProfit: boolean;
};

/**
 * F10-CASHCAT-02 — los roles de cada fila, por nombre. Prisma los trae en UNA
 * consulta para toda la página (un `IN` con los ids), no una por fila.
 */
const CON_ROLES = {
  cashboxRoles: {
    select: { role: { select: { id: true, name: true } } },
    orderBy: [{ role: { name: "asc" } }, { roleId: "asc" }],
  },
} satisfies Prisma.ExpenseCategoryInclude;

/** F10-CASHCAT-02 — quién la ve en la caja, como se guarda: la marca y los ids. */
type RolesDeCaja = { all: boolean; roleIds: string[] };

/** Lo de antes: la ven todos los roles. Con esto nace una categoría que no dice nada. */
const TODOS_LOS_ROLES: RolesDeCaja = { all: true, roleIds: [] };

/**
 * F9-EXP-03 — las categorías de gasto (molde: `StudyCatalogService`). Todo
 * dentro de `withTenantContext`, `tenantId` en el WHERE además de la RLS, y
 * auditoría en la misma tx. Orden `sort_order, name`: las 18 de fábrica van
 * en su orden y una propia cabe entre dos.
 *
 * Borrar una categoría con gastos rebota por la FK (RESTRICT) → 409
 * `expenses.category_in_use`: se desactiva, y desactivada desaparece del
 * selector sin perder el historial que la nombra.
 *
 * F10-CASHREASON-01 y F10-CASHCAT-01 — tres clases en la misma tabla: de
 * gasto (`expense`), de entrada (`cash_in`) y de retiro de efectivo
 * (`cash_out`). La lista es de UNA clase (de gasto si no se dice) y la clase
 * se elige al crear y no cambia. «Desde la caja» decide, en las tres, lo que
 * ve el cajero: una de gasto nace sin la marca y una de entrada o de retiro,
 * con ella (su uso es la caja), y en las tres se pone y se quita.
 *
 * F10-CASHCAT-02 — y en cada una, QUÉ ROLES la ven en la caja: todos
 * (`cashbox_all_roles`, lo de antes) o los de `expense_category_roles`. El
 * rol solo decide la caja: los listados de Gastos no cambian.
 *
 * F10-CASHCAT-03 — «Afecta la utilidad» (`affects_profit`) en las de entrada
 * y de retiro: nace apagada y se marca al crear o al editar. Con `true`, una
 * de gasto es 422 `expenses.affects_profit_expense_kind` y un traslado
 * sembrado, 422 `expenses.affects_profit_transfer` (los dos CHECK de la base
 * dicen lo mismo). El movimiento copia la marca al registrarse.
 */
@Injectable()
export class ExpenseCategoriesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  async list(
    user: AuthUser,
    query: ListExpenseCategoriesQuery,
  ): Promise<{ rows: ExpenseCategorySummary[]; total: number; page: number; pageSize: number }> {
    const { page, pageSize } = query;
    const texto = query.query?.trim();
    const where: Prisma.ExpenseCategoryWhereInput = {
      tenantId: user.tenantId,
      kind: query.kind,
      ...(query.isActive !== undefined ? { isActive: query.isActive } : {}),
      ...(texto
        ? {
            OR: [
              { code: { contains: texto, mode: "insensitive" as const } },
              { name: { contains: texto, mode: "insensitive" as const } },
            ],
          }
        : {}),
    };
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      const [total, rows] = await Promise.all([
        tx.expenseCategory.count({ where }),
        tx.expenseCategory.findMany({
          where,
          include: CON_ROLES,
          // Alfabético por nombre (Carlos, 2026-09-12): con 18 sembradas más
          // las propias, el orden de siembra ya no ayuda a encontrar nada.
          orderBy: [{ name: "asc" }, { id: "asc" }],
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
      ]);
      return { rows: rows.map(toSummary), total, page, pageSize };
    });
  }

  /**
   * F10-CASHREASON-04 — lo que ve el cajero en su diálogo de efectivo, en UNA
   * consulta: solo lo activo y con «Desde la caja» (F10-CASHCAT-01: también en
   * las de entrada, que antes no miraban la marca), por `sort_order` y luego
   * nombre (el dueño acomoda las que más se usan).
   *
   * F10-CASHCAT-01 — en cada lista, el «Otro» sembrado va al FINAL, como en la
   * lista fija: es lo que queda cuando ningún otro motivo sirve.
   *
   * F10-CASHCAT-02 — y solo lo que ve QUIEN LLAMA por sus roles: la misma
   * regla (`cashboxVisibleWhere`) con la que el pago, la entrada y el retiro
   * aceptan una categoría.
   */
  async forCashbox(user: AuthUser): Promise<CashboxCategories> {
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      const filas = await tx.expenseCategory.findMany({
        where: cashboxVisibleWhere(user),
        orderBy: [{ sortOrder: "asc" }, { name: "asc" }, { id: "asc" }],
        select: {
          id: true,
          code: true,
          name: true,
          kind: true,
          cashReason: true,
          affectsProfit: true,
        },
      });
      const deClase = (kind: ExpenseCategoryKind): CashboxCategory[] => {
        const deEsta = filas.filter((f) => f.kind === kind);
        return [
          ...deEsta.filter((f) => f.cashReason !== "other"),
          ...deEsta.filter((f) => f.cashReason === "other"),
        ].map(({ id, code, name, cashReason, affectsProfit }) => ({
          id,
          code,
          name,
          needsNote: cashReason === "other",
          affectsProfit,
        }));
      };
      return {
        payments: deClase("expense"),
        entries: deClase("cash_in"),
        withdrawals: deClase("cash_out"),
      };
    });
  }

  /**
   * F10-CASHCAT-02 — `GET /expenses/categories/roles`: los roles del negocio,
   * por nombre, para elegir quién ve cada categoría en la caja. Vive aquí (con
   * `expenses:manage`) para que quien administra categorías los elija sin
   * necesitar `roles:read`.
   */
  async roles(user: AuthUser): Promise<CategoryRole[]> {
    return this.prisma.withTenantContext(user.tenantId, (tx) =>
      tx.role.findMany({
        where: { tenantId: user.tenantId },
        orderBy: [{ name: "asc" }, { id: "asc" }],
        select: { id: true, name: true },
      }),
    );
  }

  async get(user: AuthUser, id: string): Promise<ExpenseCategorySummary> {
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      const fila = await tx.expenseCategory.findFirst({
        where: { id, tenantId: user.tenantId },
        include: CON_ROLES,
      });
      if (fila === null) {
        throw new NotFoundException({ message: "expenses.category_not_found" });
      }
      return toSummary(fila);
    });
  }

  async create(
    user: AuthUser,
    input: CreateExpenseCategoryDto,
    meta: RequestMeta,
  ): Promise<ExpenseCategorySummary> {
    const kind = input.kind ?? "expense";
    // F10-CASHCAT-01: sin decirla, una de gasto nace sin la marca (el dueño
    // decide qué paga el cajero) y una de entrada o de retiro, con ella: su uso
    // es la caja. Mandada, se respeta en las tres.
    const marcadaPorOmision = kind !== "expense";
    const cashboxEnabled = input.cashboxEnabled ?? marcadaPorOmision;
    // F10-CASHCAT-03: una nueva nunca es un traslado sembrado (`cash_reason`
    // solo lo pone la siembra), así que aquí solo rebota la de gasto.
    const affectsProfit = input.affectsProfit ?? false;
    if (affectsProfit) {
      validarAfectaUtilidad({ kind, cashReason: null });
    }
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      // F10-CASHCAT-02: sin decir nada, la ven todos los roles, como siempre.
      const roles = await this.rolesResultantes(tx, user.tenantId, TODOS_LOS_ROLES, input);
      let creado: CategoryRow;
      try {
        creado = await tx.expenseCategory.create({
          data: {
            tenantId: user.tenantId,
            code: input.code ?? categoryCodeFromName(input.name),
            name: input.name,
            kind,
            cashboxEnabled,
            affectsProfit,
            cashboxAllRoles: roles.all,
            ...(roles.roleIds.length > 0
              ? {
                  cashboxRoles: {
                    create: roles.roleIds.map((roleId) => ({ tenantId: user.tenantId, roleId })),
                  },
                }
              : {}),
            // Sin orden explícito, al final de la lista: después de las 18.
            sortOrder: input.sortOrder ?? (await this.siguienteOrden(tx, user.tenantId)),
            createdBy: user.userId,
            updatedBy: user.userId,
          },
          include: CON_ROLES,
        });
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw new ConflictException({ message: "expenses.category_code_taken" });
        }
        throw error;
      }
      await this.auditService.record(tx, {
        tenantId: user.tenantId,
        userId: user.userId,
        action: "expenses.category.create",
        resourceType: "expense_category",
        resourceId: creado.id,
        after: {
          code: creado.code,
          name: creado.name,
          kind: creado.kind,
          cashboxEnabled: creado.cashboxEnabled,
          cashboxAllRoles: roles.all,
          cashboxRoleIds: roles.roleIds,
          affectsProfit: creado.affectsProfit,
        },
        ip: meta.ip,
        userAgent: meta.userAgent,
      });
      return toSummary(creado);
    });
  }

  async update(
    user: AuthUser,
    id: string,
    input: UpdateExpenseCategoryDto,
    meta: RequestMeta,
  ): Promise<ExpenseCategorySummary> {
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      const antes = await tx.expenseCategory.findFirst({
        where: { id, tenantId: user.tenantId },
        include: { cashboxRoles: { select: { roleId: true } } },
      });
      if (antes === null) {
        throw new NotFoundException({ message: "expenses.category_not_found" });
      }
      if (input.affectsProfit === true) {
        validarAfectaUtilidad(antes);
      }
      // F10-CASHCAT-02: las reglas de roles solo corren si el PATCH los toca.
      // Un cambio de nombre a una restringida cuyo único rol se borró no debe
      // rebotar por un grupo que no estaba editando.
      const rolesAntes: RolesDeCaja = {
        all: antes.cashboxAllRoles,
        roleIds: antes.cashboxRoles.map((r) => r.roleId).sort(),
      };
      const tocaRoles = input.cashboxAllRoles !== undefined || input.cashboxRoleIds !== undefined;
      const rolesDespues = tocaRoles
        ? await this.rolesResultantes(tx, user.tenantId, rolesAntes, input)
        : rolesAntes;
      const cambianRoles = rolesDespues.roleIds.join() !== rolesAntes.roleIds.join();
      const data: Prisma.ExpenseCategoryUpdateInput = {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
        ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
        ...(input.cashboxEnabled !== undefined ? { cashboxEnabled: input.cashboxEnabled } : {}),
        ...(input.cashboxAllRoles !== undefined ? { cashboxAllRoles: input.cashboxAllRoles } : {}),
        ...(input.affectsProfit !== undefined ? { affectsProfit: input.affectsProfit } : {}),
        updater: { connect: { id: user.userId } },
      };
      // La lista se reemplaza COMPLETA, y solo si cambió (así no se renueva el
      // `created_at` de los roles que se quedan).
      const despues = await tx.expenseCategory.update({
        where: { id },
        data: cambianRoles
          ? {
              ...data,
              cashboxRoles: {
                deleteMany: {},
                createMany: {
                  data: rolesDespues.roleIds.map((roleId) => ({ tenantId: user.tenantId, roleId })),
                },
              },
            }
          : data,
        include: CON_ROLES,
      });
      const { updater: _updater, ...cambios } = data;
      await this.auditService.record(tx, {
        tenantId: user.tenantId,
        userId: user.userId,
        action: "expenses.category.update",
        resourceType: "expense_category",
        resourceId: id,
        before: {
          name: antes.name,
          isActive: antes.isActive,
          sortOrder: antes.sortOrder,
          cashboxEnabled: antes.cashboxEnabled,
          cashboxAllRoles: rolesAntes.all,
          cashboxRoleIds: rolesAntes.roleIds,
          affectsProfit: antes.affectsProfit,
        },
        after: {
          ...cambios,
          ...(tocaRoles
            ? { cashboxAllRoles: rolesDespues.all, cashboxRoleIds: rolesDespues.roleIds }
            : {}),
        } as Prisma.InputJsonValue,
        ip: meta.ip,
        userAgent: meta.userAgent,
      });
      return toSummary(despues);
    });
  }

  async remove(user: AuthUser, id: string, meta: RequestMeta): Promise<void> {
    await this.prisma.withTenantContext(user.tenantId, async (tx) => {
      const antes = await tx.expenseCategory.findFirst({ where: { id, tenantId: user.tenantId } });
      if (antes === null) {
        throw new NotFoundException({ message: "expenses.category_not_found" });
      }
      try {
        await tx.expenseCategory.delete({ where: { id } });
      } catch (error) {
        // RESTRICT desde `expenses`: una categoría con gastos no se borra, se
        // desactiva (el historial la sigue nombrando).
        if (isForeignKeyViolation(error)) {
          throw new ConflictException({ message: "expenses.category_in_use" });
        }
        throw error;
      }
      await this.auditService.record(tx, {
        tenantId: user.tenantId,
        userId: user.userId,
        action: "expenses.category.delete",
        resourceType: "expense_category",
        resourceId: id,
        before: { code: antes.code, name: antes.name },
        ip: meta.ip,
        userAgent: meta.userAgent,
      });
    });
  }

  /**
   * F10-CASHCAT-02 — quién verá la categoría en la caja después del alta o la
   * edición, con las reglas sobre el estado RESULTANTE (`actual` es lo
   * guardado; en un alta, «todos»):
   *  - con «todos» (dicho o el que ya estaba), la lista queda vacía; mandar
   *    roles con «todos» es 400: no se ignoran en silencio;
   *  - restringida, al menos un rol (422 `expenses.category_roles_required`);
   *  - una lista mandada REEMPLAZA la de antes, y cada rol tiene que ser del
   *    negocio (422 `expenses.category_role_invalid`; la RLS de `roles`
   *    esconde los ajenos, así que cuentan como inexistentes).
   * Los ids salen ordenados: la bitácora y la comparación no dependen del
   * orden en que llegaron.
   */
  private async rolesResultantes(
    tx: Prisma.TransactionClient,
    tenantId: string,
    actual: RolesDeCaja,
    input: { cashboxAllRoles?: boolean; cashboxRoleIds?: string[] },
  ): Promise<RolesDeCaja> {
    const all = input.cashboxAllRoles ?? actual.all;
    const mandados = input.cashboxRoleIds;
    if (all) {
      if (mandados !== undefined && mandados.length > 0) {
        throw new BadRequestException({ message: "expenses.invalid_body" });
      }
      return TODOS_LOS_ROLES;
    }
    const roleIds = [...(mandados ?? actual.roleIds)].sort();
    if (roleIds.length === 0) {
      throw new UnprocessableEntityException({ message: "expenses.category_roles_required" });
    }
    if (mandados !== undefined) {
      const delNegocio = await tx.role.count({ where: { tenantId, id: { in: roleIds } } });
      if (delNegocio !== roleIds.length) {
        throw new UnprocessableEntityException({ message: "expenses.category_role_invalid" });
      }
    }
    return { all: false, roleIds };
  }

  /** El siguiente hueco de la lista: el mayor `sort_order` + 10. */
  private async siguienteOrden(tx: Prisma.TransactionClient, tenantId: string): Promise<number> {
    const ultimo = await tx.expenseCategory.aggregate({
      where: { tenantId },
      _max: { sortOrder: true },
    });
    return (ultimo._max.sortOrder ?? -10) + 10;
  }
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

function isForeignKeyViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2003";
}

/**
 * F10-CASHCAT-03 — si una categoría puede llevar «Afecta la utilidad»: una de
 * entrada o de retiro propia (`cash_reason` NULL) o el «Otro» sembrado. Lo
 * mismo que dice el CHECK `expense_categories_affects_profit_check`.
 */
function puedeAfectarUtilidad(fila: { kind: string; cashReason: string | null }): boolean {
  return (
    (fila.kind === "cash_in" || fila.kind === "cash_out") &&
    (fila.cashReason === null || fila.cashReason === "other")
  );
}

/** F10-CASHCAT-03 — el 422 de marcar lo que no se puede marcar, con el porqué. */
function validarAfectaUtilidad(fila: { kind: string; cashReason: string | null }): void {
  if (puedeAfectarUtilidad(fila)) return;
  throw new UnprocessableEntityException({
    message:
      fila.kind === "expense"
        ? "expenses.affects_profit_expense_kind"
        : "expenses.affects_profit_transfer",
  });
}

export function toSummary(row: CategoryRow): ExpenseCategorySummary {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    isActive: row.isActive,
    sortOrder: row.sortOrder,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    kind: row.kind as ExpenseCategoryKind,
    cashboxEnabled: row.cashboxEnabled,
    cashboxAllRoles: row.cashboxAllRoles,
    // Con «todos» la lista va vacía aunque quedara algo guardado.
    cashboxRoles: row.cashboxAllRoles
      ? []
      : row.cashboxRoles.map(({ role }) => ({ id: role.id, name: role.name })),
    affectsProfit: row.affectsProfit,
    canAffectProfit: puedeAfectarUtilidad(row),
  };
}
