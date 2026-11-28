import { randomUUID } from "node:crypto";
import { ConfigService } from "@nestjs/config";
import { DEFAULT_RESTAURANT_SETTINGS } from "@sellpoint/shared";
import type { Env } from "../../config/env.schema";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";
import { AuditService } from "../audit/audit.service";
import type { AuthUser } from "../auth/types/auth-user";
import { restaurantSettingsUpdateDto } from "./dto/settings.dto";
import { RestaurantSettingsService } from "./settings.service";

const META = { ip: "127.0.0.1", userAgent: "jest" };

/**
 * Integration (Postgres real) — F9-RESTO-07: la configuración del módulo.
 *
 * Lo que fija:
 *  - sin fila responde los valores de fábrica (por persona, sin canal) y no
 *    la crea al leer;
 *  - cambiarla crea la fila con el resto en sus valores de fábrica, y deja
 *    rastro en la auditoría con el antes y el después;
 *  - el canal de las ventas en mesa tiene que ser un canal ACTIVO de ESTE
 *    negocio: uno de otro negocio, o desactivado, es 422 y no guarda nada;
 *  - `null` lo quita.
 *
 * Quién lee (`restaurant:read`, también el Cajero) y quién cambia
 * (`tenants:manage`) lo pone el guard: lo prueba
 * `restaurant-module.e2e-spec.ts`.
 */
describe("RestaurantSettingsService (F9-RESTO-07)", () => {
  let prisma: PrismaService;
  let service: RestaurantSettingsService;
  const stamp = Date.now();

  async function negocioNuevo() {
    const tenantId = (
      await prisma.tenant.create({
        data: { name: `Resto config ${stamp} ${randomUUID().slice(0, 6)}` },
      })
    ).id;
    return prisma.withTenantContext(tenantId, async (tx) => {
      const usuario = await tx.user.create({
        data: {
          tenantId,
          email: `resto-settings-${randomUUID()}@example.com`,
          firstName: "Ana",
          lastName: "Dueña",
        },
      });
      const duena: AuthUser = {
        userId: usuario.id,
        tenantId,
        permissions: ["restaurant:read", "tenants:manage"],
        locale: "es",
      };
      const canal = await tx.saleChannel.create({
        data: { tenantId, name: "En mesa", kind: "dine_in" },
      });
      const viejo = await tx.saleChannel.create({
        data: { tenantId, name: "Salón viejo", kind: "dine_in", isActive: false },
      });
      return { tenantId, duena, canal: canal.id, viejo: viejo.id };
    });
  }

  const cambiar = (user: AuthUser, input: unknown) =>
    service.update(user, restaurantSettingsUpdateDto.parse(input), META);

  const filaDe = (tenantId: string) =>
    prisma.withTenantContext(tenantId, (tx) =>
      tx.restaurantSettings.findUnique({ where: { tenantId } }),
    );

  beforeAll(async () => {
    prisma = new PrismaService(
      new ConfigService<Env, true>({ DATABASE_URL: process.env.DATABASE_URL }),
    );
    await prisma.onModuleInit();
    service = new RestaurantSettingsService(prisma, new AuditService());
  });

  afterAll(async () => {
    await prisma.onModuleDestroy();
  });

  it("sin fila responde los valores de fábrica y leer no la crea", async () => {
    const { tenantId, duena } = await negocioNuevo();

    await expect(service.get(duena)).resolves.toEqual({
      useSeats: true,
      dineInChannelId: null,
      offered: false,
    });
    expect(DEFAULT_RESTAURANT_SETTINGS).toEqual({ useSeats: true, dineInChannelId: null });
    expect(await filaDe(tenantId)).toBeNull();
  });

  it("cambiar un campo crea la fila con el otro en su valor de fábrica y lo audita", async () => {
    const { tenantId, duena, canal } = await negocioNuevo();

    await expect(cambiar(duena, { dineInChannelId: canal })).resolves.toEqual({
      useSeats: true,
      dineInChannelId: canal,
    });
    await expect(cambiar(duena, { useSeats: false })).resolves.toEqual({
      useSeats: false,
      dineInChannelId: canal,
    });
    await expect(service.get(duena)).resolves.toEqual({
      useSeats: false,
      dineInChannelId: canal,
      offered: false,
    });
    expect(await filaDe(tenantId)).toMatchObject({ useSeats: false, updatedBy: duena.userId });

    const rastro = await prisma.withTenantContext(tenantId, (tx) =>
      tx.auditLog.findMany({
        where: { tenantId, action: "restaurant.settings.update" },
        orderBy: { createdAt: "asc" },
        select: { before: true, after: true, userId: true },
      }),
    );
    expect(rastro).toEqual([
      {
        before: { useSeats: true, dineInChannelId: null },
        after: { useSeats: true, dineInChannelId: canal },
        userId: duena.userId,
      },
      {
        before: { useSeats: true, dineInChannelId: canal },
        after: { useSeats: false, dineInChannelId: canal },
        userId: duena.userId,
      },
    ]);
  });

  it("un canal de OTRO negocio es 422 y no guarda nada", async () => {
    const a = await negocioNuevo();
    const b = await negocioNuevo();

    await expect(cambiar(a.duena, { dineInChannelId: b.canal })).rejects.toMatchObject({
      status: 422,
      response: { message: "pos.channel_not_available" },
    });
    expect(await filaDe(a.tenantId)).toBeNull();
  });

  it("un canal desactivado es 422; `null` quita el canal", async () => {
    const { duena, canal, viejo } = await negocioNuevo();
    await cambiar(duena, { dineInChannelId: canal });

    await expect(cambiar(duena, { dineInChannelId: viejo })).rejects.toMatchObject({
      status: 422,
      response: { message: "pos.channel_not_available" },
    });
    await expect(service.get(duena)).resolves.toEqual({
      useSeats: true,
      dineInChannelId: canal,
      offered: false,
    });

    await expect(cambiar(duena, { dineInChannelId: null })).resolves.toEqual({
      useSeats: true,
      dineInChannelId: null,
    });
  });

  /**
   * F9-RESTO-34 — `offered`: si Mi perfil le ofrece la tarjeta «Restaurante».
   * El tipo atiende en mesa, o las mesas están encendidas, o ya hay mesas
   * dadas de alta. La ferretería que las apaga desde Mi perfil no pierde la
   * tarjeta porque ya tiene mesas.
   */
  describe("offered (F9-RESTO-34)", () => {
    const conPerfil = (
      tenantId: string,
      data: { businessType?: string; usesRestaurant?: boolean },
    ) => prisma.tenant.update({ where: { id: tenantId }, data });
    const ofrecida = async (duena: AuthUser) => (await service.get(duena)).offered;

    it("un restaurante y una cafetería la ven; una ferretería apagada y sin mesas, no", async () => {
      const negocio = await negocioNuevo();
      await conPerfil(negocio.tenantId, { businessType: "restaurant" });
      expect(await ofrecida(negocio.duena)).toBe(true);
      await conPerfil(negocio.tenantId, { businessType: "cafe" });
      expect(await ofrecida(negocio.duena)).toBe(true);
      await conPerfil(negocio.tenantId, { businessType: "hardware" });
      expect(await ofrecida(negocio.duena)).toBe(false);
    });

    it("una ferretería con las mesas encendidas desde el backoffice la ve", async () => {
      const negocio = await negocioNuevo();
      await conPerfil(negocio.tenantId, { businessType: "hardware", usesRestaurant: true });

      expect(await ofrecida(negocio.duena)).toBe(true);
    });

    it("la ferretería que las apagó la sigue viendo porque ya tiene mesas", async () => {
      const negocio = await negocioNuevo();
      await conPerfil(negocio.tenantId, { businessType: "hardware", usesRestaurant: false });
      await prisma.withTenantContext(negocio.tenantId, async (tx) => {
        const almacen = await tx.warehouse.create({
          data: { tenantId: negocio.tenantId, code: "CEN", name: "Centro" },
        });
        await tx.restaurantTable.create({
          data: {
            tenantId: negocio.tenantId,
            warehouseId: almacen.id,
            name: "Mesa 1",
            seats: 4,
            createdBy: negocio.duena.userId,
          },
        });
      });

      expect(await ofrecida(negocio.duena)).toBe(true);
    });
  });
});
