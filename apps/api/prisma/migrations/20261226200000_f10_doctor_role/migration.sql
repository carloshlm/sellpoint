-- F10-SEC2-30 — los expedientes son del médico y del administrador (Carlos,
-- 2026-12-26).
--
-- Hasta hoy el Encargado recibía `medical_clinic:attend` por omisión, así que
-- leía y modificaba las historias clínicas de todo el negocio aunque no
-- tuviera nada que ver con el consultorio. Con datos de salud el valor por
-- omisión tiene que ser el cerrado: el Encargado conserva los catálogos de
-- estudios (`:read` y `:manage`), y un expediente lo ve solo si el
-- administrador le da el permiso en Roles.
--
-- Y nace el rol de fábrica «Médico» (clave `doctor`), con dos permisos: ver
-- los estudios y atender. Un negocio que encienda el Consultorio desde hoy lo
-- recibe de `TenantModulesService.enable`; esta migración hace lo mismo en los
-- que YA existen:
--   1) amplía el CHECK de las claves con 'doctor';
--   2) crea el rol en los negocios con el Consultorio encendido, y en los que
--      lo apagaron pero conservan expedientes. El nombre va en el idioma del
--      dueño (el primer usuario): «Médico» o «Doctor»; sin usuarios, español;
--   3) le da sus dos permisos;
--   4) se lo asigna, ADEMÁS del que tienen, a los Encargados que ya abrieron
--      consultas, las cerraron o recetaron en ellas: son los médicos de hoy, y
--      sin esto amanecen sin poder atender. Quien solo capturó una sección no
--      cuenta: puede ser una asistente, y eso lo decide el administrador. Si el
--      negocio armó su propio rol «Médico», reciben ese;
--   5) le quita `medical_clinic:attend` al Encargado, en todos los negocios.
--
-- El orden importa: el 4 mira quién atendía COMO Encargado, y eso deja de
-- verse en cuanto corre el 5. Por lo mismo, a quien el administrador ya le
-- había quitado el permiso no se le devuelve.
--
-- Respeta lo que el negocio ya tiene: no crea el rol si ya hay uno con la
-- clave `doctor` (aunque lo haya renombrado) ni si hay uno propio llamado
-- «Médico» o «Doctor» que YA atiende. Si el propio se llama así pero no
-- atiende, se deja como está —darle el permiso abriría los expedientes a quien
-- ya lo tenía— y el de fábrica nace como «Médico (Consultorio)»: sin él, el
-- paso 4 no tendría qué asignar y el 5 dejaría afuera a quien atiende hoy. Si
-- también ese nombre está ocupado, no se crea: el administrador lo resuelve en
-- Roles, y un nombre repetido no detiene el despliegue. Idempotente. SQL de conjunto, sin bloques DO: la prueba
-- `doctor-role.integration.spec.ts` reproduce las sentencias de datos una por
-- una.
--
-- ⚠ Una migración SQL no puede subir el `perm-epoch` de Redis: quien ya
-- estaba conectado cambia de permisos en su próximo refresh (15 minutos como
-- máximo).

-- ── 1) El CHECK de las claves de fábrica ──────────────────────────────────
ALTER TABLE "roles" DROP CONSTRAINT IF EXISTS "roles_system_key_check";

ALTER TABLE "roles" ADD CONSTRAINT "roles_system_key_check"
  CHECK ("system_key" IN ('admin', 'manager', 'seller', 'viewer', 'waiter', 'doctor'));

-- ── 2) El rol, en cada negocio con consultorio ────────────────────────────
WITH nuevos AS (
  INSERT INTO "roles" ("tenant_id", "name", "system_key", "updated_at")
  SELECT t."id",
         CASE
           WHEN EXISTS (
             SELECT 1 FROM "roles" r WHERE r."tenant_id" = t."id" AND r."name" = nombre."libre"
           ) THEN nombre."respaldo"
           ELSE nombre."libre"
         END,
         'doctor',
         now()
  FROM "tenants" t
  LEFT JOIN LATERAL (
    SELECT u."locale" FROM "users" u
    WHERE u."tenant_id" = t."id"
    ORDER BY u."created_at", u."id"
    LIMIT 1
  ) dueno ON true
  CROSS JOIN LATERAL (
    SELECT CASE WHEN dueno."locale" = 'en' THEN 'Doctor' ELSE 'Médico' END AS "libre",
           CASE WHEN dueno."locale" = 'en' THEN 'Doctor (Clinic)' ELSE 'Médico (Consultorio)' END
             AS "respaldo"
  ) nombre
  WHERE (
      EXISTS (
        SELECT 1 FROM "tenant_modules" m
        WHERE m."tenant_id" = t."id" AND m."module_key" = 'medical_clinic'
      )
      OR EXISTS (SELECT 1 FROM "medical_clinic_records" e WHERE e."tenant_id" = t."id")
    )
    AND NOT EXISTS (
      SELECT 1 FROM "roles" r
      WHERE r."tenant_id" = t."id"
        AND (
          r."system_key" = 'doctor'
          OR (
            r."name" IN ('Médico', 'Doctor')
            AND EXISTS (
              SELECT 1 FROM "role_permissions" rp
              JOIN "permissions" p ON p."id" = rp."permission_id"
              WHERE rp."role_id" = r."id" AND p."code" = 'medical_clinic:attend'
            )
          )
        )
    )
  ON CONFLICT ("tenant_id", "name") DO NOTHING
  RETURNING "id", "tenant_id", "name"
)
INSERT INTO "audit_logs" ("tenant_id", "action", "resource_type", "resource_id", "after")
SELECT "tenant_id", 'role.doctor_provisioned', 'role', "id"::text,
       jsonb_build_object('name', "name", 'systemKey', 'doctor')
FROM nuevos;

-- ── 3) Sus dos permisos ───────────────────────────────────────────────────
INSERT INTO "role_permissions" ("role_id", "permission_id")
SELECT r."id", p."id" FROM "roles" r CROSS JOIN "permissions" p
WHERE r."system_key" = 'doctor'
  AND p."code" IN ('medical_clinic:read', 'medical_clinic:attend')
ON CONFLICT ("role_id", "permission_id") DO NOTHING;

-- ── 4) Los médicos que hoy atienden como Encargado ────────────────────────
WITH medicos AS (
  SELECT DISTINCT u."id" AS user_id, u."tenant_id", destino."id" AS role_id, destino."name"
  FROM "users" u
  JOIN "user_roles" ur ON ur."user_id" = u."id"
  JOIN "roles" encargado ON encargado."id" = ur."role_id" AND encargado."system_key" = 'manager'
  JOIN "role_permissions" rp ON rp."role_id" = encargado."id"
  JOIN "permissions" p ON p."id" = rp."permission_id" AND p."code" = 'medical_clinic:attend'
  JOIN LATERAL (
    SELECT r."id", r."name" FROM "roles" r
    WHERE r."tenant_id" = u."tenant_id"
      AND (
        r."system_key" = 'doctor'
        OR (
          r."name" IN ('Médico', 'Doctor')
          AND EXISTS (
            SELECT 1 FROM "role_permissions" rp2
            JOIN "permissions" p2 ON p2."id" = rp2."permission_id"
            WHERE rp2."role_id" = r."id" AND p2."code" = 'medical_clinic:attend'
          )
        )
      )
    ORDER BY (r."system_key" IS NOT DISTINCT FROM 'doctor') DESC, r."name"
    LIMIT 1
  ) destino ON true
  WHERE EXISTS (
    SELECT 1 FROM "medical_clinic_records" e
    WHERE e."tenant_id" = u."tenant_id" AND u."id" IN (e."doctor_user_id", e."closed_by")
    UNION ALL
    SELECT 1 FROM "medical_clinic_orders" o
    WHERE o."tenant_id" = u."tenant_id" AND o."created_by" = u."id"
  )
  -- El dueño que atiende ya entra como Administrador: no necesita otro rol.
  AND NOT EXISTS (
    SELECT 1 FROM "user_roles" otro
    JOIN "roles" r3 ON r3."id" = otro."role_id" AND r3."system_key" IS DISTINCT FROM 'manager'
    JOIN "role_permissions" rp3 ON rp3."role_id" = r3."id"
    JOIN "permissions" p3 ON p3."id" = rp3."permission_id"
    WHERE otro."user_id" = u."id" AND p3."code" = 'medical_clinic:attend'
  )
), asignados AS (
  INSERT INTO "user_roles" ("user_id", "role_id")
  SELECT user_id, role_id FROM medicos
  ON CONFLICT ("user_id", "role_id") DO NOTHING
  RETURNING "user_id", "role_id"
)
INSERT INTO "audit_logs" ("tenant_id", "action", "resource_type", "resource_id", "after")
SELECT m."tenant_id", 'user.doctor_role_assigned', 'user', a."user_id"::text,
       jsonb_build_object('roleId', a."role_id", 'name', m."name")
FROM asignados a
JOIN medicos m ON m.user_id = a."user_id" AND m.role_id = a."role_id";

-- ── 5) El Encargado deja de atender ───────────────────────────────────────
DELETE FROM "role_permissions" rp
USING "roles" r, "permissions" p
WHERE rp."role_id" = r."id"
  AND rp."permission_id" = p."id"
  AND r."system_key" = 'manager'
  AND p."code" = 'medical_clinic:attend';
