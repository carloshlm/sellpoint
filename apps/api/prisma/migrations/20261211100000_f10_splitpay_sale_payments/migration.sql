-- F10-SPLITPAY — cómo se pagó cada venta: la tabla `sale_payments`.
--
-- Hasta aquí una venta guardaba UN método (`sales.payment_method`) y el corte
-- del turno sumaba el total completo de la venta a ese método. Una venta
-- pagada con dos métodos (Carlos, 2026-12-10: «una parte con tarjeta y otra
-- con efectivo») no tenía cómo decir cuánto entró por cada uno, y el efectivo
-- esperado salía mal. Desde esta migración cada venta tiene sus pagos: uno por
-- método usado, y sus importes suman el total.
--
-- ── Esta migración solo agrega ────────────────────────────────────────────
--
-- La tabla nace con un pago por cada venta existente (backfill) y el API
-- escribe uno por cada venta nueva. `sales.payment_method` y
-- `sales.cash_received` no cambian: los lectores pasan a los pagos en un
-- cambio aparte, y la venta con varios métodos llega después.
--
-- ── Los CHECK son la forma del dato ───────────────────────────────────────
--
-- `sale_payments_received_coherent`: lo recibido solo existe en efectivo y
-- cubre el importe de ese pago (menos no es un pago: el cajón quedaría
-- debiendo el cambio). `sale_payments_amount_nonnegative`: el importe no es
-- negativo; en cero se acepta porque una venta de $0 existe y tiene su pago.
-- El UNIQUE `(sale_id, method)` deja un renglón por método: dos tarjetas se
-- registran sumadas en «Tarjeta».
--
-- ── El backfill ───────────────────────────────────────────────────────────
--
-- Un pago por venta: su método, su total y lo recibido. Incluye las anuladas:
-- su pago existe, y lo que lo saca de los totales es el estado de la venta,
-- igual que hoy. Las ventas existentes ya cumplen los CHECK nuevos:
-- `sales_cash_received_coherent` garantiza que `cash_received` solo existe en
-- efectivo y cubre el total, y `sales_amounts_non_negative`, que el total no es
-- negativo.
--
-- Solo las ventas cuyo negocio existe. Una venta huérfana (su negocio se borró
-- y ella quedó) no la ve nadie: la RLS la filtra por un negocio con el que ya
-- no se puede entrar. Las bases de pruebas las acumulan (el teardown purga con
-- `session_replication_role = replica`, sin cascadas) y la FK de `tenant_id`
-- rechazaría su pago. Se saltan con un NOTICE que dice cuántas fueron.
--
-- Las migraciones corren con el superusuario (`DATABASE_URL_ADMIN`), que ve
-- todas las ventas aunque `sales` tenga RLS forzada. Con un rol sujeto a RLS el
-- backfill vería cero ventas y la verificación «pasaría» sin haber copiado
-- nada, así que la migración revisa el rol ANTES y se detiene con un error
-- claro. Al final cuenta: si alguna venta quedó sin pagos o con pagos que no
-- suman su total, toda la migración se deshace.
--
-- `purge_tenant()` no cambia: borra por la columna `tenant_id` de cada tabla
-- base, así que la tabla nueva entra sola. Los GRANTs a `sellpoint_app` los
-- cubre el ALTER DEFAULT PRIVILEGES de `20260806172006_app_db_user`.

DO $$
BEGIN
  IF NOT (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user) THEN
    RAISE EXCEPTION 'F10-SPLITPAY: el backfill de sale_payments necesita un rol que vea todas las ventas (superusuario o BYPASSRLS); "%" no lo es', current_user
      USING ERRCODE = 'insufficient_privilege';
  END IF;
END $$;

-- ── La tabla ──────────────────────────────────────────────────────────────
CREATE TABLE "sale_payments" (
    "id"                 UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id"          UUID NOT NULL,
    "sale_id"            UUID NOT NULL,
    "cashbox_session_id" UUID NOT NULL,
    "method"             "PaymentMethod" NOT NULL,
    "amount"             DECIMAL(14,2) NOT NULL,
    "received"           DECIMAL(14,2),

    CONSTRAINT "sale_payments_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "sale_payments_amount_nonnegative" CHECK ("amount" >= 0),
    CONSTRAINT "sale_payments_received_coherent"
      CHECK ("received" IS NULL OR ("method" = 'cash' AND "received" >= "amount"))
);

CREATE INDEX "sale_payments_tenant_session_idx" ON "sale_payments"("tenant_id", "cashbox_session_id");
CREATE UNIQUE INDEX "sale_payments_sale_id_method_key" ON "sale_payments"("sale_id", "method");

ALTER TABLE "sale_payments" ADD CONSTRAINT "sale_payments_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "sale_payments" ADD CONSTRAINT "sale_payments_sale_id_fkey"
  FOREIGN KEY ("sale_id") REFERENCES "sales"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "sale_payments" ADD CONSTRAINT "sale_payments_cashbox_session_id_fkey"
  FOREIGN KEY ("cashbox_session_id") REFERENCES "cashbox_sessions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ── El backfill: un pago por cada venta existente ─────────────────────────
INSERT INTO "sale_payments" ("tenant_id", "sale_id", "cashbox_session_id", "method", "amount", "received")
SELECT s."tenant_id", s."id", s."cashbox_session_id", s."payment_method", s."total", s."cash_received"
  FROM "sales" s
 WHERE EXISTS (SELECT 1 FROM "tenants" t WHERE t."id" = s."tenant_id");

DO $$
DECLARE
  huerfanas    bigint;
  sin_pago     bigint;
  descuadradas bigint;
BEGIN
  SELECT count(*) INTO huerfanas
    FROM "sales" s
   WHERE NOT EXISTS (SELECT 1 FROM "tenants" t WHERE t."id" = s."tenant_id");
  IF huerfanas > 0 THEN
    RAISE NOTICE 'F10-SPLITPAY: % ventas sin negocio se quedaron sin pago (nadie las ve)', huerfanas;
  END IF;

  SELECT count(*) INTO sin_pago
    FROM "sales" s
   WHERE EXISTS (SELECT 1 FROM "tenants" t WHERE t."id" = s."tenant_id")
     AND NOT EXISTS (SELECT 1 FROM "sale_payments" p WHERE p."sale_id" = s."id");

  SELECT count(*) INTO descuadradas
    FROM "sales" s
    JOIN (SELECT "sale_id", sum("amount") AS suma FROM "sale_payments" GROUP BY "sale_id") p
      ON p."sale_id" = s."id"
   WHERE p.suma <> s."total";

  IF sin_pago > 0 OR descuadradas > 0 THEN
    RAISE EXCEPTION 'F10-SPLITPAY: el backfill de sale_payments no cuadra (% ventas sin pago, % con pagos que no suman su total)',
      sin_pago, descuadradas
      USING ERRCODE = 'check_violation';
  END IF;
END $$;

-- ── RLS canónica: ENABLE + FORCE + tenant_isolation ───────────────────────
ALTER TABLE "sale_payments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "sale_payments" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "sale_payments"
  FOR ALL
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
