import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { ConfigService } from "@nestjs/config";
import type { Env } from "../../config/env.schema";
import { Prisma } from "../../generated/prisma/client";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";

/**
 * Integration (Postgres real) — F9-EXP-02/04: el modelo de datos de Gastos.
 *
 * Lo que fija:
 *  - `expense_categories` y `expenses` llevan la RLS canónica (con el rol
 *    REAL de la app, sin bypass): A no ve lo de B;
 *  - los CHECKs de coherencia: pagado sin método, sesión con transferencia,
 *    anulado sin motivo, proveedor + beneficiario, impuesto sin grupo;
 *  - las FK son RESTRICT: borrar una categoría o un proveedor en uso rebota
 *    (el 409 del service nace de aquí, y es lo que empuja a desactivar).
 */
describe("modelo de datos de Gastos (F9-EXP-02/04)", () => {
  let prisma: PrismaService;
  let tenantA: string;
  let tenantB: string;
  let userA: string;
  let warehouseA: string;
  let categoriaA: string;
  let proveedorA: string;
  const stamp = Date.now();
  const hoy = new Date("2026-09-10");

  /** Transacción con el rol REAL de la app (sin bypass de RLS). */
  const asAppRole = <T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> =>
    prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL ROLE sellpoint_app`;
      return fn(tx);
    });

  /** Un gasto mínimo válido del tenant A; `extra` pisa lo que el caso quiera romper. */
  const gasto = (extra: Record<string, unknown> = {}) => ({
    tenantId: tenantA,
    folio: `GAS-${String(Math.floor(Math.random() * 1_000_000)).padStart(6, "0")}`,
    warehouseId: warehouseA,
    expenseDate: hoy,
    categoryId: categoriaA,
    description: "Renta de septiembre",
    amount: new Prisma.Decimal(100),
    total: new Prisma.Decimal(100),
    taxMode: "included",
    createdBy: userA,
    ...extra,
  });

  const crear = (extra: Record<string, unknown> = {}) =>
    prisma.withTenantContext(tenantA, (tx) => tx.expense.create({ data: gasto(extra) }));

  beforeAll(async () => {
    prisma = new PrismaService(
      new ConfigService<Env, true>({ DATABASE_URL: process.env.DATABASE_URL }),
    );
    await prisma.onModuleInit();
    tenantA = (await prisma.tenant.create({ data: { name: `Exp A ${stamp}` } })).id;
    tenantB = (await prisma.tenant.create({ data: { name: `Exp B ${stamp}` } })).id;
    for (const [tenantId, sufijo] of [
      [tenantA, "a"],
      [tenantB, "b"],
    ] as const) {
      await prisma.withTenantContext(tenantId, async (tx) => {
        const user = await tx.user.create({
          data: {
            tenantId,
            email: `exp-${stamp}-${sufijo}@example.com`,
            firstName: "Ana",
            lastName: "Pérez",
          },
        });
        const warehouse = await tx.warehouse.create({
          data: { tenantId, code: "ALM-001", name: "Central" },
        });
        const categoria = await tx.expenseCategory.create({
          data: { tenantId, code: "rent", name: "Renta", createdBy: user.id },
        });
        const proveedor = await tx.supplier.create({
          data: { tenantId, code: "INMOBILIARIA-CENTRO-1", name: "Inmobiliaria Centro" },
        });
        if (tenantId === tenantA) {
          userA = user.id;
          warehouseA = warehouse.id;
          categoriaA = categoria.id;
          proveedorA = proveedor.id;
        }
      });
    }
  });

  afterAll(async () => {
    await prisma.onModuleDestroy();
  });

  describe("RLS", () => {
    it("sin contexto de tenant, cero filas en las dos tablas con el rol real de la app", async () => {
      await crear();
      const [categorias, gastos] = await asAppRole((tx) =>
        Promise.all([tx.expenseCategory.findMany(), tx.expense.findMany()]),
      );
      expect(categorias).toHaveLength(0);
      expect(gastos).toHaveLength(0);
    });

    it("el contexto del tenant A no ve las categorías del tenant B", async () => {
      const filas = await asAppRole(async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantA}::text, true)`;
        return tx.expenseCategory.findMany({ where: { tenantId: { in: [tenantA, tenantB] } } });
      });
      expect(new Set(filas.map((f) => f.tenantId))).toEqual(new Set([tenantA]));
    });
  });

  describe("CHECKs de expense_categories", () => {
    it("el código va en snake_case y el nombre no puede ser un espacio; el par (tenant, code) es único", async () => {
      await expect(
        prisma.withTenantContext(tenantA, (tx) =>
          tx.expenseCategory.create({ data: { tenantId: tenantA, code: "Mal Código", name: "X" } }),
        ),
      ).rejects.toThrow();
      await expect(
        prisma.withTenantContext(tenantA, (tx) =>
          tx.expenseCategory.create({ data: { tenantId: tenantA, code: "blank", name: "   " } }),
        ),
      ).rejects.toThrow();
      await expect(
        prisma.withTenantContext(tenantA, (tx) =>
          tx.expenseCategory.create({
            data: { tenantId: tenantA, code: "rent", name: "Otra renta" },
          }),
        ),
      ).rejects.toMatchObject({ code: "P2002" });
    });
  });

  /**
   * F10-CASHREASON-01 — la clase (`kind`) y la marca «Desde la caja»
   * (`cashbox_enabled`). Lo que ya existía queda de gasto y sin marcar.
   *
   * F10-CASHCAT-01 — la tercera clase, `cash_out` (de retiro de efectivo); la
   * marca se pone y se quita en las tres (se borró
   * `expense_categories_cash_in_cashbox_check`), y el motivo fijo que guarda
   * el movimiento (`cash_reason`) solo va con la clase que lo admite.
   */
  describe("la clase y la marca de la categoría (F10-CASHREASON-01, F10-CASHCAT-01)", () => {
    const categoria = (data: Record<string, unknown>) =>
      prisma.withTenantContext(tenantA, (tx) =>
        tx.expenseCategory.create({
          data: { tenantId: tenantA, code: `c_${randomUUID().slice(0, 8)}`, name: "X", ...data },
        }),
      );

    it("sin decir nada, una categoría nace de gasto y sin la marca de la caja", async () => {
      const existente = await prisma.withTenantContext(tenantA, (tx) =>
        tx.expenseCategory.findUniqueOrThrow({ where: { id: categoriaA } }),
      );
      expect(existente).toMatchObject({ kind: "expense", cashboxEnabled: false });
      await expect(categoria({})).resolves.toMatchObject({
        kind: "expense",
        cashboxEnabled: false,
      });
    });

    it("una clase fuera de la lista rebota en el CHECK; las tres de la lista entran", async () => {
      await expect(categoria({ kind: "income" })).rejects.toThrow(/expense_categories_kind_check/);
      await expect(categoria({ kind: "cash_in", cashboxEnabled: true })).resolves.toMatchObject({
        kind: "cash_in",
      });
      await expect(categoria({ kind: "cash_out", cashboxEnabled: true })).resolves.toMatchObject({
        kind: "cash_out",
      });
    });

    it.each(["expense", "cash_in", "cash_out"])(
      "una de clase %s nace sin la marca de la caja si no se dice, y se marca y se desmarca",
      async (kind) => {
        const creada = await categoria({ kind });
        expect(creada).toMatchObject({ kind, cashboxEnabled: false });
        const cambiar = (cashboxEnabled: boolean) =>
          prisma.withTenantContext(tenantA, (tx) =>
            tx.expenseCategory.update({ where: { id: creada.id }, data: { cashboxEnabled } }),
          );
        await expect(cambiar(true)).resolves.toMatchObject({ cashboxEnabled: true });
        await expect(cambiar(false)).resolves.toMatchObject({ cashboxEnabled: false });
      },
    );

    it("el CHECK de «una de entrada siempre es de la caja» ya no existe", async () => {
      const filas = await prisma.$queryRaw<{ conname: string }[]>`
        SELECT conname FROM pg_constraint
         WHERE conrelid = 'expense_categories'::regclass
           AND conname = 'expense_categories_cash_in_cashbox_check'`;
      expect(filas).toEqual([]);
    });

    it.each([
      ["cash_in", "change_fund"],
      ["cash_in", "safe"],
      ["cash_in", "owner"],
      ["cash_in", "other"],
      ["cash_out", "safe"],
      ["cash_out", "bank_deposit"],
      ["cash_out", "owner"],
      ["cash_out", "other"],
    ] as const)("una de clase %s con motivo fijo %s entra", async (kind, cashReason) => {
      await expect(categoria({ kind, cashReason })).resolves.toMatchObject({ kind, cashReason });
    });

    it.each([
      ["cash_in", "bank_deposit"],
      ["cash_out", "change_fund"],
      ["expense", "other"],
      ["expense", "safe"],
    ] as const)(
      "una de clase %s con motivo fijo %s rebota en el CHECK",
      async (kind, cashReason) => {
        await expect(categoria({ kind, cashReason })).rejects.toThrow(
          /expense_categories_cash_reason_check/,
        );
      },
    );

    it("sin motivo fijo, cualquier clase entra: una propia no lo lleva", async () => {
      for (const kind of ["expense", "cash_in", "cash_out"]) {
        await expect(categoria({ kind })).resolves.toMatchObject({ kind, cashReason: null });
      }
    });

    it("la RLS no cambia: sigue ENABLE y FORCE, y A no ve las de entrada de B", async () => {
      await prisma.withTenantContext(tenantB, (tx) =>
        tx.expenseCategory.create({
          data: {
            tenantId: tenantB,
            code: `abono_${stamp}`,
            name: "Abono de un cliente",
            kind: "cash_in",
            cashboxEnabled: true,
          },
        }),
      );
      const filas = await asAppRole(async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantA}::text, true)`;
        return tx.expenseCategory.findMany({ where: { kind: "cash_in" } });
      });
      expect(filas.every((f) => f.tenantId === tenantA)).toBe(true);
      const [rls] = await prisma.$queryRaw<{ rls: boolean; forced: boolean }[]>`
        SELECT relrowsecurity AS rls, relforcerowsecurity AS forced
          FROM pg_class WHERE relname = 'expense_categories'`;
      expect(rls).toEqual({ rls: true, forced: true });
    });
  });

  /**
   * F10-CASHCAT-01 — el backfill de la migración `f10_cashcat_cash_out_and_seed`
   * se corre OTRA VEZ, acotado a dos negocios nuevos, para fijar lo que hace con
   * los datos que encuentra: siembra los ocho en el idioma del dueño (el primer
   * usuario), activos, con «Desde la caja», con su motivo fijo y sin autor; no
   * duplica un código que el negocio ya usa ni un nombre que ya tiene en la
   * MISMA clase (sin importar mayúsculas ni espacios); no toca lo que existe; y
   * correrlo dos veces no cambia nada.
   */
  describe("el backfill de los motivos de efectivo (F10-CASHCAT-01)", () => {
    const MIGRACION = path.join(
      __dirname,
      "..",
      "..",
      "..",
      "prisma",
      "migrations",
      "20261129140000_f10_cashcat_cash_out_and_seed",
      "migration.sql",
    );

    /**
     * El INSERT del backfill tal cual, acotado a UN negocio y corrido en su
     * contexto: la conexión de la app tiene RLS (la migración corre con el
     * usuario administrador, que no la tiene). Devuelve las filas insertadas.
     */
    async function correrBackfill(tenantId: string): Promise<number> {
      const sql = fs.readFileSync(MIGRACION, "utf8");
      const insert = sql.slice(sql.indexOf('INSERT INTO "expense_categories"'));
      expect(insert.split("WHERE NOT EXISTS (")).toHaveLength(2);
      const acotado = insert.replace(
        "WHERE NOT EXISTS (",
        `WHERE t.id = '${tenantId}'::uuid AND NOT EXISTS (`,
      );
      return prisma.withTenantContext(tenantId, (tx) => tx.$executeRawUnsafe(acotado));
    }

    const deEfectivo = (tenantId: string) =>
      prisma.withTenantContext(tenantId, (tx) =>
        tx.expenseCategory.findMany({
          where: { tenantId, kind: { in: ["cash_in", "cash_out"] } },
          orderBy: [{ kind: "asc" }, { sortOrder: "asc" }, { code: "asc" }],
        }),
      );

    let enEspanol: string;
    let enIngles: string;
    let fondoPropio: string;

    beforeAll(async () => {
      const negocio = async (nombre: string, locales: ("es" | "en")[]) => {
        const tenantId = (await prisma.tenant.create({ data: { name: `${nombre} ${stamp}` } })).id;
        await prisma.withTenantContext(tenantId, async (tx) => {
          for (const [i, locale] of locales.entries()) {
            await tx.user.create({
              data: {
                tenantId,
                email: `cashcat-${stamp}-${randomUUID().slice(0, 8)}@example.com`,
                firstName: "Ana",
                lastName: "Pérez",
                locale,
                createdAt: new Date(Date.UTC(2026, 0, 1 + i)),
              },
            });
          }
        });
        return tenantId;
      };
      enEspanol = await negocio("CashCat ES", ["es", "en"]);
      enIngles = await negocio("CashCat EN", ["en", "es"]);
      await prisma.withTenantContext(enEspanol, async (tx) => {
        // Una entrada propia con el nombre de un motivo sembrado: no se duplica.
        fondoPropio = (
          await tx.expenseCategory.create({
            data: {
              tenantId: enEspanol,
              code: "fondo_inicial",
              name: "  fondo para CAMBIO ",
              kind: "cash_in",
              cashboxEnabled: true,
            },
          })
        ).id;
        // Un «Otro» de GASTO no le quita el suyo a las clases de efectivo.
        await tx.expenseCategory.create({
          data: { tenantId: enEspanol, code: "otro", name: "Otro" },
        });
        // Un código sembrado que el negocio ya usa: se salta, y lo suyo no se toca.
        await tx.expenseCategory.create({
          data: { tenantId: enEspanol, code: "cash_out_owner", name: "Lo del dueño" },
        });
      });
      expect(await correrBackfill(enEspanol)).toBe(6);
      expect(await correrBackfill(enIngles)).toBe(8);
    });

    it("en español: siembra lo que falta, activo, de la caja, con su motivo y sin autor", async () => {
      const filas = await deEfectivo(enEspanol);
      const sembradas = filas.filter((f) => f.code.startsWith("cash_"));
      expect(sembradas.map((f) => [f.code, f.kind, f.cashReason, f.name, f.sortOrder])).toEqual([
        ["cash_in_safe", "cash_in", "safe", "De la caja fuerte", 10],
        ["cash_in_owner", "cash_in", "owner", "Aportación del dueño", 20],
        ["cash_in_other", "cash_in", "other", "Otro", 30],
        ["cash_out_safe", "cash_out", "safe", "A la caja fuerte", 0],
        ["cash_out_bank_deposit", "cash_out", "bank_deposit", "Depósito al banco", 10],
        ["cash_out_other", "cash_out", "other", "Otro", 30],
      ]);
      for (const fila of sembradas) {
        expect(fila).toMatchObject({ isActive: true, cashboxEnabled: true, createdBy: null });
      }
    });

    it("no toca lo que ya existía: ni la entrada propia ni el código que el negocio ya usaba", async () => {
      const propias = await prisma.withTenantContext(enEspanol, (tx) =>
        tx.expenseCategory.findMany({
          where: { tenantId: enEspanol, code: { in: ["fondo_inicial", "cash_out_owner", "otro"] } },
          orderBy: { code: "asc" },
        }),
      );
      expect(propias.map((f) => [f.code, f.kind, f.name, f.cashReason, f.cashboxEnabled])).toEqual([
        ["cash_out_owner", "expense", "Lo del dueño", null, false],
        ["fondo_inicial", "cash_in", "  fondo para CAMBIO ", null, true],
        ["otro", "expense", "Otro", null, false],
      ]);
      expect(propias.find((f) => f.code === "fondo_inicial")?.id).toBe(fondoPropio);
    });

    it("en inglés si el PRIMER usuario es de inglés, aunque después llegue uno en español", async () => {
      const filas = await deEfectivo(enIngles);
      expect(filas.map((f) => [f.code, f.name])).toEqual([
        ["cash_in_change_fund", "Change for the drawer"],
        ["cash_in_safe", "From the safe"],
        ["cash_in_owner", "Owner contribution"],
        ["cash_in_other", "Other"],
        ["cash_out_safe", "To the safe"],
        ["cash_out_bank_deposit", "Bank deposit"],
        ["cash_out_owner", "Owner withdrawal"],
        ["cash_out_other", "Other"],
      ]);
    });

    it("correrlo otra vez no agrega ni cambia nada", async () => {
      const antes = [...(await deEfectivo(enEspanol)), ...(await deEfectivo(enIngles))];
      expect(await correrBackfill(enEspanol)).toBe(0);
      expect(await correrBackfill(enIngles)).toBe(0);
      const despues = [...(await deEfectivo(enEspanol)), ...(await deEfectivo(enIngles))];
      expect(despues).toEqual(antes);
    });
  });

  /**
   * F10-CASHCAT-02 — quién ve cada motivo en la caja, por rol. La marca
   * `cashbox_all_roles` nace en `true` (lo de antes: nada cambia para lo
   * existente) y `expense_category_roles` guarda los roles de un motivo
   * restringido, con su RLS por negocio y CASCADE desde la categoría y el rol.
   */
  describe("los roles de un motivo de la caja (F10-CASHCAT-02)", () => {
    let rolA: string;
    let rolB: string;

    const categoriaDe = (tenantId: string, data: Record<string, unknown> = {}) =>
      prisma.withTenantContext(tenantId, (tx) =>
        tx.expenseCategory.create({
          data: {
            tenantId,
            code: `r_${randomUUID().slice(0, 8)}`,
            name: "Retiro del dueño",
            kind: "cash_out",
            cashboxEnabled: true,
            ...data,
          },
        }),
      );
    const rolesDe = (tenantId: string, categoryId: string) =>
      prisma.withTenantContext(tenantId, (tx) =>
        tx.expenseCategoryRole.findMany({ where: { categoryId }, select: { roleId: true } }),
      );

    beforeAll(async () => {
      rolA = (
        await prisma.withTenantContext(tenantA, (tx) =>
          tx.role.create({ data: { tenantId: tenantA, name: `Cajero ${stamp}` } }),
        )
      ).id;
      rolB = (
        await prisma.withTenantContext(tenantB, (tx) =>
          tx.role.create({ data: { tenantId: tenantB, name: `Cajero ${stamp}` } }),
        )
      ).id;
    });

    it("la marca es NOT NULL con true por omisión: lo existente y lo nuevo lo ven todos", async () => {
      const [columna] = await prisma.$queryRaw<{ nullable: string; omision: string }[]>`
        SELECT is_nullable AS nullable, column_default AS omision
          FROM information_schema.columns
         WHERE table_name = 'expense_categories' AND column_name = 'cashbox_all_roles'`;
      expect(columna).toEqual({ nullable: "NO", omision: "true" });
      const existente = await prisma.withTenantContext(tenantA, (tx) =>
        tx.expenseCategory.findUniqueOrThrow({ where: { id: categoriaA } }),
      );
      expect(existente.cashboxAllRoles).toBe(true);
      await expect(categoriaDe(tenantA)).resolves.toMatchObject({ cashboxAllRoles: true });
    });

    it("la tabla de roles lleva RLS ENABLE y FORCE: sin contexto cero filas, y A no ve las de B", async () => {
      const deA = await categoriaDe(tenantA, { cashboxAllRoles: false });
      const deB = await categoriaDe(tenantB, { cashboxAllRoles: false });
      await prisma.withTenantContext(tenantA, (tx) =>
        tx.expenseCategoryRole.create({
          data: { tenantId: tenantA, categoryId: deA.id, roleId: rolA },
        }),
      );
      await prisma.withTenantContext(tenantB, (tx) =>
        tx.expenseCategoryRole.create({
          data: { tenantId: tenantB, categoryId: deB.id, roleId: rolB },
        }),
      );

      const [rls] = await prisma.$queryRaw<{ rls: boolean; forced: boolean }[]>`
        SELECT relrowsecurity AS rls, relforcerowsecurity AS forced
          FROM pg_class WHERE relname = 'expense_category_roles'`;
      expect(rls).toEqual({ rls: true, forced: true });
      await expect(asAppRole((tx) => tx.expenseCategoryRole.findMany())).resolves.toEqual([]);
      const vistasDesdeA = await asAppRole(async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantA}::text, true)`;
        return tx.expenseCategoryRole.findMany({
          where: { categoryId: { in: [deA.id, deB.id] } },
        });
      });
      expect(vistasDesdeA.map((f) => [f.tenantId, f.roleId])).toEqual([[tenantA, rolA]]);
      // El WITH CHECK: desde A no se escribe una fila de B.
      await expect(
        asAppRole(async (tx) => {
          await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantA}::text, true)`;
          return tx.expenseCategoryRole.create({
            data: { tenantId: tenantB, categoryId: deB.id, roleId: rolA },
          });
        }),
      ).rejects.toThrow(/row-level security/);
    });

    it("el par (categoría, rol) es la llave: el mismo rol dos veces rebota con P2002", async () => {
      const categoria = await categoriaDe(tenantA, { cashboxAllRoles: false });
      const fila = { tenantId: tenantA, categoryId: categoria.id, roleId: rolA };
      await prisma.withTenantContext(tenantA, (tx) =>
        tx.expenseCategoryRole.create({ data: fila }),
      );
      await expect(
        prisma.withTenantContext(tenantA, (tx) => tx.expenseCategoryRole.create({ data: fila })),
      ).rejects.toMatchObject({ code: "P2002" });
    });

    it("borrar la categoría se lleva su lista (CASCADE)", async () => {
      const categoria = await categoriaDe(tenantA, { cashboxAllRoles: false });
      await prisma.withTenantContext(tenantA, (tx) =>
        tx.expenseCategoryRole.create({
          data: { tenantId: tenantA, categoryId: categoria.id, roleId: rolA },
        }),
      );
      await prisma.withTenantContext(tenantA, (tx) =>
        tx.expenseCategory.delete({ where: { id: categoria.id } }),
      );
      await expect(rolesDe(tenantA, categoria.id)).resolves.toEqual([]);
    });

    it("borrar el único rol lo saca de la lista y el motivo queda restringido, sin nadie (CASCADE)", async () => {
      const rolEfimero = await prisma.withTenantContext(tenantA, (tx) =>
        tx.role.create({ data: { tenantId: tenantA, name: `Temporal ${stamp}` } }),
      );
      const categoria = await categoriaDe(tenantA, { cashboxAllRoles: false });
      await prisma.withTenantContext(tenantA, (tx) =>
        tx.expenseCategoryRole.create({
          data: { tenantId: tenantA, categoryId: categoria.id, roleId: rolEfimero.id },
        }),
      );
      await prisma.withTenantContext(tenantA, (tx) =>
        tx.role.delete({ where: { id: rolEfimero.id } }),
      );
      await expect(rolesDe(tenantA, categoria.id)).resolves.toEqual([]);
      const despues = await prisma.withTenantContext(tenantA, (tx) =>
        tx.expenseCategory.findUniqueOrThrow({ where: { id: categoria.id } }),
      );
      expect(despues.cashboxAllRoles).toBe(false);
    });

    it("purge_tenant borra un negocio que restringe motivos por rol, y los demás siguen", async () => {
      const seVa = (await prisma.tenant.create({ data: { name: `Exp roles ${stamp}` } })).id;
      const categoria = await categoriaDe(seVa, { cashboxAllRoles: false });
      await prisma.withTenantContext(seVa, async (tx) => {
        const rol = await tx.role.create({ data: { tenantId: seVa, name: "Cajero" } });
        await tx.expenseCategoryRole.create({
          data: { tenantId: seVa, categoryId: categoria.id, roleId: rol.id },
        });
      });
      const deA = await categoriaDe(tenantA, { cashboxAllRoles: false });
      await prisma.withTenantContext(tenantA, (tx) =>
        tx.expenseCategoryRole.create({
          data: { tenantId: tenantA, categoryId: deA.id, roleId: rolA },
        }),
      );
      await prisma.tenant.update({
        where: { id: seVa },
        data: { suspendedAt: new Date(), suspendedReason: "fin del spec" },
      });

      await prisma.$queryRaw`SELECT purge_tenant(${seVa}::uuid)`;

      const [quedan] = await prisma.$queryRaw<{ filas: bigint }[]>`
        SELECT count(*) AS filas FROM expense_category_roles WHERE tenant_id = ${seVa}::uuid`;
      expect(quedan?.filas).toBe(0n);
      expect(await prisma.tenant.findUnique({ where: { id: seVa } })).toBeNull();
      await expect(rolesDe(tenantA, deA.id)).resolves.toEqual([{ roleId: rolA }]);
    });
  });

  /**
   * F10-CASHCAT-03 — «Afecta la utilidad» (`affects_profit`): una categoría de
   * entrada o de retiro puede contar en la utilidad neta. Nace apagada. Una de
   * gasto no la lleva (los gastos SIEMPRE cuentan) y un traslado sembrado
   * tampoco (mover dinero del negocio nunca es ingreso ni egreso); «Otro»
   * sembrado y las propias, sí. El CHECK se compara por su NOMBRE.
   */
  describe("«Afecta la utilidad» en la categoría (F10-CASHCAT-03)", () => {
    const categoria = (data: Record<string, unknown>) =>
      prisma.withTenantContext(tenantA, (tx) =>
        tx.expenseCategory.create({
          data: { tenantId: tenantA, code: `u_${randomUUID().slice(0, 8)}`, name: "X", ...data },
        }),
      );

    it("la marca es NOT NULL con false por omisión: lo existente y lo nuevo nacen sin contar", async () => {
      const [columna] = await prisma.$queryRaw<{ nullable: string; omision: string }[]>`
        SELECT is_nullable AS nullable, column_default AS omision
          FROM information_schema.columns
         WHERE table_name = 'expense_categories' AND column_name = 'affects_profit'`;
      expect(columna).toEqual({ nullable: "NO", omision: "false" });
      const existente = await prisma.withTenantContext(tenantA, (tx) =>
        tx.expenseCategory.findUniqueOrThrow({ where: { id: categoriaA } }),
      );
      expect(existente.affectsProfit).toBe(false);
      for (const kind of ["expense", "cash_in", "cash_out"]) {
        await expect(categoria({ kind })).resolves.toMatchObject({ kind, affectsProfit: false });
      }
    });

    it("una de gasto marcada rebota en el CHECK: los gastos siempre cuentan", async () => {
      await expect(categoria({ kind: "expense", affectsProfit: true })).rejects.toThrow(
        /expense_categories_affects_profit_check/,
      );
    });

    it.each([
      ["cash_in", "change_fund"],
      ["cash_in", "safe"],
      ["cash_in", "owner"],
      ["cash_out", "safe"],
      ["cash_out", "bank_deposit"],
      ["cash_out", "owner"],
    ] as const)(
      "un traslado sembrado (%s, %s) marcado rebota en el CHECK",
      async (kind, cashReason) => {
        await expect(categoria({ kind, cashReason, affectsProfit: true })).rejects.toThrow(
          /expense_categories_affects_profit_check/,
        );
      },
    );

    it.each([
      ["cash_in", null],
      ["cash_in", "other"],
      ["cash_out", null],
      ["cash_out", "other"],
    ] as const)(
      "una de clase %s con motivo fijo %s (propia u «Otro») se marca",
      async (kind, cashReason) => {
        await expect(categoria({ kind, cashReason, affectsProfit: true })).resolves.toMatchObject({
          kind,
          cashReason,
          affectsProfit: true,
        });
      },
    );

    it("un traslado sembrado sin marcar no se puede marcar después (UPDATE)", async () => {
      const traslado = await categoria({ kind: "cash_out", cashReason: "safe" });
      await expect(
        prisma.withTenantContext(tenantA, (tx) =>
          tx.expenseCategory.update({ where: { id: traslado.id }, data: { affectsProfit: true } }),
        ),
      ).rejects.toThrow(/expense_categories_affects_profit_check/);
      const despues = await prisma.withTenantContext(tenantA, (tx) =>
        tx.expenseCategory.findUniqueOrThrow({ where: { id: traslado.id } }),
      );
      expect(despues.affectsProfit).toBe(false);
    });

    it("una propia de retiro se marca y se desmarca", async () => {
      const propia = await categoria({ kind: "cash_out" });
      const cambiar = (affectsProfit: boolean) =>
        prisma.withTenantContext(tenantA, (tx) =>
          tx.expenseCategory.update({ where: { id: propia.id }, data: { affectsProfit } }),
        );
      await expect(cambiar(true)).resolves.toMatchObject({ affectsProfit: true });
      await expect(cambiar(false)).resolves.toMatchObject({ affectsProfit: false });
    });
  });

  describe("CHECKs de expenses", () => {
    it("un gasto mínimo nace activo, pendiente y sin método de pago", async () => {
      const creado = await crear();
      expect(creado.status).toBe("active");
      expect(creado.paymentStatus).toBe("pending");
      expect(creado.paymentMethod).toBeNull();
      expect(creado.taxRates).toEqual([]);
    });

    it("pagado sin método o sin fecha revienta; con los dos pasa", async () => {
      await expect(crear({ paymentStatus: "paid" })).rejects.toThrow();
      await expect(crear({ paymentStatus: "paid", paymentMethod: "cash" })).rejects.toThrow();
      await expect(
        crear({ paymentStatus: "paid", paymentMethod: "card", paidAt: new Date() }),
      ).resolves.toMatchObject({ paymentStatus: "paid" });
    });

    it("una sesión de caja solo con efectivo", async () => {
      const sesion = await prisma.withTenantContext(tenantA, (tx) =>
        tx.cashboxSession.create({
          data: {
            folio: `TUR-${randomUUID().slice(0, 8)}`,
            tenantId: tenantA,
            warehouseId: warehouseA,
            openedBy: userA,
          },
        }),
      );
      await expect(
        crear({
          paymentStatus: "paid",
          paymentMethod: "transfer",
          paidAt: new Date(),
          cashboxSessionId: sesion.id,
        }),
      ).rejects.toThrow();
      await expect(
        crear({
          paymentStatus: "paid",
          paymentMethod: "cash",
          paidAt: new Date(),
          cashboxSessionId: sesion.id,
        }),
      ).resolves.toMatchObject({ cashboxSessionId: sesion.id });
    });

    it("anulado exige quién, cuándo y por qué", async () => {
      await expect(crear({ status: "canceled" })).rejects.toThrow();
      await expect(
        crear({ status: "canceled", canceledAt: new Date(), canceledBy: userA }),
      ).rejects.toThrow();
      await expect(
        crear({
          status: "canceled",
          canceledAt: new Date(),
          canceledBy: userA,
          cancelReason: "duplicado",
        }),
      ).resolves.toMatchObject({ status: "canceled" });
    });

    it("proveedor y beneficiario son excluyentes; un descuento mayor al monto revienta", async () => {
      await expect(crear({ supplierId: proveedorA, beneficiary: "Don Pepe" })).rejects.toThrow();
      await expect(crear({ supplierId: proveedorA })).resolves.toMatchObject({
        supplierId: proveedorA,
      });
      await expect(crear({ discount: new Prisma.Decimal(200) })).rejects.toThrow();
      await expect(
        crear({ amount: new Prisma.Decimal(0), total: new Prisma.Decimal(0) }),
      ).rejects.toThrow();
    });

    it("un impuesto sin grupo revienta; un modo fiscal fuera del catálogo también", async () => {
      await expect(crear({ taxAmount: new Prisma.Decimal(16) })).rejects.toThrow();
      await expect(
        crear({ taxAmount: new Prisma.Decimal(16), taxGroupCode: "IVA16" }),
      ).resolves.toMatchObject({ taxGroupCode: "IVA16" });
      await expect(crear({ taxMode: "raro" })).rejects.toThrow();
    });
  });

  describe("las FK son RESTRICT", () => {
    it("borrar una categoría o un proveedor en uso rebota con P2003", async () => {
      await expect(
        prisma.withTenantContext(tenantA, (tx) =>
          tx.expenseCategory.delete({ where: { id: categoriaA } }),
        ),
      ).rejects.toMatchObject({ code: "P2003" });
      await expect(
        prisma.withTenantContext(tenantA, (tx) =>
          tx.supplier.delete({ where: { id: proveedorA } }),
        ),
      ).rejects.toMatchObject({ code: "P2003" });
    });
  });
});
