import { randomUUID } from "node:crypto";
import { ConfigService } from "@nestjs/config";
import { SALE_CHANNELS_MAX } from "@sellpoint/shared";
import type { Env } from "../../config/env.schema";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";
import type { AuthUser } from "../auth/types/auth-user";
import { SaleChannelsService } from "./sale-channels.service";

/**
 * Integration (Postgres real) — F10-CHANNEL-03: el catálogo de canales.
 *
 * Contra la base de verdad y no contra mocks: las dos reglas que más importan
 * (a lo más uno por omisión, un canal en uso no se borra) las sostiene la
 * base con un UNIQUE parcial y una FK RESTRICT, y un mock no las tiene.
 *
 * Lo que fija:
 *  - crear, renombrar y desactivar; el nombre repetido es 409;
 *  - marcar uno por omisión desmarca el anterior en la misma transacción;
 *  - desactivar el por omisión lo deja de ser; pedir los dos a la vez es 422;
 *  - el canal número 21 → 422 con el tope en los argumentos;
 *  - borrar uno en uso → 409 `pos.channel_in_use`; uno sin uso se borra;
 *  - leer lo puede quien vende o administra; sin ninguno de esos permisos, 403.
 *
 * El 403 de ESCRIBIR sin `tenants:manage` lo pone el guard: lo prueba el e2e
 * `pos-sale-channels.e2e-spec.ts`.
 */
describe("SaleChannelsService (F10-CHANNEL-03)", () => {
  let prisma: PrismaService;
  let service: SaleChannelsService;
  const stamp = Date.now();

  /** Un negocio nuevo con su dueña (todos los permisos que importan aquí). */
  async function negocioNuevo() {
    const tenantId = (
      await prisma.tenant.create({
        data: { name: `ChannelSvc ${stamp} ${randomUUID().slice(0, 6)}` },
      })
    ).id;
    const usuario = await prisma.withTenantContext(tenantId, (tx) =>
      tx.user.create({
        data: {
          tenantId,
          email: `channel-svc-${randomUUID()}@example.com`,
          firstName: "Ana",
          lastName: "Dueña",
        },
      }),
    );
    const duena: AuthUser = {
      userId: usuario.id,
      tenantId,
      permissions: ["tenants:manage", "pos:sell", "pos:view"],
      locale: "es",
    };
    return { tenantId, duena };
  }

  const porOmision = async (tenantId: string) =>
    (
      await prisma.withTenantContext(tenantId, (tx) =>
        tx.saleChannel.findMany({ where: { tenantId, isDefault: true }, select: { name: true } }),
      )
    ).map((c) => c.name);

  beforeAll(async () => {
    prisma = new PrismaService(
      new ConfigService<Env, true>({ DATABASE_URL: process.env.DATABASE_URL }),
    );
    await prisma.onModuleInit();
    service = new SaleChannelsService(prisma);
  });

  afterAll(async () => {
    await prisma.onModuleDestroy();
  });

  it("crea un canal con sus valores por omisión y al final de la lista", async () => {
    const { duena } = await negocioNuevo();
    const primero = await service.create(duena, { name: "Mostrador", kind: "counter" });
    const segundo = await service.create(duena, {
      name: "Uber Eats",
      kind: "delivery_app",
      defaultPaymentMethod: "transfer",
    });

    expect(primero).toEqual({
      id: expect.any(String),
      name: "Mostrador",
      kind: "counter",
      defaultPaymentMethod: null,
      isDefault: false,
      isActive: true,
      sortOrder: 10,
    });
    expect(segundo).toMatchObject({ defaultPaymentMethod: "transfer", sortOrder: 20 });
    expect((await service.list(duena, {})).map((c) => c.name)).toEqual(["Mostrador", "Uber Eats"]);
  });

  it("renombra y desactiva; la caja (`active=true`) ya no lo ve, Mi perfil sí", async () => {
    const { duena } = await negocioNuevo();
    const canal = await service.create(duena, { name: "Para llevr", kind: "takeout" });

    const renombrado = await service.update(duena, canal.id, { name: "Para llevar" });
    expect(renombrado.name).toBe("Para llevar");

    const desactivado = await service.update(duena, canal.id, { isActive: false });
    expect(desactivado.isActive).toBe(false);
    expect(await service.list(duena, { active: true })).toEqual([]);
    expect((await service.list(duena, {})).map((c) => c.name)).toEqual(["Para llevar"]);
  });

  it("un nombre repetido con otra capitalización es 409, al crear y al renombrar", async () => {
    const { duena } = await negocioNuevo();
    await service.create(duena, { name: "Uber Eats", kind: "delivery_app" });
    const otro = await service.create(duena, { name: "Rappi", kind: "delivery_app" });

    await expect(service.create(duena, { name: "uber eats", kind: "other" })).rejects.toMatchObject(
      { status: 409, response: { message: "pos.channel_name_taken" } },
    );
    await expect(service.update(duena, otro.id, { name: "UBER EATS" })).rejects.toMatchObject({
      status: 409,
      response: { message: "pos.channel_name_taken" },
    });
  });

  it("el por omisión es único: marcar otro desmarca el anterior, al crear y al editar", async () => {
    const { tenantId, duena } = await negocioNuevo();
    await service.create(duena, { name: "Mostrador", kind: "counter", isDefault: true });
    const llevar = await service.create(duena, {
      name: "Para llevar",
      kind: "takeout",
      isDefault: true,
    });
    expect(await porOmision(tenantId)).toEqual(["Para llevar"]);

    const app = await service.create(duena, { name: "Uber Eats", kind: "delivery_app" });
    const marcado = await service.update(duena, app.id, { isDefault: true });
    expect(marcado.isDefault).toBe(true);
    expect(await porOmision(tenantId)).toEqual(["Uber Eats"]);
    expect((await service.list(duena, {})).find((c) => c.id === llevar.id)?.isDefault).toBe(false);
  });

  it("desactivar el por omisión lo deja de ser; pedir por omisión e inactivo a la vez es 422", async () => {
    const { tenantId, duena } = await negocioNuevo();
    const canal = await service.create(duena, {
      name: "Mostrador",
      kind: "counter",
      isDefault: true,
    });

    const desactivado = await service.update(duena, canal.id, { isActive: false });
    expect(desactivado).toMatchObject({ isActive: false, isDefault: false });
    expect(await porOmision(tenantId)).toEqual([]);

    await expect(service.update(duena, canal.id, { isDefault: true })).rejects.toMatchObject({
      status: 422,
      response: { message: "pos.channel_default_inactive" },
    });
    await expect(
      service.create(duena, { name: "Otro", kind: "other", isDefault: true, isActive: false }),
    ).rejects.toMatchObject({ status: 422, response: { message: "pos.channel_default_inactive" } });
  });

  it(`el canal número ${SALE_CHANNELS_MAX + 1} → 422 con el tope; los inactivos cuentan`, async () => {
    const { duena } = await negocioNuevo();
    for (let i = 1; i <= SALE_CHANNELS_MAX; i++) {
      await service.create(duena, { name: `Canal ${i}`, kind: "other", isActive: i % 2 === 0 });
    }
    await expect(service.create(duena, { name: "Uno más", kind: "other" })).rejects.toMatchObject({
      status: 422,
      response: { message: "pos.channels_limit", args: { max: SALE_CHANNELS_MAX } },
    });
    expect(await service.list(duena, {})).toHaveLength(SALE_CHANNELS_MAX);
  });

  it("borrar un canal en uso → 409 y sigue ahí; uno sin uso se borra; uno ajeno → 404", async () => {
    const { tenantId, duena } = await negocioNuevo();
    const usado = await service.create(duena, { name: "Mostrador", kind: "counter" });
    const libre = await service.create(duena, { name: "Sin uso", kind: "other" });
    await prisma.withTenantContext(tenantId, async (tx) => {
      const almacen = await tx.warehouse.create({
        data: { tenantId, code: "CEN", name: "Central" },
      });
      const turno = await tx.cashboxSession.create({
        data: {
          folio: `TUR-${randomUUID().slice(0, 8)}`,
          tenantId,
          warehouseId: almacen.id,
          openedBy: duena.userId,
        },
      });
      await tx.sale.create({
        data: {
          tenantId,
          folio: `VTA-${randomUUID().slice(0, 12)}`,
          warehouseId: almacen.id,
          cashboxSessionId: turno.id,
          paymentMethod: "cash",
          subtotal: "10.00",
          total: "10.00",
          createdBy: duena.userId,
          channelId: usado.id,
        },
      });
    });

    await expect(service.remove(duena, usado.id)).rejects.toMatchObject({
      status: 409,
      response: { message: "pos.channel_in_use" },
    });
    await service.remove(duena, libre.id);
    expect((await service.list(duena, {})).map((c) => c.name)).toEqual(["Mostrador"]);

    const ajeno = await negocioNuevo();
    await expect(service.remove(ajeno.duena, usado.id)).rejects.toMatchObject({ status: 404 });
    await expect(service.update(ajeno.duena, usado.id, { name: "X" })).rejects.toMatchObject({
      status: 404,
    });
  });

  it("leer lo puede quien vende, ve el historial, lee reportes o administra; nadie más", async () => {
    const { duena } = await negocioNuevo();
    await service.create(duena, { name: "Mostrador", kind: "counter" });
    const con = (permissions: string[]): AuthUser => ({ ...duena, permissions });

    for (const permiso of ["pos:sell", "pos:view", "reports:read", "tenants:manage"]) {
      expect((await service.list(con([permiso]), {})).map((c) => c.name)).toEqual(["Mostrador"]);
    }
    await expect(service.list(con(["inventory:read"]), {})).rejects.toMatchObject({
      status: 403,
      response: { message: "auth.forbidden" },
    });
  });
});
