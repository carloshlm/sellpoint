-- F10-TIPS-REG — la propina de una venta se registra APARTE de la venta.
--
-- Decisión de Carlos (2026-12-01): la propina no es venta. No suma al total,
-- no lleva impuestos, no toca la utilidad ni el efectivo esperado del turno;
-- solo se guarda cuánto fue y cómo se dio, para el ticket y el cierre de turno.
-- Por eso vive en dos columnas propias y no dentro de `total`.
--
-- ── Nulas a propósito, y aditivas ─────────────────────────────────────────
--
-- NULL en toda venta sin propina y en las anteriores a las columnas: no hay
-- backfill, cualquier número sería inventado. Agregar columnas nullable sin
-- default no reescribe la tabla.
--
-- ── Los CHECK son la forma del dato ───────────────────────────────────────
--
-- `sales_tip_coherent`: importe y método van juntos (ambos NULL o ambos con
-- valor), el importe es mayor que cero y el método es efectivo o el mismo de
-- la venta (una propina con tarjeta en una venta en transferencia no existe).
-- `sales_cash_tip_covered`: cuenta y propina en efectivo, con lo recibido
-- registrado, exigen que lo recibido cubra total + propina. El API ya lo
-- valida; el CHECK es el cinturón para lo que no pase por el API.
ALTER TABLE "sales"
  ADD COLUMN "tip_amount" DECIMAL(14,2),
  ADD COLUMN "tip_method" "PaymentMethod";

ALTER TABLE "sales" ADD CONSTRAINT "sales_tip_coherent"
  CHECK (
    ("tip_amount" IS NULL AND "tip_method" IS NULL)
    OR (
      "tip_amount" IS NOT NULL
      AND "tip_method" IS NOT NULL
      AND "tip_amount" > 0
      AND ("tip_method" = 'cash' OR "tip_method" = "payment_method")
    )
  );

ALTER TABLE "sales" ADD CONSTRAINT "sales_cash_tip_covered"
  CHECK (
    "tip_amount" IS NULL
    OR "cash_received" IS NULL
    OR NOT ("payment_method" = 'cash' AND "tip_method" = 'cash')
    OR "cash_received" >= "total" + "tip_amount"
  );
