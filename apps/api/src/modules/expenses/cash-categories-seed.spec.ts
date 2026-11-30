import * as fs from "node:fs";
import * as path from "node:path";
import { CASH_CATEGORY_SEED } from "@sellpoint/shared";

/**
 * BARRERA (F10-CASHCAT-01): los ocho motivos de entrada y de retiro de
 * efectivo viven en DOS lugares por diseño —`CASH_CATEGORY_SEED` (shared, lo
 * que siembra `provision()`) y el `VALUES` del backfill de la migración (lo
 * que recibieron los negocios que ya existían)— y tienen que decir EXACTAMENTE
 * lo mismo: código, clase, motivo fijo, nombre en los dos idiomas y orden. Si
 * alguien agrega un motivo en un lado y no en el otro, un negocio nuevo y uno
 * viejo verían cajas distintas.
 *
 * Lee el SQL y no la base, como `expense-categories-seed.spec.ts`: así falla
 * en la máquina de quien lo rompe.
 */
const MIGRACION = path.join(
  __dirname,
  "..",
  "..",
  "..",
  "prisma",
  "migrations",
  "20261129140000_f10_cashcat_cash_out_and_seed",
  "migration.sql",
);

type Fila = {
  code: string;
  kind: string;
  cashReason: string;
  es: string;
  en: string;
  sort: number;
};

function filasDelBackfill(): Fila[] {
  const sql = fs.readFileSync(MIGRACION, "utf8");
  const bloque = sql.match(/CROSS JOIN \(VALUES([\s\S]*?)\) AS v\(/);
  if (!bloque?.[1]) {
    throw new Error("El backfill de los motivos de efectivo no tiene su bloque VALUES");
  }
  return [
    ...bloque[1].matchAll(
      /\('([^']+)',\s*'([^']+)',\s*'([^']+)',\s*'([^']+)',\s*'([^']+)',\s*(\d+)\)/g,
    ),
  ].map((m) => ({
    code: m[1] as string,
    kind: m[2] as string,
    cashReason: m[3] as string,
    es: m[4] as string,
    en: m[5] as string,
    sort: Number(m[6]),
  }));
}

describe("barrera: el backfill SQL y CASH_CATEGORY_SEED son la misma lista (F10-CASHCAT-01)", () => {
  it("mismos códigos, clases, motivos fijos, nombres en es y en, y mismo orden", () => {
    const sql = filasDelBackfill();
    const shared = CASH_CATEGORY_SEED.map((c) => ({
      code: c.code,
      kind: c.kind,
      cashReason: c.cashReason,
      es: c.name.es,
      en: c.name.en,
      sort: c.sortOrder,
    }));
    expect(sql).toEqual(shared);
    expect(sql).toHaveLength(8);
  });

  it("el backfill nombra en el idioma del dueño, activos, con «Desde la caja» y sin pisar nada", () => {
    const sql = fs.readFileSync(MIGRACION, "utf8");
    // El idioma del negocio es el de su PRIMER usuario, como en F9-EXP-02,
    // F10-MANFIX-22 y `provision()`.
    expect(sql).toMatch(/CASE WHEN o\.locale = 'en' THEN v\.name_en ELSE v\.name_es END/);
    expect(sql).toMatch(
      /FROM "users" u WHERE u\.tenant_id = t\.id ORDER BY u\.created_at ASC, u\.id ASC LIMIT 1/,
    );
    // Lo que ya existe no se toca: ni el mismo código ni el mismo nombre en la misma clase.
    expect(sql).toMatch(/ON CONFLICT \("tenant_id", "code"\) DO NOTHING/);
    expect(sql).toMatch(/lower\(btrim\(e\.name\)\) = lower\(btrim\(/);
    expect(sql).toMatch(/e\.kind = v\.kind/);
  });
});
