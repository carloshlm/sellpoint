import type { Prisma } from "../../src/generated/prisma/client";

/** Las tablas que un replay puede acotar, con la columna que dice de qué negocio es cada fila. */
const COLUMNA_DEL_NEGOCIO = {
  tenants: "id",
  roles: "tenant_id",
} as const;

export type ScopedTable = keyof typeof COLUMNA_DEL_NEGOCIO;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Corre el replay de una migración de datos viendo SOLO los negocios de la prueba.
 *
 * Las migraciones de datos recorren toda la base (`FROM tenants`, `FROM roles`).
 * En la suite, otras pruebas crean y borran sus negocios al mismo tiempo: si
 * uno se borra mientras el replay inserta filas que lo apuntan, la llave
 * foránea falla (`23503`), y los candados de un replay en una transacción
 * larga frenan los borrados de las demás. Pasó en el CI el 2026-11-23 y el
 * 2026-12-20 (`tenant_subscriptions_tenant_id_fkey`).
 *
 * Por eso, dentro de la transacción `tx`, crea vistas TEMPORALES con el mismo
 * nombre que las tablas indicadas, filtradas a `tenantIds`. Postgres busca
 * primero en el esquema temporal de la sesión, así que la migración corre con
 * su texto exacto pero solo ve esos negocios. Las vistas son actualizables:
 * un `UPDATE tenants` o un `INSERT INTO roles` de la migración llega a la
 * tabla real. Las consultas de Prisma no las ven, porque nombran la tabla con
 * su esquema. Al terminar `replay` se borran; si algo falla, la transacción
 * las revierte junto con lo demás.
 */
export async function replayScopedToTenants(
  tx: Prisma.TransactionClient,
  tenantIds: readonly string[],
  tables: readonly ScopedTable[],
  replay: () => Promise<void>,
): Promise<void> {
  if (tenantIds.length === 0) throw new Error("El replay acotado necesita al menos un negocio");
  for (const id of tenantIds) {
    if (!UUID.test(id)) throw new Error(`No es un id de negocio: ${id}`);
  }
  const ids = tenantIds.map((id) => `'${id}'`).join(", ");
  const [fila] = await tx.$queryRaw<{ esquema: string }[]>`SELECT current_schema() AS esquema`;
  if (!fila) throw new Error("No se pudo leer el esquema actual");
  const esquema = fila.esquema.replaceAll('"', '""');

  for (const tabla of tables) {
    await tx.$executeRawUnsafe(
      `CREATE TEMP VIEW "${tabla}" AS SELECT * FROM "${esquema}"."${tabla}" WHERE "${COLUMNA_DEL_NEGOCIO[tabla]}" IN (${ids})`,
    );
  }
  await replay();
  for (const tabla of tables) {
    await tx.$executeRawUnsafe(`DROP VIEW pg_temp."${tabla}"`);
  }
}
