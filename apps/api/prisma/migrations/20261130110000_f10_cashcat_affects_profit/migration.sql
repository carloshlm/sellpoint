-- F10-CASHCAT-03 — «Afecta la utilidad» en las entradas y los retiros (2026-11-30).
--
-- Carlos (2026-11-30): «otra cosa, en las categorías o donde tu recomiendes
-- puedes definir si esa Entrada o Retiro afectan la utilidad. Los gastos si
-- afectan la utilidad.»
--
-- Hasta hoy una entrada o un retiro de efectivo (`cash_movements`) no toca la
-- utilidad neta del Panel; un gasto sí la baja. Con esta marca, una entrada
-- marcada suma como «otros ingresos» y un retiro marcado resta como «otros
-- egresos». La utilidad neta vive en UN lugar del API
-- (`DashboardKpisService.kpis()`).
--
-- Dos columnas:
--
-- 1) `expense_categories.affects_profit`: la marca que el dueño pone en la
--    categoría. Solo la llevan las de entrada y de retiro que NO son un
--    traslado sembrado: una de gasto no la necesita (los gastos SIEMPRE
--    cuentan) y un traslado («Fondo para cambio», «De la caja fuerte»,
--    «Aportación del dueño», «A la caja fuerte», «Depósito al banco», «Retiro
--    del dueño») mueve dinero del negocio, que nunca es ingreso ni egreso.
--    «Otro» sembrado y las categorías propias sí se pueden marcar.
--
-- 2) `cash_movements.affects_profit`: la COPIA de la marca de la categoría al
--    registrar el movimiento, como `unit_cost` se congela en la venta. Cambiar
--    la marca después no reescribe la utilidad de meses pasados: cuenta desde
--    que se marca. Solo la lleva un movimiento con categoría; el de la lista
--    fija (sin módulo de Gastos) nunca cuenta.
--
-- El índice parcial es el que recorre el Panel: los movimientos activos y
-- marcados de un negocio entre dos instantes (el mes en curso y el mes pasado
-- hasta el corte). Un movimiento anulado nunca cuenta.
--
-- ADITIVA y sin backfill: las dos columnas nacen en false para toda fila
-- existente, así que la utilidad neta y el punto de equilibrio dan lo mismo
-- que antes. Las tablas ya tienen su RLS: las columnas la heredan.

-- ── 1) La marca de la categoría ─────────────────────────────────────────
ALTER TABLE "expense_categories" ADD COLUMN "affects_profit" BOOLEAN NOT NULL DEFAULT false;
-- Una de gasto no la lleva; un traslado sembrado tampoco. «Otro» sembrado
-- (`cash_reason = 'other'`) y las propias (`cash_reason` NULL), sí.
ALTER TABLE "expense_categories"
  ADD CONSTRAINT "expense_categories_affects_profit_check" CHECK (
    NOT "affects_profit"
    OR ("kind" IN ('cash_in', 'cash_out') AND ("cash_reason" IS NULL OR "cash_reason" = 'other'))
  );

-- ── 2) La copia en el movimiento ────────────────────────────────────────
ALTER TABLE "cash_movements" ADD COLUMN "affects_profit" BOOLEAN NOT NULL DEFAULT false;
-- La marca viene de una categoría: sin categoría no hay de dónde copiarla.
ALTER TABLE "cash_movements"
  ADD CONSTRAINT "cash_movements_affects_profit_needs_category" CHECK (
    NOT "affects_profit" OR "category_id" IS NOT NULL
  );

-- Lo que lee la utilidad neta: los activos y marcados de un negocio por fecha.
-- Prisma no expresa índices parciales: vive solo aquí.
CREATE INDEX "cash_movements_affects_profit_idx" ON "cash_movements" ("tenant_id", "created_at")
  WHERE "affects_profit" AND "status" = 'active';
