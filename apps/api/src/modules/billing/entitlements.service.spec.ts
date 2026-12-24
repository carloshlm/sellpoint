import { Logger } from "@nestjs/common";
import type { PlanFeatures } from "@sellpoint/shared";
import { EntitlementsService } from "./entitlements.service";

/**
 * F7-CORE-01/02 — el resolver de entitlements y su caché.
 *
 * La regla única del resolver:
 *   trialing | active | past_due → el plan de la suscripción
 *   free | canceled | SIN fila   → el plan `free` (fail-closed)
 *
 * Y la del caché: Redis con TTL, invalidación explícita, y si Redis se cae
 * el fallback es POSTGRES — jamás "todo permitido".
 */
const FEATURES_PLUS: PlanFeatures = {
  pos: true,
  compositions: true,
  quotes: true,
  movements: true,
  transfers: true,
  lots: true,
  custom_fields: true,
  custom_roles: true,
  purchase_orders: true,
  reports: true,
  reports_export: true,
};

const FEATURES_FREE: PlanFeatures = {
  pos: true,
  compositions: false,
  quotes: false,
  movements: false,
  transfers: false,
  lots: false,
  custom_fields: false,
  custom_roles: false,
  purchase_orders: false,
  reports: false,
  reports_export: false,
};

const PLAN_PLUS = {
  id: "plan-plus",
  code: "plus",
  name: "Plus",
  maxUsers: 20,
  maxWarehouses: 10,
  dailySalesLimit: null,
  writeAccess: true,
  stockControl: true,
  features: FEATURES_PLUS,
};

const PLAN_FREE = {
  id: "plan-free",
  code: "free",
  name: "Free",
  maxUsers: 1,
  maxWarehouses: 1,
  dailySalesLimit: 10,
  writeAccess: false,
  stockControl: false,
  features: FEATURES_FREE,
};

const PLAN_BASIC = { ...PLAN_PLUS, id: "plan-basic", code: "basic", name: "Basic" };

const TENANT = "11111111-1111-1111-1111-111111111111";

describe("EntitlementsService (F7-CORE-01/02)", () => {
  let redis: { get: jest.Mock; set: jest.Mock; del: jest.Mock };
  let tx: {
    tenantSubscription: { findUnique: jest.Mock };
    plan: { findUniqueOrThrow: jest.Mock };
    tenantModule: { findMany: jest.Mock };
  };
  let prisma: { withTenantContext: jest.Mock };
  let service: EntitlementsService;

  const conSuscripcion = (status: string, extra: Record<string, unknown> = {}) => {
    tx.tenantSubscription.findUnique.mockResolvedValue({
      status,
      trialEndsAt: null,
      dueAt: null,
      graceEndsAt: null,
      plan: PLAN_PLUS,
      tenant: { isInternal: false },
      ...extra,
    });
  };

  beforeEach(() => {
    redis = { get: jest.fn().mockResolvedValue(null), set: jest.fn(), del: jest.fn() };
    tx = {
      tenantSubscription: { findUnique: jest.fn() },
      plan: { findUniqueOrThrow: jest.fn().mockResolvedValue(PLAN_FREE) },
      tenantModule: { findMany: jest.fn().mockResolvedValue([]) },
    };
    prisma = {
      withTenantContext: jest.fn((_tenantId: string, fn: (t: typeof tx) => unknown) => fn(tx)),
    };
    // biome-ignore lint/suspicious/noExplicitAny: mocks parciales a propósito
    service = new EntitlementsService(prisma as any, redis as any);
  });

  describe("la regla del resolver", () => {
    it.each(["trialing", "active", "past_due"])(
      "%s usa el plan de la suscripción",
      async (status) => {
        conSuscripcion(status);
        const e = await service.resolve(TENANT);
        expect(e.planCode).toBe("plus");
        expect(e.status).toBe(status);
        expect(e.writeAccess).toBe(true);
        expect(e.features.lots).toBe(true);
      },
    );

    it.each(["free", "canceled"])(
      "%s cae al plan free aunque la suscripción apunte a otro",
      async (status) => {
        conSuscripcion(status);
        const e = await service.resolve(TENANT);
        expect(e.planCode).toBe("free");
        expect(e.status).toBe(status);
        expect(e.writeAccess).toBe(false);
        expect(e.dailySalesLimit).toBe(10);
      },
    );

    it("un tenant SIN fila de suscripción cae al plan free — fail-closed, nunca acceso total", async () => {
      tx.tenantSubscription.findUnique.mockResolvedValue(null);
      const e = await service.resolve(TENANT);
      expect(e.planCode).toBe("free");
      expect(e.status).toBe("free");
      expect(e.writeAccess).toBe(false);
    });

    it("un JSONB de features corrupto revienta (Zod), no degrada a undefined silencioso", async () => {
      conSuscripcion("active", { plan: { ...PLAN_PLUS, features: { pos: true, lotes: true } } });
      await expect(service.resolve(TENANT)).rejects.toThrow();
    });

    it("expone las fechas del ciclo como ISO strings para el guard y el front", async () => {
      conSuscripcion("trialing", { trialEndsAt: new Date("2026-09-11T06:00:00.000Z") });
      const e = await service.resolve(TENANT);
      expect(e.trialEndsAt).toBe("2026-09-11T06:00:00.000Z");
      expect(e.dueAt).toBeNull();
    });
  });

  /**
   * Cuenta interna (2026-12-20): la fila de la suscripción no se toca, así que
   * puede decir `free` o traer una prueba vencida. El plan efectivo es el
   * CONTRATADO, activo y sin fechas: ni banner, ni días, ni «venció».
   */
  describe("cuenta interna", () => {
    it("aunque la fila diga free, usa su plan contratado, con escritura, y sale activa y sin fechas", async () => {
      conSuscripcion("free", {
        tenant: { isInternal: true },
        trialEndsAt: new Date("2026-09-11T06:00:00.000Z"),
      });
      const e = await service.resolve(TENANT);
      expect(e).toMatchObject({
        planCode: "plus",
        status: "active",
        writeAccess: true,
        trialEndsAt: null,
        dueAt: null,
        graceEndsAt: null,
      });
    });

    it("con un periodo vencido tampoco informa la fecha", async () => {
      conSuscripcion("past_due", {
        tenant: { isInternal: true },
        dueAt: new Date("2026-11-01T06:00:00.000Z"),
        graceEndsAt: new Date("2026-11-11T06:00:00.000Z"),
      });
      const e = await service.resolve(TENANT);
      expect(e).toMatchObject({ status: "active", dueAt: null, graceEndsAt: null });
    });

    it("conserva sus módulos pactados aunque la fila diga free", async () => {
      conSuscripcion("free", { tenant: { isInternal: true } });
      tx.tenantModule.findMany.mockResolvedValue([{ moduleKey: "reception" }]);
      const e = await service.resolve(TENANT);
      expect(e.modules).toContain("reception");
    });
  });

  /**
   * F9-MOD-03 — los módulos avanzados del negocio viajan con el plan. Van
   * ATADOS al plan efectivo: si el negocio cayó a free, sus filas de
   * `tenant_modules` siguen ahí (los datos no se borran) pero el módulo no
   * se concede — reactivar el plan lo devuelve.
   */
  describe("módulos por tenant (F9-MOD-03)", () => {
    it("un Plus sin filas en tenant_modules trae los INCLUIDOS por su plan: Compras, Gastos, Restaurante, Modelos, Equipos autorizados e Inicios de sesión", async () => {
      conSuscripcion("active");
      const e = await service.resolve(TENANT);
      // F9-RESTO-02 y F10-VARIANT-01: Restaurante y Modelos vienen desde Plus
      // (y nacen apagados en el negocio).
      expect(e.modules).toEqual([
        "purchases",
        "expenses",
        "restaurant",
        "variants",
        "trusted_devices",
        "sign_in_history",
      ]);
    });

    it("un Basic incluye Gastos pero no Compras (F9-PLANMOD-03)", async () => {
      conSuscripcion("active", { plan: PLAN_BASIC });
      const e = await service.resolve(TENANT);
      expect(e.modules).toEqual(["expenses"]);
    });

    it("con Recepción pactada, `modules` la trae junto a los del plan, en orden de catálogo", async () => {
      conSuscripcion("active");
      tx.tenantModule.findMany.mockResolvedValue([{ moduleKey: "reception" }]);
      const e = await service.resolve(TENANT);
      expect(e.modules).toEqual([
        "reception",
        "purchases",
        "expenses",
        "restaurant",
        "variants",
        "trusted_devices",
        "sign_in_history",
      ]);
    });

    it("un módulo pactado Y incluido no se duplica", async () => {
      conSuscripcion("active", { plan: PLAN_BASIC });
      tx.tenantModule.findMany.mockResolvedValue([{ moduleKey: "expenses" }]);
      const e = await service.resolve(TENANT);
      expect(e.modules).toEqual(["expenses"]);
    });

    it("una clave que ya no está en el catálogo se descarta con WARN, no revienta", async () => {
      const warn = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
      conSuscripcion("active");
      tx.tenantModule.findMany.mockResolvedValue([
        { moduleKey: "foo" },
        { moduleKey: "reception" },
      ]);
      const e = await service.resolve(TENANT);
      expect(e.modules).toEqual([
        "reception",
        "purchases",
        "expenses",
        "restaurant",
        "variants",
        "trusted_devices",
        "sign_in_history",
      ]);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("foo"));
      warn.mockRestore();
    });

    it("un negocio que cayó a free pierde los PACTADOS pero conserva los del plan CONTRATADO (lectura)", async () => {
      conSuscripcion("canceled");
      tx.tenantModule.findMany.mockResolvedValue([{ moduleKey: "reception" }]);
      const e = await service.resolve(TENANT);
      expect(e.planCode).toBe("free");
      expect(e.writeAccess).toBe(false);
      expect(e.modules).toEqual([
        "purchases",
        "expenses",
        "restaurant",
        "variants",
        "trusted_devices",
        "sign_in_history",
      ]);
    });

    it("el objeto cacheado en Redis conserva los módulos", async () => {
      conSuscripcion("active");
      tx.tenantModule.findMany.mockResolvedValue([{ moduleKey: "reception" }]);
      const primera = await service.resolve(TENANT);
      redis.get.mockResolvedValue(JSON.stringify(primera));
      const segunda = await service.resolve(TENANT);
      expect(segunda.modules).toEqual([
        "reception",
        "purchases",
        "expenses",
        "restaurant",
        "variants",
        "trusted_devices",
        "sign_in_history",
      ]);
    });
  });

  describe("el caché", () => {
    it("la segunda llamada sale de Redis sin tocar la base", async () => {
      conSuscripcion("active");
      const primera = await service.resolve(TENANT);
      expect(redis.set).toHaveBeenCalledWith(
        `entitlements:v2:${TENANT}`,
        expect.any(String),
        "EX",
        300,
      );

      redis.get.mockResolvedValue(JSON.stringify(primera));
      const segunda = await service.resolve(TENANT);
      expect(segunda).toEqual(primera);
      expect(prisma.withTenantContext).toHaveBeenCalledTimes(1);
    });

    it("invalidate borra la key y la siguiente lectura vuelve a la base", async () => {
      await service.invalidate(TENANT);
      expect(redis.del).toHaveBeenCalledWith(`entitlements:v2:${TENANT}`);
    });

    it("con Redis caído resuelve desde Postgres — fail-open a la BASE, no a 'todo permitido'", async () => {
      redis.get.mockRejectedValue(new Error("ECONNREFUSED"));
      redis.set.mockRejectedValue(new Error("ECONNREFUSED"));
      conSuscripcion("free");
      const e = await service.resolve(TENANT);
      expect(e.planCode).toBe("free");
      expect(e.writeAccess).toBe(false);
    });

    it("con Redis caído invalidate no lanza (el cambio de plan no puede fallar por el caché)", async () => {
      redis.del.mockRejectedValue(new Error("ECONNREFUSED"));
      await expect(service.invalidate(TENANT)).resolves.toBeUndefined();
    });
  });
});
