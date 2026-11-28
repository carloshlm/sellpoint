-- F10-CHANNEL-02 — el canal de venta: mostrador, para llevar o aplicación
-- (2026-11-28).
--
-- Un catálogo POR NEGOCIO (`sale_channels`) con nombre libre («Para llevar»,
-- «Uber Eats») y un TIPO de lista fija para los reportes. Es del NÚCLEO, no de
-- un módulo: la caja lo registra sin saber nada de mesas.
--
-- La venta guarda su canal (`sales.channel_id`) y, si la aplicación lo da, el
-- número de pedido (`sales.channel_ref`, para conciliar). La cotización
-- también lleva canal (`quotes.channel_id`): así un módulo le dice a la caja
-- «esta cuenta es de mesa» sin que la caja lo importe.
--
-- La migración es ADITIVA y sin backfill: lo que ya existe queda en NULL, que
-- es exactamente «sin canal». Un negocio que nunca da de alta un canal vende
-- igual que hoy.
--
-- Un canal en uso NO se borra: las dos FK son RESTRICT y el API responde 409
-- (`pos.channel_in_use`); se desactiva, y el reporte sigue mostrando su nombre.
--
-- Molde: `expense_categories` (20260919100000_f9_expense_categories). La RLS
-- va en ESTA migración. Los GRANTs a `sellpoint_app` no se declaran: los cubre
-- el ALTER DEFAULT PRIVILEGES de `20260806172006_app_db_user`.

CREATE TABLE "sale_channels" (
    "id"                     UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id"              UUID NOT NULL,
    "name"                   VARCHAR(40) NOT NULL,
    "kind"                   VARCHAR(16) NOT NULL,
    -- El método que la caja preselecciona al elegir el canal: una aplicación
    -- deposita después («Transferencia») y así no entra al esperado de la caja.
    "default_payment_method" "PaymentMethod",
    "is_default"             BOOLEAN NOT NULL DEFAULT false,
    "is_active"              BOOLEAN NOT NULL DEFAULT true,
    "sort_order"             INTEGER NOT NULL DEFAULT 0,
    "created_by"             UUID,
    "updated_by"             UUID,
    "created_at"             TIMESTAMPTZ(6) NOT NULL DEFAULT transaction_timestamp(),
    "updated_at"             TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "sale_channels_pkey" PRIMARY KEY ("id"),
    -- La lista de `SALE_CHANNEL_KINDS` (packages/shared/src/sale-channels.ts).
    CONSTRAINT "sale_channels_kind_check"
      CHECK ("kind" IN ('counter', 'dine_in', 'takeout', 'delivery', 'delivery_app', 'other')),
    CONSTRAINT "sale_channels_name_check" CHECK (btrim("name") <> '')
);

ALTER TABLE "sale_channels" ADD CONSTRAINT "sale_channels_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "sale_channels" ADD CONSTRAINT "sale_channels_created_by_fkey"
  FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "sale_channels" ADD CONSTRAINT "sale_channels_updated_by_fkey"
  FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- «Uber Eats» y «uber eats » son el mismo canal: el nombre es lo que la
-- cajera lee en el selector, y dos iguales no se distinguirían.
CREATE UNIQUE INDEX "sale_channels_tenant_id_name_key"
  ON "sale_channels" ("tenant_id", lower(btrim("name")));

-- A lo más UN canal por omisión por negocio. Se valida fila por fila: cambiar
-- el por omisión son DOS sentencias en la misma transacción (apagar, prender),
-- como el grupo de impuesto por omisión.
CREATE UNIQUE INDEX "sale_channels_one_default"
  ON "sale_channels" ("tenant_id")
  WHERE "is_default";

-- ─────────────────────────────────────────────────────────────────────────
-- El canal en la venta y en la cotización
-- ─────────────────────────────────────────────────────────────────────────
ALTER TABLE "sales"
  ADD COLUMN "channel_id"  UUID,
  ADD COLUMN "channel_ref" VARCHAR(40);

ALTER TABLE "sales" ADD CONSTRAINT "sales_channel_id_fkey"
  FOREIGN KEY ("channel_id") REFERENCES "sale_channels"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- El número de pedido solo existe con canal, y no es un espacio.
ALTER TABLE "sales" ADD CONSTRAINT "sales_channel_ref_coherent"
  CHECK ("channel_ref" IS NULL OR ("channel_id" IS NOT NULL AND btrim("channel_ref") <> ''));

-- El reporte filtra y suma por canal dentro de un rango de fechas.
CREATE INDEX "sales_tenant_channel_created_idx"
  ON "sales" ("tenant_id", "channel_id", "created_at");

ALTER TABLE "quotes" ADD COLUMN "channel_id" UUID;

ALTER TABLE "quotes" ADD CONSTRAINT "quotes_channel_id_fkey"
  FOREIGN KEY ("channel_id") REFERENCES "sale_channels"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ─────────────────────────────────────────────────────────────────────────
-- Aislamiento por tenant, desde el minuto cero
-- ─────────────────────────────────────────────────────────────────────────
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['sale_channels']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I FOR ALL '
      'USING (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid) '
      'WITH CHECK (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)',
      t
    );
  END LOOP;
END
$$;
