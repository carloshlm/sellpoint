-- F10-VARIANT-02 — los modelos con variantes: tallas y colores (2026-12-06).
--
-- Carlos (2026-12-06): «el sistema Sellpointy está adaptado para una tienda
-- de Ropa, donde puedan agregar por ejemplo un modelo de pantalon o tennis
-- por tallas?».
--
-- Cada variante es un producto COMPLETO, con su SKU, su código de barras, su
-- precio y su existencia; el modelo solo las agrupa (F10-VARIANT-00). Por eso
-- el libro de movimientos, los lotes, las compras, los traspasos, los
-- reportes y la caja no cambian: siguen trabajando por producto.
--
-- Tres cambios:
--
-- 1) `product_models`: el modelo («Tenis Runner»), con su código, su nombre y
--    el nombre de hasta dos ejes («Talla», «Color»; la tienda elige). Los
--    límites son los del contrato (`packages/shared/src/product-models.ts`):
--    código hasta 20, nombre hasta 150, cada eje hasta 30. El código es único
--    por negocio y sensible a mayúsculas a propósito: el API lo guarda ya
--    normalizado (`normalizeCode`), igual que el sku del producto. Un modelo
--    no se borra: se archiva (`archived_at`).
--
-- 2) En `products`: el modelo de la variante y su valor en cada eje (hasta 20,
--    como el contrato). Sin modelo, los tres van en NULL y el producto es el
--    de siempre. La FK es RESTRICT: un modelo con variantes no se borra, y un
--    SET NULL dejaría los valores sin modelo (lo rechaza el CHECK de forma).
--
-- 3) En `tenants`: `uses_variants`, el interruptor «Usar modelos con tallas y
--    colores», con el molde de `uses_restaurant` (F9-RESTO-32). El módulo
--    `variants` es de plan desde Plus, así que además se enciende por negocio.
--
-- ADITIVA y sin backfill: una tabla nueva vacía, tres columnas que nacen en
-- NULL y una con `false` de fábrica para todos, también para los negocios que
-- ya existen.
--
-- `purge_tenant()` no cambia: borra por la columna `tenant_id` de cada tabla
-- base con `session_replication_role = replica`, así que la tabla nueva entra
-- sola y el orden de las FK no importa.
--
-- La RLS va en ESTA migración. Los GRANTs a `sellpoint_app` no se declaran:
-- los cubre el ALTER DEFAULT PRIVILEGES de `20260806172006_app_db_user`.

-- ── 1) El modelo ────────────────────────────────────────────────────────
CREATE TABLE "product_models" (
    "id"          UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id"   UUID NOT NULL,
    "code"        VARCHAR(20) NOT NULL,
    "name"        VARCHAR(150) NOT NULL,
    "axis1_name"  VARCHAR(30) NOT NULL,
    "axis2_name"  VARCHAR(30),
    "archived_at" TIMESTAMPTZ(6),
    "created_at"  TIMESTAMPTZ(6) NOT NULL DEFAULT transaction_timestamp(),
    "updated_at"  TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "product_models_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "product_models_code_check" CHECK (btrim("code") <> ''),
    CONSTRAINT "product_models_name_check" CHECK (btrim("name") <> ''),
    -- El primer eje siempre; el segundo es opcional, pero no un espacio.
    CONSTRAINT "product_models_axes_check"
      CHECK (btrim("axis1_name") <> '' AND ("axis2_name" IS NULL OR btrim("axis2_name") <> ''))
);

ALTER TABLE "product_models" ADD CONSTRAINT "product_models_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE UNIQUE INDEX "product_models_tenant_id_code_key" ON "product_models"("tenant_id", "code");

-- ── 2) La variante en el producto ───────────────────────────────────────
ALTER TABLE "products"
  ADD COLUMN "model_id"        UUID,
  ADD COLUMN "variant_value_1" VARCHAR(20),
  ADD COLUMN "variant_value_2" VARCHAR(20);

ALTER TABLE "products" ADD CONSTRAINT "products_model_id_fkey"
  FOREIGN KEY ("model_id") REFERENCES "product_models"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- La forma: sin modelo no hay valores; con modelo, el primero es obligatorio,
-- y ningún valor es un espacio en blanco.
ALTER TABLE "products" ADD CONSTRAINT "products_variant_shape_check" CHECK (
  ("model_id" IS NULL AND "variant_value_1" IS NULL AND "variant_value_2" IS NULL)
  OR (
    "model_id" IS NOT NULL
    AND "variant_value_1" IS NOT NULL AND btrim("variant_value_1") <> ''
    AND ("variant_value_2" IS NULL OR btrim("variant_value_2") <> '')
  )
);

-- Una combinación no se repite dentro de un modelo. `NULLS NOT DISTINCT`
-- (Postgres 15+): en un modelo de un solo eje el segundo valor es NULL, y sin
-- esa cláusula «M» se podría dar de alta dos veces. El índice es PARCIAL
-- porque, con NULLS NOT DISTINCT, todos los productos sin modelo serían la
-- misma combinación (NULL, NULL, NULL). Empieza por `model_id`: también sirve
-- la lista de las variantes de un modelo y la revisión del RESTRICT.
--
-- Compara los valores tal como se guardan. Que «Negro» y «negro» sean el
-- mismo valor lo decide el contrato antes de guardar (darían el mismo SKU).
CREATE UNIQUE INDEX "products_model_id_variant_values_key"
  ON "products" ("model_id", "variant_value_1", "variant_value_2") NULLS NOT DISTINCT
  WHERE "model_id" IS NOT NULL;

-- ── 3) El interruptor del negocio ───────────────────────────────────────
ALTER TABLE "tenants" ADD COLUMN "uses_variants" BOOLEAN NOT NULL DEFAULT false;

-- ─────────────────────────────────────────────────────────────────────────
-- Aislamiento por tenant, desde el minuto cero
-- ─────────────────────────────────────────────────────────────────────────
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['product_models']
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
