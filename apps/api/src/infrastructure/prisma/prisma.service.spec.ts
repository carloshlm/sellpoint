import { ConfigService } from "@nestjs/config";
import type { Env } from "../../config/env.schema";
import { PrismaService } from "./prisma.service";

/**
 * Integration (Postgres real, conectado como sellpoint_app — f1-auth design
 * §8). Requiere las migraciones aplicadas en DATABASE_URL (sellpoint_dev).
 */
describe("PrismaService — withTenantContext (integration)", () => {
  let prisma: PrismaService;
  let tenantAId: string;
  let tenantBId: string;

  beforeAll(async () => {
    prisma = new PrismaService(
      new ConfigService<Env, true>({ DATABASE_URL: process.env.DATABASE_URL }),
    );
    await prisma.onModuleInit();

    const tenantA = await prisma.tenant.create({ data: { name: "Tenant A - withTenantContext" } });
    const tenantB = await prisma.tenant.create({ data: { name: "Tenant B - withTenantContext" } });
    tenantAId = tenantA.id;
    tenantBId = tenantB.id;

    await prisma.withTenantContext(tenantAId, (tx) =>
      tx.user.create({
        data: {
          tenantId: tenantAId,
          email: `user-a-${Date.now()}@example.com`,
          firstName: "Ana",
          lastName: "Test",
        },
      }),
    );
  });

  afterAll(async () => {
    await prisma.onModuleDestroy();
  });

  it("filtra por tenant: dentro del contexto correcto ve sus propias filas", async () => {
    const users = await prisma.withTenantContext(tenantAId, (tx) =>
      tx.user.findMany({ where: { tenantId: tenantAId } }),
    );

    expect(users.length).toBeGreaterThan(0);
    expect(users.every((u) => u.tenantId === tenantAId)).toBe(true);
  });

  it("tenant ajeno → 0 filas (RLS aísla aunque la query no filtre explícitamente por tenantId)", async () => {
    const users = await prisma.withTenantContext(tenantBId, (tx) => tx.user.findMany());

    expect(users).toHaveLength(0);
  });

  it("el contexto no fuga fuera de la transacción: una query posterior sin contexto ve 0 filas", async () => {
    await prisma.withTenantContext(tenantAId, (tx) => tx.user.findMany());

    const usersSinContexto = await prisma.user.findMany();

    expect(usersSinContexto).toHaveLength(0);
  });

  describe("canario R1 (gap de infra): sellpoint_app sin contexto no puede leer nada", () => {
    it("SELECT * FROM users sin set_config devuelve 0 filas", async () => {
      const rows = await prisma.$queryRaw<unknown[]>`SELECT * FROM users`;

      expect(rows).toHaveLength(0);
    });
  });

  describe("withNewTenantContext (f1-auth U2, register-tenant)", () => {
    it("permite crear el tenant y recién después abrir su propio contexto en la misma tx", async () => {
      const result = await prisma.withNewTenantContext(async (tx, setTenantContext) => {
        const tenant = await tx.tenant.create({
          data: { name: "Tenant nuevo - withNewTenantContext" },
        });
        await setTenantContext(tenant.id);

        const user = await tx.user.create({
          data: {
            tenantId: tenant.id,
            email: `owner-${Date.now()}@example.com`,
            firstName: "Owner",
            lastName: "Test",
          },
        });

        return { tenantId: tenant.id, userId: user.id };
      });

      const usersEnContexto = await prisma.withTenantContext(result.tenantId, (tx) =>
        tx.user.findMany({ where: { tenantId: result.tenantId } }),
      );
      expect(usersEnContexto).toHaveLength(1);
      expect(usersEnContexto[0]?.id).toBe(result.userId);
    });

    it("el contexto abierto adentro no fuga fuera de la transacción", async () => {
      await prisma.withNewTenantContext(async (tx, setTenantContext) => {
        const tenant = await tx.tenant.create({
          data: { name: "Tenant fuga - withNewTenantContext" },
        });
        await setTenantContext(tenant.id);
        return tenant.id;
      });

      const usersSinContexto = await prisma.user.findMany();
      expect(usersSinContexto).toHaveLength(0);
    });
  });
});

/**
 * El rol de conexión NO puede saltarse RLS.
 *
 * `setup-env.js` ya documenta la regla (f1-auth R1/U1-12: la API conecta
 * SIEMPRE como `sellpoint_app`, nunca como el superusuario `sellpoint`) y la
 * cuida con un default en los tests. Pero eso solo protege a los tests: un
 * `.env` viejo o un servidor mal configurado apuntan `DATABASE_URL` al
 * superusuario y la API arranca tan campante, con el aislamiento entre
 * negocios APAGADO y sin un solo error a la vista.
 *
 * Descubierto el 2026-08-31 en el entorno local de Carlos: un negocio recién
 * creado, sin un solo movimiento, recibía un 403 de "ya tienes transacciones"
 * porque el conteo veía las filas de TODOS los demás negocios.
 */
describe("PrismaService — el rol de conexión no puede saltarse RLS", () => {
  it("con un rol BYPASSRLS el arranque FALLA en vez de servir datos cruzados", async () => {
    const conSuperusuario = new PrismaService(
      new ConfigService<Env, true>({ DATABASE_URL: process.env.DATABASE_URL_ADMIN }),
    );

    await expect(conSuperusuario.onModuleInit()).rejects.toThrow(/RLS/);

    await conSuperusuario.onModuleDestroy();
  });

  it("con el rol de la aplicación arranca normal", async () => {
    const conRolDeApp = new PrismaService(
      new ConfigService<Env, true>({ DATABASE_URL: process.env.DATABASE_URL }),
    );

    await expect(conRolDeApp.onModuleInit()).resolves.toBeUndefined();

    await conRolDeApp.onModuleDestroy();
  });
});

/**
 * Sentry SELLPOINT-API-7 (2026-11-25): una carga del Panel pedía más
 * conexiones de las que tenía el pool, y la que se quedaba en la fila más de
 * 2 s se rendía con «Unable to start a transaction in the given time».
 */
describe("PrismaService — el pool aguanta una ráfaga de transacciones", () => {
  const conPool = (extra: Record<string, unknown> = {}) =>
    new PrismaService(
      new ConfigService<Env, true>({ DATABASE_URL: process.env.DATABASE_URL, ...extra }),
    );

  /** `cuantas` transacciones que ocupan su conexión `segundos` segundos. */
  const ocupar = (prisma: PrismaService, cuantas: number, segundos: number) =>
    Array.from({ length: cuantas }, () =>
      prisma.$transaction(
        async (tx) => {
          await tx.$executeRaw`SELECT pg_sleep(${segundos})`;
        },
        { timeout: 10_000 },
      ),
    );

  it("caben 20 a la vez, y la 21 espera su turno más de 2 s en vez de rendirse", async () => {
    const prisma = conPool();
    await prisma.onModuleInit();

    const inicioOcupadas = Date.now();
    // 20 escrito a mano, no la constante: si alguien la baja, esto se pone rojo.
    const ocupadas = ocupar(prisma, 20, 3);
    // Que las del pool tomen su conexión antes de pedir otra.
    await new Promise((r) => setTimeout(r, 300));

    const inicio = Date.now();
    await expect(prisma.$transaction((tx) => tx.$queryRaw`SELECT 1 AS uno`)).resolves.toEqual([
      { uno: 1 },
    ]);
    // Esperó a que se liberara una: el pool no tiene más de 20, y la espera
    // pasa de los 2 s con los que Prisma se rendía.
    expect(Date.now() - inicio).toBeGreaterThan(2_000);

    await Promise.all(ocupadas);
    // Las 20 corrieron juntas: con el pool de 10 de antes habrían tardado 6 s.
    expect(Date.now() - inicioOcupadas).toBeLessThan(4_500);
    await prisma.onModuleDestroy();
  }, 20_000);

  it("DATABASE_POOL_MAX cambia el tamaño del pool (el sandbox usa 10)", async () => {
    const prisma = conPool({ DATABASE_POOL_MAX: 2 });
    await prisma.onModuleInit();

    const ocupadas = ocupar(prisma, 2, 1.5);
    await new Promise((r) => setTimeout(r, 300));

    const inicio = Date.now();
    await prisma.$transaction((tx) => tx.$queryRaw`SELECT 1`);
    expect(Date.now() - inicio).toBeGreaterThan(800);

    await Promise.all(ocupadas);
    await prisma.onModuleDestroy();
  }, 20_000);
});

/**
 * F10-SEC2-16 — la base de datos corta sola lo que se queda colgado. Cada
 * conexión del API arranca con tres topes: una consulta, la espera de un
 * candado y una transacción abierta sin hacer nada. Sin ellos, una consulta
 * atorada retiene su conexión (y sus candados) hasta que alguien la mate.
 */
describe("PrismaService — topes de la sesión (F10-SEC2-16)", () => {
  let prisma: PrismaService;

  beforeAll(async () => {
    prisma = new PrismaService(
      new ConfigService<Env, true>({ DATABASE_URL: process.env.DATABASE_URL }),
    );
    await prisma.onModuleInit();
  });

  afterAll(async () => {
    await prisma.onModuleDestroy();
  });

  it("cada conexión trae los tres topes", async () => {
    const [{ consulta, candado, inactiva }] = await prisma.$queryRaw<
      { consulta: string; candado: string; inactiva: string }[]
    >`SELECT current_setting('statement_timeout') AS consulta,
             current_setting('lock_timeout') AS candado,
             current_setting('idle_in_transaction_session_timeout') AS inactiva`;

    expect({ consulta, candado, inactiva }).toEqual({
      consulta: "15s",
      candado: "5s",
      inactiva: "15s",
    });
  });

  it("una consulta lenta a propósito se cancela a los 15 s", async () => {
    const inicio = Date.now();

    await expect(prisma.$queryRaw`SELECT pg_sleep(20)`).rejects.toThrow(/statement timeout/);
    expect(Date.now() - inicio).toBeLessThan(17_000);
  }, 30_000);
});
