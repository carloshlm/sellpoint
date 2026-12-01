-- F10-TIPS-REG (S13) — el rol de fábrica «Mesero» (Carlos, 2026-12-01).
--
-- Carlos pidió un rol estándar de mesero para los negocios que atienden en
-- mesa. Reemplaza la decisión de F9-RESTO («el Cajero atiende mesas; el
-- Mesero queda pospuesto»): el Cajero conserva sus permisos del restaurante,
-- y ahora el negocio tiene además un rol que atiende SIN cobrar.
--
-- El Mesero tiene la clave fija `waiter` y solo dos permisos:
-- `restaurant:read` (ver el salón y las cuentas) y `restaurant:attend` (abrir
-- cuentas, pedir, corregir, pedir la cuenta y cancelar). Nunca recibe `pos:*`:
-- cobrar es de la caja. No es uno de los cuatro roles que nacen en todo
-- negocio: nace solo en los tipos con el rasgo «atiende en mesa»
-- (`BUSINESS_TYPE_TRAITS.tableService` en packages/shared), que hoy son
-- restaurante y cafetería. La prueba de esta migración compara la lista de
-- tipos de abajo con la de shared, para que no se separen.
--
-- Esta migración lo crea en los negocios que YA existen:
--   1) amplía el CHECK de las claves con 'waiter';
--   2) crea el rol, con el nombre en el idioma del dueño (el primer usuario
--      del negocio, mismo criterio que F10-MANFIX-22 y que provision()):
--      «Mesero» en español, «Server» en inglés; sin usuarios, español;
--   3) le da sus dos permisos;
--   4) deja una nota en la bitácora por cada rol creado.
--
-- Respeta lo que el negocio ya tiene: no crea nada si ya tiene un rol con la
-- clave `waiter` (aunque lo haya renombrado) ni si ya tiene un rol llamado
-- «Mesero» o «Server», propio: pisarlo chocaría con unique(tenant_id, name) y
-- sería quitarle un rol que armó él. Idempotente: la segunda corrida no
-- encuentra nada que hacer. SQL de conjunto, sin bloques DO: la prueba
-- `waiter-role.integration.spec.ts` reproduce las sentencias de datos una por
-- una.
--
-- ⚠ Una migración SQL no puede subir el `perm-epoch` de Redis: quien ya
-- estaba conectado ve el rol nuevo en su próximo refresh (15 minutos como
-- máximo).

-- ── 1) El CHECK de las claves de fábrica ──────────────────────────────────
ALTER TABLE "roles" DROP CONSTRAINT IF EXISTS "roles_system_key_check";

ALTER TABLE "roles" ADD CONSTRAINT "roles_system_key_check"
  CHECK ("system_key" IN ('admin', 'manager', 'seller', 'viewer', 'waiter'));

-- ── 2) El rol, en cada negocio que atiende en mesa ────────────────────────
WITH nuevos AS (
  INSERT INTO "roles" ("tenant_id", "name", "system_key", "updated_at")
  SELECT t."id",
         CASE WHEN dueno."locale" = 'en' THEN 'Server' ELSE 'Mesero' END,
         'waiter',
         now()
  FROM "tenants" t
  LEFT JOIN LATERAL (
    SELECT u."locale" FROM "users" u
    WHERE u."tenant_id" = t."id"
    ORDER BY u."created_at", u."id"
    LIMIT 1
  ) dueno ON true
  WHERE t."business_type" IN ('restaurant', 'cafe')
    AND NOT EXISTS (
      SELECT 1 FROM "roles" r
      WHERE r."tenant_id" = t."id"
        AND (r."system_key" = 'waiter' OR r."name" IN ('Mesero', 'Server'))
    )
  RETURNING "id", "tenant_id", "name"
)
INSERT INTO "audit_logs" ("tenant_id", "action", "resource_type", "resource_id", "after")
SELECT "tenant_id", 'role.waiter_provisioned', 'role', "id"::text,
       jsonb_build_object('name', "name", 'systemKey', 'waiter')
FROM nuevos;

-- ── 3) Sus dos permisos ───────────────────────────────────────────────────
INSERT INTO "role_permissions" ("role_id", "permission_id")
SELECT r."id", p."id" FROM "roles" r CROSS JOIN "permissions" p
WHERE r."system_key" = 'waiter'
  AND p."code" IN ('restaurant:read', 'restaurant:attend')
ON CONFLICT ("role_id", "permission_id") DO NOTHING;
