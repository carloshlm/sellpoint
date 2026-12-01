import type { PrismaService } from "../../infrastructure/prisma/prisma.service";
import type { AuditService } from "../audit/audit.service";
import { TenantsService } from "./tenants.service";

function buildTx() {
  const roleIdByKey = new Map<string, string>();
  let roleCounter = 0;

  const tenant = {
    create: jest.fn().mockResolvedValue({ id: "tenant-1", timezone: "America/Mexico_City" }),
  };
  const user = {
    create: jest.fn().mockResolvedValue({ id: "user-1" }),
    // F3-HOME-03: provision asigna el almacén inicial al owner.
    update: jest.fn().mockResolvedValue({ id: "user-1" }),
  };
  const catalogoDePermisos = [
    { id: "perm-users-read", code: "users:read" },
    { id: "perm-users-manage", code: "users:manage" },
    { id: "perm-pos-sell", code: "pos:sell" },
    { id: "perm-resto-read", code: "restaurant:read" },
    { id: "perm-resto-attend", code: "restaurant:attend" },
  ];
  const permission = {
    // Respeta el filtro `where.code.in` como lo haría la base.
    findMany: jest.fn(({ where }: { where?: { code?: { in: string[] } } } = {}) =>
      Promise.resolve(
        where?.code
          ? catalogoDePermisos.filter((p) => where.code?.in.includes(p.code))
          : catalogoDePermisos,
      ),
    ),
  };
  const role = {
    findMany: jest.fn().mockResolvedValue([]),
    create: jest.fn(({ data }: { data: { name: string; systemKey: string } }) => {
      roleCounter += 1;
      const id = `role-${roleCounter}`;
      roleIdByKey.set(data.systemKey, id);
      return Promise.resolve({ id, ...data });
    }),
  };
  const rolePermission = { createMany: jest.fn().mockResolvedValue({ count: 0 }) };
  const userRole = { create: jest.fn().mockResolvedValue(undefined) };
  const catalog = { create: jest.fn().mockResolvedValue({ id: "catalog-1" }) };
  const warehouse = { create: jest.fn().mockResolvedValue({ id: "warehouse-1" }) };
  const expenseCategory = { createMany: jest.fn().mockResolvedValue({ count: 18 }) };
  // F7-CORE-03: el trial nace con el tenant, en la misma transacción.
  const plan = {
    findUniqueOrThrow: jest.fn().mockResolvedValue({ id: "plan-plus", code: "plus" }),
  };
  const tenantSubscription = { create: jest.fn().mockResolvedValue({ id: "sub-1" }) };

  return {
    tenant,
    user,
    permission,
    role,
    rolePermission,
    userRole,
    catalog,
    warehouse,
    expenseCategory,
    plan,
    tenantSubscription,
    roleIdByKey,
  };
}

describe("TenantsService.provision (f1-auth design §4)", () => {
  function buildService() {
    const tx = buildTx();
    const setTenantContext = jest.fn().mockResolvedValue(undefined);

    const prisma = {
      withNewTenantContext: jest.fn((fn: (tx: unknown, set: typeof setTenantContext) => unknown) =>
        fn(tx, setTenantContext),
      ),
    } as unknown as PrismaService;

    const auditService = {
      record: jest.fn().mockResolvedValue(undefined),
    } as unknown as AuditService;

    const service = new TenantsService(prisma, auditService);
    return { service, tx, setTenantContext, auditService };
  }

  const baseInput = {
    tenantName: "Acme",
    ownerEmail: "owner@acme.test",
    ownerPasswordHash: "hash",
    firstName: "Ana",
    lastName: "Pérez",
    ip: "127.0.0.1",
    userAgent: "jest",
  };

  it("crea tenant, abre su contexto y crea el owner invited con el passwordHash dado", async () => {
    const { service, tx, setTenantContext } = buildService();

    await service.provision(baseInput);

    expect(tx.tenant.create).toHaveBeenCalledWith({
      data: { name: "Acme", currency: "MXN" },
    });
    expect(setTenantContext).toHaveBeenCalledWith("tenant-1");
    expect(tx.user.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tenantId: "tenant-1",
        email: "owner@acme.test",
        passwordHash: "hash",
        status: "invited",
        locale: "es",
      }),
    });
  });

  it("el tenant nace con su trial de 14 días nivel Plus, en la MISMA transacción (F7-CORE-03)", async () => {
    const { service, tx, auditService } = buildService();

    await service.provision(baseInput);

    expect(tx.plan.findUniqueOrThrow).toHaveBeenCalledWith({ where: { code: "plus" } });
    expect(tx.tenantSubscription.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tenantId: "tenant-1",
        planId: "plan-plus",
        status: "trialing",
        trialEndsAt: expect.any(Date),
      }),
    });
    // El fin del trial es un INSTANTE futuro a ~14 días (fin del día local:
    // el día 14 completo es hábil — misma semántica que los vencimientos).
    const { trialEndsAt } = tx.tenantSubscription.create.mock.calls[0][0].data;
    const dias = (trialEndsAt.getTime() - Date.now()) / 86_400_000;
    expect(dias).toBeGreaterThan(13.9);
    expect(dias).toBeLessThan(15.1);
    expect(auditService.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ action: "billing.trial_started", resourceType: "subscription" }),
    );
  });

  /**
   * F10-MANFIX-22: cada rol de fábrica nace con su CLAVE fija y el nombre en
   * el idioma del dueño (el `locale` del registro), y el dueño recibe el rol
   * por su clave, nunca por su nombre.
   */
  it("crea los cuatro roles de fábrica con su clave y el nombre en español, y le da al dueño el de clave admin", async () => {
    const { service, tx } = buildService();

    const result = await service.provision(baseInput);

    const creados = tx.role.create.mock.calls.map((call) => call[0].data);
    expect(creados).toEqual([
      { tenantId: "tenant-1", systemKey: "admin", name: "Administrador" },
      { tenantId: "tenant-1", systemKey: "manager", name: "Encargado" },
      { tenantId: "tenant-1", systemKey: "seller", name: "Cajero" },
      { tenantId: "tenant-1", systemKey: "viewer", name: "Consulta" },
    ]);

    expect(tx.userRole.create).toHaveBeenCalledWith({
      data: { userId: "user-1", roleId: tx.roleIdByKey.get("admin") },
    });
    expect(result).toEqual({ tenantId: "tenant-1", userId: "user-1" });
  });

  it("en inglés los roles de fábrica nacen Admin, Manager, Cashier y Viewer, con las mismas claves", async () => {
    const { service, tx } = buildService();

    await service.provision({ ...baseInput, locale: "en" });

    const creados = tx.role.create.mock.calls.map((call) => [
      call[0].data.systemKey,
      call[0].data.name,
    ]);
    expect(creados).toEqual([
      ["admin", "Admin"],
      ["manager", "Manager"],
      ["seller", "Cashier"],
      ["viewer", "Viewer"],
    ]);
  });

  /**
   * F10-TIPS-REG (S13): el Mesero nace solo si el tipo del alta atiende en
   * mesa (rasgo `tableService`), con el nombre en el idioma del dueño.
   */
  it("un alta de tipo restaurante crea además el rol Mesero, con la clave waiter y solo sus dos permisos", async () => {
    const { service, tx } = buildService();

    await service.provision({ ...baseInput, businessType: "restaurant" });

    expect(tx.tenant.create).toHaveBeenCalledWith({
      data: { name: "Acme", currency: "MXN", businessType: "restaurant" },
    });
    const creados = tx.role.create.mock.calls.map((call) => call[0].data);
    expect(creados.map((r) => [r.systemKey, r.name])).toEqual([
      ["admin", "Administrador"],
      ["manager", "Encargado"],
      ["seller", "Cajero"],
      ["viewer", "Consulta"],
      ["waiter", "Mesero"],
    ]);
    const mesero = tx.rolePermission.createMany.mock.calls.find((call) =>
      call[0].data.some((d: { roleId: string }) => d.roleId === tx.roleIdByKey.get("waiter")),
    );
    expect(mesero?.[0].data.map((d: { permissionId: string }) => d.permissionId).sort()).toEqual([
      "perm-resto-attend",
      "perm-resto-read",
    ]);
  });

  it("una cafetería en inglés lo crea como «Server»", async () => {
    const { service, tx } = buildService();

    await service.provision({ ...baseInput, locale: "en", businessType: "cafe" });

    const creados = tx.role.create.mock.calls.map((call) => call[0].data);
    expect(creados.at(-1)).toEqual({ tenantId: "tenant-1", systemKey: "waiter", name: "Server" });
  });

  it("un alta sin tipo, o de farmacia, no crea el Mesero (y el dueño sigue siendo admin)", async () => {
    for (const businessType of [undefined, "pharmacy"]) {
      const { service, tx } = buildService();

      await service.provision({ ...baseInput, businessType });

      expect(tx.role.create.mock.calls.map((call) => call[0].data.systemKey)).toEqual([
        "admin",
        "manager",
        "seller",
        "viewer",
      ]);
      expect(tx.userRole.create).toHaveBeenCalledWith({
        data: { userId: "user-1", roleId: tx.roleIdByKey.get("admin") },
      });
    }
  });

  it("el rol de clave admin recibe TODOS los permisos del catálogo existente", async () => {
    const { service, tx } = buildService();

    await service.provision(baseInput);

    const adminRoleId = tx.roleIdByKey.get("admin");
    const adminCall = tx.rolePermission.createMany.mock.calls.find((call) =>
      call[0].data.some((d: { roleId: string }) => d.roleId === adminRoleId),
    );
    expect(adminCall?.[0].data).toHaveLength(5);
  });

  // F2-CAT-01: el Catálogo de Productos es OBLIGATORIO y del sistema. Nace con
  // el tenant, en la misma transacción que los roles, porque un tenant sin él
  // no puede dar de alta un producto — y el motor no tendría dónde colgar los
  // campos personalizados.
  it("crea los TRES catálogos del sistema en la misma tx que el tenant", async () => {
    const { service, tx } = buildService();

    await service.provision(baseInput);

    // products (F2-CAT) + warehouses y services (2026-08-26): cada uno es el
    // ancla de los campos dinámicos de su entidad.
    // F9-SUPPCAT-05: el cuarto es el de proveedores.
    expect(tx.catalog.create).toHaveBeenCalledTimes(4);
    for (const systemKey of ["products", "warehouses", "services"]) {
      expect(tx.catalog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          tenantId: "tenant-1",
          systemKey,
          isSystem: true,
        }),
      });
    }
  });

  /**
   * F3-HOME-03: el tenant nace CON su almacén, en la misma tx. Antes existía el
   * estado "tenant sin almacén" hasta que alguien completaba el paso 3 del
   * onboarding — y el POS de F4 no puede vender desde la nada.
   */
  it("crea el almacén inicial y se lo asigna al owner, en la misma tx", async () => {
    const { service, tx } = buildService();

    await service.provision(baseInput);

    expect(tx.warehouse.create).toHaveBeenCalledWith({
      data: { tenantId: "tenant-1", code: "ALM-001", name: "Sucursal Principal" },
    });
    expect(tx.user.update).toHaveBeenCalledWith({
      where: { id: "user-1" },
      data: { defaultWarehouseId: "warehouse-1" },
    });
  });

  /** El nombre sale del idioma del owner. Neutro por LEY en los dos. */
  it("en inglés el almacén inicial se llama «Main Store»", async () => {
    const { service, tx } = buildService();

    await service.provision({ ...baseInput, locale: "en" });

    expect(tx.warehouse.create).toHaveBeenCalledWith({
      data: { tenantId: "tenant-1", code: "ALM-001", name: "Main Store" },
    });
  });

  it("el catálogo se crea DESPUÉS de abrir el contexto de tenant (tiene RLS)", async () => {
    const { service, tx, setTenantContext } = buildService();

    await service.provision(baseInput);

    // `catalogs` lleva policy tenant_isolation: crear la fila antes del
    // set_config la rechazaría el WITH CHECK.
    const contextOrder = setTenantContext.mock.invocationCallOrder[0] as number;
    const catalogOrder = tx.catalog.create.mock.invocationCallOrder[0] as number;
    expect(catalogOrder).toBeGreaterThan(contextOrder);
  });

  it("registra un AuditLog auth.register_tenant dentro de la misma tx", async () => {
    const { service, tx, auditService } = buildService();

    await service.provision(baseInput);

    expect(auditService.record).toHaveBeenCalledWith(tx, {
      tenantId: "tenant-1",
      userId: "user-1",
      action: "auth.register_tenant",
      resourceType: "tenant",
      resourceId: "tenant-1",
      ip: "127.0.0.1",
      userAgent: "jest",
    });
  });

  it("catálogo de permisos vacío → roles se crean sin permisos, no falla", async () => {
    const { service, tx } = buildService();
    tx.permission.findMany.mockResolvedValueOnce([]);

    await expect(service.provision(baseInput)).resolves.toEqual({
      tenantId: "tenant-1",
      userId: "user-1",
    });
    expect(tx.rolePermission.createMany).not.toHaveBeenCalled();
  });
  /** F9-EXP-02 — las 18 categorías de gasto nacen con el negocio, en su idioma. */
  it("siembra las 18 categorías de gasto en el idioma del negocio, en la misma transacción", async () => {
    const { service, tx } = buildService();
    await service.provision({ ...baseInput, locale: "en" });
    const llamada = tx.expenseCategory.createMany.mock.calls[0][0];
    expect(llamada.data).toHaveLength(18);
    expect(llamada.data[0]).toEqual({
      tenantId: "tenant-1",
      code: "rent",
      name: "Rent",
      sortOrder: 0,
      createdBy: "user-1",
    });
    expect(llamada.data[17]).toMatchObject({ code: "other", name: "Other", sortOrder: 170 });

    await service.provision(baseInput);
    const enEspanol = tx.expenseCategory.createMany.mock.calls
      .map((c: [{ data: { code: string; name: string }[] }]) => c[0].data)
      .filter((data: { code: string }[]) => data.length === 18);
    expect(enEspanol[1]?.[0]?.name).toBe("Renta");
  });

  /**
   * F10-CASHCAT-01 — los ocho motivos de entrada y de retiro de efectivo nacen
   * con el negocio, activos y con «Desde la caja», en su idioma y en la misma
   * transacción que las 18 de gasto.
   */
  it("siembra los 8 motivos de efectivo en el idioma del negocio, en la misma transacción", async () => {
    const { service, tx } = buildService();
    await service.provision({ ...baseInput, locale: "en" });
    const llamadas = tx.expenseCategory.createMany.mock.calls.map(
      (c: [{ data: Record<string, unknown>[] }]) => c[0].data,
    );
    const deEfectivo = llamadas.find((data: Record<string, unknown>[]) =>
      data.some((fila) => fila.kind === "cash_in"),
    );
    expect(deEfectivo).toHaveLength(8);
    expect(deEfectivo?.[0]).toEqual({
      tenantId: "tenant-1",
      code: "cash_in_change_fund",
      kind: "cash_in",
      cashReason: "change_fund",
      name: "Change for the drawer",
      sortOrder: 0,
      isActive: true,
      cashboxEnabled: true,
      createdBy: "user-1",
    });
    expect(deEfectivo?.map((f: Record<string, unknown>) => f.code)).toEqual([
      "cash_in_change_fund",
      "cash_in_safe",
      "cash_in_owner",
      "cash_in_other",
      "cash_out_safe",
      "cash_out_bank_deposit",
      "cash_out_owner",
      "cash_out_other",
    ]);
    expect(deEfectivo?.[7]).toMatchObject({
      kind: "cash_out",
      cashReason: "other",
      name: "Other",
      sortOrder: 30,
    });
    // Las 18 de gasto siguen saliendo como siempre, sin clase ni marca.
    expect(llamadas.find((data: unknown[]) => data.length === 18)?.[0]).toEqual({
      tenantId: "tenant-1",
      code: "rent",
      name: "Rent",
      sortOrder: 0,
      createdBy: "user-1",
    });

    await service.provision(baseInput);
    const segunda = tx.expenseCategory.createMany.mock.calls
      .map((c: [{ data: Record<string, unknown>[] }]) => c[0].data)
      .filter((data: Record<string, unknown>[]) => data.some((fila) => fila.kind === "cash_out"));
    expect(segunda[1]?.map((f: Record<string, unknown>) => f.name)).toEqual([
      "Fondo para cambio",
      "De la caja fuerte",
      "Aportación del dueño",
      "Otro",
      "A la caja fuerte",
      "Depósito al banco",
      "Retiro del dueño",
      "Otro",
    ]);
  });
});
