-- F10-CASHCAT-02 — quién ve cada motivo en la caja, por rol (2026-11-30).
--
-- Carlos (2026-11-30): «Que el Retiro o Entrada de Efectivo sea dinámico por
-- rol (En cada motivo eliges qué roles lo ven, por ejemplo «Retiro del dueño»
-- solo para Administrador y «Fondo para cambio» para Administrador y Cajero)».
--
-- Dos cambios:
--
-- 1) `expense_categories.cashbox_all_roles`: `true` = la ven en la caja TODOS
--    los roles, que es lo de hoy. Nace en `true` para toda fila existente, así
--    que nada cambia para lo que ya existe y no hace falta backfill.
--
-- 2) `expense_category_roles`: los roles que la ven cuando la marca está en
--    `false`. Un usuario ve el motivo si ALGUNO de sus roles (`user_roles` es
--    N:M) está en la lista. Sin excepciones por rol: el Administrador también
--    obedece la lista.
--
-- Por qué una marca y no «sin filas = todos»: si se borra el único rol de un
-- motivo restringido, su fila se va por el CASCADE y el motivo deja de verse
-- (nadie); nunca se abre a todos por accidente.
--
-- La regla completa (del negocio, activa, con «Desde la caja» y por rol) vive
-- en UNA función del API (`cashboxVisibleWhere`): la usan la lista de la caja
-- y las tres rutas que registran con una categoría. El rol solo decide la CAJA:
-- los listados de Gastos y los permisos no cambian.
--
-- Molde: las hijas con su propio `tenant_id` (lo exigen la RLS, `purge_tenant`
-- y el teardown de las pruebas, que borran por esa columna) y la RLS canónica
-- en ESTA migración. Los GRANTs a `sellpoint_app` no se declaran: los cubre el
-- ALTER DEFAULT PRIVILEGES de `20260806172006_app_db_user`.
--
-- ADITIVA: una columna con valor por omisión y una tabla nueva vacía.

-- ── 1) La marca: «todos los roles» ──────────────────────────────────────
ALTER TABLE "expense_categories" ADD COLUMN "cashbox_all_roles" BOOLEAN NOT NULL DEFAULT true;

-- ── 2) Los roles de un motivo restringido ───────────────────────────────
CREATE TABLE "expense_category_roles" (
    "tenant_id"   UUID NOT NULL,
    "category_id" UUID NOT NULL,
    "role_id"     UUID NOT NULL,
    "created_at"  TIMESTAMPTZ(6) NOT NULL DEFAULT transaction_timestamp(),

    CONSTRAINT "expense_category_roles_pkey" PRIMARY KEY ("category_id", "role_id")
);

ALTER TABLE "expense_category_roles" ADD CONSTRAINT "expense_category_roles_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- CASCADE en las dos: borrar la categoría se lleva su lista, y borrar un rol lo
-- saca de todas las listas (un motivo cuyo único rol se borró queda sin nadie
-- que lo vea, por la marca de arriba).
ALTER TABLE "expense_category_roles" ADD CONSTRAINT "expense_category_roles_category_id_fkey"
  FOREIGN KEY ("category_id") REFERENCES "expense_categories"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "expense_category_roles" ADD CONSTRAINT "expense_category_roles_role_id_fkey"
  FOREIGN KEY ("role_id") REFERENCES "roles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE INDEX "expense_category_roles_tenant_id_idx" ON "expense_category_roles" ("tenant_id");
-- Para el CASCADE de un rol borrado y para el filtro «alguno de mis roles».
CREATE INDEX "expense_category_roles_role_id_idx" ON "expense_category_roles" ("role_id");

-- ─────────────────────────────────────────────────────────────────────────
-- Aislamiento por tenant, desde el minuto cero
-- ─────────────────────────────────────────────────────────────────────────
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['expense_category_roles']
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
