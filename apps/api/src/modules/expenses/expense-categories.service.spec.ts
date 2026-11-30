import { ConflictException } from "@nestjs/common";
import { Prisma } from "../../generated/prisma/client";
import {
  categoryCodeFromName,
  listExpenseCategoriesQuerySchema,
  updateExpenseCategorySchema,
} from "./dto/expense-category.dto";
import { ExpenseCategoriesService } from "./expense-categories.service";

/**
 * F9-EXP-03 — las categorías de gasto: orden `sort_order, name`; búsqueda por
 * código y nombre; el código se deriva del nombre si no viene y al final de
 * la lista; borrar una en uso es 409, un código repetido también.
 */
const TENANT = "11111111-1111-1111-1111-111111111111";
const USER = { userId: "u-1", tenantId: TENANT, permissions: [], locale: "es" as const };
const META = { ip: "127.0.0.1", userAgent: "jest" };
type Mock = jest.Mock;

const fila = (extra: Record<string, unknown> = {}) => ({
  id: "c-1",
  tenantId: TENANT,
  code: "rent",
  name: "Renta",
  isActive: true,
  sortOrder: 0,
  kind: "expense",
  cashboxEnabled: false,
  // F10-CASHCAT-02: la forma que la base siempre devuelve (la ven todos los roles).
  cashboxAllRoles: true,
  cashboxRoles: [],
  // F10-CASHCAT-03: una propia (sin motivo fijo) que no cuenta en la utilidad.
  cashReason: null,
  affectsProfit: false,
  createdBy: "u-1",
  updatedBy: "u-1",
  createdAt: new Date("2026-09-10T18:00:00.000Z"),
  updatedAt: new Date("2026-09-10T18:00:00.000Z"),
  ...extra,
});
const prismaError = (code: string) =>
  new Prisma.PrismaClientKnownRequestError("x", { code, clientVersion: "test" });

describe("categoryCodeFromName", () => {
  it("quita acentos, pasa a snake_case y acota a 48", () => {
    expect(categoryCodeFromName("Servicios Profesionales")).toBe("servicios_profesionales");
    expect(categoryCodeFromName("  Papelería & útiles ")).toBe("papeleria_utiles");
    expect(categoryCodeFromName("!!!")).toBe("category");
    expect(categoryCodeFromName("a".repeat(60))).toHaveLength(48);
  });
});

describe("ExpenseCategoriesService (F9-EXP-03)", () => {
  let tx: {
    expenseCategory: {
      count: Mock;
      findMany: Mock;
      findFirst: Mock;
      create: Mock;
      update: Mock;
      delete: Mock;
      aggregate: Mock;
    };
  };
  let audit: { record: Mock };
  let service: ExpenseCategoriesService;

  beforeEach(() => {
    tx = {
      expenseCategory: {
        count: jest.fn().mockResolvedValue(1),
        findMany: jest.fn().mockResolvedValue([fila()]),
        findFirst: jest.fn().mockResolvedValue(fila()),
        create: jest.fn().mockImplementation(({ data }) => Promise.resolve(fila(data))),
        update: jest.fn().mockImplementation(({ data }) => Promise.resolve(fila(data))),
        delete: jest.fn().mockResolvedValue(fila()),
        aggregate: jest.fn().mockResolvedValue({ _max: { sortOrder: 170 } }),
      },
    };
    const prisma = {
      withTenantContext: jest.fn((_t: string, fn: (t: typeof tx) => unknown) => fn(tx)),
    };
    audit = { record: jest.fn() };
    // biome-ignore lint/suspicious/noExplicitAny: mocks parciales a propósito
    service = new ExpenseCategoriesService(prisma as any, audit as any);
  });

  it("lista por nombre, busca por código y nombre, y filtra activas", async () => {
    await service.list(USER, {
      query: "ren",
      isActive: true,
      kind: "expense",
      page: 1,
      pageSize: 50,
    });
    const args = tx.expenseCategory.findMany.mock.calls[0][0];
    expect(args.orderBy).toEqual([{ name: "asc" }, { id: "asc" }]);
    expect(args.where.isActive).toBe(true);
    expect(args.where.OR.map((c: Record<string, unknown>) => Object.keys(c)[0]).sort()).toEqual([
      "code",
      "name",
    ]);
  });

  it("crear sin código lo deriva del nombre y lo manda al final de la lista", async () => {
    const creada = await service.create(USER, { name: "Servicios Profesionales" }, META);
    expect(creada.code).toBe("servicios_profesionales");
    expect(tx.expenseCategory.create.mock.calls[0][0].data.sortOrder).toBe(180);
    expect(audit.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ action: "expenses.category.create" }),
    );
  });

  it("un código repetido es 409", async () => {
    tx.expenseCategory.create.mockRejectedValue(prismaError("P2002"));
    await expect(service.create(USER, { code: "rent", name: "Renta 2" }, META)).rejects.toThrow(
      ConflictException,
    );
  });

  it("borrar una categoría con gastos es 409, no un 500", async () => {
    tx.expenseCategory.delete.mockRejectedValue(prismaError("P2003"));
    await expect(service.remove(USER, "c-1", META)).rejects.toThrow(ConflictException);
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("desactivar manda solo isActive y fija updated_by", async () => {
    await service.update(USER, "c-1", { isActive: false }, META);
    const data = tx.expenseCategory.update.mock.calls[0][0].data;
    expect(data).toEqual({ isActive: false, updater: { connect: { id: "u-1" } } });
    expect(audit.record.mock.calls[0][1].after).toEqual({ isActive: false });
  });

  /**
   * F10-CASHREASON-01 — la clase (`expense` o `cash_in`) y la marca «Se puede
   * pagar desde la caja». La clase se elige al crear y no cambia; una de
   * entrada siempre es de la caja.
   */
  describe("la clase y la marca (F10-CASHREASON-01)", () => {
    it("da de alta una de cada clase: la de gasto nace sin marca, salvo que se pida", async () => {
      const gasto = await service.create(USER, { name: "Hielo" }, META);
      expect(gasto).toMatchObject({ kind: "expense", cashboxEnabled: false });
      const marcada = await service.create(USER, { name: "Gas", cashboxEnabled: true }, META);
      expect(marcada).toMatchObject({ kind: "expense", cashboxEnabled: true });
      expect(tx.expenseCategory.create.mock.calls[1][0].data).toMatchObject({
        kind: "expense",
        cashboxEnabled: true,
      });
      expect(audit.record.mock.calls[1][1].after).toMatchObject({
        kind: "expense",
        cashboxEnabled: true,
      });
    });

    it.each(["cash_in", "cash_out"] as const)(
      "la de clase %s nace marcada si no se dice, y desmarcada si así se manda (F10-CASHCAT-01)",
      async (kind) => {
        const sinDecir = await service.create(USER, { name: "Abono de un cliente", kind }, META);
        expect(sinDecir).toMatchObject({ kind, cashboxEnabled: true });
        const desmarcada = await service.create(
          USER,
          { name: "Préstamo", kind, cashboxEnabled: false },
          META,
        );
        expect(desmarcada).toMatchObject({ kind, cashboxEnabled: false });
        expect(tx.expenseCategory.create.mock.calls[1][0].data).toMatchObject({
          kind,
          cashboxEnabled: false,
        });
      },
    );

    it("la lista filtra por clase, y sin decirla son las de gasto, como siempre", async () => {
      await service.list(USER, { kind: "cash_in", page: 1, pageSize: 50 });
      expect(tx.expenseCategory.findMany.mock.calls[0][0].where.kind).toBe("cash_in");
      expect(tx.expenseCategory.count.mock.calls[0][0].where.kind).toBe("cash_in");
      expect(listExpenseCategoriesQuerySchema.parse({}).kind).toBe("expense");
      expect(listExpenseCategoriesQuerySchema.safeParse({ kind: "income" }).success).toBe(false);
      const fila0 = (await service.list(USER, { kind: "expense", page: 1, pageSize: 50 })).rows[0];
      expect(fila0).toMatchObject({ kind: "expense", cashboxEnabled: false });
    });

    it("la clase no se cambia: el PATCH con `kind` rebota en el esquema", () => {
      expect(updateExpenseCategorySchema.safeParse({ kind: "cash_in" }).success).toBe(false);
      expect(updateExpenseCategorySchema.safeParse({ cashboxEnabled: true }).success).toBe(true);
    });

    it("marcar y desmarcar queda en la bitácora con el antes y el después", async () => {
      await service.update(USER, "c-1", { cashboxEnabled: true }, META);
      expect(tx.expenseCategory.update.mock.calls[0][0].data).toEqual({
        cashboxEnabled: true,
        updater: { connect: { id: "u-1" } },
      });
      expect(audit.record.mock.calls[0][1]).toMatchObject({
        action: "expenses.category.update",
        before: { cashboxEnabled: false },
        after: { cashboxEnabled: true },
      });
      tx.expenseCategory.findFirst.mockResolvedValue(fila({ cashboxEnabled: true }));
      await service.update(USER, "c-1", { cashboxEnabled: false }, META);
      expect(audit.record.mock.calls[1][1]).toMatchObject({
        before: { cashboxEnabled: true },
        after: { cashboxEnabled: false },
      });
    });

    it.each(["cash_in", "cash_out"] as const)(
      "una de clase %s se desmarca y queda en la bitácora (F10-CASHCAT-01)",
      async (kind) => {
        tx.expenseCategory.findFirst.mockResolvedValue(fila({ kind, cashboxEnabled: true }));
        tx.expenseCategory.update.mockImplementation(({ data }) =>
          Promise.resolve(fila({ kind, ...data })),
        );
        await expect(
          service.update(USER, "c-1", { cashboxEnabled: false }, META),
        ).resolves.toMatchObject({ kind, cashboxEnabled: false });
        expect(tx.expenseCategory.update.mock.calls[0][0].data).toEqual({
          cashboxEnabled: false,
          updater: { connect: { id: "u-1" } },
        });
        expect(audit.record.mock.calls[0][1]).toMatchObject({
          before: { cashboxEnabled: true },
          after: { cashboxEnabled: false },
        });
      },
    );
  });
});
