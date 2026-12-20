import type { ArgumentsHost, INestApplication } from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";
import { I18nService } from "nestjs-i18n";
import type { App } from "supertest/types";
import { AppModule } from "../../src/app.module";
import { AllExceptionsFilter } from "../../src/common/filters/all-exceptions.filter";
import { PrismaService } from "../../src/infrastructure/prisma/prisma.service";
import { MAILER } from "../../src/modules/mail/mailer.port";
import { NoopMailer } from "../../src/modules/mail/noop.mailer";
import { registerTenant, type TenantFixture } from "./support/billing-scenario";
import { startTestApp } from "./support/start-test-app";

/**
 * F10-SEC2 lote 6 (S2): errores REALES de Postgres con Prisma 7 y el adapter pg
 * (no formas armadas a mano) pasan por el filtro global. Fija cómo llegan
 * (P2002, P2010, P2034, P2039 con `meta.driverAdapterError.cause.originalCode`)
 * y que cada uno salga 409 `errors.concurrent_change`, sin Sentry.
 */
describe("Choques reales de la base en el filtro global", () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let filter: AllExceptionsFilter;
  let negocio: TenantFixture;
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MAILER)
      .useClass(NoopMailer)
      .compile();
    app = moduleFixture.createNestApplication();
    await startTestApp(app);
    prisma = app.get(PrismaService);
    filter = new AllExceptionsFilter(app.get(I18nService));
    negocio = await registerTenant(app, "zzv-filter");
    await prisma.withTenantContext(negocio.tenantId, async (tx) => {
      await tx.$executeRaw`INSERT INTO tenant_sequences (tenant_id, key, next_value) VALUES (${negocio.tenantId}::uuid, 'zzv1', 0), (${negocio.tenantId}::uuid, 'zzv2', 0) ON CONFLICT DO NOTHING`;
    });
  });

  afterAll(async () => {
    await app.close();
  });

  function run(exception: unknown) {
    let status = 0;
    let body: unknown;
    const response = {
      status: (s: number) => {
        status = s;
        return response;
      },
      json: (b: unknown) => {
        body = b;
        return response;
      },
      setHeader: () => undefined,
    };
    const host = {
      switchToHttp: () => ({
        getResponse: () => response,
        getRequest: () => ({ method: "POST", url: "/zz?nombre=Maria", locale: "es", headers: {} }),
      }),
    } as unknown as ArgumentsHost;
    filter.catch(exception, host);
    return { status, body };
  }

  const describeError = (e: unknown) => {
    const err = e as { constructor?: { name?: string }; code?: unknown; meta?: unknown };
    return JSON.stringify({ cls: err?.constructor?.name, code: err?.code, meta: err?.meta });
  };

  async function capture(fn: () => Promise<unknown>): Promise<unknown> {
    try {
      await fn();
    } catch (e) {
      return e;
    }
    throw new Error("se esperaba un error");
  }

  it("P2002 de una consulta del modelo (duplicado real)", async () => {
    const e = await capture(() =>
      prisma.withTenantContext(negocio.tenantId, (tx) =>
        tx.tenantSequence.create({ data: { tenantId: negocio.tenantId, key: "zzv1" } }),
      ),
    );
    console.log("P2002 modelo:", describeError(e));
    expect(run(e)).toMatchObject({ status: 409, body: { code: "errors.concurrent_change" } });
  });

  it("23505 de una consulta cruda", async () => {
    const e = await capture(() =>
      prisma.withTenantContext(
        negocio.tenantId,
        (tx) =>
          tx.$executeRaw`INSERT INTO tenant_sequences (tenant_id, key) VALUES (${negocio.tenantId}::uuid, 'zzv1')`,
      ),
    );
    console.log("23505 crudo:", describeError(e));
    expect(run(e)).toMatchObject({ status: 409, body: { code: "errors.concurrent_change" } });
  });

  /** Sostiene el candado de `key` en otra transacción mientras corre `fn`. */
  async function withHeldLock(key: string, fn: () => Promise<unknown>) {
    let soltar: () => void = () => undefined;
    const liberado = new Promise<void>((r) => {
      soltar = r;
    });
    let tomado: () => void = () => undefined;
    const listo = new Promise<void>((r) => {
      tomado = r;
    });
    const holder = prisma.withTenantContext(negocio.tenantId, async (tx) => {
      await tx.$queryRaw`SELECT key FROM tenant_sequences WHERE tenant_id = ${negocio.tenantId}::uuid AND key = ${key} FOR UPDATE`;
      tomado();
      await liberado;
    });
    await listo;
    try {
      return await capture(fn);
    } finally {
      soltar();
      await holder;
    }
  }

  it("55P03 de una consulta cruda (NOWAIT)", async () => {
    const e = await withHeldLock("zzv1", () =>
      prisma.withTenantContext(
        negocio.tenantId,
        (tx) =>
          tx.$queryRaw`SELECT key FROM tenant_sequences WHERE tenant_id = ${negocio.tenantId}::uuid AND key = 'zzv1' FOR UPDATE NOWAIT`,
      ),
    );
    console.log("55P03 crudo:", describeError(e));
    expect(run(e)).toMatchObject({ status: 409, body: { code: "errors.concurrent_change" } });
  });

  it("55P03 de una consulta del modelo (lock_timeout)", async () => {
    const e = await withHeldLock("zzv1", () =>
      prisma.withTenantContext(negocio.tenantId, async (tx) => {
        await tx.$executeRaw`SET LOCAL lock_timeout = '200ms'`;
        await tx.tenantSequence.update({
          where: { tenantId_key: { tenantId: negocio.tenantId, key: "zzv1" } },
          data: { nextValue: { increment: 1 } },
        });
      }),
    );
    console.log("55P03 modelo:", describeError(e));
    expect(run(e)).toMatchObject({ status: 409, body: { code: "errors.concurrent_change" } });
  });

  it("40P01 real (un deadlock entre dos transacciones, una por modelo)", async () => {
    let paso: () => void = () => undefined;
    const ambosTomaron = new Promise<void>((r) => {
      paso = r;
    });
    let tomados = 0;
    const marcar = () => {
      tomados += 1;
      if (tomados === 2) paso();
    };
    const a = capture(() =>
      prisma.withTenantContext(negocio.tenantId, async (tx) => {
        await tx.$queryRaw`SELECT key FROM tenant_sequences WHERE tenant_id = ${negocio.tenantId}::uuid AND key = 'zzv1' FOR UPDATE`;
        marcar();
        await ambosTomaron;
        await tx.tenantSequence.update({
          where: { tenantId_key: { tenantId: negocio.tenantId, key: "zzv2" } },
          data: { nextValue: { increment: 1 } },
        });
      }),
    ).catch((e) => e);
    const b = capture(() =>
      prisma.withTenantContext(negocio.tenantId, async (tx) => {
        await tx.$queryRaw`SELECT key FROM tenant_sequences WHERE tenant_id = ${negocio.tenantId}::uuid AND key = 'zzv2' FOR UPDATE`;
        marcar();
        await ambosTomaron;
        await sleep(50);
        await tx.$queryRaw`SELECT key FROM tenant_sequences WHERE tenant_id = ${negocio.tenantId}::uuid AND key = 'zzv1' FOR UPDATE`;
      }),
    ).catch((e) => e);
    const resultados = await Promise.all([a, b]);
    const errores = resultados.filter((r) => r instanceof Error || typeof r === "object");
    for (const e of errores) {
      console.log("40P01:", describeError(e), (e as Error).message?.slice(0, 120));
    }
    const conDeadlock = errores.filter((e) => /deadlock/i.test(String((e as Error).message)));
    expect(conDeadlock.length).toBeGreaterThanOrEqual(1);
    for (const e of conDeadlock) {
      expect(run(e)).toMatchObject({ status: 409, body: { code: "errors.concurrent_change" } });
    }
  });

  it("40001 real (serializable, consulta del modelo)", async () => {
    let leyo: () => void = () => undefined;
    const aLeyo = new Promise<void>((r) => {
      leyo = r;
    });
    let commit: () => void = () => undefined;
    const bHizoCommit = new Promise<void>((r) => {
      commit = r;
    });
    const a = capture(() =>
      prisma.$transaction(
        async (tx) => {
          await tx.$executeRaw`SELECT set_config('app.tenant_id', ${negocio.tenantId}::text, true)`;
          await tx.tenantSequence.findUnique({
            where: { tenantId_key: { tenantId: negocio.tenantId, key: "zzv2" } },
          });
          leyo();
          await bHizoCommit;
          await tx.tenantSequence.update({
            where: { tenantId_key: { tenantId: negocio.tenantId, key: "zzv2" } },
            data: { nextValue: { increment: 1 } },
          });
        },
        { isolationLevel: "Serializable", timeout: 10_000 },
      ),
    );
    await aLeyo;
    await prisma.withTenantContext(negocio.tenantId, (tx) =>
      tx.tenantSequence.update({
        where: { tenantId_key: { tenantId: negocio.tenantId, key: "zzv2" } },
        data: { nextValue: { increment: 1 } },
      }),
    );
    commit();
    const e = await a;
    console.log("40001 modelo:", describeError(e), (e as Error).message?.slice(0, 120));
    expect(run(e)).toMatchObject({ status: 409, body: { code: "errors.concurrent_change" } });
  });

  it("el 409 trae el texto en español neutro", async () => {
    const e = await capture(() =>
      prisma.withTenantContext(negocio.tenantId, (tx) =>
        tx.tenantSequence.create({ data: { tenantId: negocio.tenantId, key: "zzv1" } }),
      ),
    );
    const { body } = run(e);
    console.log("cuerpo 409:", JSON.stringify(body));
    expect(body).toEqual({
      statusCode: 409,
      error: "Conflict",
      message: "Alguien más cambió esto al mismo tiempo. Vuelve a intentarlo.",
      code: "errors.concurrent_change",
    });
  });
});
