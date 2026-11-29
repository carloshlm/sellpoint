-- F10-CASHREASON-01 — la clase y la marca de la categoría (2026-11-29).
--
-- Carlos (2026-11-28): «implementar el catálogo de Motivos para retiro o
-- Entrada de efectivo porque ya tenemos el de gastos … arma el plan para no
-- estar repitiendo catálogos». Un solo catálogo, «Categorías», con dos clases:
--
-- · `expense` — de gasto: lo que existía. Un gasto solo usa estas.
-- · `cash_in` — de entrada de efectivo: el motivo de una entrada al cajón.
--
-- Una tabla aparte de «motivos de entrada» repetiría código, nombre, activa,
-- orden, RLS, pantalla, API y permiso: lo que Carlos pidió evitar. La tabla
-- conserva su nombre, y el UNIQUE (tenant_id, code) tampoco cambia: el código
-- es único entre las dos clases.
--
-- `cashbox_enabled` es «Se puede pagar desde la caja»: el dueño decide qué
-- categorías de gasto ve el cajero, y ninguna nace marcada. Una de entrada
-- SIEMPRE es de la caja, porque es su único uso: lo dice el segundo CHECK.
--
-- ADITIVA y sin backfill: lo que existe queda de gasto y sin marcar, que es
-- justo lo que dicen los valores por omisión. La tabla ya tiene su RLS
-- (F9-EXP-02): las columnas nuevas la heredan.

ALTER TABLE "expense_categories" ADD COLUMN "kind" VARCHAR(16) NOT NULL DEFAULT 'expense';
ALTER TABLE "expense_categories" ADD COLUMN "cashbox_enabled" BOOLEAN NOT NULL DEFAULT false;

-- La lista de `EXPENSE_CATEGORY_KINDS` (shared), en el mismo orden.
ALTER TABLE "expense_categories"
  ADD CONSTRAINT "expense_categories_kind_check" CHECK ("kind" IN ('expense', 'cash_in'));
ALTER TABLE "expense_categories"
  ADD CONSTRAINT "expense_categories_cash_in_cashbox_check" CHECK ("kind" <> 'cash_in' OR "cashbox_enabled");
