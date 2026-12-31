import { ConflictException, UnprocessableEntityException } from "@nestjs/common";
import { TenantModulesService } from "./tenant-modules.service";

/** El ambiente con el que arranca el servicio: por omisión, el de las pruebas. */
function environment(nodeEnv = "test", appUrl = "http://localhost:5173") {
  const values: Record<string, string> = { NODE_ENV: nodeEnv, APP_URL: appUrl };
  // biome-ignore lint/suspicious/noExplicitAny: mocks parciales a propósito
  return { get: (key: string) => values[key] } as any;
}

/**
 * F9-MOD-04 — activar y desactivar módulos avanzados por negocio.
 *
 * Las reglas que estos tests fijan:
 *  - activar un módulo vuelve al negocio PREMIUM con precio pactado, y eso lo
 *    hace `BillingService.changePlan` (la invariante del `custom_price` vive
 *    ahí y no se duplica acá): sin precio sobre un Plus → 422 y NO queda fila;
 *  - activar dos veces es idempotente: ni segunda fila ni segundo audit;
 *  - desactivar NO degrada el plan: bajar de Premium es una decisión
 *    comercial que se toma a mano con el PATCH de suscripción;
 *  - todo cambio real audita con la razón e invalida los entitlements UNA vez.
 */
const TENANT = "11111111-1111-1111-1111-111111111111";
const ADMIN = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";

type Mock = jest.Mock;

describe("TenantModulesService (F9-MOD-04)", () => {
  let tx: {
    tenantSubscription: { findUnique: Mock };
    tenantModule: { findMany: Mock; findUnique: Mock; create: Mock; deleteMany: Mock };
    role: { findMany: Mock; create: Mock };
    user: { findFirst: Mock };
    permission: { findMany: Mock };
    rolePermission: { createMany: Mock };
  };
  let prisma: { withTenantContext: Mock };
  let billing: { changePlan: Mock };
  let audit: { record: Mock };
  let entitlements: { invalidate: Mock };
  let service: TenantModulesService;

  const suscripcion = (code: string) => ({
    id: "sub-1",
    tenantId: TENANT,
    plan: { id: `plan-${code}`, code },
  });

  beforeEach(() => {
    tx = {
      tenantSubscription: { findUnique: jest.fn().mockResolvedValue(suscripcion("plus")) },
      tenantModule: {
        findMany: jest.fn().mockResolvedValue([]),
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest
          .fn()
          .mockImplementation(({ data }) => Promise.resolve({ id: "tm-1", ...data })),
        deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      // F10-SEC2-30: el Médico nace al encender el Consultorio.
      role: {
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn().mockResolvedValue({ id: "role-doctor" }),
      },
      user: { findFirst: jest.fn().mockResolvedValue({ locale: "es" }) },
      permission: {
        findMany: jest.fn().mockResolvedValue([
          { id: "p-read", code: "medical_clinic:read" },
          { id: "p-attend", code: "medical_clinic:attend" },
        ]),
      },
      rolePermission: { createMany: jest.fn().mockResolvedValue({ count: 2 }) },
    };
    prisma = {
      withTenantContext: jest.fn((_tenantId: string, fn: (t: typeof tx) => unknown) => fn(tx)),
    };
    billing = { changePlan: jest.fn().mockResolvedValue({}) };
    audit = { record: jest.fn() };
    entitlements = { invalidate: jest.fn() };
    service = new TenantModulesService(
      // biome-ignore lint/suspicious/noExplicitAny: mocks parciales a propósito
      prisma as any,
      // biome-ignore lint/suspicious/noExplicitAny: mocks parciales a propósito
      billing as any,
      // biome-ignore lint/suspicious/noExplicitAny: mocks parciales a propósito
      audit as any,
      // biome-ignore lint/suspicious/noExplicitAny: mocks parciales a propósito
      entitlements as any,
      environment(),
    );
  });

  describe("activar", () => {
    it("un Plus sin precio pactado rebota con el 422 de changePlan y NO queda fila", async () => {
      billing.changePlan.mockRejectedValue(
        new UnprocessableEntityException({ message: "billing.custom_price_required" }),
      );
      await expect(
        service.enable(TENANT, { moduleKey: "reception", reason: "deal" }),
      ).rejects.toMatchObject({ status: 422 });
      expect(tx.tenantModule.create).not.toHaveBeenCalled();
      expect(entitlements.invalidate).not.toHaveBeenCalled();
    });

    it("con precio pactado: pasa a premium por changePlan, crea la fila, audita e invalida UNA vez", async () => {
      tx.tenantModule.findMany.mockResolvedValue([{ moduleKey: "reception" }]);

      const modules = await service.enable(TENANT, {
        moduleKey: "reception",
        customPrice: "1250.00",
        notes: "pactado por teléfono",
        reason: "deal VIP",
        changedBy: ADMIN,
      });

      expect(billing.changePlan).toHaveBeenCalledWith(TENANT, {
        planCode: "premium",
        customPrice: "1250.00",
        reason: "deal VIP",
        changedBy: ADMIN,
      });
      expect(tx.tenantModule.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          tenantId: TENANT,
          moduleKey: "reception",
          enabledBy: ADMIN,
          notes: "pactado por teléfono",
        }),
      });
      expect(audit.record).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({
          tenantId: TENANT,
          userId: ADMIN,
          action: "tenant_module.enabled",
          resourceType: "tenant_module",
          resourceId: "reception",
          after: expect.objectContaining({
            moduleKey: "reception",
            reason: "deal VIP",
            actor: { platformAdmin: true },
          }),
        }),
      );
      expect(entitlements.invalidate).toHaveBeenCalledTimes(1);
      expect(entitlements.invalidate).toHaveBeenCalledWith(TENANT);
      expect(modules).toEqual(["reception"]);
    });

    it("un negocio ya premium no pasa por changePlan si no trae precio nuevo", async () => {
      tx.tenantSubscription.findUnique.mockResolvedValue(suscripcion("premium"));
      await service.enable(TENANT, { moduleKey: "reception", reason: "deal" });
      expect(billing.changePlan).not.toHaveBeenCalled();
      expect(tx.tenantModule.create).toHaveBeenCalled();
    });

    it("un premium con precio nuevo solo actualiza el precio, sin cambiar de plan", async () => {
      tx.tenantSubscription.findUnique.mockResolvedValue(suscripcion("premium"));
      await service.enable(TENANT, {
        moduleKey: "reception",
        customPrice: "1500.00",
        reason: "sube el precio",
        changedBy: ADMIN,
      });
      expect(billing.changePlan).toHaveBeenCalledWith(TENANT, {
        customPrice: "1500.00",
        reason: "sube el precio",
        changedBy: ADMIN,
      });
    });

    it("activar dos veces es idempotente: ni segunda fila, ni segundo audit, ni invalidación", async () => {
      tx.tenantSubscription.findUnique.mockResolvedValue(suscripcion("premium"));
      tx.tenantModule.findUnique.mockResolvedValue({ id: "tm-1", moduleKey: "reception" });
      await service.enable(TENANT, { moduleKey: "reception", reason: "otra vez" });
      expect(tx.tenantModule.create).not.toHaveBeenCalled();
      expect(audit.record).not.toHaveBeenCalled();
      expect(entitlements.invalidate).not.toHaveBeenCalled();
    });

    it("encender el Consultorio crea el rol Médico en la misma transacción y lo anota (F10-SEC2-30)", async () => {
      tx.tenantSubscription.findUnique.mockResolvedValue(suscripcion("premium"));
      await service.enable(TENANT, {
        moduleKey: "medical_clinic",
        reason: "deal",
        changedBy: ADMIN,
      });
      expect(tx.role.create).toHaveBeenCalledWith({
        data: { tenantId: TENANT, systemKey: "doctor", name: "Médico" },
      });
      expect(audit.record).toHaveBeenCalledWith(tx, {
        tenantId: TENANT,
        userId: ADMIN,
        action: "role.doctor_provisioned",
        resourceType: "role",
        resourceId: "role-doctor",
        after: { name: "Médico", systemKey: "doctor", actor: { platformAdmin: true } },
      });
    });

    it("encender otro módulo no crea roles, y volver a encender el Consultorio tampoco", async () => {
      tx.tenantSubscription.findUnique.mockResolvedValue(suscripcion("premium"));
      await service.enable(TENANT, { moduleKey: "reception", reason: "deal" });
      tx.tenantModule.findUnique.mockResolvedValue({ id: "tm-1", moduleKey: "medical_clinic" });
      await service.enable(TENANT, { moduleKey: "medical_clinic", reason: "otra vez" });
      expect(tx.role.create).not.toHaveBeenCalled();
    });

    /**
     * F9-CLINIC-NOM024-06 — en producción el Consultorio no se activa hasta
     * tener la certificación (Carlos, 2026-12-30).
     */
    describe("un módulo que espera su certificación", () => {
      const inEnvironment = (nodeEnv: string, appUrl: string) =>
        new TenantModulesService(
          // biome-ignore lint/suspicious/noExplicitAny: mocks parciales a propósito
          prisma as any,
          // biome-ignore lint/suspicious/noExplicitAny: mocks parciales a propósito
          billing as any,
          // biome-ignore lint/suspicious/noExplicitAny: mocks parciales a propósito
          audit as any,
          // biome-ignore lint/suspicious/noExplicitAny: mocks parciales a propósito
          entitlements as any,
          environment(nodeEnv, appUrl),
        );
      const inProduction = () => inEnvironment("production", "https://app.sellpointy.com");

      it("en producción → 409, y no cambia el plan, ni el precio, ni deja fila ni rastro", async () => {
        await expect(
          inProduction().enable(TENANT, {
            moduleKey: "medical_clinic",
            customPrice: "1250.00",
            reason: "deal",
            changedBy: ADMIN,
          }),
        ).rejects.toMatchObject({
          status: 409,
          response: { message: "billing.module_awaiting_certification" },
        });
        expect(billing.changePlan).not.toHaveBeenCalled();
        expect(tx.tenantModule.create).not.toHaveBeenCalled();
        expect(tx.role.create).not.toHaveBeenCalled();
        expect(audit.record).not.toHaveBeenCalled();
        expect(entitlements.invalidate).not.toHaveBeenCalled();
      });

      it("en el sandbox sí se activa", async () => {
        tx.tenantSubscription.findUnique.mockResolvedValue(suscripcion("premium"));
        await inEnvironment("production", "https://sandbox.sellpointy.com").enable(TENANT, {
          moduleKey: "medical_clinic",
          reason: "probarlo",
        });
        expect(tx.tenantModule.create).toHaveBeenCalledTimes(1);
      });

      it("en producción los demás módulos se activan como siempre", async () => {
        tx.tenantSubscription.findUnique.mockResolvedValue(suscripcion("premium"));
        await inProduction().enable(TENANT, { moduleKey: "reception", reason: "deal" });
        expect(tx.tenantModule.create).toHaveBeenCalledTimes(1);
      });

      it("en producción, desactivarlo sigue funcionando: es como se apaga si ya estaba", async () => {
        await inProduction().disable(TENANT, { moduleKey: "medical_clinic", reason: "sin NOM" });
        expect(tx.tenantModule.deleteMany).toHaveBeenCalledWith({
          where: { tenantId: TENANT, moduleKey: "medical_clinic" },
        });
        expect(entitlements.invalidate).toHaveBeenCalledWith(TENANT);
      });
    });

    it("un negocio sin suscripción → 404 billing.subscription_not_found, sin tocar el plan", async () => {
      tx.tenantSubscription.findUnique.mockResolvedValue(null);
      await expect(
        service.enable(TENANT, { moduleKey: "reception", reason: "deal" }),
      ).rejects.toMatchObject({
        status: 404,
        response: { message: "billing.subscription_not_found" },
      });
      expect(billing.changePlan).not.toHaveBeenCalled();
    });
  });

  /**
   * F9-PLANMOD-04 — un módulo de plan (Gastos desde Basic, Compras desde Pro)
   * no se pacta si el plan ya lo incluye (409), y como add-on a un plan menor
   * NO fuerza Premium. Recepción sigue forzándolo (los casos de arriba).
   */
  describe("activar un módulo de plan (F9-PLANMOD-04)", () => {
    it("Gastos en un Basic → 409 module_included_in_plan, sin fila y sin tocar el plan", async () => {
      tx.tenantSubscription.findUnique.mockResolvedValue(suscripcion("basic"));
      await expect(
        service.enable(TENANT, { moduleKey: "expenses", reason: "x", changedBy: ADMIN }),
      ).rejects.toThrow(ConflictException);
      expect(tx.tenantModule.create).not.toHaveBeenCalled();
      expect(billing.changePlan).not.toHaveBeenCalled();
      expect(entitlements.invalidate).not.toHaveBeenCalled();
    });

    it("Compras en un Basic es un add-on: crea la fila e invalida SIN forzar Premium", async () => {
      tx.tenantSubscription.findUnique.mockResolvedValue(suscripcion("basic"));
      await service.enable(TENANT, { moduleKey: "purchases", reason: "trato", changedBy: ADMIN });
      expect(tx.tenantModule.create).toHaveBeenCalledTimes(1);
      expect(billing.changePlan).not.toHaveBeenCalled();
      expect(entitlements.invalidate).toHaveBeenCalledTimes(1);
    });

    it("Compras en un Basic con precio pactado aplica el precio sobre el plan que tiene", async () => {
      tx.tenantSubscription.findUnique.mockResolvedValue(suscripcion("basic"));
      await service.enable(TENANT, {
        moduleKey: "purchases",
        customPrice: "399.00",
        reason: "trato",
        changedBy: ADMIN,
      });
      expect(billing.changePlan).toHaveBeenCalledWith(TENANT, {
        customPrice: "399.00",
        reason: "trato",
        changedBy: ADMIN,
      });
    });
  });

  describe("desactivar", () => {
    it("borra la fila, audita con la razón e invalida — y NO toca el plan", async () => {
      const modules = await service.disable(TENANT, {
        moduleKey: "reception",
        reason: "ya no lo usa",
        changedBy: ADMIN,
      });
      expect(tx.tenantModule.deleteMany).toHaveBeenCalledWith({
        where: { tenantId: TENANT, moduleKey: "reception" },
      });
      expect(audit.record).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({
          action: "tenant_module.disabled",
          userId: ADMIN,
          before: expect.objectContaining({ moduleKey: "reception" }),
          after: expect.objectContaining({
            reason: "ya no lo usa",
            actor: { platformAdmin: true },
          }),
        }),
      );
      expect(entitlements.invalidate).toHaveBeenCalledTimes(1);
      expect(billing.changePlan).not.toHaveBeenCalled();
      expect(modules).toEqual([]);
    });

    it("desactivar lo que no estaba activo no audita ni invalida", async () => {
      tx.tenantModule.deleteMany.mockResolvedValue({ count: 0 });
      await service.disable(TENANT, { moduleKey: "reception", reason: "nada" });
      expect(audit.record).not.toHaveBeenCalled();
      expect(entitlements.invalidate).not.toHaveBeenCalled();
    });
  });

  describe("listar", () => {
    it("devuelve solo claves del catálogo, en orden", async () => {
      tx.tenantModule.findMany.mockResolvedValue([
        { moduleKey: "foo" },
        { moduleKey: "reception" },
      ]);
      await expect(service.list(TENANT)).resolves.toEqual(["reception"]);
    });
  });
});

/**
 * F10-VARIANT-08 — los modelos con variantes, por cliente, con el molde de las
 * mesas (F9-RESTO-34). `variants` es un módulo de plan (desde Plus) que además
 * se ENCIENDE por negocio (`tenants.uses_variants`):
 *  - pactarlo a un Basic o un Pro lo deja encendido en la misma transacción;
 *  - el backoffice lo enciende o lo apaga a un negocio que ya lo tiene, sin
 *    mirar su tipo de negocio; sin el módulo, 409 `billing.module_not_enabled`;
 *  - el rastro guarda el motivo y que lo hizo el administrador.
 */
describe("TenantModulesService — los modelos con variantes por negocio (F10-VARIANT-08)", () => {
  function build(opts: { modules?: string[]; usesVariants?: boolean; exists?: boolean } = {}) {
    const tx = {
      tenantSubscription: {
        findUnique: jest.fn().mockResolvedValue({ id: "sub-1", plan: { code: "pro" } }),
      },
      tenantModule: {
        findMany: jest.fn().mockResolvedValue([{ moduleKey: "variants" }]),
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: "tm-1" }),
      },
      tenant: {
        findUniqueOrThrow: jest
          .fn()
          .mockResolvedValue({ usesVariants: opts.usesVariants ?? false }),
        update: jest.fn().mockResolvedValue({}),
      },
    };
    const prisma = {
      tenant: {
        findUnique: jest.fn().mockResolvedValue(opts.exists === false ? null : { id: TENANT }),
      },
      withTenantContext: jest.fn((_tenantId: string, fn: (t: typeof tx) => unknown) => fn(tx)),
    };
    const audit = { record: jest.fn() };
    const entitlements = {
      invalidate: jest.fn(),
      resolve: jest.fn().mockResolvedValue({ modules: opts.modules ?? ["variants"] }),
    };
    const service = new TenantModulesService(
      // biome-ignore lint/suspicious/noExplicitAny: mocks parciales a propósito
      prisma as any,
      // biome-ignore lint/suspicious/noExplicitAny: mocks parciales a propósito
      { changePlan: jest.fn() } as any,
      // biome-ignore lint/suspicious/noExplicitAny: mocks parciales a propósito
      audit as any,
      // biome-ignore lint/suspicious/noExplicitAny: mocks parciales a propósito
      entitlements as any,
      environment(),
    );
    return { service, tx, audit, entitlements };
  }

  it("pactarlo a un Pro lo deja encendido en la misma transacción, y el rastro lo dice", async () => {
    const { service, tx, audit } = build();

    await service.enable(TENANT, { moduleKey: "variants", reason: "zapatería", changedBy: ADMIN });

    expect(tx.tenant.update).toHaveBeenCalledWith({
      where: { id: TENANT },
      data: { usesVariants: true },
    });
    expect(audit.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        action: "tenant_module.enabled",
        after: expect.objectContaining({ moduleKey: "variants", usesVariants: true }),
      }),
    );
  });

  it("pactar otro módulo no enciende los modelos con variantes", async () => {
    const { service, tx } = build();

    await service.enable(TENANT, {
      moduleKey: "reception",
      customPrice: "1250.00",
      reason: "trato",
      changedBy: ADMIN,
    });

    expect(tx.tenantModule.create).toHaveBeenCalledTimes(1);
    expect(tx.tenant.update).not.toHaveBeenCalled();
  });

  it("sin el módulo, encenderlo desde el backoffice → 409 billing.module_not_enabled y no escribe", async () => {
    const { service, tx, audit } = build({ modules: ["restaurant"] });

    await expect(
      service.switchVariants(TENANT, { on: true, reason: "lo pidió", changedBy: ADMIN }),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      service.switchVariants(TENANT, { on: true, reason: "lo pidió", changedBy: ADMIN }),
    ).rejects.toMatchObject({ response: { message: "billing.module_not_enabled" } });
    expect(tx.tenant.update).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("con el módulo, lo enciende y deja el rastro con el motivo y el administrador", async () => {
    const { service, tx, audit } = build();

    const res = await service.switchVariants(TENANT, {
      on: true,
      reason: "La ferretería vende por medida",
      changedBy: ADMIN,
    });

    expect(res).toEqual({ usesVariants: true });
    expect(tx.tenant.update).toHaveBeenCalledWith({
      where: { id: TENANT },
      data: { usesVariants: true },
    });
    expect(audit.record).toHaveBeenCalledWith(tx, {
      tenantId: TENANT,
      userId: ADMIN,
      action: "tenant.variants_switch",
      resourceType: "tenant",
      resourceId: TENANT,
      before: { usesVariants: false },
      after: {
        usesVariants: true,
        reason: "La ferretería vende por medida",
        actor: { platformAdmin: true },
      },
    });
  });

  it("pedir el estado que ya tiene no escribe ni deja rastro", async () => {
    const { service, tx, audit } = build({ usesVariants: true });

    await expect(
      service.switchVariants(TENANT, { on: true, reason: "otra vez", changedBy: ADMIN }),
    ).resolves.toEqual({ usesVariants: true });
    expect(tx.tenant.update).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("un negocio que no existe → 404 billing.tenant_not_found", async () => {
    const { service } = build({ exists: false });

    await expect(
      service.switchVariants(TENANT, { on: true, reason: "nadie", changedBy: ADMIN }),
    ).rejects.toMatchObject({ status: 404, response: { message: "billing.tenant_not_found" } });
  });
});
