-- F10-CASHREASON-05 — la entrada de efectivo con motivo del catálogo (2026-11-29).
--
-- Una entrada al cajón puede llevar como motivo una categoría de la clase
-- «entrada de efectivo» (`expense_categories.kind = 'cash_in'`, F10-CASHREASON-01):
-- «Abono de un cliente», «Devolución de un proveedor». Sigue siendo un
-- movimiento de efectivo y nunca un gasto: sube el esperado y no toca la
-- utilidad (invariante 3).
--
-- Sin valor nuevo en el enum `CashMovementReason`: la entrada guarda
-- `reason = 'other'` y el nombre lo da la categoría. Un valor nuevo de un enum
-- de Postgres no se puede usar en la misma transacción que lo crea, y pediría
-- dos migraciones.
--
-- ADITIVA: una columna que nace en NULL para todo lo que existe, un CHECK
-- nuevo que esas filas cumplen, y el de «Otro exige nota» recreado para que la
-- categoría valga en lugar de la nota (más permisivo: lo que pasaba, pasa).
-- La tabla ya tiene su RLS (F10-CASHMOV-01): la columna la hereda.

ALTER TABLE "cash_movements" ADD COLUMN "category_id" UUID;

-- RESTRICT, como desde `expenses`: una categoría con movimientos no se borra,
-- se desactiva (el historial la sigue nombrando). El borrado de la pantalla ya
-- traduce esa violación a 409 `expenses.category_in_use`.
ALTER TABLE "cash_movements" ADD CONSTRAINT "cash_movements_category_id_fkey"
  FOREIGN KEY ("category_id") REFERENCES "expense_categories"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Por negocio y categoría, como `expenses`: lo usa la revisión del RESTRICT al
-- borrar una categoría.
CREATE INDEX "cash_movements_tenant_id_category_id_idx"
  ON "cash_movements" ("tenant_id", "category_id");

-- La categoría solo va en una ENTRADA con motivo «Otro»: un retiro, o una
-- entrada con un motivo fijo, no la llevan.
ALTER TABLE "cash_movements" ADD CONSTRAINT "cash_movements_category_only_other_in"
  CHECK ("category_id" IS NULL OR ("type" = 'in' AND "reason" = 'other'));

-- «Otro» no dice nada por sí solo: exige una nota que no esté en blanco… o una
-- categoría, que ya dice el motivo.
ALTER TABLE "cash_movements" DROP CONSTRAINT "cash_movements_other_needs_note";
ALTER TABLE "cash_movements" ADD CONSTRAINT "cash_movements_other_needs_note"
  CHECK ("reason" <> 'other' OR "category_id" IS NOT NULL OR btrim(coalesce("note", '')) <> '');
