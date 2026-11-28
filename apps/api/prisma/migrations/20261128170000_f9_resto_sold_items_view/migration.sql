-- F9-RESTO-18 — lo vendido desde las mesas (2026-11-28).
--
-- La VISTA `restaurant_sold_items` es lo que la caja cobró de las cuentas de
-- las mesas: cada renglón de venta con origen `restaurant` (su `source_ref` es
-- el renglón de la cuenta abierta, F9-RESTO-14), con su cuenta abierta, la
-- cuenta a pagar que cobró esa venta y la mesa. Sin tabla paralela (ley 28):
-- lo cobrado es lo que dice la venta, y una venta anulada lo dice su
-- `sale_status`, sin nada que sincronizar.
--
-- `security_invoker = true`: la vista se consulta con los permisos y la RLS
-- de quien la lee, así que hereda el aislamiento por negocio de cada tabla
-- (`sale_items`, `sales` y las del módulo). La mesa va por su id: una mesa
-- renombrada sigue siendo la misma fila, con su nombre de hoy.
--
-- La cuenta a pagar se une por la cotización que cargó la venta
-- (`sales.quote_id`), no por el `check_id` del renglón: esa es la que la caja
-- cobró de verdad.
CREATE VIEW restaurant_sold_items WITH (security_invoker = true) AS
SELECT
  si.tenant_id,
  si.sale_id,
  si.id            AS sale_item_id,
  s.folio          AS sale_folio,
  s.created_at     AS sold_at,
  s.status         AS sale_status,
  s.warehouse_id,
  ol.order_id,
  o.folio          AS order_folio,
  ol.id            AS order_line_id,
  c.id             AS check_id,
  c.check_no,
  o.table_id,
  t.name           AS table_name,
  ol.product_id,
  ol.service_id,
  ol.seat,
  -- El texto que se pidió, congelado en el renglón de la cuenta.
  ol.description,
  si.quantity,
  si.unit_price,
  si.line_total,
  si.tax_amount
FROM sale_items si
  JOIN sales s ON s.id = si.sale_id
  JOIN restaurant_order_lines ol ON ol.id = si.source_ref
  JOIN restaurant_orders o ON o.id = ol.order_id
  JOIN restaurant_tables t ON t.id = o.table_id
  LEFT JOIN restaurant_checks c ON c.quote_id = s.quote_id
WHERE si.source_module = 'restaurant';

GRANT SELECT ON restaurant_sold_items TO sellpoint_app;
