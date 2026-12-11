-- F10-SPLITPAY — guarda TEMPORAL: una venta con método y sin pagos recibe el suyo.
--
-- ── Por qué existe ────────────────────────────────────────────────────────
--
-- Desde `20261211100000_f10_splitpay_sale_payments`, `sale_payments` es la
-- única fuente de la verdad de cómo se pagó una venta: los totales del turno,
-- la anulación, el ticket, los reportes y la dona del panel solo leen los
-- pagos. El API nuevo escribe la venta y sus pagos en UNA transacción.
--
-- El API ANTERIOR no sabe de los pagos: guarda la venta con `payment_method`
-- (y `cash_received` en efectivo) y nada más. Y ese API sigue vivo en dos
-- momentos:
--
--  - el deploy (`infrastructure/scripts/deploy-remote.sh`) corre
--    `prisma migrate deploy` mientras el contenedor anterior sigue atendiendo
--    hasta el `up -d`;
--  - `rollback_and_exit` regresa la imagen anterior SIN deshacer las
--    migraciones.
--
-- Una venta de ese API quedaría sin pago, y los lectores nuevos la contarían
-- mal sin avisar (el efectivo esperado del turno, corto por el total de la
-- venta). Esta guarda le crea su pago al confirmar la transacción: su método,
-- su total y lo recibido, igual que el backfill.
--
-- ── Cómo funciona ─────────────────────────────────────────────────────────
--
-- Un CONSTRAINT TRIGGER `AFTER INSERT` DIFERIDO (`INITIALLY DEFERRED`) corre al
-- confirmar, no al insertar la venta. El API nuevo inserta la venta y DESPUÉS
-- sus pagos en la misma transacción: al confirmar, la guarda ya los ve y no
-- agrega nada. Por eso la función vuelve a leer la venta por su id en lugar
-- de confiar en `NEW`: al confirmar cuentan los valores finales de la fila, y
-- si la venta se borró en la misma transacción no hay nada que hacer.
--
-- Solo actúa cuando `payment_method` no es NULL y la venta no tiene ningún
-- pago. Una venta de varios métodos (`payment_method` en NULL) siempre la
-- escribe el API nuevo con sus pagos; la guarda no inventa uno.
--
-- ── RLS ───────────────────────────────────────────────────────────────────
--
-- La función es SECURITY INVOKER: corre con el rol que insertó la venta. El
-- API conecta como `sellpoint_app`, sujeto a la RLS de `sales` y de
-- `sale_payments`, dentro de `withTenantContext`. Un trigger diferido corre
-- DENTRO de la transacción, antes de que termine, así que `app.tenant_id`
-- (local a la transacción) sigue puesto: la venta se ve y el pago pasa el
-- WITH CHECK porque lleva el `tenant_id` de la venta.
--
-- ── El re-backfill ────────────────────────────────────────────────────────
--
-- Entre la primera migración y esta, el API anterior pudo guardar ventas sin
-- pago. Se les crea el suyo con el mismo INSERT del backfill, solo para las
-- que tienen método y no tienen pagos. El trigger se crea ANTES:
-- `CREATE TRIGGER` toma un candado sobre `sales` que espera a los INSERT en
-- curso y frena los nuevos hasta confirmar, así que ninguna venta queda entre
-- el re-backfill y la guarda.
--
-- La verificación detiene la migración solo por lo que ESTA migración
-- garantiza: ninguna venta con método queda sin pago. Las otras dos cuentas
-- de la primera migración (ventas sin ningún pago y pagos que no suman su
-- total) aquí solo avisan con un NOTICE: el historial ya lo verificó la
-- primera migración, lo posterior lo escribe el API, y las bases de pruebas
-- guardan a propósito ventas con pagos parciales (las pruebas de la forma
-- del pago). Detenerse por ellas dejaría sin migrar la base de pruebas sin
-- que nada estuviera mal.
--
-- ── Es temporal ───────────────────────────────────────────────────────────
--
-- Se borra en T5, junto con `sales.payment_method` y `sales.cash_received`:
-- para entonces ningún API que las escriba sin pagos sigue vivo.

DO $$
BEGIN
  IF NOT (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user) THEN
    RAISE EXCEPTION 'F10-SPLITPAY: el re-backfill de sale_payments necesita un rol que vea todas las ventas (superusuario o BYPASSRLS); "%" no lo es', current_user
      USING ERRCODE = 'insufficient_privilege';
  END IF;
END $$;

-- ── La guarda ─────────────────────────────────────────────────────────────
CREATE FUNCTION "ensure_sale_payment"() RETURNS trigger
  LANGUAGE plpgsql
  SECURITY INVOKER
AS $$
DECLARE
  venta "sales"%ROWTYPE;
BEGIN
  -- Los valores finales de la venta, no los del INSERT.
  SELECT * INTO venta FROM "sales" WHERE "id" = NEW."id";
  IF NOT FOUND OR venta."payment_method" IS NULL THEN
    RETURN NULL;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM "sale_payments" p WHERE p."sale_id" = venta."id") THEN
    INSERT INTO "sale_payments" ("tenant_id", "sale_id", "cashbox_session_id", "method", "amount", "received")
    VALUES (venta."tenant_id", venta."id", venta."cashbox_session_id", venta."payment_method", venta."total", venta."cash_received");
  END IF;

  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "sales_ensure_payment"
  AFTER INSERT ON "sales"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION "ensure_sale_payment"();

-- ── El re-backfill: las ventas con método que quedaron sin pago ───────────
DO $$
DECLARE
  copiadas            bigint;
  huerfanas           bigint;
  con_metodo_sin_pago bigint;
  sin_metodo_sin_pago bigint;
  descuadradas        bigint;
BEGIN
  INSERT INTO "sale_payments" ("tenant_id", "sale_id", "cashbox_session_id", "method", "amount", "received")
  SELECT s."tenant_id", s."id", s."cashbox_session_id", s."payment_method", s."total", s."cash_received"
    FROM "sales" s
   WHERE s."payment_method" IS NOT NULL
     AND EXISTS (SELECT 1 FROM "tenants" t WHERE t."id" = s."tenant_id")
     AND NOT EXISTS (SELECT 1 FROM "sale_payments" p WHERE p."sale_id" = s."id");
  GET DIAGNOSTICS copiadas = ROW_COUNT;
  RAISE NOTICE 'F10-SPLITPAY: % ventas con método recibieron su pago', copiadas;

  SELECT count(*) INTO huerfanas
    FROM "sales" s
   WHERE NOT EXISTS (SELECT 1 FROM "tenants" t WHERE t."id" = s."tenant_id");
  IF huerfanas > 0 THEN
    RAISE NOTICE 'F10-SPLITPAY: % ventas sin negocio se quedaron sin pago (nadie las ve)', huerfanas;
  END IF;

  SELECT count(*) INTO sin_metodo_sin_pago
    FROM "sales" s
   WHERE s."payment_method" IS NULL
     AND EXISTS (SELECT 1 FROM "tenants" t WHERE t."id" = s."tenant_id")
     AND NOT EXISTS (SELECT 1 FROM "sale_payments" p WHERE p."sale_id" = s."id");

  SELECT count(*) INTO descuadradas
    FROM "sales" s
    JOIN (SELECT "sale_id", sum("amount") AS suma FROM "sale_payments" GROUP BY "sale_id") p
      ON p."sale_id" = s."id"
   WHERE p.suma <> s."total";

  IF sin_metodo_sin_pago > 0 OR descuadradas > 0 THEN
    RAISE NOTICE 'F10-SPLITPAY: % ventas sin método y sin pagos, % con pagos que no suman su total (esta migración no las toca)',
      sin_metodo_sin_pago, descuadradas;
  END IF;

  SELECT count(*) INTO con_metodo_sin_pago
    FROM "sales" s
   WHERE s."payment_method" IS NOT NULL
     AND EXISTS (SELECT 1 FROM "tenants" t WHERE t."id" = s."tenant_id")
     AND NOT EXISTS (SELECT 1 FROM "sale_payments" p WHERE p."sale_id" = s."id");

  IF con_metodo_sin_pago > 0 THEN
    RAISE EXCEPTION 'F10-SPLITPAY: el re-backfill de sale_payments no cuadra (% ventas con método siguen sin pago)',
      con_metodo_sin_pago
      USING ERRCODE = 'check_violation';
  END IF;
END $$;
