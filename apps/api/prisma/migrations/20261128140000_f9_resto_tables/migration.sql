-- F9-RESTO-05 — las mesas del restaurante y la configuración del módulo
-- (2026-11-28).
--
-- `restaurant_tables`: las mesas de cada sucursal («Mesa 1», «Terraza 4»), con
-- cuántos comensales caben. El nombre no se repite en la misma sucursal, sin
-- importar mayúsculas ni espacios; en otra sucursal, sí («Mesa 1» en las dos).
-- Una sucursal con mesas no se borra (FK RESTRICT): las mesas guardan el
-- historial de sus cuentas. Una mesa con cuentas no se borra: se desactiva
-- (la FK de `restaurant_orders`, F9-RESTO-08, será RESTRICT).
--
-- `restaurant_settings`: una fila por negocio, la PK es el tenant (molde
-- `medical_clinic_settings`). Sin fila, los valores de fábrica: la cuenta se
-- lleva por persona y sin canal de mesa (`DEFAULT_RESTAURANT_SETTINGS`). El
-- canal de las ventas en mesa apunta al catálogo de canales del núcleo
-- (F10-CHANNEL): borrar ese canal deja la configuración sin canal (SET NULL),
-- no la rompe.
--
-- La RLS va en ESTA migración. Los GRANTs a `sellpoint_app` no se declaran:
-- los cubre el ALTER DEFAULT PRIVILEGES de `20260806172006_app_db_user`.

CREATE TABLE "restaurant_tables" (
    "id"           UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id"    UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "name"         VARCHAR(40) NOT NULL,
    "seats"        SMALLINT NOT NULL,
    "sort_order"   INTEGER NOT NULL DEFAULT 0,
    "is_active"    BOOLEAN NOT NULL DEFAULT true,
    "created_by"   UUID,
    "updated_by"   UUID,
    "created_at"   TIMESTAMPTZ(6) NOT NULL DEFAULT transaction_timestamp(),
    "updated_at"   TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "restaurant_tables_pkey" PRIMARY KEY ("id"),
    -- `RESTAURANT_SEATS_MAX` (packages/shared/src/restaurant.ts).
    CONSTRAINT "restaurant_tables_seats_check" CHECK ("seats" BETWEEN 1 AND 30),
    CONSTRAINT "restaurant_tables_name_check" CHECK (btrim("name") <> '')
);

ALTER TABLE "restaurant_tables" ADD CONSTRAINT "restaurant_tables_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "restaurant_tables" ADD CONSTRAINT "restaurant_tables_warehouse_id_fkey"
  FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "restaurant_tables" ADD CONSTRAINT "restaurant_tables_created_by_fkey"
  FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "restaurant_tables" ADD CONSTRAINT "restaurant_tables_updated_by_fkey"
  FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- «Mesa 1» y «mesa 1 » son la misma mesa para quien atiende. Este índice
-- también sirve la lista del salón, que siempre filtra por sucursal.
CREATE UNIQUE INDEX "restaurant_tables_tenant_id_warehouse_id_name_key"
  ON "restaurant_tables" ("tenant_id", "warehouse_id", lower(btrim("name")));

CREATE TABLE "restaurant_settings" (
    "tenant_id"          UUID NOT NULL,
    "use_seats"          BOOLEAN NOT NULL DEFAULT true,
    "dine_in_channel_id" UUID,
    "updated_by"         UUID,
    "created_at"         TIMESTAMPTZ(6) NOT NULL DEFAULT transaction_timestamp(),
    "updated_at"         TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "restaurant_settings_pkey" PRIMARY KEY ("tenant_id")
);

ALTER TABLE "restaurant_settings" ADD CONSTRAINT "restaurant_settings_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "restaurant_settings" ADD CONSTRAINT "restaurant_settings_dine_in_channel_id_fkey"
  FOREIGN KEY ("dine_in_channel_id") REFERENCES "sale_channels"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "restaurant_settings" ADD CONSTRAINT "restaurant_settings_updated_by_fkey"
  FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ─────────────────────────────────────────────────────────────────────────
-- Aislamiento por tenant, desde el minuto cero
-- ─────────────────────────────────────────────────────────────────────────
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['restaurant_tables', 'restaurant_settings']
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
