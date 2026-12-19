import { randomUUID } from "node:crypto";
import { ConfigService } from "@nestjs/config";
import { shortName } from "@sellpoint/shared";
import { Redis } from "ioredis";
import { hoyDelNegocio } from "../../common/business-today";
import type { Env } from "../../config/env.schema";
import { Prisma } from "../../generated/prisma/client";
import { Argon2Hasher } from "../../infrastructure/crypto/argon2.hasher";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";
import { createRedisClient } from "../../infrastructure/redis/redis.module";
import { AuditService } from "../audit/audit.service";
import type { AuthUser } from "../auth/types/auth-user";
import { AuthorizationCodeService } from "../pos/authorization-code.service";
import { CashDrawerGuardService } from "../pos/cash-drawer-guard.service";
import { CashMovementsService } from "../pos/cash-movements.service";
import { CashboxService } from "../pos/cashbox.service";
import { listExpensesQuerySchema } from "./dto/expense.dto";
import type {
  CreateCashboxEntryDto,
  CreateCashboxPaymentDto,
  CreateCashboxWithdrawalDto,
} from "./dto/expense-cashbox.dto";
import { ExpenseCategoriesService } from "./expense-categories.service";
import { ExpensesService } from "./expenses.service";

/**
 * Integration (Postgres y Redis reales) — F10-CASHREASON-04: el cajero paga
 * desde la caja con una categoría de gasto que el dueño marcó.
 *
 * Lo que fija:
 *  - un pago es un GASTO (pagado, en efectivo, del turno del cajero) y nunca
 *    un movimiento de efectivo: el esperado lo resta una sola vez;
 *  - el total es el efectivo que salió, sin impuesto, aunque el negocio lo
 *    cobre aparte;
 *  - las mismas protecciones que un retiro: el código del negocio, el turno
 *    tomado con `FOR UPDATE` y no dejar el cajón debajo de cero;
 *  - solo categorías de gasto activas y marcadas; de otro negocio, 404;
 *  - la misma llave (`Idempotency-Key`) devuelve el mismo gasto: un doble
 *    clic no gasta dos folios ni resta dos veces.
 */
describe("Pagar desde la caja (F10-CASHREASON-04)", () => {
  let prisma: PrismaService;
  let redis: Redis;
  let cashbox: CashboxService;
  let service: ExpensesService;
  let categories: ExpenseCategoriesService;
  let movimientos: CashMovementsService;
  const hasher = new Argon2Hasher();
  const TODO = { warehouseIds: "all" as const };
  const META = { ip: "127.0.0.1", userAgent: "jest" };
  const stamp = Date.now();

  type Negocio = {
    tenantId: string;
    almacenId: string;
    hielo: string;
    renta: string;
    apagada: string;
    abono: string;
  };

  /**
   * Un negocio en CDMX con su sucursal y cuatro categorías: «Hielo» (de gasto
   * y marcada), «Renta» (de gasto, sin marcar), «Apagada» (marcada pero
   * inactiva) y «Abono de un cliente» (de entrada).
   */
  async function negocioNuevo(opciones: { codigo?: string; taxMode?: "excluded" } = {}) {
    const tenantId = (
      await prisma.tenant.create({
        data: {
          name: `CashPay ${stamp} ${randomUUID().slice(0, 6)}`,
          timezone: "America/Mexico_City",
          ...(opciones.taxMode !== undefined && { taxMode: opciones.taxMode }),
          ...(opciones.codigo !== undefined && {
            discountCodeHash: await hasher.hash(opciones.codigo),
            discountCodeSetAt: new Date(),
          }),
        },
      })
    ).id;
    return prisma.withTenantContext(tenantId, async (tx): Promise<Negocio> => {
      const almacenId = (
        await tx.warehouse.create({ data: { tenantId, code: "CEN", name: "Central" } })
      ).id;
      const categoria = async (data: Record<string, unknown>) =>
        (
          await tx.expenseCategory.create({
            data: { tenantId, code: `c_${randomUUID().slice(0, 8)}`, name: "X", ...data },
          })
        ).id;
      return {
        tenantId,
        almacenId,
        hielo: await categoria({ name: "Hielo", cashboxEnabled: true }),
        renta: await categoria({ name: "Renta" }),
        apagada: await categoria({ name: "Apagada", cashboxEnabled: true, isActive: false }),
        abono: await categoria({
          name: "Abono de un cliente",
          kind: "cash_in",
          cashboxEnabled: true,
        }),
      };
    });
  }

  /** Un cajero (solo `pos:sell`) con su turno abierto y el fondo que se pida. */
  async function cajeroConTurno(negocio: Negocio, fondo = 500) {
    const cajero = await cajeroSinTurno(negocio);
    const turno = await cashbox.open(cajero, TODO, {
      warehouseId: negocio.almacenId,
      openingCash: fondo,
    });
    return { cajero, turno };
  }

  async function cajeroSinTurno(negocio: Negocio): Promise<AuthUser> {
    const usuario = await prisma.withTenantContext(negocio.tenantId, (tx) =>
      tx.user.create({
        data: {
          tenantId: negocio.tenantId,
          email: `cajero-${randomUUID()}@example.com`,
          firstName: "Luis",
          lastName: "Cajero",
        },
      }),
    );
    return {
      userId: usuario.id,
      tenantId: negocio.tenantId,
      permissions: ["pos:sell"],
      locale: "es",
    };
  }

  const pagar = (
    cajero: AuthUser,
    dto: Partial<CreateCashboxPaymentDto> & { categoryId: string },
    llave: string = randomUUID(),
  ) => service.createFromCashbox(cajero, { amount: 80, ...dto }, llave, META);

  /** El esperado del turno abierto del cajero, con la MISMA cuenta que el cierre. */
  async function esperado(cajero: AuthUser): Promise<string> {
    const turno = await cashbox.current(cajero);
    if (turno === null) throw new Error("el cajero no tiene turno abierto");
    return prisma.withTenantContext(
      cajero.tenantId,
      async (tx) => (await cashbox.arqueo(tx, cajero.tenantId, turno)).expectedCash,
    );
  }

  const gastos = (tenantId: string) =>
    prisma.withTenantContext(tenantId, (tx) => tx.expense.findMany({ where: { tenantId } }));

  beforeAll(async () => {
    prisma = new PrismaService(
      new ConfigService<Env, true>({ DATABASE_URL: process.env.DATABASE_URL }),
    );
    await prisma.onModuleInit();
    redis = new Redis(process.env.REDIS_URL as string);
    cashbox = new CashboxService(prisma);
    const audit = new AuditService();
    const codigo = new AuthorizationCodeService(hasher, redis);
    const drawer = new CashDrawerGuardService(prisma, cashbox, codigo);
    movimientos = new CashMovementsService(prisma, cashbox, codigo, audit);
    service = new ExpensesService(prisma, audit, cashbox, drawer, redis, movimientos);
    categories = new ExpenseCategoriesService(prisma, audit);
  });

  afterAll(async () => {
    await redis.quit();
    await prisma.onModuleDestroy();
  });

  it("un pago de $80 resta $80 del esperado: es un gasto pagado del turno y NO un movimiento", async () => {
    const negocio = await negocioNuevo();
    const { cajero, turno } = await cajeroConTurno(negocio, 500);

    const pago = await pagar(cajero, { categoryId: negocio.hielo });

    expect(Object.keys(pago)).toEqual([
      "id",
      "folio",
      "amount",
      "description",
      "category",
      "createdAt",
      "createdBy",
      "status",
      "cancelable",
    ]);
    expect(pago).toMatchObject({
      folio: "GAS-000001",
      amount: "80",
      description: "Hielo",
      category: { id: negocio.hielo, name: "Hielo" },
      createdBy: { id: cajero.userId, name: shortName({ firstName: "Luis", lastName: "Cajero" }) },
      status: "active",
      cancelable: true,
    });
    expect(await esperado(cajero)).toBe("420");

    const [fila] = await gastos(negocio.tenantId);
    const hoy = await prisma.withTenantContext(negocio.tenantId, (tx) =>
      hoyDelNegocio(tx, negocio.tenantId),
    );
    expect(fila).toMatchObject({
      id: pago.id,
      status: "active",
      paymentStatus: "paid",
      paymentMethod: "cash",
      cashboxSessionId: turno.id,
      warehouseId: negocio.almacenId,
      categoryId: negocio.hielo,
      taxGroupCode: null,
      createdBy: cajero.userId,
    });
    expect(fila?.expenseDate.toISOString().slice(0, 10)).toBe(hoy);
    expect(fila?.paidAt).not.toBeNull();
    const [movimientos, bitacora] = await prisma.withTenantContext(negocio.tenantId, (tx) =>
      Promise.all([
        tx.cashMovement.count({ where: { tenantId: negocio.tenantId } }),
        tx.auditLog.findMany({ where: { tenantId: negocio.tenantId, resourceId: pago.id } }),
      ]),
    );
    expect(movimientos).toBe(0);
    expect(bitacora).toHaveLength(1);
    expect(bitacora[0]).toMatchObject({
      action: "expenses.create",
      after: expect.objectContaining({
        source: "cashbox",
        total: "80",
        cashboxSessionId: turno.id,
      }),
    });

    // Con nota, la descripción es la nota.
    const conNota = await pagar(cajero, {
      categoryId: negocio.hielo,
      amount: 20,
      note: " Dos bolsas ",
    });
    expect(conNota).toMatchObject({ description: "Dos bolsas", folio: "GAS-000002" });
    expect(await esperado(cajero)).toBe("400");
  });

  it("el total es el efectivo que salió: 80 aunque el negocio cobre el impuesto aparte", async () => {
    const negocio = await negocioNuevo({ taxMode: "excluded" });
    await prisma.withTenantContext(negocio.tenantId, async (tx) => {
      const grupo = await tx.taxGroup.create({
        data: { tenantId: negocio.tenantId, code: "VAT16", name: "IVA 16 %", isDefault: true },
      });
      await tx.taxRate.create({
        data: {
          tenantId: negocio.tenantId,
          taxGroupId: grupo.id,
          code: "IVA",
          name: "IVA",
          rate: new Prisma.Decimal(16),
        },
      });
    });
    const { cajero } = await cajeroConTurno(negocio, 500);

    const pago = await pagar(cajero, { categoryId: negocio.hielo, amount: 80 });

    expect(pago.amount).toBe("80");
    const [fila] = await gastos(negocio.tenantId);
    expect(fila?.total.toString()).toBe("80");
    expect(fila?.taxAmount.toString()).toBe("0");
    expect(fila?.taxGroupCode).toBeNull();
    expect(fila?.taxRates).toEqual([]);
    expect(await esperado(cajero)).toBe("420");
  });

  it("si no alcanza, 422 con lo que hay y no se gasta folio; la misma llave sirve para reintentar", async () => {
    const negocio = await negocioNuevo();
    const { cajero } = await cajeroConTurno(negocio, 50);
    const llave = randomUUID();

    await expect(
      pagar(cajero, { categoryId: negocio.hielo, amount: 80 }, llave),
    ).rejects.toMatchObject({
      status: 422,
      response: { message: "pos.cash_out_exceeds_drawer", args: { available: "$50.00" } },
    });
    expect(await gastos(negocio.tenantId)).toHaveLength(0);

    // El diálogo sigue abierto con su llave: corregir el importe y reintentar pasa.
    const pago = await pagar(cajero, { categoryId: negocio.hielo, amount: 50 }, llave);
    expect(pago.folio).toBe("GAS-000001");
    expect(await esperado(cajero)).toBe("0");
  });

  it("solo con una categoría de gasto activa y marcada: si no, 422; la de otro negocio, 404", async () => {
    const negocio = await negocioNuevo();
    const otro = await negocioNuevo();
    const { cajero } = await cajeroConTurno(negocio, 500);

    for (const categoryId of [negocio.renta, negocio.apagada, negocio.abono]) {
      await expect(pagar(cajero, { categoryId })).rejects.toMatchObject({
        status: 422,
        response: { message: "expenses.category_not_for_cashbox" },
      });
    }
    await expect(pagar(cajero, { categoryId: otro.hielo })).rejects.toMatchObject({
      status: 404,
      response: { message: "expenses.category_not_found" },
    });
    expect(await gastos(negocio.tenantId)).toHaveLength(0);
    expect(await esperado(cajero)).toBe("500");
  });

  it("con código en el negocio: sin mandarlo es 422, equivocado 403, y el bueno paga", async () => {
    const negocio = await negocioNuevo({ codigo: "4321" });
    const { cajero } = await cajeroConTurno(negocio, 500);

    await expect(pagar(cajero, { categoryId: negocio.hielo })).rejects.toMatchObject({
      status: 422,
      response: { message: "pos.cash_movement_code_required" },
    });
    await expect(pagar(cajero, { categoryId: negocio.hielo, code: "9999" })).rejects.toMatchObject({
      status: 403,
      response: { message: "pos.discount_code_invalid" },
    });
    expect(await gastos(negocio.tenantId)).toHaveLength(0);

    await expect(pagar(cajero, { categoryId: negocio.hielo, code: "4321" })).resolves.toMatchObject(
      {
        amount: "80",
      },
    );
    expect(await gastos(negocio.tenantId)).toHaveLength(1);
  });

  it("la repetida con la misma llave devuelve el mismo gasto y no crea otro, también si llegan juntas", async () => {
    const negocio = await negocioNuevo();
    const { cajero } = await cajeroConTurno(negocio, 500);
    const llave = randomUUID();

    const primero = await pagar(cajero, { categoryId: negocio.hielo }, llave);
    const repetido = await pagar(cajero, { categoryId: negocio.hielo }, llave);
    expect(repetido).toEqual(primero);
    expect(await gastos(negocio.tenantId)).toHaveLength(1);
    expect(await esperado(cajero)).toBe("420");

    // El doble clic de verdad: las dos al mismo tiempo, con otra llave.
    const otra = randomUUID();
    const [a, b] = await Promise.all([
      pagar(cajero, { categoryId: negocio.hielo }, otra),
      pagar(cajero, { categoryId: negocio.hielo }, otra),
    ]);
    expect(a.id).toBe(b.id);
    expect(await gastos(negocio.tenantId)).toHaveLength(2);
    expect(await esperado(cajero)).toBe("340");
  });

  it("si Redis no responde, el pago se registra igual, sin la llave contra el doble clic (F10-SEC2-05)", async () => {
    const negocio = await negocioNuevo();
    const { cajero } = await cajeroConTurno(negocio, 500);
    // El cliente de producción apuntando a un puerto sin nadie: Redis detenido.
    const caido = createRedisClient("redis://127.0.0.1:1");
    const codigo = new AuthorizationCodeService(hasher, caido);
    const sinRedis = new ExpensesService(
      prisma,
      new AuditService(),
      cashbox,
      new CashDrawerGuardService(prisma, cashbox, codigo),
      caido,
      movimientos,
    );
    try {
      const inicio = Date.now();
      const pago = await sinRedis.createFromCashbox(
        cajero,
        { amount: 80, categoryId: negocio.hielo },
        randomUUID(),
        META,
      );
      expect(Date.now() - inicio).toBeLessThan(2000);
      expect(pago).toMatchObject({ amount: "80", status: "active" });
      expect(await esperado(cajero)).toBe("420");
    } finally {
      caido.disconnect();
    }
  });

  it("sin turno abierto es 409 pos.no_session y no escribe nada", async () => {
    const negocio = await negocioNuevo();
    const cajero = await cajeroSinTurno(negocio);

    await expect(pagar(cajero, { categoryId: negocio.hielo })).rejects.toMatchObject({
      status: 409,
      response: { message: "pos.no_session" },
    });
    expect(await gastos(negocio.tenantId)).toHaveLength(0);
  });

  /**
   * Dos pagos al mismo tiempo que juntos pasan del cajón. Una transacción
   * aparte toma la fila del FOLIO de gastos: el primer pago llega hasta ahí
   * con el turno ya tomado y la cuenta hecha, y espera. Con el turno tomado,
   * el segundo espera DETRÁS del primero y, cuando entra, el esperado ya trae
   * el primer pago. Sin tomarlo, los dos harían la cuenta con el cajón lleno
   * y el esperado quedaría debajo de cero.
   */
  it("dos pagos simultáneos que juntos pasan del cajón: uno paga y el otro recibe 422", async () => {
    const negocio = await negocioNuevo();
    const { cajero } = await cajeroConTurno(negocio, 200);
    // Un primer pago deja creada la fila del folio de gastos.
    await pagar(cajero, { categoryId: negocio.hielo, amount: 20 });

    const bloqueo = await tomarFolioDeGastos(negocio.tenantId);
    const a = pagar(cajero, { categoryId: negocio.hielo, amount: 100 });
    const b = pagar(cajero, { categoryId: negocio.hielo, amount: 100 });
    const [primero] = await esperarEnFila([bloqueo.pid], 1);
    await esperarEnFila([bloqueo.pid, primero as number], 1);
    bloqueo.soltar();

    const resultados = await Promise.allSettled([a, b]);
    expect(resultados.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rechazo = resultados.find((r) => r.status === "rejected");
    expect(rechazo?.status === "rejected" && rechazo.reason).toMatchObject({
      status: 422,
      response: { message: "pos.cash_out_exceeds_drawer" },
    });
    expect(await esperado(cajero)).toBe("80");
  });

  it("las categorías de la caja: de cada clase, solo las activas y con «Desde la caja» (F10-CASHCAT-01)", async () => {
    const negocio = await negocioNuevo();
    await prisma.withTenantContext(negocio.tenantId, async (tx) => {
      await tx.expenseCategory.create({
        data: {
          tenantId: negocio.tenantId,
          code: "agua_garrafon",
          name: "Agua de garrafón",
          cashboxEnabled: true,
          sortOrder: 5,
        },
      });
      await tx.expenseCategory.create({
        data: { tenantId: negocio.tenantId, code: "gas", name: "Gas", cashboxEnabled: true },
      });
      await tx.expenseCategory.create({
        data: {
          tenantId: negocio.tenantId,
          code: "prestamo",
          name: "Préstamo",
          kind: "cash_in",
          cashboxEnabled: true,
          isActive: false,
        },
      });
      // F10-CASHCAT-01: una de entrada sin la marca ya no llega a la caja, y
      // las de retiro van en su propia lista.
      await tx.expenseCategory.create({
        data: { tenantId: negocio.tenantId, code: "socio", name: "Socio", kind: "cash_in" },
      });
      await tx.expenseCategory.create({
        data: {
          tenantId: negocio.tenantId,
          code: "tanda",
          name: "Pago de la tanda",
          kind: "cash_out",
          cashboxEnabled: true,
        },
      });
    });
    const cajero = await cajeroSinTurno(negocio);

    const lista = await categories.forCashbox(cajero);

    // Manda `sortOrder` y luego `name`: «Gas» y «Hielo» (orden 0) por nombre,
    // y «Agua de garrafón» (orden 5) al final aunque por nombre iría primero.
    expect(lista.payments.map((c) => c.name)).toEqual(["Gas", "Hielo", "Agua de garrafón"]);
    expect(lista.entries.map((c) => c.name)).toEqual(["Abono de un cliente"]);
    expect(lista.withdrawals.map((c) => [c.name, c.needsNote])).toEqual([
      ["Pago de la tanda", false],
    ]);
    expect(Object.keys(lista.payments[0] ?? {})).toEqual([
      "id",
      "code",
      "name",
      "needsNote",
      "affectsProfit",
    ]);
  });

  /**
   * F10-CASHREASON-05 — la entrada con motivo del catálogo: una categoría de
   * entrada de efectivo, activa y del negocio. Es un movimiento de efectivo y
   * nunca un gasto: sube el esperado y no aparece en Gastos.
   */
  describe("la entrada con motivo del catálogo (F10-CASHREASON-05)", () => {
    const registrarEntrada = (
      cajero: AuthUser,
      dto: Partial<CreateCashboxEntryDto> & { categoryId: string },
    ) => service.createEntryFromCashbox(cajero, { amount: 200, ...dto }, META);

    it("la entrada sube el esperado: un movimiento «Otro» con su categoría, sin código", async () => {
      // Con código en el negocio: una entrada no lo pide.
      const negocio = await negocioNuevo({ codigo: "4321" });
      const { cajero, turno } = await cajeroConTurno(negocio, 500);

      const entrada = await registrarEntrada(cajero, { categoryId: negocio.abono });

      expect(entrada).toMatchObject({
        type: "in",
        reason: "other",
        amount: "200",
        note: null,
        authorized: false,
        status: "active",
        createdBy: { id: cajero.userId },
        category: { id: negocio.abono, name: "Abono de un cliente" },
      });
      expect(await esperado(cajero)).toBe("700");
      const [fila] = await prisma.withTenantContext(negocio.tenantId, (tx) =>
        tx.cashMovement.findMany({ where: { tenantId: negocio.tenantId } }),
      );
      expect(fila).toMatchObject({
        id: entrada.id,
        cashboxSessionId: turno.id,
        categoryId: negocio.abono,
        type: "in",
        reason: "other",
      });
      const bitacora = await prisma.withTenantContext(negocio.tenantId, (tx) =>
        tx.auditLog.findMany({ where: { tenantId: negocio.tenantId, resourceId: entrada.id } }),
      );
      expect(bitacora).toHaveLength(1);
      expect(bitacora[0]).toMatchObject({
        action: "pos.cash_movement.create",
        after: expect.objectContaining({ categoryId: negocio.abono, type: "in" }),
      });

      // Con nota, la nota se guarda tal cual llega, recortada.
      const conNota = await registrarEntrada(cajero, {
        categoryId: negocio.abono,
        amount: 50,
        note: " Pedido 12 ",
      });
      expect(conNota).toMatchObject({ note: "Pedido 12", amount: "50" });
      expect(await esperado(cajero)).toBe("750");
    });

    it("no crea un gasto ni aparece en Gastos", async () => {
      const negocio = await negocioNuevo();
      const { cajero } = await cajeroConTurno(negocio, 500);
      const dueno: AuthUser = { ...cajero, permissions: ["expenses:read"] };

      await registrarEntrada(cajero, { categoryId: negocio.abono });

      expect(await gastos(negocio.tenantId)).toHaveLength(0);
      const lista = await service.list(dueno, TODO, listExpensesQuerySchema.parse({}));
      expect(lista).toMatchObject({ rows: [], total: 0 });
    });

    it("una categoría de gasto, o una de entrada inactiva → 422; la de otro negocio → 404; nada se registra", async () => {
      const negocio = await negocioNuevo();
      const otro = await negocioNuevo();
      const { cajero } = await cajeroConTurno(negocio, 500);
      const apagada = await prisma.withTenantContext(negocio.tenantId, async (tx) => {
        const categoria = await tx.expenseCategory.create({
          data: {
            tenantId: negocio.tenantId,
            code: "prestamo",
            name: "Préstamo",
            kind: "cash_in",
            cashboxEnabled: true,
            isActive: false,
          },
        });
        return categoria.id;
      });

      for (const categoryId of [negocio.hielo, negocio.renta, apagada]) {
        await expect(registrarEntrada(cajero, { categoryId })).rejects.toMatchObject({
          status: 422,
          response: { message: "expenses.category_not_for_cashbox" },
        });
      }
      await expect(registrarEntrada(cajero, { categoryId: otro.abono })).rejects.toMatchObject({
        status: 404,
        response: { message: "expenses.category_not_found" },
      });
      const movimientos = await prisma.withTenantContext(negocio.tenantId, (tx) =>
        tx.cashMovement.count({ where: { tenantId: negocio.tenantId } }),
      );
      expect(movimientos).toBe(0);
      expect(await esperado(cajero)).toBe("500");
    });

    it("sin turno abierto es 409 pos.no_session y no registra nada", async () => {
      const negocio = await negocioNuevo();
      const cajero = await cajeroSinTurno(negocio);

      await expect(registrarEntrada(cajero, { categoryId: negocio.abono })).rejects.toMatchObject({
        status: 409,
        response: { message: "pos.no_session" },
      });
      const movimientos = await prisma.withTenantContext(negocio.tenantId, (tx) =>
        tx.cashMovement.count({ where: { tenantId: negocio.tenantId } }),
      );
      expect(movimientos).toBe(0);
    });
  });

  /**
   * F10-CASHCAT-03 — «Afecta la utilidad» viaja de la categoría al movimiento
   * al registrarlo: el movimiento guarda una COPIA, así que desmarcar la
   * categoría después no cambia lo que ya se registró (cuenta desde que se
   * marca). La lista fija de la caja (sin categoría) siempre guarda false. El
   * cajero no ve la marca: la fila del movimiento no la trae.
   */
  describe("«Afecta la utilidad» en el movimiento (F10-CASHCAT-03)", () => {
    const registrarEntrada = (
      cajero: AuthUser,
      dto: Partial<CreateCashboxEntryDto> & { categoryId: string },
    ) => service.createEntryFromCashbox(cajero, { amount: 200, ...dto }, META);
    const registrarRetiro = (
      cajero: AuthUser,
      dto: Partial<CreateCashboxWithdrawalDto> & { categoryId: string },
    ) => service.createWithdrawalFromCashbox(cajero, { amount: 80, ...dto }, META);
    /** Lo guardado de cada movimiento, directo en la tabla: la fila de la caja no lo muestra. */
    const guardados = (tenantId: string, ids: string[]) =>
      prisma.withTenantContext(tenantId, async (tx) =>
        (
          await tx.cashMovement.findMany({
            where: { tenantId, id: { in: ids } },
            select: { id: true, affectsProfit: true },
          })
        )
          .sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id))
          .map((f) => f.affectsProfit),
      );
    const bitacoraDe = (tenantId: string, id: string) =>
      prisma.withTenantContext(tenantId, (tx) =>
        tx.auditLog.findFirstOrThrow({
          where: { tenantId, resourceId: id, action: "pos.cash_movement.create" },
          select: { after: true },
        }),
      );
    /** Una propia de entrada y una de retiro, de la caja y marcadas. */
    const marcadas = (tenantId: string) =>
      prisma.withTenantContext(tenantId, async (tx) => {
        const crear = async (name: string, kind: "cash_in" | "cash_out") =>
          (
            await tx.expenseCategory.create({
              data: {
                tenantId,
                code: `u_${randomUUID().slice(0, 8)}`,
                name,
                kind,
                cashboxEnabled: true,
                affectsProfit: true,
              },
            })
          ).id;
        return {
          entrada: await crear("Renta cobrada", "cash_in"),
          retiro: await crear("Préstamo a un empleado", "cash_out"),
        };
      });

    it("una entrada y un retiro con categoría marcada guardan true; desmarcarla después no los cambia", async () => {
      const negocio = await negocioNuevo();
      const { cajero } = await cajeroConTurno(negocio, 500);
      const categoria = await marcadas(negocio.tenantId);

      const entrada = await registrarEntrada(cajero, { categoryId: categoria.entrada });
      const retiro = await registrarRetiro(cajero, { categoryId: categoria.retiro });

      expect(await guardados(negocio.tenantId, [entrada.id, retiro.id])).toEqual([true, true]);
      // El cajero no ve la marca: la fila de la caja no la trae.
      expect(entrada).not.toHaveProperty("affectsProfit");
      expect(retiro).not.toHaveProperty("affectsProfit");
      expect((await bitacoraDe(negocio.tenantId, entrada.id)).after).toMatchObject({
        type: "in",
        categoryId: categoria.entrada,
        affectsProfit: true,
      });
      expect((await bitacoraDe(negocio.tenantId, retiro.id)).after).toMatchObject({
        type: "out",
        categoryId: categoria.retiro,
        affectsProfit: true,
      });
      // Lo demás del movimiento, como siempre: el esperado sube 200 y baja 80.
      expect(await esperado(cajero)).toBe("620");

      // El dueño desmarca las dos categorías: lo ya registrado conserva true…
      for (const id of [categoria.entrada, categoria.retiro]) {
        await categories.update(cajero, id, { affectsProfit: false }, META);
      }
      expect(await guardados(negocio.tenantId, [entrada.id, retiro.id])).toEqual([true, true]);
      // …y lo que se registre desde ahora ya no cuenta.
      const despues = await registrarEntrada(cajero, { categoryId: categoria.entrada });
      const retiroDespues = await registrarRetiro(cajero, { categoryId: categoria.retiro });
      expect(await guardados(negocio.tenantId, [despues.id, retiroDespues.id])).toEqual([
        false,
        false,
      ]);
      expect((await bitacoraDe(negocio.tenantId, despues.id)).after).toMatchObject({
        affectsProfit: false,
      });
    });

    it("con una categoría sin marcar, el movimiento guarda false", async () => {
      const negocio = await negocioNuevo();
      const { cajero } = await cajeroConTurno(negocio, 500);

      const entrada = await registrarEntrada(cajero, { categoryId: negocio.abono });

      expect(await guardados(negocio.tenantId, [entrada.id])).toEqual([false]);
      expect((await bitacoraDe(negocio.tenantId, entrada.id)).after).toMatchObject({
        affectsProfit: false,
      });
    });

    it("la lista fija de la caja (sin categoría) siempre guarda false, en una entrada y en un retiro", async () => {
      const negocio = await negocioNuevo();
      const { cajero } = await cajeroConTurno(negocio, 500);

      const entrada = await movimientos.create(
        cajero,
        { type: "in", reason: "change_fund", amount: 100 },
        META,
      );
      const retiro = await movimientos.create(
        cajero,
        { type: "out", reason: "safe", amount: 50 },
        META,
      );

      expect(await guardados(negocio.tenantId, [entrada.id, retiro.id])).toEqual([false, false]);
      expect(entrada).not.toHaveProperty("affectsProfit");
      expect((await bitacoraDe(negocio.tenantId, retiro.id)).after).toMatchObject({
        type: "out",
        reason: "safe",
        affectsProfit: false,
      });
      expect(await esperado(cajero)).toBe("550");
    });
  });

  /**
   * F10-CASHREASON-06 — el cajero anula SU pago mientras su turno siga
   * abierto: con motivo y sin código, porque anular devuelve el dinero al
   * esperado. El de otro cajero no lo ve (404); con el turno cerrado, el
   * arqueo es un libro cerrado (409).
   */
  describe("el cajero anula su pago (F10-CASHREASON-06)", () => {
    const anular = (cajero: AuthUser, id: string, reason = "Me equivoqué de importe") =>
      service.cancelFromCashbox(cajero, id, { reason }, META);

    it("anular sube el esperado: el pago queda anulado, con quién y por qué, y en la bitácora", async () => {
      // Con código en el negocio: anular no lo pide.
      const negocio = await negocioNuevo({ codigo: "4321" });
      const { cajero } = await cajeroConTurno(negocio, 500);
      const pago = await pagar(cajero, { categoryId: negocio.hielo, code: "4321" });
      expect(await esperado(cajero)).toBe("420");

      const anulado = await anular(cajero, pago.id);

      expect(anulado).toEqual({ ...pago, status: "canceled", cancelable: false });
      expect(await esperado(cajero)).toBe("500");
      const [fila] = await gastos(negocio.tenantId);
      expect(fila).toMatchObject({
        status: "canceled",
        canceledBy: cajero.userId,
        cancelReason: "Me equivoqué de importe",
      });
      expect(fila?.canceledAt).not.toBeNull();
      const bitacora = await prisma.withTenantContext(negocio.tenantId, (tx) =>
        tx.auditLog.findMany({
          where: { tenantId: negocio.tenantId, resourceId: pago.id, action: "expenses.cancel" },
        }),
      );
      expect(bitacora).toHaveLength(1);
      expect(bitacora[0]?.after).toMatchObject({
        status: "canceled",
        reason: "Me equivoqué de importe",
        source: "cashbox",
      });
    });

    it("el pago de otro cajero → 404 y sigue activo", async () => {
      const negocio = await negocioNuevo();
      const { cajero } = await cajeroConTurno(negocio, 500);
      const { cajero: otro } = await cajeroConTurno(negocio, 500);
      const pago = await pagar(cajero, { categoryId: negocio.hielo });

      await expect(anular(otro, pago.id)).rejects.toMatchObject({
        status: 404,
        response: { message: "expenses.not_found" },
      });
      await expect(anular(otro, randomUUID())).rejects.toMatchObject({ status: 404 });
      const [fila] = await gastos(negocio.tenantId);
      expect(fila?.status).toBe("active");
      expect(await esperado(cajero)).toBe("420");
    });

    it("con el turno cerrado → 409 expenses.session_closed y el pago sigue activo", async () => {
      const negocio = await negocioNuevo();
      const { cajero } = await cajeroConTurno(negocio, 500);
      const pago = await pagar(cajero, { categoryId: negocio.hielo });
      await cashbox.close(cajero, { declaredCash: 420 });

      await expect(anular(cajero, pago.id)).rejects.toMatchObject({
        status: 409,
        response: { message: "expenses.session_closed" },
      });
      // Con otro turno abierto, el pago del turno cerrado tampoco se anula.
      await cashbox.open(cajero, TODO, { warehouseId: negocio.almacenId, openingCash: 0 });
      await expect(anular(cajero, pago.id)).rejects.toMatchObject({
        status: 409,
        response: { message: "expenses.session_closed" },
      });
      const [fila] = await gastos(negocio.tenantId);
      expect(fila?.status).toBe("active");
    });

    it("anular dos veces → 409 expenses.already_canceled, también si llegan juntas", async () => {
      const negocio = await negocioNuevo();
      const { cajero } = await cajeroConTurno(negocio, 500);
      const pago = await pagar(cajero, { categoryId: negocio.hielo });
      await anular(cajero, pago.id);

      await expect(anular(cajero, pago.id)).rejects.toMatchObject({
        status: 409,
        response: { message: "expenses.already_canceled" },
      });

      const otro = await pagar(cajero, { categoryId: negocio.hielo, amount: 30 });
      const resultados = await Promise.allSettled([
        anular(cajero, otro.id),
        anular(cajero, otro.id),
      ]);
      expect(resultados.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      const rechazo = resultados.find((r) => r.status === "rejected");
      expect(rechazo?.status === "rejected" && rechazo.reason).toMatchObject({
        status: 409,
        response: { message: "expenses.already_canceled" },
      });
      expect(await esperado(cajero)).toBe("500");
    });

    it("un gasto del turno que no registró él (lo cargó el dueño desde Gastos) → 404", async () => {
      const negocio = await negocioNuevo();
      const { cajero, turno } = await cajeroConTurno(negocio, 500);
      const delDueno = await prisma.withTenantContext(negocio.tenantId, async (tx) => {
        const dueno = await tx.user.create({
          data: {
            tenantId: negocio.tenantId,
            email: `dueno-${randomUUID()}@example.com`,
            firstName: "Ana",
            lastName: "Dueña",
          },
        });
        const gasto = await tx.expense.create({
          data: {
            tenantId: negocio.tenantId,
            folio: "GAS-000099",
            warehouseId: negocio.almacenId,
            expenseDate: new Date("2026-11-29"),
            categoryId: negocio.hielo,
            description: "Hielo del dueño",
            amount: new Prisma.Decimal(40),
            discount: new Prisma.Decimal(0),
            taxRates: [],
            taxAmount: new Prisma.Decimal(0),
            total: new Prisma.Decimal(40),
            taxMode: "included",
            paymentStatus: "paid",
            paymentMethod: "cash",
            paidAt: new Date(),
            cashboxSessionId: turno.id,
            createdBy: dueno.id,
          },
        });
        return gasto.id;
      });

      await expect(anular(cajero, delDueno)).rejects.toMatchObject({ status: 404 });
      expect(await esperado(cajero)).toBe("460");
    });
  });

  /** Toma la fila del folio de gastos del negocio hasta que se llame a `soltar`. */
  async function tomarFolioDeGastos(tenantId: string) {
    let soltar = () => {};
    const suelta = new Promise<void>((resolve) => {
      soltar = resolve;
    });
    let pid = 0;
    const tomada = new Promise<void>((avisar) => {
      void prisma.$transaction(
        async (tx) => {
          await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantId}::text, true)`;
          await tx.$queryRaw`
            SELECT next_value FROM tenant_sequences
             WHERE tenant_id = ${tenantId}::uuid AND key = 'expense' FOR UPDATE`;
          const [fila] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
          pid = fila?.pid ?? 0;
          avisar();
          await suelta;
        },
        { timeout: 20_000 },
      );
    });
    await tomada;
    return { pid, soltar };
  }

  /** Espera hasta que haya `n` conexiones esperando detrás de `pids` (directo o en fila). */
  async function esperarEnFila(pids: number[], n: number): Promise<number[]> {
    for (let vuelta = 0; vuelta < 200; vuelta += 1) {
      const filas = await prisma.$queryRaw<{ pid: number }[]>`
        SELECT pid FROM pg_stat_activity
         WHERE pid <> ALL(${pids}::int[])
           AND pg_blocking_pids(pid) && ${pids}::int[]`;
      if (filas.length >= n) return filas.map((f) => f.pid);
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error("nadie se formó detrás de la fila tomada");
  }
});
