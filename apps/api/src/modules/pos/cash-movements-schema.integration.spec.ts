import { randomUUID } from "node:crypto";
import { ConfigService } from "@nestjs/config";
import type { Env } from "../../config/env.schema";
import type { Prisma } from "../../generated/prisma/client";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";

type Movimiento = Prisma.CashMovementUncheckedCreateInput;

/**
 * Integration (Postgres real) — F10-CASHMOV-01: la tabla `cash_movements`,
 * las entradas y los retiros de efectivo de un turno.
 *
 * Lo que fija la BASE por su cuenta, aunque el service se equivoque:
 *  - el importe es positivo (el tipo dice la dirección, no el signo);
 *  - el motivo corresponde al tipo: «Fondo para cambio» solo entra;
 *    «Depósito al banco» solo sale; la caja fuerte, el dueño y «Otro», los dos
 *    (F10-CASHREASON-09: la entrada gana los espejos de los traslados);
 *  - «Otro» exige una nota que no esté en blanco;
 *  - un movimiento anulado tiene quién, cuándo y por qué, y uno activo no
 *    tiene ninguno de los tres;
 *  - el turno no se borra si tiene movimientos (FK RESTRICT);
 *  - un negocio de pruebas con movimientos se sigue purgando entero con
 *    `purge_tenant()`, la misma búsqueda por `tenant_id` del teardown.
 *
 * Cada rechazo se compara con el NOMBRE de su CHECK: un `toThrow()` a secas
 * seguiría en verde si el CHECK desapareciera y otro rebotara la fila.
 */
describe("modelo de datos de las entradas y retiros de efectivo (F10-CASHMOV-01)", () => {
  let prisma: PrismaService;
  let tenantA: string;
  let usuarioA: string;
  let turnoA: string;
  const stamp = Date.now();

  /** Transacción con el rol real de la app: sin bypass de RLS ni superusuario. */
  const asAppRole = <T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> =>
    prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL ROLE sellpoint_app`;
      return fn(tx);
    });

  /** Un movimiento mínimo válido (un retiro a la caja fuerte); `extra` pisa lo que el caso quiera romper. */
  const movimiento = (extra: Partial<Movimiento> = {}): Movimiento => ({
    tenantId: tenantA,
    cashboxSessionId: turnoA,
    type: "out",
    reason: "safe",
    amount: "2000.00",
    createdBy: usuarioA,
    ...extra,
  });

  const crear = (extra: Partial<Movimiento> = {}) =>
    prisma.withTenantContext(tenantA, (tx) => tx.cashMovement.create({ data: movimiento(extra) }));

  /** Los sellos completos de una anulación hecha por `usuario`. */
  const sellos = (usuario: string) => ({
    status: "canceled" as const,
    canceledAt: new Date(),
    canceledBy: usuario,
    cancelReason: "Se capturó dos veces",
  });

  /** Un negocio con su usuario, su sucursal y un turno abierto. */
  const sembrarNegocio = async (nombre: string, sufijo: string) => {
    const tenantId = (await prisma.tenant.create({ data: { name: `${nombre} ${stamp}` } })).id;
    return prisma.withTenantContext(tenantId, async (tx) => {
      const usuario = await tx.user.create({
        data: {
          tenantId,
          email: `cashmov-${stamp}-${sufijo}@example.com`,
          firstName: "Ana",
          lastName: "Pérez",
        },
      });
      const almacen = await tx.warehouse.create({
        data: { tenantId, code: "CEN", name: "Central" },
      });
      const turno = await tx.cashboxSession.create({
        data: {
          folio: `TUR-${randomUUID().slice(0, 8)}`,
          tenantId,
          warehouseId: almacen.id,
          openedBy: usuario.id,
        },
      });
      return { tenantId, usuario: usuario.id, turno: turno.id };
    });
  };

  beforeAll(async () => {
    prisma = new PrismaService(
      new ConfigService<Env, true>({ DATABASE_URL: process.env.DATABASE_URL }),
    );
    await prisma.onModuleInit();
    const a = await sembrarNegocio("CashMov A", "a");
    tenantA = a.tenantId;
    usuarioA = a.usuario;
    turnoA = a.turno;
  });

  afterAll(async () => {
    await prisma.onModuleDestroy();
  });

  describe("lo que sí entra", () => {
    it("un movimiento mínimo nace activo, sin autorización y sin sellos de anulación", async () => {
      const creado = await crear();
      expect(creado).toMatchObject({
        type: "out",
        reason: "safe",
        note: null,
        authorized: false,
        status: "active",
        canceledAt: null,
        canceledBy: null,
        cancelReason: null,
      });
      expect(creado.amount.toFixed(2)).toBe("2000.00");
      expect(creado.createdAt).toBeInstanceOf(Date);
    });

    it.each([
      ["in", "change_fund", null],
      // F10-CASHREASON-09: los espejos de los traslados.
      ["in", "safe", null],
      ["in", "owner", null],
      ["in", "other", "Cambio que trajo el dueño"],
      ["out", "safe", null],
      ["out", "bank_deposit", null],
      ["out", "owner", null],
      ["out", "other", "Pago del garrafón"],
    ] as const)("%s con motivo %s entra", async (type, reason, note) => {
      const creado = await crear({ type, reason, note, amount: "150.50", authorized: true });
      expect(creado).toMatchObject({ type, reason, note, authorized: true });
      expect(creado.amount.toFixed(2)).toBe("150.50");
    });

    it("un movimiento activo se anula con quién, cuándo y por qué, y la fila se queda", async () => {
      const creado = await crear();
      const anulado = await prisma.withTenantContext(tenantA, (tx) =>
        tx.cashMovement.update({ where: { id: creado.id }, data: sellos(usuarioA) }),
      );
      expect(anulado).toMatchObject({
        id: creado.id,
        status: "canceled",
        canceledBy: usuarioA,
        cancelReason: "Se capturó dos veces",
      });
      expect(anulado.canceledAt).toBeInstanceOf(Date);
    });
  });

  describe("el importe es positivo", () => {
    it.each(["0", "-100.00"])("un importe de %s rebota", async (amount) => {
      await expect(crear({ amount })).rejects.toThrow(/cash_movements_amount_check/);
    });
  });

  describe("el motivo corresponde al tipo", () => {
    it.each([
      ["in", "bank_deposit"],
      ["out", "change_fund"],
    ] as const)("%s con motivo %s rebota", async (type, reason) => {
      await expect(crear({ type, reason })).rejects.toThrow(/cash_movements_reason_matches_type/);
    });
  });

  /**
   * Cancelar una venta en efectivo de un turno ya cerrado (2026-12-17): el
   * efectivo sale del turno abierto como un retiro «Devolución de venta»
   * (`sale_refund`), que va siempre con su venta y una sola vez por venta.
   */
  describe("la «Devolución de venta» va con su venta", () => {
    const ventaEnEfectivo = () =>
      prisma.withTenantContext(tenantA, async (tx) => {
        const { warehouseId } = await tx.cashboxSession.findUniqueOrThrow({
          where: { id: turnoA },
          select: { warehouseId: true },
        });
        return tx.sale.create({
          data: {
            tenantId: tenantA,
            folio: `VTA-${randomUUID().slice(0, 12)}`,
            warehouseId,
            cashboxSessionId: turnoA,
            paymentMethod: "cash",
            subtotal: "300.00",
            total: "300.00",
            createdBy: usuarioA,
            payments: {
              create: [
                { tenantId: tenantA, cashboxSessionId: turnoA, method: "cash", amount: "300.00" },
              ],
            },
          },
          select: { id: true },
        });
      });

    it("un retiro «Devolución de venta» con su venta entra", async () => {
      const venta = await ventaEnEfectivo();
      const creado = await crear({ reason: "sale_refund", saleId: venta.id, note: "VTA-1" });
      expect(creado.saleId).toBe(venta.id);
    });

    it("«Devolución de venta» sin venta rebota", async () => {
      await expect(crear({ reason: "sale_refund" })).rejects.toThrow(
        /cash_movements_sale_refund_has_sale/,
      );
    });

    it("otro motivo con venta rebota: la venta solo va con la devolución", async () => {
      const venta = await ventaEnEfectivo();
      await expect(crear({ reason: "safe", saleId: venta.id })).rejects.toThrow(
        /cash_movements_sale_refund_has_sale/,
      );
    });

    it("una entrada «Devolución de venta» rebota: solo sale", async () => {
      const venta = await ventaEnEfectivo();
      await expect(crear({ type: "in", reason: "sale_refund", saleId: venta.id })).rejects.toThrow(
        /cash_movements_reason_matches_type/,
      );
    });

    it("una venta se devuelve una sola vez: `sale_id` es único", async () => {
      const venta = await ventaEnEfectivo();
      await crear({ reason: "sale_refund", saleId: venta.id });
      await expect(crear({ reason: "sale_refund", saleId: venta.id })).rejects.toThrow(
        // Con el adaptador de Postgres, Prisma no dice el campo: «(not available)».
        /Unique constraint failed/,
      );
    });
  });

  describe("«Otro» exige nota", () => {
    it.each([
      ["in", null],
      ["out", null],
      ["out", ""],
      ["in", "   "],
    ] as const)("%s con motivo other y nota %p rebota", async (type, note) => {
      await expect(crear({ type, reason: "other", note })).rejects.toThrow(
        /cash_movements_other_needs_note/,
      );
    });
  });

  /**
   * F10-CASHREASON-05 — un movimiento puede llevar como motivo una categoría
   * del catálogo de Gastos; con ella, la nota ya no hace falta.
   *
   * F10-CASHCAT-01 — la categoría va en entradas Y retiros, con cualquier
   * motivo (los ocho fijos ya son categorías sembradas): la migración
   * `f10_cashcat_cash_out_and_seed` borró `cash_movements_category_only_other_in`.
   * El motivo sigue correspondiendo al tipo, con o sin categoría.
   */
  describe("el motivo del catálogo (F10-CASHREASON-05, F10-CASHCAT-01)", () => {
    let abono: string;

    beforeAll(async () => {
      abono = await prisma.withTenantContext(tenantA, async (tx) => {
        const categoria = await tx.expenseCategory.create({
          data: {
            tenantId: tenantA,
            code: `abono_${stamp}`,
            name: "Abono de un cliente",
            kind: "cash_in",
            cashboxEnabled: true,
          },
        });
        return categoria.id;
      });
    });

    it.each([
      ["out", "other", "Pago del garrafón"],
      ["out", "safe", null],
      ["out", "bank_deposit", null],
      ["in", "change_fund", null],
      ["in", "owner", null],
    ] as const)("una categoría en %s con motivo %s entra", async (type, reason, note) => {
      const creado = await crear({ type, reason, note, categoryId: abono });
      expect(creado).toMatchObject({ type, reason, note, categoryId: abono });
    });

    it("un retiro «Otro» con categoría y sin nota entra: la categoría dice el motivo", async () => {
      const creado = await crear({ type: "out", reason: "other", note: null, categoryId: abono });
      expect(creado).toMatchObject({ type: "out", reason: "other", note: null, categoryId: abono });
    });

    it.each([
      ["in", "bank_deposit"],
      ["out", "change_fund"],
    ] as const)("con categoría, %s con motivo %s sigue rebotando", async (type, reason) => {
      await expect(crear({ type, reason, categoryId: abono })).rejects.toThrow(
        /cash_movements_reason_matches_type/,
      );
    });

    it("el CHECK que limitaba la categoría a una entrada «Otro» ya no existe", async () => {
      const filas = await prisma.$queryRaw<{ conname: string }[]>`
        SELECT conname FROM pg_constraint
         WHERE conrelid = 'cash_movements'::regclass
           AND conname = 'cash_movements_category_only_other_in'`;
      expect(filas).toEqual([]);
    });

    it("una entrada «Otro» con categoría y sin nota entra", async () => {
      const creado = await crear({ type: "in", reason: "other", note: null, categoryId: abono });
      expect(creado).toMatchObject({ type: "in", reason: "other", note: null, categoryId: abono });
    });

    it("«Otro» sin categoría ni nota sigue rebotando, como antes", async () => {
      await expect(
        crear({ type: "in", reason: "other", note: null, categoryId: null }),
      ).rejects.toThrow(/cash_movements_other_needs_note/);
    });

    it("una categoría con movimientos no se borra (FK RESTRICT)", async () => {
      await crear({ type: "in", reason: "other", categoryId: abono });
      await expect(
        prisma.withTenantContext(tenantA, (tx) =>
          tx.expenseCategory.delete({ where: { id: abono } }),
        ),
      ).rejects.toMatchObject({ code: "P2003" });
    });
  });

  /**
   * F10-CASHCAT-03 — `affects_profit` es la COPIA de «Afecta la utilidad» de
   * la categoría al registrar el movimiento: nace en false, solo un movimiento
   * con categoría la lleva, y la utilidad neta del Panel lee los activos y
   * marcados por fecha con un índice parcial.
   */
  describe("«Afecta la utilidad» en el movimiento (F10-CASHCAT-03)", () => {
    let propia: string;

    beforeAll(async () => {
      propia = await prisma.withTenantContext(tenantA, async (tx) => {
        const categoria = await tx.expenseCategory.create({
          data: {
            tenantId: tenantA,
            code: `renta_cobrada_${stamp}`,
            name: "Renta cobrada",
            kind: "cash_in",
            cashboxEnabled: true,
            affectsProfit: true,
          },
        });
        return categoria.id;
      });
    });

    it("la marca es NOT NULL con false por omisión: un movimiento mínimo nace sin contar", async () => {
      const [columna] = await prisma.$queryRaw<{ nullable: string; omision: string }[]>`
        SELECT is_nullable AS nullable, column_default AS omision
          FROM information_schema.columns
         WHERE table_name = 'cash_movements' AND column_name = 'affects_profit'`;
      expect(columna).toEqual({ nullable: "NO", omision: "false" });
      await expect(crear()).resolves.toMatchObject({ affectsProfit: false, categoryId: null });
    });

    it("marcado sin categoría rebota en el CHECK", async () => {
      await expect(crear({ affectsProfit: true, categoryId: null })).rejects.toThrow(
        /cash_movements_affects_profit_needs_category/,
      );
    });

    it("marcado con categoría entra, en una entrada y en un retiro", async () => {
      await expect(
        crear({ type: "in", reason: "other", categoryId: propia, affectsProfit: true }),
      ).resolves.toMatchObject({ type: "in", categoryId: propia, affectsProfit: true });
      await expect(
        crear({ type: "out", reason: "other", categoryId: propia, affectsProfit: true }),
      ).resolves.toMatchObject({ type: "out", categoryId: propia, affectsProfit: true });
    });

    it("hay un índice parcial por (tenant_id, created_at) de los activos marcados", async () => {
      const indices = await prisma.$queryRaw<{ indexdef: string }[]>`
        SELECT indexdef FROM pg_indexes
         WHERE schemaname = 'public' AND tablename = 'cash_movements'
           AND indexname = 'cash_movements_affects_profit_idx'`;
      expect(indices).toHaveLength(1);
      expect(indices[0]?.indexdef).toContain("(tenant_id, created_at)");
      expect(indices[0]?.indexdef).toMatch(/WHERE \(affects_profit AND \(status = 'active'/);
    });
  });

  describe("la anulación es coherente", () => {
    it.each<[string, (usuario: string) => Partial<Movimiento>]>([
      ["anulado sin ningún sello", () => ({ status: "canceled" })],
      ["anulado sin motivo", (u) => ({ ...sellos(u), cancelReason: null })],
      ["anulado sin quién", (u) => ({ ...sellos(u), canceledBy: null })],
      ["anulado sin cuándo", (u) => ({ ...sellos(u), canceledAt: null })],
      ["anulado con un motivo en blanco", (u) => ({ ...sellos(u), cancelReason: "   " })],
      ["activo con fecha de anulación", () => ({ canceledAt: new Date() })],
      ["activo con quién anuló", (u) => ({ canceledBy: u })],
      ["activo con motivo de anulación", () => ({ cancelReason: "No debería estar" })],
    ])("%s rebota", async (_caso, extra) => {
      await expect(crear(extra(usuarioA))).rejects.toThrow(/cash_movements_canceled_coherent/);
    });

    it("anular sin motivo rebota también en un UPDATE", async () => {
      const creado = await crear();
      await expect(
        prisma.withTenantContext(tenantA, (tx) =>
          tx.cashMovement.update({
            where: { id: creado.id },
            data: { ...sellos(usuarioA), cancelReason: null },
          }),
        ),
      ).rejects.toThrow(/cash_movements_canceled_coherent/);
    });
  });

  describe("el turno y sus movimientos", () => {
    it("un turno con movimientos no se borra (FK RESTRICT)", async () => {
      await crear();
      await expect(
        prisma.withTenantContext(tenantA, (tx) =>
          tx.cashboxSession.delete({ where: { id: turnoA } }),
        ),
      ).rejects.toMatchObject({ code: "P2003" });
    });

    it("hay un índice por (tenant_id, cashbox_session_id)", async () => {
      const indices = await prisma.$queryRaw<{ indexdef: string }[]>`
        SELECT indexdef FROM pg_indexes
         WHERE schemaname = 'public' AND tablename = 'cash_movements'
           AND indexname = 'cash_movements_tenant_id_cashbox_session_id_idx'`;
      expect(indices).toHaveLength(1);
      expect(indices[0]?.indexdef).toContain("(tenant_id, cashbox_session_id)");
    });
  });

  /**
   * La purga (skill sellpoint-delete-tenant): `purge_tenant()` y el teardown
   * de las pruebas borran por la columna `tenant_id` de toda tabla BASE, con
   * las FK apagadas. Esta tabla tiene que estar en esa búsqueda, y un negocio
   * de pruebas con movimientos tiene que irse entero.
   */
  describe("la purga de un negocio de pruebas", () => {
    it("cash_movements es una tabla BASE con tenant_id: la encuentran la purga y el teardown", async () => {
      const filas = await prisma.$queryRaw<{ table_name: string }[]>`
        SELECT c.table_name::text AS table_name FROM information_schema.columns c
        JOIN information_schema.tables t
          ON t.table_schema = c.table_schema AND t.table_name = c.table_name
        WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id'
          AND t.table_type = 'BASE TABLE' AND c.table_name = 'cash_movements'`;
      expect(filas).toEqual([{ table_name: "cash_movements" }]);
    });

    it("un negocio desactivado con movimientos activos y anulados se purga entero", async () => {
      const p = await sembrarNegocio("CashMov Purga", "p");
      await prisma.withTenantContext(p.tenantId, async (tx) => {
        const base = {
          tenantId: p.tenantId,
          cashboxSessionId: p.turno,
          createdBy: p.usuario,
        };
        await tx.cashMovement.create({
          data: { ...base, type: "in", reason: "change_fund", amount: "500.00" },
        });
        await tx.cashMovement.create({
          data: {
            ...base,
            type: "out",
            reason: "owner",
            amount: "300.00",
            ...sellos(p.usuario),
          },
        });
      });
      await prisma.tenant.update({
        where: { id: p.tenantId },
        data: { suspendedAt: new Date("2026-08-01T00:00:00Z"), suspendedReason: "Pruebas" },
      });

      await asAppRole((tx) => tx.$queryRaw`SELECT purge_tenant(${p.tenantId}::uuid)`);

      expect(await prisma.tenant.findUnique({ where: { id: p.tenantId } })).toBeNull();
      const quedan = await prisma.withTenantContext(p.tenantId, (tx) =>
        Promise.all([
          tx.cashMovement.count({ where: { tenantId: p.tenantId } }),
          tx.cashboxSession.count({ where: { tenantId: p.tenantId } }),
        ]),
      );
      expect(quedan).toEqual([0, 0]);
      // Los movimientos del negocio que sigue vivo no se tocan.
      const deA = await prisma.withTenantContext(tenantA, (tx) =>
        tx.cashMovement.count({ where: { tenantId: tenantA } }),
      );
      expect(deA).toBeGreaterThan(0);
    });
  });
});
