-- F10-SPLITPAY — una venta se puede pagar con varios métodos.
--
-- Desde `20261211100000_f10_splitpay_sale_payments` cómo se pagó vive en
-- `sale_payments`, y todos los lectores (totales del turno, anulación, ticket,
-- reportes) leen de ahí. `sales.payment_method` queda como espejo de una venta
-- de UN solo método, y en una venta de varios métodos va en NULL: no hay un
-- método que la describa, y poner uno sería una columna que miente.
-- `sales.cash_received` sigue el mismo criterio: solo en una venta en efectivo
-- de un solo método; con varios, lo recibido vive en su pago en efectivo.
-- Las dos columnas se borran en una entrega posterior (T5).
--
-- ── Los CHECK se reescriben a prueba de NULL ──────────────────────────────
--
-- En SQL, `NULL = 'cash'` no es falso sino NULL, y un CHECK que da NULL
-- PASA. Con `payment_method` en NULL, los CHECK de antes dejarían entrar una
-- venta de varios métodos con `cash_received` o una propina con cualquier
-- método. Se reescriben con `IS NOT DISTINCT FROM` y con el caso NULL
-- explícito:
--
--  - `sales_cash_received_coherent`: lo recibido solo en una venta de un solo
--    método en efectivo, y cubre el total.
--  - `sales_tip_coherent`: importe y método juntos, importe mayor que cero, y
--    el método es efectivo, el de la venta, o cualquiera si la venta es de
--    varios métodos (que sea uno de los usados lo valida el API, que ve los
--    pagos; un CHECK no puede leer otra tabla).
--  - `sales_cash_tip_covered` no cambia: con `payment_method` en NULL,
--    `cash_received` también lo está (el CHECK de arriba), y la propina en
--    efectivo de una venta de varios métodos la valida el API contra su pago
--    en efectivo.
ALTER TABLE "sales" ALTER COLUMN "payment_method" DROP NOT NULL;

ALTER TABLE "sales" DROP CONSTRAINT "sales_cash_received_coherent";
ALTER TABLE "sales" ADD CONSTRAINT "sales_cash_received_coherent"
  CHECK (
    "cash_received" IS NULL
    OR ("payment_method" IS NOT DISTINCT FROM 'cash' AND "cash_received" >= "total")
  );

ALTER TABLE "sales" DROP CONSTRAINT "sales_tip_coherent";
ALTER TABLE "sales" ADD CONSTRAINT "sales_tip_coherent"
  CHECK (
    ("tip_amount" IS NULL AND "tip_method" IS NULL)
    OR (
      "tip_amount" IS NOT NULL
      AND "tip_method" IS NOT NULL
      AND "tip_amount" > 0
      AND (
        "tip_method" = 'cash'
        OR "payment_method" IS NULL
        OR "tip_method" = "payment_method"
      )
    )
  );
