-- Cancelar una venta en efectivo de un turno ya cerrado (2026-12-17), parte 2.
--
-- 1) `sale_id`: el retiro «Devolución de venta» dice de qué venta es. Único:
--    una venta se cancela una sola vez, así que devuelve una sola vez. Los
--    demás movimientos lo dejan en NULL (un índice único admite muchos NULL).
-- 2) `sale_refund` solo sale (es un retiro) y va siempre con su venta, y una
--    venta solo la lleva ese motivo: el CHECK lo amarra en los dos sentidos.
--
-- ADITIVA: la columna nace en NULL, el CHECK de motivo×tipo se recrea más
-- permisivo y el nuevo lo cumplen todas las filas que ya existen. La tabla ya
-- tiene su RLS: la columna la hereda.

ALTER TABLE "cash_movements" ADD COLUMN "sale_id" UUID;

ALTER TABLE "cash_movements" ADD CONSTRAINT "cash_movements_sale_id_fkey"
  FOREIGN KEY ("sale_id") REFERENCES "sales"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE UNIQUE INDEX "cash_movements_sale_id_key" ON "cash_movements"("sale_id");

ALTER TABLE "cash_movements" DROP CONSTRAINT "cash_movements_reason_matches_type";
ALTER TABLE "cash_movements" ADD CONSTRAINT "cash_movements_reason_matches_type"
  CHECK (
    ("type" = 'in'  AND "reason" IN ('change_fund', 'safe', 'owner', 'other'))
    OR ("type" = 'out' AND "reason" IN ('safe', 'bank_deposit', 'owner', 'other', 'sale_refund'))
  );

ALTER TABLE "cash_movements" ADD CONSTRAINT "cash_movements_sale_refund_has_sale"
  CHECK (("reason" = 'sale_refund') = ("sale_id" IS NOT NULL));
