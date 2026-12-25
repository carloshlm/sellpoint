import { UnprocessableEntityException } from "@nestjs/common";
import type { AuditService } from "../audit/audit.service";
import type { AuthUser } from "../auth/types/auth-user";
import { updateTenantSchema } from "./dto/update-tenant.dto";
import { TenantProfileService } from "./tenant-profile.service";

const ACTOR: AuthUser = {
  userId: "user-1",
  tenantId: "tenant-1",
  permissions: ["tenants:manage"],
  locale: "es",
};

function buildService(overrides?: {
  tenantRow?: Record<string, unknown>;
  updatedRow?: Record<string, unknown>;
  /** F9-RESTO-32: los módulos que el negocio tiene hoy (plan + pactados). */
  modules?: string[];
  /** F10-TIPS-REG: los roles del negocio que ya se llaman «Mesero»/«Server» o tienen la clave waiter. */
  existingRoles?: { id: string }[];
  /** F10-TIPS-REG: el idioma del dueño. */
  ownerLocale?: "es" | "en";
}) {
  const tenantRow = overrides?.tenantRow ?? {
    id: "tenant-1",
    name: "Acme",
    legalName: null,
    taxId: null,
    phone: null,
    theme: null,
    address: null,
    timezone: "America/Mexico_City",
    currency: "MXN",
    templateChoice: null,
    businessType: null,
    onboarded: false,
  };
  const updatedRow = overrides?.updatedRow ?? tenantRow;

  const tx = {
    tenant: {
      findUniqueOrThrow: jest.fn().mockResolvedValue(tenantRow),
      update: jest.fn().mockResolvedValue(updatedRow),
    },
    // F10-TIPS-REG (S13): el Mesero al cambiar a un tipo que atiende en mesa.
    role: {
      findMany: jest.fn().mockResolvedValue(overrides?.existingRoles ?? []),
      create: jest.fn().mockResolvedValue({ id: "role-waiter" }),
    },
    user: { findFirst: jest.fn().mockResolvedValue({ locale: overrides?.ownerLocale ?? "es" }) },
    permission: {
      findMany: jest.fn().mockResolvedValue([
        { id: "p-read", code: "restaurant:read" },
        { id: "p-attend", code: "restaurant:attend" },
      ]),
    },
    rolePermission: { createMany: jest.fn().mockResolvedValue({ count: 2 }) },
  };

  const prisma = {
    withTenantContext: jest.fn((_tenantId: string, fn: (tx: unknown) => unknown) => fn(tx)),
  };

  const auditService = {
    record: jest.fn().mockResolvedValue(undefined),
  } as unknown as AuditService;

  // F4-TAX-19: la siembra del catálogo fiscal vive en TaxSettingsService; acá
  // solo importa que se llame con la MISMA tx y que se audite lo sembrado.
  const taxSettings = { sembrar: jest.fn().mockResolvedValue(null) };

  const hasher = { hash: jest.fn(async (p: string) => `hash(${p})`), verify: jest.fn() };
  // F9-RESTO-32: encender las mesas pregunta si el negocio tiene el módulo.
  const entitlements = {
    resolve: jest.fn().mockResolvedValue({ modules: overrides?.modules ?? [] }),
  };
  const service = new TenantProfileService(
    prisma as never,
    auditService,
    taxSettings as never,
    hasher,
    entitlements as never,
  );
  return { service, prisma, auditService, tx, taxSettings, hasher, entitlements };
}

describe("TenantProfileService.getProfile (F1-WEB-ONBOARD)", () => {
  // 01.1: la migración aditiva de `address`/`template_choice` es nullable —
  // un tenant creado ANTES de la migración no debe romper el service.
  it("tenant preexistente sin address/template_choice (legacy) no rompe el service — ambos quedan null", async () => {
    const { service } = buildService({
      tenantRow: {
        id: "tenant-1",
        name: "Acme",
        legalName: "Acme SA",
        taxId: "RFC123",
        timezone: "America/Mexico_City",
        currency: "MXN",
        onboarded: false,
        address: null,
        templateChoice: null,
        businessType: null,
      },
    });

    const result = await service.getProfile(ACTOR);

    expect(result.address).toBeNull();
    expect(result.templateChoice).toBeNull();
    expect(result).toEqual({
      id: "tenant-1",
      name: "Acme",
      legalName: "Acme SA",
      taxId: "RFC123",
      address: null,
      timezone: "America/Mexico_City",
      currency: "MXN",
      templateChoice: null,
      businessType: null,
      onboarded: false,
      folioLanguage: "es",
      monthlySalesGoal: null,
      discountCodeSetAt: null,
      discountMaxPercent: null,
      hasMultipleWarehouses: false,
    });
  });

  it("F7-POS-05: el PATCH acepta y persiste sellWithoutStock (el schema lo deja pasar)", async () => {
    const parsed = updateTenantSchema.parse({ sellWithoutStock: true });
    expect(parsed).toEqual({ sellWithoutStock: true });
  });

  it("resuelve dentro de withTenantContext(actor.tenantId)", async () => {
    const { service, prisma } = buildService();

    await service.getProfile(ACTOR);

    expect(prisma.withTenantContext).toHaveBeenCalledWith("tenant-1", expect.any(Function));
  });
});

describe("TenantProfileService.update (F1-WEB-ONBOARD)", () => {
  it("actualización parcial: solo los campos enviados van al update y se audita tenant.updated", async () => {
    const { service, tx, auditService } = buildService({
      updatedRow: {
        id: "tenant-1",
        name: "Acme SA de CV",
        legalName: "Acme SA de CV",
        taxId: "RFC123",
        address: "Av. Siempre Viva 123",
        timezone: "America/Mexico_City",
        currency: "MXN",
        templateChoice: null,
        businessType: null,
        onboarded: false,
        folioLanguage: "es",
        monthlySalesGoal: null,
        discountCodeSetAt: null,
        discountMaxPercent: null,
      },
    });

    const result = await service.update(
      ACTOR,
      { legalName: "Acme SA de CV", address: "Av. Siempre Viva 123" },
      { ip: "1.2.3.4", userAgent: "jest" },
    );

    expect(tx.tenant.update).toHaveBeenCalledWith({
      where: { id: "tenant-1" },
      data: { legalName: "Acme SA de CV", address: "Av. Siempre Viva 123" },
      select: expect.any(Object),
    });
    expect(auditService.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        tenantId: "tenant-1",
        userId: "user-1",
        action: "tenant.updated",
        resourceType: "tenant",
        resourceId: "tenant-1",
        ip: "1.2.3.4",
        userAgent: "jest",
      }),
    );
    expect(result.address).toBe("Av. Siempre Viva 123");
  });
});

describe("TenantProfileService.completeOnboarding (F1-WEB-ONBOARD)", () => {
  it("marca onboarded=true y audita tenant.onboarded", async () => {
    const { service, tx, auditService } = buildService({
      updatedRow: {
        id: "tenant-1",
        name: "Acme",
        legalName: null,
        taxId: null,
        phone: null,
        theme: null,
        address: null,
        timezone: "America/Mexico_City",
        currency: "MXN",
        templateChoice: null,
        businessType: null,
        onboarded: true,
        folioLanguage: "es",
        monthlySalesGoal: null,
        discountCodeSetAt: null,
        discountMaxPercent: null,
      },
    });

    const result = await service.completeOnboarding(ACTOR, {});

    expect(tx.tenant.update).toHaveBeenCalledWith({
      where: { id: "tenant-1" },
      data: { onboarded: true },
      select: expect.any(Object),
    });
    expect(auditService.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ action: "tenant.onboarded", tenantId: "tenant-1" }),
    );
    expect(result.onboarded).toBe(true);
  });

  // 01.13: idempotente — llamarlo 2 veces no rompe nada, sigue `true`.
  it("es idempotente: llamarlo con el tenant ya onboarded sigue devolviendo true sin error", async () => {
    const { service } = buildService({
      tenantRow: {
        id: "tenant-1",
        name: "Acme",
        legalName: null,
        taxId: null,
        phone: null,
        theme: null,
        address: null,
        timezone: "America/Mexico_City",
        currency: "MXN",
        templateChoice: null,
        businessType: null,
        onboarded: true,
      },
      updatedRow: {
        id: "tenant-1",
        name: "Acme",
        legalName: null,
        taxId: null,
        phone: null,
        theme: null,
        address: null,
        timezone: "America/Mexico_City",
        currency: "MXN",
        templateChoice: null,
        businessType: null,
        onboarded: true,
        folioLanguage: "es",
        monthlySalesGoal: null,
        discountCodeSetAt: null,
        discountMaxPercent: null,
      },
    });

    await expect(service.completeOnboarding(ACTOR, {})).resolves.toMatchObject({
      onboarded: true,
      folioLanguage: "es",
      monthlySalesGoal: null,
      discountCodeSetAt: null,
      discountMaxPercent: null,
    });
    await expect(service.completeOnboarding(ACTOR, {})).resolves.toMatchObject({
      onboarded: true,
      folioLanguage: "es",
      monthlySalesGoal: null,
      discountCodeSetAt: null,
      discountMaxPercent: null,
    });
  });
});

/**
 * F4-TAX-18 — la provincia o el estado viajan CON el país: un país que no la
 * usa la deja en null, y una región se valida contra el país del body o, si
 * no viene, contra el guardado. La semántica (422) vive acá y no en el DTO
 * porque el DTO no ve el país guardado.
 */
describe("TenantProfileService.update — la provincia o el estado (F4-TAX-18)", () => {
  const meta = { ip: "1.2.3.4", userAgent: "jest" };

  it("país y región válidos van juntos al update", async () => {
    const { service, tx } = buildService();
    await service.update(ACTOR, { country: "CA", region: "BC" }, meta);
    expect(tx.tenant.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { country: "CA", region: "BC" } }),
    );
  });

  it("cambiar de país sin región la limpia: la región vieja no sobrevive a otro país", async () => {
    const { service, tx } = buildService();
    await service.update(ACTOR, { country: "MX" }, meta);
    expect(tx.tenant.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { country: "MX", region: null } }),
    );
  });

  it("una región para un país que no la usa, o ajena al país, rebota con 422", async () => {
    const { service } = buildService();
    await expect(service.update(ACTOR, { country: "MX", region: "BC" }, meta)).rejects.toThrow(
      UnprocessableEntityException,
    );
    await expect(service.update(ACTOR, { country: "CA", region: "TX" }, meta)).rejects.toThrow(
      UnprocessableEntityException,
    );
  });

  it("la región sola se valida contra el país GUARDADO", async () => {
    const { service, tx } = buildService({ tenantRow: { id: "tenant-1", country: "CA" } });
    await expect(service.update(ACTOR, { region: "TX" }, meta)).rejects.toThrow(
      UnprocessableEntityException,
    );
    await service.update(ACTOR, { region: "ON" }, meta);
    expect(tx.tenant.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { region: "ON" } }),
    );
  });

  it("el DTO acepta el registro fiscal en null y la cadena vacía cuenta como «sin dato»", () => {
    expect(updateTenantSchema.safeParse({ taxId: null }).success).toBe(true);
    const vacio = updateTenantSchema.safeParse({ taxId: "  " });
    expect(vacio.success).toBe(true);
    expect(vacio.success && vacio.data.taxId).toBeNull();
  });

  it("el DTO acepta region en null y rechaza la cadena vacía", () => {
    expect(updateTenantSchema.safeParse({ region: null }).success).toBe(true);
    expect(updateTenantSchema.safeParse({ region: "" }).success).toBe(false);
    expect(updateTenantSchema.safeParse({ region: "BC" }).success).toBe(true);
  });
});

describe("TenantProfileService.completeOnboarding — la siembra fiscal (F4-TAX-19)", () => {
  const meta = { ip: "1.2.3.4", userAgent: "jest" };

  it("siembra el catálogo del país y la región DENTRO de la misma tx, y audita los códigos", async () => {
    const { service, tx, taxSettings, auditService } = buildService({
      tenantRow: { id: "tenant-1", country: "CA", region: "BC", onboarded: false },
    });
    taxSettings.sembrar.mockResolvedValue({ mode: "excluded", codes: ["GST_PST", "GST_ONLY"] });

    await service.completeOnboarding(ACTOR, meta);

    expect(taxSettings.sembrar).toHaveBeenCalledWith(tx, "tenant-1", "CA", "BC");
    expect(auditService.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        action: "tenant.taxes.seeded",
        resourceType: "tenant",
        resourceId: "tenant-1",
        after: { country: "CA", region: "BC", mode: "excluded", codes: ["GST_PST", "GST_ONLY"] },
      }),
    );
    // La siembra va ANTES de marcar el onboarding: el bloque que vuelve ya
    // trae el modo sembrado.
    const ordenSiembra = taxSettings.sembrar.mock.invocationCallOrder[0] ?? 0;
    const ordenUpdate = tx.tenant.update.mock.invocationCallOrder[0] ?? 0;
    expect(ordenSiembra).toBeLessThan(ordenUpdate);
  });

  it("con el catálogo ya sembrado (segunda vez) no audita ninguna siembra", async () => {
    const { service, taxSettings, auditService } = buildService({
      tenantRow: { id: "tenant-1", country: "MX", region: null, onboarded: true },
    });
    taxSettings.sembrar.mockResolvedValue(null);

    await service.completeOnboarding(ACTOR, meta);

    const acciones = (auditService.record as jest.Mock).mock.calls.map(
      (c: unknown[]) => (c[1] as { action: string }).action,
    );
    expect(acciones).toEqual(["tenant.onboarded"]);
  });
});

/** F4-DISC — el PIN de descuentos se guarda hasheado y nunca en claro, ni en la bitácora. */
describe("TenantProfileService.update con el PIN de descuentos (F4-DISC)", () => {
  const META = { ip: "1.2.3.4", userAgent: "jest" };
  it("hashea el PIN, guarda la fecha y audita solo «[set]»", async () => {
    const { service, tx, auditService, hasher } = buildService();
    await service.update(
      ACTOR,
      updateTenantSchema.parse({ discountCode: "4321", discountMaxPercent: 20 }),
      META,
    );
    expect(hasher.hash).toHaveBeenCalledWith("4321");
    const data = tx.tenant.update.mock.calls[0][0].data;
    expect(data.discountCodeHash).toBe("hash(4321)");
    expect(data.discountCodeSetAt).toBeInstanceOf(Date);
    expect(data.discountMaxPercent).toBe(20);
    expect(data.discountCode).toBeUndefined();
    const entrada = jest.mocked(auditService.record).mock.calls[0]?.[1];
    expect(entrada?.after).toMatchObject({ discountCode: "[set]" });
    expect(JSON.stringify(entrada?.after)).not.toContain("4321");
  });

  it("null quita el PIN: hash y fecha en null, sin hashear nada", async () => {
    const { service, tx, hasher } = buildService();
    await service.update(ACTOR, updateTenantSchema.parse({ discountCode: null }), META);
    expect(hasher.hash).not.toHaveBeenCalled();
    expect(tx.tenant.update.mock.calls[0][0].data).toMatchObject({
      discountCodeHash: null,
      discountCodeSetAt: null,
    });
  });
});

/**
 * F1-TAXID-02 — el registro fiscal se normaliza y se valida contra el país
 * del PATCH (el wizard manda los dos juntos) o, si no viene, el guardado; y
 * SOLO cuando viene: lo ya guardado no se exige hasta que se toque.
 */
describe("TenantProfileService.update — el registro fiscal por país (F1-TAXID-02)", () => {
  const meta = { ip: "1.2.3.4", userAgent: "jest" };
  it("un RFC de 14 caracteres rebota con 422 contra el país guardado", async () => {
    const { service } = buildService({ tenantRow: { id: "tenant-1", country: "MX" } });
    await expect(service.update(ACTOR, { taxId: "CINCO8507223N4" }, meta)).rejects.toThrow(
      UnprocessableEntityException,
    );
  });

  it("Canadá: se guarda NORMALIZADO, en mayúsculas y con su espacio", async () => {
    const { service, tx } = buildService({ tenantRow: { id: "tenant-1", country: "CA" } });
    await service.update(ACTOR, { taxId: "123456789rt0001" }, meta);
    expect(tx.tenant.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { taxId: "123456789 RT0001" } }),
    );
  });

  it("el país que viene en el PATCH manda sobre el guardado: el wizard manda los dos", async () => {
    const { service } = buildService({ tenantRow: { id: "tenant-1", country: "CA" } });
    await expect(
      service.update(ACTOR, { country: "MX", taxId: "123456789 RT0001" }, meta),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it("sin patrón (Japón) cualquier texto se guarda recortado y en mayúsculas", async () => {
    const { service, tx } = buildService({ tenantRow: { id: "tenant-1", country: "JP" } });
    await service.update(ACTOR, { taxId: " t1234567890123 " }, meta);
    expect(tx.tenant.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { taxId: "T1234567890123" } }),
    );
  });

  it("es OPCIONAL: vacío BORRA (null) y no se valida — no hay formato que cumplir", async () => {
    const { service, tx } = buildService({ tenantRow: { id: "tenant-1", country: "MX" } });
    await service.update(ACTOR, { taxId: null }, meta);
    expect(tx.tenant.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { taxId: null } }),
    );
  });

  it("lo ya guardado no se exige hasta que se toque: un PATCH sin taxId no lo revalida", async () => {
    const { service, tx } = buildService({
      tenantRow: { id: "tenant-1", country: "MX", taxId: "CINCO8507223N4" },
    });
    await service.update(ACTOR, { phone: "+525512345678" }, meta);
    expect(tx.tenant.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { phone: "+525512345678" } }),
    );
  });
});

/**
 * F10-BIZTYPE-03 — el tipo de negocio se guarda con el mismo PATCH del
 * perfil. El API acepta cualquier código de la lista GENERAL (las listas por
 * país solo ordenan lo que se ve) o `null`; un código inventado rebota con
 * 422 sin tocar la base, y omitirlo conserva el que ya estaba.
 */
describe("TenantProfileService.update — el tipo de negocio (F10-BIZTYPE-03)", () => {
  const meta = { ip: "1.2.3.4", userAgent: "jest" };

  it("guarda un código válido de la lista general y el bloque lo devuelve", async () => {
    const { service, tx } = buildService({
      updatedRow: { id: "tenant-1", name: "Acme", businessType: "restaurant" },
    });

    const result = await service.update(ACTOR, { businessType: "restaurant" }, meta);

    expect(tx.tenant.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { businessType: "restaurant" } }),
    );
    expect(result.businessType).toBe("restaurant");
  });

  it("un código que no está en la lista general rebota con 422 y no actualiza nada", async () => {
    const { service, tx } = buildService();

    await expect(service.update(ACTOR, { businessType: "taqueria" }, meta)).rejects.toMatchObject({
      constructor: UnprocessableEntityException,
      response: { message: "tenants.invalid_business_type" },
    });
    expect(tx.tenant.update).not.toHaveBeenCalled();
  });

  it("omitirlo conserva el anterior: el update no lleva businessType", async () => {
    const { service, tx } = buildService({
      tenantRow: { id: "tenant-1", name: "Acme", businessType: "cafe" },
    });

    const result = await service.update(ACTOR, { name: "Acme Café" }, meta);

    const [call] = tx.tenant.update.mock.calls[0] as [{ data: Record<string, unknown> }];
    const data = call.data;
    expect(data).toEqual({ name: "Acme Café" });
    expect(data).not.toHaveProperty("businessType");
    expect(result.businessType).toBe("cafe");
  });

  it("null lo quita: el negocio vuelve a quedar sin tipo", async () => {
    const { service, tx } = buildService({ updatedRow: { id: "tenant-1", businessType: null } });

    const result = await service.update(ACTOR, { businessType: null }, meta);

    expect(tx.tenant.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { businessType: null } }),
    );
    expect(result.businessType).toBeNull();
  });
});

/**
 * F10-TIPS-REG (S13) — cambiar el tipo a uno que atiende en mesa crea el rol
 * «Mesero» en la MISMA transacción que el cambio; si ya lo tiene, no crea
 * otro; y volver a otro tipo nunca lo borra.
 */
describe("TenantProfileService.update — el Mesero al cambiar de tipo (F10-TIPS-REG S13)", () => {
  const meta = { ip: "1.2.3.4", userAgent: "jest" };

  it("cambiar a cafetería crea el Mesero con sus dos permisos, lo audita y todo va en la misma tx", async () => {
    const { service, tx, auditService, prisma } = buildService({
      updatedRow: { id: "tenant-1", name: "Acme", businessType: "cafe" },
    });

    await service.update(ACTOR, { businessType: "cafe" }, meta);

    expect(prisma.withTenantContext).toHaveBeenCalledTimes(1);
    expect(tx.role.create).toHaveBeenCalledWith({
      data: { tenantId: "tenant-1", systemKey: "waiter", name: "Mesero" },
    });
    expect(tx.rolePermission.createMany).toHaveBeenCalledWith({
      data: [
        { roleId: "role-waiter", permissionId: "p-read" },
        { roleId: "role-waiter", permissionId: "p-attend" },
      ],
    });
    expect(auditService.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        action: "role.waiter_provisioned",
        resourceType: "role",
        resourceId: "role-waiter",
        after: { name: "Mesero", systemKey: "waiter" },
      }),
    );
  });

  it("el nombre va en el idioma del dueño", async () => {
    const { service, tx } = buildService({
      ownerLocale: "en",
      updatedRow: { id: "tenant-1", name: "Acme", businessType: "restaurant" },
    });

    await service.update(ACTOR, { businessType: "restaurant" }, meta);

    expect(tx.role.create).toHaveBeenCalledWith({
      data: { tenantId: "tenant-1", systemKey: "waiter", name: "Server" },
    });
  });

  it("si ya tiene el Mesero (o un rol propio con ese nombre) no crea otro ni audita nada", async () => {
    const { service, tx, auditService } = buildService({
      existingRoles: [{ id: "role-propio" }],
      updatedRow: { id: "tenant-1", name: "Acme", businessType: "cafe" },
    });

    await service.update(ACTOR, { businessType: "cafe" }, meta);

    expect(tx.role.create).not.toHaveBeenCalled();
    expect(auditService.record).not.toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ action: "role.waiter_provisioned" }),
    );
  });

  it("cambiar a farmacia, quitar el tipo o no tocarlo no crea ni borra ningún rol", async () => {
    for (const dto of [{ businessType: "pharmacy" }, { businessType: null }, { name: "Acme 2" }]) {
      const { service, tx } = buildService();

      await service.update(ACTOR, dto, meta);

      expect(tx.role.findMany).not.toHaveBeenCalled();
      expect(tx.role.create).not.toHaveBeenCalled();
      expect(tx).not.toHaveProperty("role.delete");
    }
  });
});

/**
 * F9-RESTO-32 — «Usar mesas y cuentas». El restaurante viaja con el plan
 * Plus, así que también lo recibe una farmacia: nace APAGADO y se enciende
 * aquí, con `tenants:manage` (el guard) y solo si el negocio TIENE el módulo,
 * por su plan o pactado (si no, 402 como el resto de los candados de plan).
 * Apagarlo es siempre posible —el asistente lo manda en `false` a negocios de
 * cualquier plan (F9-RESTO-33)— y no toca nada fuera del renglón del negocio.
 */
describe("TenantProfileService.update — encender el restaurante (F9-RESTO-32)", () => {
  const meta = { ip: "1.2.3.4", userAgent: "jest" };

  it("sin el módulo (un Pro sin pacto), encender responde 402 y no escribe nada", async () => {
    const { service, tx, entitlements } = buildService({ modules: ["purchases", "expenses"] });

    await expect(service.update(ACTOR, { usesRestaurant: true }, meta)).rejects.toMatchObject({
      status: 402,
      response: { message: "billing.module_not_enabled", args: { module: "restaurant" } },
    });
    expect(entitlements.resolve).toHaveBeenCalledWith("tenant-1");
    expect(tx.tenant.update).not.toHaveBeenCalled();
  });

  it("con el módulo en el plan o pactado, encender guarda el interruptor y el bloque lo trae", async () => {
    const { service, tx } = buildService({
      modules: ["purchases", "expenses", "restaurant"],
      updatedRow: { id: "tenant-1", name: "Acme", usesRestaurant: true },
    });

    const result = await service.update(ACTOR, { usesRestaurant: true }, meta);

    expect(tx.tenant.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { usesRestaurant: true } }),
    );
    expect(result.usesRestaurant).toBe(true);
  });

  it("apagarlo no pregunta por el plan ni toca otra tabla: solo el renglón del negocio", async () => {
    const { service, tx, entitlements } = buildService({
      modules: [],
      updatedRow: { id: "tenant-1", name: "Acme", usesRestaurant: false },
    });

    const result = await service.update(ACTOR, { usesRestaurant: false }, meta);

    // La transacción de prueba solo trae `tenants`: tocar cualquier otra tabla
    // (borrar mesas o cuentas) reventaría aquí.
    expect(entitlements.resolve).not.toHaveBeenCalled();
    expect(tx.tenant.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { usesRestaurant: false } }),
    );
    expect(result.usesRestaurant).toBe(false);
  });
});

/**
 * F10-VARIANT-08 — «Usar modelos con tallas y colores», como las mesas: el
 * módulo `variants` viaja con el plan Plus, así que también lo recibe una
 * farmacia. Nace APAGADO y se enciende aquí solo si el negocio TIENE el
 * módulo, por su plan o pactado (si no, el mismo 402). Apagarlo siempre se
 * puede —el asistente lo manda en `false` a negocios de cualquier plan— y no
 * borra modelos ni variantes.
 */
describe("TenantProfileService.update — encender los modelos con variantes (F10-VARIANT-08)", () => {
  const meta = { ip: "1.2.3.4", userAgent: "jest" };

  it("el PATCH acepta `usesVariants` (el schema lo deja pasar)", () => {
    expect(updateTenantSchema.parse({ usesVariants: true })).toEqual({ usesVariants: true });
  });

  it("sin el módulo (un Pro sin pacto), encender responde 402 y no escribe nada", async () => {
    const { service, tx, entitlements } = buildService({ modules: ["purchases", "expenses"] });

    await expect(service.update(ACTOR, { usesVariants: true }, meta)).rejects.toMatchObject({
      status: 402,
      response: { message: "billing.module_not_enabled", args: { module: "variants" } },
    });
    expect(entitlements.resolve).toHaveBeenCalledWith("tenant-1");
    expect(tx.tenant.update).not.toHaveBeenCalled();
  });

  it("tener las mesas no basta: encender las variantes pide su propio módulo", async () => {
    const { service, tx } = buildService({ modules: ["restaurant"] });

    await expect(
      service.update(ACTOR, { usesRestaurant: true, usesVariants: true }, meta),
    ).rejects.toMatchObject({
      status: 402,
      response: { message: "billing.module_not_enabled", args: { module: "variants" } },
    });
    expect(tx.tenant.update).not.toHaveBeenCalled();
  });

  it("con el módulo en el plan o pactado, encender guarda el interruptor y el bloque lo trae", async () => {
    const { service, tx, entitlements } = buildService({
      modules: ["purchases", "expenses", "variants"],
      updatedRow: { id: "tenant-1", name: "Acme", usesVariants: true },
    });

    const result = await service.update(ACTOR, { usesVariants: true }, meta);

    expect(entitlements.resolve).toHaveBeenCalledTimes(1);
    expect(tx.tenant.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { usesVariants: true } }),
    );
    expect(result.usesVariants).toBe(true);
  });

  it("encender las mesas y las variantes juntas pregunta UNA vez por los módulos", async () => {
    const { service, tx, entitlements } = buildService({
      modules: ["restaurant", "variants"],
      updatedRow: { id: "tenant-1", name: "Acme", usesRestaurant: true, usesVariants: true },
    });

    await service.update(ACTOR, { usesRestaurant: true, usesVariants: true }, meta);

    expect(entitlements.resolve).toHaveBeenCalledTimes(1);
    expect(tx.tenant.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { usesRestaurant: true, usesVariants: true } }),
    );
  });

  it("apagarlo no pregunta por el plan y solo toca el renglón del negocio", async () => {
    const { service, tx, entitlements } = buildService({
      modules: [],
      updatedRow: { id: "tenant-1", name: "Acme", usesVariants: false },
    });

    const result = await service.update(ACTOR, { usesVariants: false }, meta);

    expect(entitlements.resolve).not.toHaveBeenCalled();
    expect(tx.tenant.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { usesVariants: false } }),
    );
    expect(result.usesVariants).toBe(false);
  });
});
