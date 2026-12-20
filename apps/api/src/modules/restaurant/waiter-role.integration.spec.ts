import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PrismaPg } from "@prisma/adapter-pg";
import { BUSINESS_TYPE_TRAITS } from "@sellpoint/shared";
import { replayScopedToTenants } from "../../../test/support/scoped-migration";
import { type Prisma, PrismaClient } from "../../generated/prisma/client";

const MIGRATION = join(
  __dirname,
  "../../../prisma/migrations/20261202110000_f10_waiter_role/migration.sql",
);

/** Lanzarla dentro de la transacción del replay es lo que la revierte. */
class Revertir extends Error {}

interface FotoRol {
  name: string;
  systemKey: string | null;
  codes: string[];
}
type Foto = Record<string, FotoRol[]>;

/**
 * Integration (Postgres real) — F10-TIPS-REG (S13): el rol de fábrica «Mesero»
 * para los negocios que YA existen y atienden en mesa.
 *
 * Un negocio nuevo lo recibe de `provision()` (`tenants.service.spec.ts`); este
 * spec fija la otra mitad, la migración:
 *  - solo restaurante y cafetería (el rasgo `tableService`), con la lista de
 *    tipos del SQL idéntica a la de `BUSINESS_TYPE_TRAITS`;
 *  - el nombre va en el idioma del dueño y lleva la clave `waiter`;
 *  - sus permisos son EXACTAMENTE `restaurant:read` y `restaurant:attend`;
 *  - un negocio con un «Mesero» propio (clave NULL) no recibe otro ni pierde el suyo;
 *  - correrla dos veces crea el rol una sola vez y deja una sola nota en la bitácora.
 *
 * Mismo molde que `restaurant-permissions.integration.spec.ts`: el replay
 * corre con el rol admin DENTRO de una transacción que se revierte, y solo ve
 * los negocios de esta prueba y sus roles (`replayScopedToTenants`). La parte
 * DDL (el CHECK ampliado) ya la aplicó `migrate deploy` y se comprueba contra
 * el catálogo de Postgres.
 */
describe("el rol de fábrica «Mesero», por migración (F10-TIPS-REG S13)", () => {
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
  /** Solo las de DATOS: el CHECK ya lo aplicó `migrate deploy`. */
  const deDatos = sentencias.filter((s) => /^(WITH|UPDATE|INSERT)\b/.test(s));

  const negocios: Record<string, string> = {};
  let primera: Foto;
  let segunda: Foto;
  let bitacoraPrimera: number;
  let bitacoraSegunda: number;
  let cheque: string;

  /** Solo ve los negocios de esta prueba y sus roles (`replayScopedToTenants`). */
  const replay = (tx: Prisma.TransactionClient) =>
    replayScopedToTenants(tx, Object.values(negocios), ["tenants", "roles"], async () => {
      for (const sentencia of deDatos) {
        await tx.$executeRawUnsafe(sentencia);
      }
    });

  const foto = async (tx: Prisma.TransactionClient): Promise<Foto> => {
    const resultado: Foto = {};
    for (const [escenario, tenantId] of Object.entries(negocios)) {
      const roles = await tx.role.findMany({
        where: { tenantId },
        select: {
          name: true,
          systemKey: true,
          permissions: { select: { permission: { select: { code: true } } } },
        },
        orderBy: { name: "asc" },
      });
      resultado[escenario] = roles.map((r) => ({
        name: r.name,
        systemKey: r.systemKey,
        codes: r.permissions.map((p) => p.permission.code).sort(),
      }));
    }
    return resultado;
  };

  const notas = (tx: Prisma.TransactionClient) =>
    tx.auditLog.count({
      where: { tenantId: { in: Object.values(negocios) }, action: "role.waiter_provisioned" },
    });

  /** El Mesero de un negocio, o undefined. */
  const mesero = (f: Foto, escenario: string) =>
    f[escenario]?.find((r) => r.systemKey === "waiter");

  async function sembrar(
    escenario: string,
    opciones: {
      businessType: string | null;
      locale?: "es" | "en";
      roles?: { name: string; systemKey: string | null }[];
    },
  ): Promise<void> {
    const tenantId = (
      await admin.tenant.create({
        data: { name: `Mesero ${escenario} ${stamp}`, businessType: opciones.businessType },
      })
    ).id;
    negocios[escenario] = tenantId;
    if (opciones.locale) {
      await admin.user.create({
        data: {
          tenantId,
          email: `mesero-${escenario}-${stamp}@example.com`,
          firstName: "Ana",
          lastName: "Pérez",
          locale: opciones.locale,
        },
      });
    }
    for (const rol of opciones.roles ?? []) {
      await admin.role.create({ data: { tenantId, ...rol } });
    }
  }

  beforeAll(async () => {
    const url = process.env.DATABASE_URL_ADMIN ?? process.env.DATABASE_URL;
    if (!url) throw new Error("Falta DATABASE_URL_ADMIN para replayar la migración");
    admin = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });

    // Roles SIN clave: se pusieron así cuando el replay de restaurant-permissions
    // recorría toda la base y un negocio purgado a media corrida le rompía la FK.
    // Desde `replayScopedToTenants` ya no hace falta, pero la prueba no depende
    // de las claves y se dejan como están.
    const fabrica = [
      { name: "Administrador", systemKey: null },
      { name: "Cajero", systemKey: null },
    ];
    await sembrar("restaurante-es", { businessType: "restaurant", locale: "es", roles: fabrica });
    await sembrar("cafeteria-en", { businessType: "cafe", locale: "en", roles: fabrica });
    await sembrar("restaurante-sin-usuarios", { businessType: "restaurant" });
    await sembrar("farmacia", { businessType: "pharmacy", locale: "es", roles: fabrica });
    await sembrar("sin-tipo", { businessType: null, locale: "es", roles: fabrica });
    // Un «Mesero» que el negocio armó por su cuenta (clave NULL): se respeta.
    await sembrar("mesero-propio", {
      businessType: "restaurant",
      locale: "es",
      roles: [...fabrica, { name: "Mesero", systemKey: null }],
    });
    // Idioma inglés pero con el «Mesero» propio en español: el nombre que le
    // tocaría es «Server», y aun así no se crea otro Mesero.
    await sembrar("mesero-propio-en", {
      businessType: "restaurant",
      locale: "en",
      roles: [...fabrica, { name: "Mesero", systemKey: null }],
    });
    // Ya lo tiene (nació con provision() o lo renombró «Garzón»).
    await sembrar("ya-lo-tiene", {
      businessType: "cafe",
      locale: "es",
      roles: [...fabrica, { name: "Garzón", systemKey: "waiter" }],
    });

    await admin
      .$transaction(
        async (tx) => {
          await replay(tx);
          primera = await foto(tx);
          bitacoraPrimera = await notas(tx);
          await replay(tx);
          segunda = await foto(tx);
          bitacoraSegunda = await notas(tx);
          const [fila] = await tx.$queryRaw<{ def: string }[]>`
            SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
            WHERE conname = 'roles_system_key_check'`;
          cheque = fila?.def ?? "";
          throw new Revertir();
        },
        { maxWait: 30_000, timeout: 120_000 },
      )
      .catch((error: unknown) => {
        if (!(error instanceof Revertir)) throw error;
      });
  });

  afterAll(async () => {
    for (const tenantId of Object.values(negocios)) {
      await admin.tenant.update({
        where: { id: tenantId },
        data: { suspendedAt: new Date(), suspendedReason: "fin del spec" },
      });
      await admin.$queryRaw`SELECT purge_tenant(${tenantId}::uuid)`;
    }
    await admin.$disconnect();
  });

  it("la migración es SQL de conjunto, sin bloques DO, y amplía el CHECK de las claves con «waiter»", () => {
    expect(sql).not.toMatch(/DO \$\$/);
    expect(sql).toMatch(/'waiter'/);
    expect(cheque).toContain("waiter");
    for (const clave of ["admin", "manager", "seller", "viewer"]) {
      expect(cheque).toContain(clave);
    }
  });

  it("un restaurante en español recibe el rol «Mesero», con su clave y solo sus dos permisos", () => {
    expect(mesero(primera, "restaurante-es")).toEqual({
      name: "Mesero",
      systemKey: "waiter",
      codes: ["restaurant:attend", "restaurant:read"],
    });
  });

  it("una cafetería en inglés lo recibe como «Server»", () => {
    expect(mesero(primera, "cafeteria-en")).toEqual({
      name: "Server",
      systemKey: "waiter",
      codes: ["restaurant:attend", "restaurant:read"],
    });
  });

  it("un restaurante sin usuarios lo recibe en español", () => {
    expect(mesero(primera, "restaurante-sin-usuarios")?.name).toBe("Mesero");
  });

  it("el Mesero nunca recibe un permiso de la caja", () => {
    for (const escenario of Object.keys(negocios)) {
      const codes = mesero(primera, escenario)?.codes ?? [];
      expect(codes.filter((c) => c.startsWith("pos:"))).toEqual([]);
    }
  });

  it("una farmacia y un negocio sin tipo no reciben nada", () => {
    expect(mesero(primera, "farmacia")).toBeUndefined();
    expect(mesero(primera, "sin-tipo")).toBeUndefined();
    expect(primera.farmacia?.map((r) => r.name)).toEqual(["Administrador", "Cajero"]);
  });

  it("respeta un «Mesero» propio: no lo toca y no crea otro (tampoco si el nombre que le tocaba era «Server»)", () => {
    for (const escenario of ["mesero-propio", "mesero-propio-en"]) {
      expect(mesero(primera, escenario)).toBeUndefined();
      expect(primera[escenario]?.find((r) => r.name === "Mesero")).toEqual({
        name: "Mesero",
        systemKey: null,
        codes: [],
      });
      expect(primera[escenario]?.length).toBe(3);
    }
  });

  it("un negocio que ya tiene su Mesero (aunque lo haya renombrado) no recibe otro", () => {
    expect(primera["ya-lo-tiene"]?.filter((r) => r.systemKey === "waiter")).toEqual([
      { name: "Garzón", systemKey: "waiter", codes: ["restaurant:attend", "restaurant:read"] },
    ]);
    expect(primera["ya-lo-tiene"]?.length).toBe(3);
  });

  it("correrla dos veces no duplica nada: ni roles, ni permisos, ni notas de bitácora", () => {
    expect(segunda).toEqual(primera);
    expect(bitacoraSegunda).toBe(bitacoraPrimera);
    // Una nota por rol creado: restaurante-es, cafeteria-en y sin-usuarios.
    expect(bitacoraPrimera).toBe(3);
  });

  it("los demás roles del negocio no cambian: ninguno recibe ni pierde un permiso", () => {
    expect(primera["restaurante-es"]?.filter((r) => r.systemKey !== "waiter")).toEqual([
      { name: "Administrador", systemKey: null, codes: [] },
      { name: "Cajero", systemKey: null, codes: [] },
    ]);
  });

  it("la lista de tipos del SQL es la del rasgo «tableService» de shared", () => {
    const enSql = /business_type"?\s+IN\s*\(([^)]*)\)/i.exec(sql)?.[1] ?? "";
    const tipos = [...enSql.matchAll(/'([^']+)'/g)].map((m) => m[1]).sort();
    expect(tipos).toEqual([...BUSINESS_TYPE_TRAITS.tableService].sort());
  });
});
