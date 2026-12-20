import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PrismaPg } from "@prisma/adapter-pg";
import { replayScopedToTenants } from "../../../test/support/scoped-migration";
import { type Prisma, PrismaClient } from "../../generated/prisma/client";

const MIGRATION = join(
  __dirname,
  "../../../prisma/migrations/20261128130000_f9_resto_permissions/migration.sql",
);

/** Lanzarla dentro de la transacción del replay es lo que la revierte. */
class Revertir extends Error {}

const RESTAURANTE = ["restaurant:attend", "restaurant:manage", "restaurant:read"];

/**
 * Integration (Postgres real) — F9-RESTO-03: los permisos del Restaurante, por
 * migración, para los negocios que YA existen.
 *
 * Un negocio nuevo los recibe de `resolveRolePermissionCodes` al nacer
 * (`role-catalog.spec.ts`); este spec fija la otra mitad, la migración que
 * los reparte a los roles de fábrica que ya estaban:
 *  - los busca por su CLAVE (`roles.system_key`), nunca por el nombre: un
 *    negocio que renombró su «Cajero» a «Mostrador» también los recibe;
 *  - cada rol recibe EXACTAMENTE lo suyo (Administrador y Encargado los tres,
 *    Cajero `:read` y `:attend`, Consulta solo `:read`);
 *  - un rol PERSONALIZADO (clave NULL) no gana nada;
 *  - correrla dos veces no duplica ni cambia nada.
 *
 * El replay corre con el rol admin (salta RLS) DENTRO de una transacción que
 * se revierte al final, y solo ve los roles del negocio de esta prueba
 * (`replayScopedToTenants`): así no toca ni espera a los negocios que otros
 * specs crean y borran en paralelo.
 */
describe("los permisos del Restaurante, por migración (F9-RESTO-03)", () => {
  let admin: PrismaClient;
  const stamp = Date.now();
  const sql = readFileSync(MIGRATION, "utf8");
  const sentencias = sql
    .split(/;\s*\n/)
    .map((s) =>
      s
        .split("\n")
        .filter((l) => !l.trimStart().startsWith("--"))
        .join("\n")
        .trim(),
    )
    .filter((s) => s.length > 0);

  let tenantId: string;
  const roles: Record<string, string> = {};
  type Foto = { rol: string; codes: string[] }[];
  let primera: Foto;
  let segunda: Foto;
  let filasPrimera: number;
  let filasSegunda: number;
  let catalogo: { code: string; module: string }[];

  /** Solo ve los roles del negocio de esta prueba (`replayScopedToTenants`). */
  const replay = (tx: Prisma.TransactionClient) =>
    replayScopedToTenants(tx, [tenantId], ["roles"], async () => {
      for (const sentencia of sentencias) {
        await tx.$executeRawUnsafe(sentencia);
      }
    });

  const foto = async (tx: Prisma.TransactionClient): Promise<Foto> => {
    const filas = await tx.rolePermission.findMany({
      where: { roleId: { in: Object.values(roles) } },
      select: { roleId: true, permission: { select: { code: true } } },
    });
    return Object.entries(roles).map(([rol, id]) => ({
      rol,
      codes: filas
        .filter((f) => f.roleId === id && f.permission.code.startsWith("restaurant:"))
        .map((f) => f.permission.code)
        .sort(),
    }));
  };

  const contar = (tx: Prisma.TransactionClient) =>
    tx.rolePermission.count({ where: { permission: { module: "restaurant" } } });

  beforeAll(async () => {
    const url = process.env.DATABASE_URL_ADMIN ?? process.env.DATABASE_URL;
    if (!url) throw new Error("Falta DATABASE_URL_ADMIN para replayar la migración");
    admin = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });

    // Un negocio en el estado de ANTES de la migración: sus roles sin los
    // permisos del restaurante. El Cajero ya se llama distinto: la clave manda.
    tenantId = (await admin.tenant.create({ data: { name: `Resto permisos ${stamp}` } })).id;
    const crear = async (name: string, systemKey: string | null) =>
      (await admin.role.create({ data: { tenantId, name, systemKey } })).id;
    roles.admin = await crear("Administrador", "admin");
    roles.manager = await crear("Encargado", "manager");
    roles.seller = await crear("Mostrador", "seller");
    roles.viewer = await crear("Consulta", "viewer");
    roles.propio = await crear("Mesero", null);

    await admin
      .$transaction(
        async (tx) => {
          await replay(tx);
          primera = await foto(tx);
          filasPrimera = await contar(tx);
          catalogo = await tx.permission.findMany({
            where: { code: { in: RESTAURANTE } },
            select: { code: true, module: true },
            orderBy: { code: "asc" },
          });
          await replay(tx);
          segunda = await foto(tx);
          filasSegunda = await contar(tx);
          throw new Revertir();
        },
        { maxWait: 30_000, timeout: 120_000 },
      )
      .catch((error: unknown) => {
        if (!(error instanceof Revertir)) throw error;
      });
  });

  afterAll(async () => {
    await admin.tenant.update({
      where: { id: tenantId },
      data: { suspendedAt: new Date(), suspendedReason: "fin del spec" },
    });
    await admin.$queryRaw`SELECT purge_tenant(${tenantId}::uuid)`;
    await admin.$disconnect();
  });

  it("la migración es SQL de conjunto: ninguna sentencia es un bloque DO", () => {
    expect(sql).not.toMatch(/DO \$\$/);
    expect(sentencias.length).toBeGreaterThanOrEqual(2);
  });

  it("los tres permisos quedan en el catálogo global, en el grupo «restaurant»", () => {
    expect(catalogo).toEqual(RESTAURANTE.map((code) => ({ code, module: "restaurant" })));
  });

  it("cada rol de fábrica recibe exactamente lo suyo, por su clave y no por su nombre", () => {
    expect(primera).toEqual([
      { rol: "admin", codes: RESTAURANTE },
      { rol: "manager", codes: RESTAURANTE },
      { rol: "seller", codes: ["restaurant:attend", "restaurant:read"] },
      { rol: "viewer", codes: ["restaurant:read"] },
      { rol: "propio", codes: [] },
    ]);
  });

  it("correrla dos veces no duplica nada: la segunda pasada deja todo igual", () => {
    expect(segunda).toEqual(primera);
    expect(filasSegunda).toBe(filasPrimera);
  });
});
