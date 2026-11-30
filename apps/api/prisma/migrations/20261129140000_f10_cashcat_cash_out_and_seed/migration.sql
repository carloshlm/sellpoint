-- F10-CASHCAT-01 — los motivos fijos de la caja pasan al catálogo (2026-11-29).
--
-- Carlos (2026-11-29): «los elementos que pusiste y aparecen por defecto los
-- agregues al catálogo y queden activos para todos los negocios desde un inicio
-- y los negocios que ya están agrégalos para que aparezcan en el listado … sólo
-- aparecerán los elementos del catálogo que estén activos en su opción desde la
-- caja». Y: «Tienes que poder configurar que items del catálogo de Entrada y
-- Retiro de efectivo pueden ver los usuario de caja».
--
-- Cuatro cambios, en el orden de abajo:
--
-- 1) La tercera clase, `cash_out` (de retiro de efectivo): un TRASLADO que saca
--    efectivo del cajón sin ser un gasto («A la caja fuerte», «Depósito al
--    banco»). El mismo catálogo, como `cash_in` (F10-CASHREASON-01): una tabla
--    aparte repetiría código, nombre, orden, RLS, pantalla y permiso.
--
-- 2) «Desde la caja» (`cashbox_enabled`) decide en las TRES clases lo que ve el
--    cajero. Una de entrada ya puede quedar sin la marca: se borra
--    `expense_categories_cash_in_cashbox_check`.
--
-- 3) `cash_reason`: el motivo fijo que guarda el movimiento hecho con una
--    categoría sembrada (los mismos valores del enum `CashMovementReason`, con
--    la misma correspondencia motivo×tipo de `cash_movements_reason_matches_type`).
--    Así un retiro «A la caja fuerte» sigue diciendo `safe` en el arqueo, el
--    papel y los reportes, aunque el negocio le cambie el nombre. Solo lo ponen
--    la siembra y este backfill: una categoría propia no lo lleva y su
--    movimiento guarda `other`.
--
-- 4) En `cash_movements`, la categoría va en entradas Y retiros, con cualquier
--    motivo: se borra `cash_movements_category_only_other_in`.
--    `cash_movements_other_needs_note` y `cash_movements_reason_matches_type`
--    no cambian.
--
-- Los ocho motivos se siembran DOS veces por diseño, como las 18 de gasto
-- (F9-EXP-02): `provision()` para los negocios nuevos y el backfill de abajo
-- para los que ya existían. La barrera `cash-categories-seed.spec.ts` exige
-- que estos VALUES y `CASH_CATEGORY_SEED` (shared) digan exactamente lo mismo.
--
-- ADITIVA para lo que existe: dos CHECKs se borran (más permisivo), uno se
-- recrea más permisivo, la columna nueva nace en NULL y su CHECK lo cumple
-- NULL. Ninguna fila existente cambia. La tabla ya tiene su RLS (F9-EXP-02): la
-- columna la hereda.

-- ── 1) La tercera clase ─────────────────────────────────────────────────
-- La lista de `EXPENSE_CATEGORY_KINDS` (shared), en el mismo orden.
ALTER TABLE "expense_categories" DROP CONSTRAINT "expense_categories_kind_check";
ALTER TABLE "expense_categories"
  ADD CONSTRAINT "expense_categories_kind_check" CHECK ("kind" IN ('expense', 'cash_in', 'cash_out'));

-- ── 2) «Desde la caja» se pone y se quita en las tres ────────────────────
ALTER TABLE "expense_categories" DROP CONSTRAINT "expense_categories_cash_in_cashbox_check";

-- ── 3) El motivo fijo de una categoría sembrada ──────────────────────────
ALTER TABLE "expense_categories" ADD COLUMN "cash_reason" "CashMovementReason";
ALTER TABLE "expense_categories"
  ADD CONSTRAINT "expense_categories_cash_reason_check" CHECK (
    "cash_reason" IS NULL
    OR ("kind" = 'cash_in'  AND "cash_reason" IN ('change_fund', 'safe', 'owner', 'other'))
    OR ("kind" = 'cash_out' AND "cash_reason" IN ('safe', 'bank_deposit', 'owner', 'other'))
  );

-- ── 4) La categoría en cualquier movimiento ─────────────────────────────
ALTER TABLE "cash_movements" DROP CONSTRAINT "cash_movements_category_only_other_in";

-- ─────────────────────────────────────────────────────────────────────────
-- Backfill: los negocios que ya existen reciben los ocho, en su idioma
-- ─────────────────────────────────────────────────────────────────────────
-- El negocio no tiene idioma propio: lo tiene cada usuario. El del negocio es
-- el de su PRIMER usuario (el dueño, que lo registró y eligió el idioma en el
-- alta), el mismo criterio que el backfill de las categorías de gasto
-- (F9-EXP-02), el de los roles (F10-MANFIX-22) y `provision()`. Así los
-- motivos quedan en el mismo idioma que las 18 de gasto del mismo negocio.
-- Sin usuarios, español.
--
-- Activos y con «Desde la caja», para que la caja de mañana ofrezca lo mismo
-- que la lista fija de hoy. `created_by` NULL: no los creó nadie del negocio.
--
-- Lo que ya existe no se toca. Un código que el negocio ya usa se salta
-- (ON CONFLICT), y también un motivo cuyo nombre ya tiene el negocio en la
-- MISMA clase (sin importar mayúsculas ni espacios): una entrada propia
-- «Fondo para cambio» no se duplica con la sembrada.
INSERT INTO "expense_categories"
  ("tenant_id", "code", "name", "kind", "cash_reason", "is_active", "cashbox_enabled", "sort_order", "updated_at")
SELECT t.id,
       v.code,
       CASE WHEN o.locale = 'en' THEN v.name_en ELSE v.name_es END,
       v.kind,
       v.cash_reason::"CashMovementReason",
       true,
       true,
       v.sort,
       transaction_timestamp()
FROM "tenants" t
LEFT JOIN LATERAL (
  SELECT u.locale FROM "users" u WHERE u.tenant_id = t.id ORDER BY u.created_at ASC, u.id ASC LIMIT 1
) o ON true
CROSS JOIN (VALUES
    ('cash_in_change_fund', 'cash_in', 'change_fund', 'Fondo para cambio', 'Change for the drawer', 0),
    ('cash_in_safe', 'cash_in', 'safe', 'De la caja fuerte', 'From the safe', 10),
    ('cash_in_owner', 'cash_in', 'owner', 'Aportación del dueño', 'Owner contribution', 20),
    ('cash_in_other', 'cash_in', 'other', 'Otro', 'Other', 30),
    ('cash_out_safe', 'cash_out', 'safe', 'A la caja fuerte', 'To the safe', 0),
    ('cash_out_bank_deposit', 'cash_out', 'bank_deposit', 'Depósito al banco', 'Bank deposit', 10),
    ('cash_out_owner', 'cash_out', 'owner', 'Retiro del dueño', 'Owner withdrawal', 20),
    ('cash_out_other', 'cash_out', 'other', 'Otro', 'Other', 30)
) AS v(code, kind, cash_reason, name_es, name_en, sort)
WHERE NOT EXISTS (
  SELECT 1 FROM "expense_categories" e
  WHERE e.tenant_id = t.id
    AND e.kind = v.kind
    AND lower(btrim(e.name)) = lower(btrim(CASE WHEN o.locale = 'en' THEN v.name_en ELSE v.name_es END))
)
ON CONFLICT ("tenant_id", "code") DO NOTHING;
