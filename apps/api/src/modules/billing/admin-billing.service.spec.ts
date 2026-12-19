import { AdminBillingService } from "./admin-billing.service";

/**
 * F7-ADMIN-02/05/06 — la vista cross-tenant del dueño.
 *
 * El MRR se calcula desde los PAGOS VIGENTES (period_end en el futuro), no
 * desde los precios de lista: dinero real comprometido, no aspiracional — un
 * trial no aporta MRR y un anual aporta su doceava parte. Y SIEMPRE por
 * moneda: sumar MXN con USD daría un número que no existe.
 */
const TENANT_A = "11111111-1111-1111-1111-111111111111";
const TENANT_B = "22222222-2222-2222-2222-222222222222";

describe("AdminBillingService", () => {
  let tx: {
    tenantSubscription: { findMany: jest.Mock; findUnique: jest.Mock };
    subscriptionPayment: { findMany: jest.Mock };
    tenant: { findMany: jest.Mock };
    tenantDiscount: { findFirst: jest.Mock; findMany: jest.Mock };
    tenantModule: { findMany: jest.Mock };
    stockByWarehouse: { findMany: jest.Mock };
    plan: {
      findUniqueOrThrow: jest.Mock;
      findMany: jest.Mock;
      update: jest.Mock;
      findUnique: jest.Mock;
    };
    planPrice: { upsert: jest.Mock };
  };
  let prisma: {
    withBillingAdminContext: jest.Mock;
    withTenantContext: jest.Mock;
    plan: { findMany: jest.Mock; update: jest.Mock; findUniqueOrThrow: jest.Mock };
    planPrice: { upsert: jest.Mock };
    tenant: { findMany: jest.Mock; findUnique: jest.Mock };
  };
  let service: AdminBillingService;
  let auditService: { record: jest.Mock };

  beforeEach(() => {
    tx = {
      tenantSubscription: { findMany: jest.fn().mockResolvedValue([]), findUnique: jest.fn() },
      subscriptionPayment: { findMany: jest.fn().mockResolvedValue([]) },
      tenant: { findMany: jest.fn().mockResolvedValue([]) },
      tenantDiscount: {
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([]),
      },
      tenantModule: { findMany: jest.fn().mockResolvedValue([]) },
      stockByWarehouse: { findMany: jest.fn().mockResolvedValue([]) },
      plan: {
        findUniqueOrThrow: jest.fn(),
        findMany: jest.fn(),
        update: jest.fn(),
        findUnique: jest.fn(),
      },
      planPrice: { upsert: jest.fn() },
    };
    prisma = {
      withBillingAdminContext: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
      withTenantContext: jest.fn((_t: string, fn: (t: typeof tx) => unknown) => fn(tx)),
      plan: {
        findMany: jest.fn().mockResolvedValue([]),
        update: jest
          .fn()
          .mockImplementation(({ data }) => Promise.resolve({ code: "plus", ...data })),
        findUniqueOrThrow: jest.fn().mockResolvedValue({ code: "free", name: "Free" }),
      },
      planPrice: { upsert: jest.fn() },
      tenant: {
        findMany: jest.fn().mockResolvedValue([]),
        findUnique: jest.fn().mockResolvedValue({ timezone: "America/Mexico_City" }),
      },
    };
    auditService = { record: jest.fn().mockResolvedValue(undefined) };
    // biome-ignore lint/suspicious/noExplicitAny: mocks parciales a propósito
    service = new AdminBillingService(prisma as any, auditService as any);
  });

  describe("listTenants (F7-ADMIN-02)", () => {
    it("lee cross-tenant por la ÚNICA puerta (withBillingAdminContext) y arma la fila del panel", async () => {
      tx.tenantSubscription.findMany.mockResolvedValue([
        {
          tenantId: TENANT_A,
          status: "active",
          billingCycle: "monthly",
          dueAt: new Date("2026-09-06T06:00:00.000Z"),
          plan: { code: "plus", name: "Plus" },
          payments: [{ paidAt: new Date("2026-08-05"), amount: "499.00", currency: "MXN" }],
        },
        {
          tenantId: TENANT_B,
          status: "trialing",
          billingCycle: null,
          dueAt: null,
          plan: { code: "plus", name: "Plus" },
          payments: [],
        },
      ]);
      prisma.tenant.findMany.mockResolvedValue([
        { id: TENANT_A, name: "Acme", country: "MX" },
        { id: TENANT_B, name: "Beta", country: "US" },
      ]);

      const lista = await service.listTenants();

      expect(prisma.withBillingAdminContext).toHaveBeenCalled();
      expect(lista.tenants).toHaveLength(2);
      expect(lista.tenants[0]).toMatchObject({
        tenantId: TENANT_A,
        tenantName: "Acme",
        planCode: "plus",
        status: "active",
        lastPaymentAt: expect.any(Date),
      });
    });

    /**
     * La lista parte de los NEGOCIOS y no de las suscripciones. Al revés
     * —como estaba— los anteriores a la Fase 7 desaparecían del backoffice,
     * que son justo a los que hay que cobrarles (Carlos, 2026-08-29).
     */
    it("un negocio SIN suscripción sale igual, con status `none` sobre el plan free", async () => {
      tx.tenantSubscription.findMany.mockResolvedValue([]);
      prisma.tenant.findMany.mockResolvedValue([{ id: TENANT_A, name: "Viejo", country: null }]);

      const lista = await service.listTenants();

      expect(lista.tenants).toEqual([
        expect.objectContaining({
          tenantId: TENANT_A,
          tenantName: "Viejo",
          status: "none",
          planCode: "free",
          dueAt: null,
          lastPaymentAt: null,
        }),
      ]);
    });

    it("el MRR sale de los pagos VIGENTES, por moneda; el anual aporta su doceava parte", async () => {
      const futuro = new Date("2099-01-01");
      tx.subscriptionPayment.findMany.mockResolvedValue([
        { amount: "499.00", currency: "MXN", billingCycle: "monthly", periodEnd: futuro },
        { amount: "450.00", currency: "USD", billingCycle: "yearly", periodEnd: futuro },
        { amount: "299.00", currency: "MXN", billingCycle: "monthly", periodEnd: futuro },
      ]);

      const lista = await service.listTenants();

      expect(lista.mrrByCurrency).toEqual({ MXN: "798.00", USD: "37.50" });
    });
  });

  /**
   * F10-BIZTYPE-04 — el tipo de negocio va en cada fila y la lista se filtra
   * por él (`?businessType=`), con «sin tipo» (`none`) para los que no lo han
   * elegido. Sirve para saber a quién ofrecerle un módulo.
   */
  describe("el tipo de negocio en la lista (F10-BIZTYPE-04)", () => {
    const negocio = (id: string, name: string, businessType: string | null) => ({
      id,
      name,
      country: "MX",
      currency: "MXN",
      timezone: "UTC",
      createdAt: new Date(),
      suspendedAt: null,
      businessType,
    });

    it("sin filtro: lee todos los negocios y cada fila trae su tipo (lo desconocido, sin tipo)", async () => {
      prisma.tenant.findMany.mockResolvedValue([
        negocio(TENANT_A, "Fonda", "restaurant"),
        negocio(TENANT_B, "Viejo", "taqueria"),
      ]);

      const lista = await service.listTenants();

      const consulta = prisma.tenant.findMany.mock.calls[0]?.[0] as { where?: unknown };
      expect(consulta.where).toBeUndefined();
      expect(lista.tenants.map((t) => [t.tenantName, t.businessType])).toEqual([
        ["Fonda", "restaurant"],
        ["Viejo", null],
      ]);
    });

    it("por un tipo: la consulta pide solo ese código", async () => {
      prisma.tenant.findMany.mockResolvedValue([negocio(TENANT_A, "Café Sol", "cafe")]);

      const lista = await service.listTenants({ businessType: "cafe" });

      expect(prisma.tenant.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { businessType: "cafe" } }),
      );
      expect(lista.tenants.map((t) => t.businessType)).toEqual(["cafe"]);
    });

    it("«sin tipo»: los que no lo eligieron y los que guardan un código que ya no existe", async () => {
      prisma.tenant.findMany.mockResolvedValue([negocio(TENANT_B, "Viejo", null)]);

      const lista = await service.listTenants({ businessType: "none" });

      expect(prisma.tenant.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            OR: [
              { businessType: null },
              { businessType: { notIn: expect.arrayContaining(["restaurant", "other"]) } },
            ],
          },
        }),
      );
      expect(lista.tenants.map((t) => t.businessType)).toEqual([null]);
    });
  });

  /**
   * F9-MOD-09 — cada fila trae sus módulos, leídos de `tenant_modules` en UNA
   * query dentro del mismo contexto de billing admin (nunca una por negocio).
   */
  describe("módulos por fila (F9-MOD-09)", () => {
    it("reparte los módulos por negocio con una sola consulta y descarta claves fuera del catálogo", async () => {
      prisma.tenant.findMany.mockResolvedValue([
        {
          id: TENANT_A,
          name: "A",
          country: "MX",
          currency: "MXN",
          timezone: "UTC",
          createdAt: new Date(),
        },
        {
          id: TENANT_B,
          name: "B",
          country: "MX",
          currency: "MXN",
          timezone: "UTC",
          createdAt: new Date(),
        },
      ]);
      tx.tenantModule.findMany.mockResolvedValue([
        { tenantId: TENANT_A, moduleKey: "reception" },
        { tenantId: TENANT_A, moduleKey: "foo" },
      ]);

      const lista = await service.listTenants();

      expect(tx.tenantModule.findMany).toHaveBeenCalledTimes(1);
      expect(lista.tenants.find((t) => t.tenantId === TENANT_A)?.modules).toEqual(["reception"]);
      expect(lista.tenants.find((t) => t.tenantId === TENANT_B)?.modules).toEqual([]);
    });
  });

  /**
   * F10-MANFIX-05c — «Mi plan» y el backoffice comparten esta MISMA fila de
   * pago (`getMyBilling` reusa `getTenantDetail`): el código («plus») sigue
   * viajando para lo que ya lo usa, pero se agrega el NOMBRE para mostrar.
   */
  describe("getTenantDetail — el nombre del plan por pago (F10-MANFIX-05c)", () => {
    it("cada pago trae planName además de planCode, y no filtra la relación cruda", async () => {
      tx.tenantSubscription.findUnique.mockResolvedValue({
        id: "sub-1",
        tenantId: TENANT_A,
        plan: { code: "plus", name: "Plus" },
      });
      tx.subscriptionPayment.findMany.mockResolvedValue([
        { id: "pay-1", planCode: "plus", amount: "499.00", plan: { name: "Plus" } },
      ]);

      const detalle = await service.getTenantDetail(TENANT_A);

      expect(detalle?.payments).toEqual([
        expect.objectContaining({ id: "pay-1", planCode: "plus", planName: "Plus" }),
      ]);
      expect(detalle?.payments[0]).not.toHaveProperty("plan");
    });

    /**
     * F10-MANFIX-17: el backoffice abierto con el id de un negocio que ya no
     * existe (un enlace viejo, un id copiado de otro ambiente) era un 500 —el
     * `findUniqueOrThrow` de Prisma sin atrapar— y llegaba a Sentry. Es el
     * mismo 404 que ya da la ficha del negocio en `admin-tenants`.
     */
    it("un negocio que no existe es 404 `billing.tenant_not_found`, no un 500", async () => {
      prisma.tenant.findUnique.mockResolvedValue(null);

      await expect(service.getTenantDetail(TENANT_A)).rejects.toMatchObject({
        status: 404,
        response: { message: "billing.tenant_not_found" },
      });
      expect(prisma.withTenantContext).not.toHaveBeenCalled();
    });
  });

  describe("upgradeWarnings (F7-ADMIN-06)", () => {
    it("lista los saldos NEGATIVOS con sku y almacén — qué inventariar al subir a un plan con control", async () => {
      tx.stockByWarehouse.findMany.mockResolvedValue([
        {
          quantity: "-3",
          product: { sku: "KY6" },
          warehouse: { name: "Central" },
        },
      ]);

      const warnings = await service.negativeStockWarnings(TENANT_A);

      expect(tx.stockByWarehouse.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: expect.objectContaining({ quantity: { lt: 0 } }) }),
      );
      expect(warnings).toEqual([{ sku: "KY6", warehouse: "Central", quantity: "-3" }]);
    });
  });

  describe("updatePlan (F7-ADMIN-05)", () => {
    const OPERADOR = { userId: "op-1", tenantId: TENANT_A } as never;
    const planPlus = (maxUsers: number, priceMonthly: string) => ({
      id: "plan-plus",
      code: "plus",
      name: "Plus",
      description: null,
      isActive: true,
      maxUsers,
      maxWarehouses: 10,
      dailySalesLimit: null,
      features: { pos: true },
      prices: [
        {
          country: "MX",
          currency: "MXN",
          priceMonthly: { toFixed: () => priceMonthly },
          priceYearly: { toFixed: () => `${Number(priceMonthly) * 10}.00` },
        },
      ],
    });

    beforeEach(() => {
      tx.plan.findUnique.mockResolvedValue(planPlus(20, "499.00"));
      tx.plan.update.mockResolvedValue({ id: "plan-plus", code: "plus" });
      tx.plan.findUniqueOrThrow.mockResolvedValue(planPlus(25, "549.00"));
    });

    it("valida las features con el schema estricto: un typo revienta, no se guarda", async () => {
      await expect(
        service.updatePlan("plus", { features: { pos: true, lotes: true } }, OPERADOR),
      ).rejects.toThrow();
      expect(tx.plan.update).not.toHaveBeenCalled();
    });

    it("un plan que no existe da 404 y no escribe nada", async () => {
      tx.plan.findUnique.mockResolvedValue(null);

      await expect(service.updatePlan("nada", { maxUsers: 2 }, OPERADOR)).rejects.toMatchObject({
        response: { message: "billing.plan_not_found" },
      });
      expect(tx.plan.update).not.toHaveBeenCalled();
      expect(auditService.record).not.toHaveBeenCalled();
    });

    it("deja en la bitácora del operador quién, antes y después (F10-SEC2-10)", async () => {
      await service.updatePlan(
        "plus",
        { maxUsers: 25, prices: [{ country: "MX", currency: "MXN", priceMonthly: "549.00" }] },
        OPERADOR,
        { ip: "1.2.3.4" },
      );

      expect(prisma.withTenantContext).toHaveBeenCalledWith(TENANT_A, expect.any(Function));
      expect(auditService.record).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({
          tenantId: TENANT_A,
          userId: "op-1",
          action: "billing.plan_updated",
          resourceType: "plan",
          resourceId: "plan-plus",
          ip: "1.2.3.4",
          before: expect.objectContaining({
            maxUsers: 20,
            prices: [expect.objectContaining({ country: "MX", priceMonthly: "499.00" })],
          }),
          after: expect.objectContaining({
            maxUsers: 25,
            prices: [expect.objectContaining({ country: "MX", priceMonthly: "549.00" })],
          }),
        }),
      );
    });

    it("actualiza límites y upsertea precios con el anual = mensual × 10 (el CHECK manda)", async () => {
      await service.updatePlan(
        "plus",
        {
          maxUsers: 25,
          prices: [{ country: "MX", currency: "MXN", priceMonthly: "549.00" }],
        },
        OPERADOR,
      );

      expect(tx.plan.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { code: "plus" }, data: { maxUsers: 25 } }),
      );
      expect(tx.planPrice.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          create: expect.objectContaining({ priceMonthly: "549.00", priceYearly: "5490.00" }),
          update: expect.objectContaining({ priceMonthly: "549.00", priceYearly: "5490.00" }),
        }),
      );
    });
  });
});
