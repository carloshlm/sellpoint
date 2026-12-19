-- Asignar lote a lo que quedó «Sin lote» (2026-12-19), parte 2.
--
-- `lot_assignment` va en las DOS direcciones: sale del saldo sin lote y entra
-- al lote, en el mismo documento. El CHECK se recrea más permisivo: todas las
-- filas que ya existen lo siguen cumpliendo.

ALTER TABLE "stock_movements" DROP CONSTRAINT "stock_movements_direction_reason_check";
ALTER TABLE "stock_movements"
  ADD CONSTRAINT "stock_movements_direction_reason_check" CHECK (
    ("direction" = 'entry' AND "reason_code" IN (
      'invoice', 'adjustment', 'transfer', 'customer_return', 'sale_return', 'physical_count',
      'lot_assignment'
    ))
    OR
    ("direction" = 'exit' AND "reason_code" IN (
      'adjustment', 'transfer', 'sale', 'loss', 'consumption', 'expired', 'physical_count',
      'lot_assignment'
    ))
  );
