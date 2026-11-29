import {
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
  /** F10-CASHREASON-01: de gasto o de entrada de efectivo. Al final: un web anterior la ignora. */
  kind: ExpenseCategoryKind;
  /** F10-CASHREASON-01: «Se puede pagar desde la caja». Una de entrada, siempre `true`. */
  cashboxEnabled: boolean;
}

/** F10-CASHREASON-04 — una categoría como la ve la caja: lo justo para elegirla. */
export interface CashboxCategory {
  id: string;
  code: string;
  name: string;
}

/** `GET /expenses/cashbox/categories`: con qué se paga y con qué se registra una entrada. */
export interface CashboxCategories {
  /** De gasto, activas y con «Se puede pagar desde la caja». */
  payments: CashboxCategory[];
  /** De entrada de efectivo y activas (todas son de la caja). */
  entries: CashboxCategory[];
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
};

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
 * F10-CASHREASON-01 — dos clases en la misma tabla: de gasto (`expense`) y de
 * entrada de efectivo (`cash_in`). La lista es de UNA clase (de gasto si no
 * se dice), la clase se elige al crear y no cambia, y una de entrada siempre
 * lleva la marca de la caja: es su único uso.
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
   * consulta: las de gasto que el dueño marcó y las de entrada, solo activas,
   * por `sort_order` y luego nombre (el dueño acomoda las que más se usan).
   */
  async forCashbox(user: AuthUser): Promise<CashboxCategories> {
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      const filas = await tx.expenseCategory.findMany({
        where: {
          tenantId: user.tenantId,
          isActive: true,
          OR: [{ kind: "expense", cashboxEnabled: true }, { kind: "cash_in" }],
        },
        orderBy: [{ sortOrder: "asc" }, { name: "asc" }, { id: "asc" }],
        select: { id: true, code: true, name: true, kind: true },
      });
      const deClase = (kind: string): CashboxCategory[] =>
        filas.filter((f) => f.kind === kind).map(({ id, code, name }) => ({ id, code, name }));
      return { payments: deClase("expense"), entries: deClase("cash_in") };
    });
  }

  async get(user: AuthUser, id: string): Promise<ExpenseCategorySummary> {
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      const fila = await tx.expenseCategory.findFirst({ where: { id, tenantId: user.tenantId } });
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
    // Una de entrada siempre es de la caja (el CHECK de la base lo exige): se
    // marca aquí aunque llegue sin marca, en vez de rebotar con un 500.
    const cashboxEnabled = kind === "cash_in" ? true : (input.cashboxEnabled ?? false);
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      let creado: CategoryRow;
      try {
        creado = await tx.expenseCategory.create({
          data: {
            tenantId: user.tenantId,
            code: input.code ?? categoryCodeFromName(input.name),
            name: input.name,
            kind,
            cashboxEnabled,
            // Sin orden explícito, al final de la lista: después de las 18.
            sortOrder: input.sortOrder ?? (await this.siguienteOrden(tx, user.tenantId)),
            createdBy: user.userId,
            updatedBy: user.userId,
          },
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
      const antes = await tx.expenseCategory.findFirst({ where: { id, tenantId: user.tenantId } });
      if (antes === null) {
        throw new NotFoundException({ message: "expenses.category_not_found" });
      }
      if (antes.kind === "cash_in" && input.cashboxEnabled === false) {
        throw new UnprocessableEntityException({
          message: "expenses.category_cash_in_always_cashbox",
        });
      }
      const data: Prisma.ExpenseCategoryUpdateInput = {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
        ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
        ...(input.cashboxEnabled !== undefined ? { cashboxEnabled: input.cashboxEnabled } : {}),
        updater: { connect: { id: user.userId } },
      };
      const despues = await tx.expenseCategory.update({ where: { id }, data });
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
        },
        after: cambios as Prisma.InputJsonValue,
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
  };
}
