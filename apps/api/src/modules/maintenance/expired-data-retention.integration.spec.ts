import { randomUUID } from "node:crypto";
import { ConfigService } from "@nestjs/config";
import type { Env } from "../../config/env.schema";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";
import { ExpiredDataRetentionJob } from "./expired-data-retention.job";

/**
 * F10-SEC2-21 — la limpieza diaria de lo que ya venció, contra la base de
 * verdad y con el reloj simulado. Por cada tabla, una fila que ya no sirve se
 * va y una que todavía puede servir se queda:
 *
 *   · refresh_tokens: se borra solo lo que ya expiró Y nació antes del tope de
 *     la familia más un TTL. Así una familia viva nunca pierde su token más
 *     viejo, que es el que mide su tope de 30 días.
 *   · email_verification_tokens y password_reset_tokens: vencidos hace más de
 *     siete días.
 *   · auth_challenges: en cuanto vencen (duran cinco minutos).
 *   · site_events: más de 13 meses (deja comparar contra el mismo mes del año
 *     anterior).
 *
 * Es de integración porque lo que importa es el SQL: un mock de Prisma
 * aprobaría cualquier `where`.
 */
const AHORA = new Date("2026-12-19T20:00:00.000Z");
const DIA_MS = 24 * 60 * 60 * 1000;
const haceDias = (dias: number) => new Date(AHORA.getTime() - dias * DIA_MS);
const enDias = (dias: number) => new Date(AHORA.getTime() + dias * DIA_MS);

describe("ExpiredDataRetentionJob contra Postgres (F10-SEC2-21)", () => {
  let prisma: PrismaService;
  let job: ExpiredDataRetentionJob;
  const stamp = Date.now();
  let tenantId: string;
  let userId: string;

  async function refresh(createdAt: Date, expiresAt: Date): Promise<string> {
    const fila = await prisma.refreshToken.create({
      data: {
        tenantId,
        userId,
        tokenHash: `rt-${randomUUID()}`,
        familyId: randomUUID(),
        createdAt,
        expiresAt,
      },
    });
    return fila.id;
  }

  async function verificacion(expiresAt: Date): Promise<string> {
    const fila = await prisma.emailVerificationToken.create({
      data: { tenantId, userId, tokenHash: `ev-${randomUUID()}`, expiresAt },
    });
    return fila.id;
  }

  async function restablecer(expiresAt: Date): Promise<string> {
    const fila = await prisma.passwordResetToken.create({
      data: { tenantId, userId, tokenHash: `pr-${randomUUID()}`, expiresAt },
    });
    return fila.id;
  }

  async function reto(expiresAt: Date): Promise<string> {
    const fila = await prisma.authChallenge.create({
      data: {
        tenantId,
        userId,
        purpose: "login",
        tokenHash: `ac-${randomUUID()}`,
        challenge: "reto",
        expiresAt,
      },
    });
    return fila.id;
  }

  async function visita(createdAt: Date): Promise<string> {
    const fila = await prisma.siteEvent.create({
      data: { event: "cta_click", market: "mx", locale: "es", createdAt },
    });
    return fila.id;
  }

  beforeAll(async () => {
    prisma = new PrismaService(
      new ConfigService<Env, true>({ DATABASE_URL: process.env.DATABASE_URL }),
    );
    await prisma.onModuleInit();
    job = new ExpiredDataRetentionJob(
      prisma,
      new ConfigService<Env, true>({ REFRESH_FAMILY_MAX_DAYS: 30, REFRESH_TOKEN_TTL_DAYS: 7 }),
    );

    tenantId = (await prisma.tenant.create({ data: { name: `Limpieza ${stamp}` } })).id;
    userId = (
      await prisma.withTenantContext(tenantId, (tx) =>
        tx.user.create({
          data: {
            tenantId,
            email: `limpieza-${stamp}@example.com`,
            firstName: "Lim",
            lastName: "Pieza",
          },
        }),
      )
    ).id;
  });

  afterAll(async () => {
    await prisma.refreshToken.deleteMany({ where: { tenantId } });
    await prisma.emailVerificationToken.deleteMany({ where: { tenantId } });
    await prisma.passwordResetToken.deleteMany({ where: { tenantId } });
    await prisma.authChallenge.deleteMany({ where: { tenantId } });
    await prisma.withTenantContext(tenantId, (tx) => tx.user.deleteMany({ where: { tenantId } }));
    await prisma.tenant.deleteMany({ where: { id: tenantId } });
    await prisma.onModuleDestroy();
  });

  it("borra cada cosa vencida y conserva lo que todavía puede servir", async () => {
    // 30 días de tope de familia + 7 de TTL = 37 días.
    const refreshMuerto = await refresh(haceDias(40), haceDias(33));
    const refreshDeFamiliaViva = await refresh(haceDias(20), haceDias(13));
    const refreshVigente = await refresh(haceDias(2), enDias(5));

    const verificacionVieja = await verificacion(haceDias(8));
    const verificacionReciente = await verificacion(haceDias(3));
    const restablecerViejo = await restablecer(haceDias(8));
    const restablecerReciente = await restablecer(haceDias(1));

    const retoVencido = await reto(haceDias(1));
    const retoVigente = await reto(enDias(1));

    const visitaVieja = await visita(haceDias(400));
    const visitaDelAnoPasado = await visita(haceDias(380));

    const resultado = await job.run(AHORA);

    expect(resultado.refreshTokens).toBeGreaterThanOrEqual(1);
    expect(resultado.emailVerificationTokens).toBeGreaterThanOrEqual(1);
    expect(resultado.passwordResetTokens).toBeGreaterThanOrEqual(1);
    expect(resultado.siteEvents).toBeGreaterThanOrEqual(1);

    expect(await prisma.refreshToken.findUnique({ where: { id: refreshMuerto } })).toBeNull();
    expect(
      await prisma.refreshToken.findUnique({ where: { id: refreshDeFamiliaViva } }),
    ).not.toBeNull();
    expect(await prisma.refreshToken.findUnique({ where: { id: refreshVigente } })).not.toBeNull();

    expect(
      await prisma.emailVerificationToken.findUnique({ where: { id: verificacionVieja } }),
    ).toBeNull();
    expect(
      await prisma.emailVerificationToken.findUnique({ where: { id: verificacionReciente } }),
    ).not.toBeNull();
    expect(
      await prisma.passwordResetToken.findUnique({ where: { id: restablecerViejo } }),
    ).toBeNull();
    expect(
      await prisma.passwordResetToken.findUnique({ where: { id: restablecerReciente } }),
    ).not.toBeNull();

    expect(resultado.authChallenges).toBeGreaterThanOrEqual(1);
    expect(await prisma.authChallenge.findUnique({ where: { id: retoVencido } })).toBeNull();
    expect(await prisma.authChallenge.findUnique({ where: { id: retoVigente } })).not.toBeNull();

    expect(await prisma.siteEvent.findUnique({ where: { id: visitaVieja } })).toBeNull();
    expect(await prisma.siteEvent.findUnique({ where: { id: visitaDelAnoPasado } })).not.toBeNull();

    await prisma.siteEvent.deleteMany({ where: { id: visitaDelAnoPasado } });
  });

  it("un refresh viejo que todavía no expira no se toca", async () => {
    // No debería existir (el TTL lo impide), pero si existe es una sesión
    // viva: la limpieza nunca decide por la sesión, solo recoge lo vencido.
    const raro = await refresh(haceDias(45), enDias(1));

    await job.run(AHORA);

    expect(await prisma.refreshToken.findUnique({ where: { id: raro } })).not.toBeNull();
  });

  it("correrlo otra vez no borra nada de lo que quedó: idempotente", async () => {
    const vigente = await refresh(haceDias(1), enDias(6));

    await job.run(AHORA);
    await job.run(AHORA);

    expect(await prisma.refreshToken.findUnique({ where: { id: vigente } })).not.toBeNull();
  });
});
