import { ConfigService } from "@nestjs/config";
import type { Env } from "../../../config/env.schema";
import type { Prisma } from "../../../generated/prisma/client";
import type { ClockPort } from "../../../infrastructure/clock/clock.port";
import { RefreshTokenService } from "./refresh-token.service";

const NOW = new Date("2026-08-12T12:00:00Z");

function buildService(overrides?: { ttlDays?: number; familyMaxDays?: number }) {
  const clock = { now: () => NOW } as ClockPort;
  const configService = new ConfigService<Env, true>({
    REFRESH_TOKEN_TTL_DAYS: overrides?.ttlDays ?? 7,
    REFRESH_FAMILY_MAX_DAYS: overrides?.familyMaxDays ?? 30,
  });
  const service = new RefreshTokenService(clock, configService);
  return { service, clock };
}

function buildTx(
  updateManyResult: { count: number },
  current: { usedAt: Date | null; revokedAt: Date | null } | null = {
    usedAt: new Date(NOW.getTime() - 60_000),
    revokedAt: null,
  },
) {
  const updateMany = jest.fn().mockResolvedValue(updateManyResult);
  const findUnique = jest.fn().mockResolvedValue(current);
  const tx = { refreshToken: { updateMany, findUnique } } as unknown as Prisma.TransactionClient;
  return { tx, updateMany, findUnique };
}

describe("RefreshTokenService (f1-auth AD-6)", () => {
  it("buildExpiry suma REFRESH_TOKEN_TTL_DAYS a la hora actual del clock", () => {
    const { service } = buildService({ ttlDays: 7 });

    expect(service.buildExpiry()).toEqual(new Date(NOW.getTime() + 7 * 24 * 60 * 60 * 1000));
  });

  it("isFamilyOverCap: false justo por debajo del cap, true por encima", () => {
    const { service } = buildService({ familyMaxDays: 30 });
    const withinCap = new Date(NOW.getTime() - 29 * 24 * 60 * 60 * 1000);
    const overCap = new Date(NOW.getTime() - 31 * 24 * 60 * 60 * 1000);

    expect(service.isFamilyOverCap(withinCap)).toBe(false);
    expect(service.isFamilyOverCap(overCap)).toBe(true);
  });

  it("markUsedOrRevokeFamily: UPDATE afecta 1 fila → rotated, NO revoca la familia", async () => {
    const { service } = buildService();
    const { tx, updateMany } = buildTx({ count: 1 });

    const result = await service.markUsedOrRevokeFamily(tx, "token-1", "family-1");

    expect(result).toBe("rotated");
    expect(updateMany).toHaveBeenCalledTimes(1);
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: "token-1", usedAt: null, revokedAt: null },
      data: { usedAt: NOW },
    });
  });

  it("markUsedOrRevokeFamily: affectedRows=0 pasada la gracia (reuse) → reused y revoca TODA la familia", async () => {
    const { service } = buildService();
    const { tx, updateMany } = buildTx({ count: 0 });

    const result = await service.markUsedOrRevokeFamily(tx, "token-1", "family-1");

    expect(result).toBe("reused");
    // 1ra llamada: el UPDATE condicional que falló. 2da: revokeFamily().
    expect(updateMany).toHaveBeenCalledTimes(2);
    expect(updateMany).toHaveBeenNthCalledWith(2, {
      where: { familyId: "family-1", revokedAt: null },
      data: { revokedAt: NOW },
    });
  });

  /** F10-SEC2-15 — perder la carrera hace menos de 30 s es gracia, no robo. */
  it("markUsedOrRevokeFamily: affectedRows=0 dentro de la gracia → grace y NO revoca", async () => {
    const { service } = buildService();
    const { tx, updateMany } = buildTx(
      { count: 0 },
      { usedAt: new Date(NOW.getTime() - 30_000), revokedAt: null },
    );

    const result = await service.markUsedOrRevokeFamily(tx, "token-1", "family-1");

    expect(result).toBe("grace");
    expect(updateMany).toHaveBeenCalledTimes(1);
  });

  it("markUsedOrRevokeFamily: un token revocado nunca cae en la gracia", async () => {
    const { service } = buildService();
    const { tx } = buildTx({ count: 0 }, { usedAt: NOW, revokedAt: NOW });

    expect(await service.markUsedOrRevokeFamily(tx, "token-1", "family-1")).toBe("reused");
  });

  it("isWithinReuseGrace: hasta 30 s sí; a los 31 s, revocado o sin usar, no", () => {
    const { service } = buildService();
    const hace = (ms: number) => new Date(NOW.getTime() - ms);

    expect(service.isWithinReuseGrace(hace(30_000), null)).toBe(true);
    expect(service.isWithinReuseGrace(hace(31_000), null)).toBe(false);
    expect(service.isWithinReuseGrace(hace(1_000), NOW)).toBe(false);
    expect(service.isWithinReuseGrace(null, null)).toBe(false);
  });

  it("revokeFamily marca revokedAt=now() en todos los tokens no revocados de la familia", async () => {
    const { service } = buildService();
    const { tx, updateMany } = buildTx({ count: 2 });

    await service.revokeFamily(tx, "family-1");

    expect(updateMany).toHaveBeenCalledWith({
      where: { familyId: "family-1", revokedAt: null },
      data: { revokedAt: NOW },
    });
  });
});
