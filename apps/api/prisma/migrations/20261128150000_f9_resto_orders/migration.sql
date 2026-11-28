-- F9-RESTO-08 — la cuenta abierta de una mesa, sus renglones y sus cuentas a
-- pagar (2026-11-28).
--
-- `restaurant_orders`: la CUENTA ABIERTA de una mesa. Crece durante horas y se
-- paga en uno o varios tickets, por eso no es una cotización: vive aquí, y la
-- cotización sigue siendo el puente a la caja (una por cada cuenta a pagar).
-- Folio propio de la serie `restaurant_order` (`CTA-` / `TAB-`).
--   · Una mesa tiene a lo más UNA cuenta abierta: lo decide el índice único
--     parcial `restaurant_orders_one_open_per_table`, no una lectura previa
--     (dos meseros que abren la misma mesa a la vez chocan aquí).
--   · Cada estado trae SU fecha y ninguna de las otras (molde de
--     `quotes_status_coherent`); cancelar exige quién y por qué.
--   · La sucursal de la cuenta es la de su mesa: la FK compuesta
--     `(table_id, warehouse_id)` impide mover la cuenta a una mesa de otra
--     sucursal aunque el servicio se equivoque.
--   · Una mesa con cuentas no se borra (RESTRICT): se desactiva.
--
-- `restaurant_order_lines`: lo que se pidió. Un producto (con la presentación
-- que se resolvió) o un servicio, exactamente uno. La instantánea de
-- `description` y `unit_price` dice qué decía el catálogo al pedir; el precio
-- que se cobra es el de la caja (invariante 4). `seat` NULL es «para
-- compartir». Anular no borra: deja quién, cuándo y por qué, los tres o
-- ninguno, y un renglón anulado no va en ninguna cuenta a pagar.
--
-- `restaurant_checks`: cada cuenta a pagar es UNA cotización (`quote_id`
-- UNIQUE, invariante 6) y su estado de cobro se DERIVA de ella (ley 28): no
-- hay columna de estado que sincronizar. El número no se repite entre las
-- cuentas vivas de la misma cuenta abierta.
--
-- Nada de esto escribe inventario: lo pedido baja del almacén cuando la caja
-- cobra (invariante 3).
--
-- La RLS va en ESTA migración. Los GRANTs a `sellpoint_app` no se declaran:
-- los cubre el ALTER DEFAULT PRIVILEGES de `20260806172006_app_db_user`.

-- El ancla de la FK compuesta `(table_id, warehouse_id)` de las cuentas.
CREATE UNIQUE INDEX "restaurant_tables_id_warehouse_id_key"
  ON "restaurant_tables" ("id", "warehouse_id");

-- ─────────────────────────────────────────────────────────────────────────
-- La cuenta abierta
-- ─────────────────────────────────────────────────────────────────────────
CREATE TABLE "restaurant_orders" (
    "id"            UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id"     UUID NOT NULL,
    "folio"         VARCHAR(32) NOT NULL,
    "warehouse_id"  UUID NOT NULL,
    "table_id"      UUID NOT NULL,
    "status"        VARCHAR(16) NOT NULL DEFAULT 'open',
    "guests"        SMALLINT NOT NULL,
    "note"          VARCHAR(500),
    "opened_by"     UUID NOT NULL,
    "opened_at"     TIMESTAMPTZ(6) NOT NULL DEFAULT transaction_timestamp(),
    "closed_at"     TIMESTAMPTZ(6),
    "canceled_at"   TIMESTAMPTZ(6),
    "canceled_by"   UUID,
    "cancel_reason" VARCHAR(200),
    "updated_at"    TIMESTAMPTZ(6) NOT NULL DEFAULT transaction_timestamp(),

    CONSTRAINT "restaurant_orders_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "restaurant_orders_status_check" CHECK ("status" IN ('open', 'closed', 'canceled')),
    -- `RESTAURANT_SEATS_MAX` (packages/shared/src/restaurant.ts).
    CONSTRAINT "restaurant_orders_guests_check" CHECK ("guests" BETWEEN 1 AND 30),
    CONSTRAINT "restaurant_orders_status_coherent" CHECK (
      ("status" = 'open' AND "closed_at" IS NULL AND "canceled_at" IS NULL)
      OR ("status" = 'closed' AND "closed_at" IS NOT NULL AND "canceled_at" IS NULL)
      OR ("status" = 'canceled' AND "canceled_at" IS NOT NULL AND "closed_at" IS NULL)
    ),
    CONSTRAINT "restaurant_orders_cancel_coherent" CHECK (
      ("canceled_at" IS NULL) = ("canceled_by" IS NULL)
      AND ("canceled_at" IS NULL) = ("cancel_reason" IS NULL)
    ),
    CONSTRAINT "restaurant_orders_cancel_reason_check" CHECK (
      "cancel_reason" IS NULL OR btrim("cancel_reason") <> ''
    )
);

ALTER TABLE "restaurant_orders" ADD CONSTRAINT "restaurant_orders_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "restaurant_orders" ADD CONSTRAINT "restaurant_orders_warehouse_id_fkey"
  FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "restaurant_orders" ADD CONSTRAINT "restaurant_orders_table_id_warehouse_id_fkey"
  FOREIGN KEY ("table_id", "warehouse_id") REFERENCES "restaurant_tables"("id", "warehouse_id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "restaurant_orders" ADD CONSTRAINT "restaurant_orders_opened_by_fkey"
  FOREIGN KEY ("opened_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "restaurant_orders" ADD CONSTRAINT "restaurant_orders_canceled_by_fkey"
  FOREIGN KEY ("canceled_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE UNIQUE INDEX "restaurant_orders_tenant_id_folio_key"
  ON "restaurant_orders" ("tenant_id", "folio");
-- La invariante 2: una mesa, a lo más una cuenta abierta. Cerrada o cancelada,
-- la mesa queda libre para la siguiente.
CREATE UNIQUE INDEX "restaurant_orders_one_open_per_table"
  ON "restaurant_orders" ("tenant_id", "table_id") WHERE "status" = 'open';
-- Lo comprometido (F9-RESTO-11) y la lista de cuentas abiertas solo leen las
-- ABIERTAS de una sucursal: el historial no las hace más lentas.
CREATE INDEX "restaurant_orders_open_by_warehouse_idx"
  ON "restaurant_orders" ("tenant_id", "warehouse_id") WHERE "status" = 'open';
-- ¿La mesa tuvo cuentas? (borrar o desactivar) y el historial de una mesa.
CREATE INDEX "restaurant_orders_tenant_id_table_id_idx"
  ON "restaurant_orders" ("tenant_id", "table_id");
-- El historial de cuentas, de la más reciente a la más vieja.
CREATE INDEX "restaurant_orders_tenant_id_opened_at_idx"
  ON "restaurant_orders" ("tenant_id", "opened_at" DESC, "id" DESC);

-- ─────────────────────────────────────────────────────────────────────────
-- Las cuentas a pagar
-- ─────────────────────────────────────────────────────────────────────────
CREATE TABLE "restaurant_checks" (
    "id"          UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id"   UUID NOT NULL,
    "order_id"    UUID NOT NULL,
    "check_no"    SMALLINT NOT NULL,
    "label"       VARCHAR(40),
    "quote_id"    UUID NOT NULL,
    "canceled_at" TIMESTAMPTZ(6),
    "created_by"  UUID NOT NULL,
    "created_at"  TIMESTAMPTZ(6) NOT NULL DEFAULT transaction_timestamp(),

    CONSTRAINT "restaurant_checks_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "restaurant_checks_check_no_check" CHECK ("check_no" > 0),
    CONSTRAINT "restaurant_checks_label_check" CHECK ("label" IS NULL OR btrim("label") <> '')
);

ALTER TABLE "restaurant_checks" ADD CONSTRAINT "restaurant_checks_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "restaurant_checks" ADD CONSTRAINT "restaurant_checks_order_id_fkey"
  FOREIGN KEY ("order_id") REFERENCES "restaurant_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "restaurant_checks" ADD CONSTRAINT "restaurant_checks_quote_id_fkey"
  FOREIGN KEY ("quote_id") REFERENCES "quotes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "restaurant_checks" ADD CONSTRAINT "restaurant_checks_created_by_fkey"
  FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Una cotización, una cuenta a pagar.
CREATE UNIQUE INDEX "restaurant_checks_quote_id_key" ON "restaurant_checks" ("quote_id");
-- «Cuenta 2 de 3»: el número no se repite entre las cuentas VIVAS; rehacer la
-- división (F9-RESTO-15) cancela la vieja y su número queda libre.
CREATE UNIQUE INDEX "restaurant_checks_order_id_check_no_key"
  ON "restaurant_checks" ("order_id", "check_no") WHERE "canceled_at" IS NULL;
CREATE INDEX "restaurant_checks_order_id_idx" ON "restaurant_checks" ("order_id");

-- ─────────────────────────────────────────────────────────────────────────
-- Los renglones
-- ─────────────────────────────────────────────────────────────────────────
CREATE TABLE "restaurant_order_lines" (
    "id"              UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id"       UUID NOT NULL,
    "order_id"        UUID NOT NULL,
    "line_no"         INTEGER NOT NULL,
    "kind"            VARCHAR(16) NOT NULL,
    "product_id"      UUID,
    "service_id"      UUID,
    "presentation_id" UUID,
    "quantity"        DECIMAL(14,4) NOT NULL,
    "seat"            SMALLINT,
    "note"            VARCHAR(140),
    "description"     TEXT NOT NULL,
    "unit_price"      DECIMAL(14,2) NOT NULL,
    "check_id"        UUID,
    "voided_at"       TIMESTAMPTZ(6),
    "voided_by"       UUID,
    "void_reason"     VARCHAR(200),
    "created_by"      UUID NOT NULL,
    "created_at"      TIMESTAMPTZ(6) NOT NULL DEFAULT transaction_timestamp(),
    "updated_at"      TIMESTAMPTZ(6) NOT NULL DEFAULT transaction_timestamp(),

    CONSTRAINT "restaurant_order_lines_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "restaurant_order_lines_kind_check" CHECK ("kind" IN ('product', 'service')),
    -- El tipo no miente: un renglón de producto lleva producto y uno de
    -- servicio no.
    CONSTRAINT "restaurant_order_lines_kind_shape" CHECK (("kind" = 'product') = ("product_id" IS NOT NULL)),
    CONSTRAINT "restaurant_order_lines_one_reference" CHECK (num_nonnulls("product_id", "service_id") = 1),
    CONSTRAINT "restaurant_order_lines_presentation_only_for_products" CHECK (
      "presentation_id" IS NULL OR "product_id" IS NOT NULL
    ),
    CONSTRAINT "restaurant_order_lines_quantity_positive" CHECK ("quantity" > 0),
    CONSTRAINT "restaurant_order_lines_unit_price_non_negative" CHECK ("unit_price" >= 0),
    CONSTRAINT "restaurant_order_lines_seat_check" CHECK ("seat" IS NULL OR "seat" BETWEEN 1 AND 30),
    -- Anular deja quién, cuándo y por qué: los tres o ninguno.
    CONSTRAINT "restaurant_order_lines_void_coherent" CHECK (
      ("voided_at" IS NULL) = ("voided_by" IS NULL)
      AND ("voided_at" IS NULL) = ("void_reason" IS NULL)
    ),
    CONSTRAINT "restaurant_order_lines_void_reason_check" CHECK (
      "void_reason" IS NULL OR btrim("void_reason") <> ''
    ),
    -- Lo anulado no se cobra: no va en ninguna cuenta a pagar.
    CONSTRAINT "restaurant_order_lines_voided_not_billed" CHECK ("voided_at" IS NULL OR "check_id" IS NULL)
);

ALTER TABLE "restaurant_order_lines" ADD CONSTRAINT "restaurant_order_lines_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "restaurant_order_lines" ADD CONSTRAINT "restaurant_order_lines_order_id_fkey"
  FOREIGN KEY ("order_id") REFERENCES "restaurant_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "restaurant_order_lines" ADD CONSTRAINT "restaurant_order_lines_product_id_fkey"
  FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "restaurant_order_lines" ADD CONSTRAINT "restaurant_order_lines_service_id_fkey"
  FOREIGN KEY ("service_id") REFERENCES "services"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "restaurant_order_lines" ADD CONSTRAINT "restaurant_order_lines_presentation_id_fkey"
  FOREIGN KEY ("presentation_id") REFERENCES "product_presentations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- NO ACTION y no RESTRICT: se revisa al final de la sentencia, así borrar una
-- cuenta abierta entera (sus renglones y sus cuentas a pagar en cascada) no
-- choca consigo misma. Una cuenta a pagar sola no se borra: se cancela.
ALTER TABLE "restaurant_order_lines" ADD CONSTRAINT "restaurant_order_lines_check_id_fkey"
  FOREIGN KEY ("check_id") REFERENCES "restaurant_checks"("id") ON DELETE NO ACTION ON UPDATE CASCADE;
ALTER TABLE "restaurant_order_lines" ADD CONSTRAINT "restaurant_order_lines_voided_by_fkey"
  FOREIGN KEY ("voided_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "restaurant_order_lines" ADD CONSTRAINT "restaurant_order_lines_created_by_fkey"
  FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- La numeración sin huecos de cada cuenta abierta; también es el camino de
-- la cuenta a sus renglones.
CREATE UNIQUE INDEX "restaurant_order_lines_order_id_line_no_key"
  ON "restaurant_order_lines" ("order_id", "line_no");
CREATE INDEX "restaurant_order_lines_check_id_idx" ON "restaurant_order_lines" ("check_id");
CREATE INDEX "restaurant_order_lines_tenant_id_idx" ON "restaurant_order_lines" ("tenant_id");

-- ─────────────────────────────────────────────────────────────────────────
-- Aislamiento por tenant, desde el minuto cero
-- ─────────────────────────────────────────────────────────────────────────
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['restaurant_orders', 'restaurant_order_lines', 'restaurant_checks']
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
