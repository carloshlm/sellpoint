-- F9-RESTO-03 — los permisos del Restaurante (2026-11-28).
--
-- `restaurant:read` ve el salón y las cuentas; `restaurant:manage` da de alta
-- y configura las mesas; `restaurant:attend` abre cuentas, pide y divide.
--
-- Reparto (por las reglas de role-catalog.ts, que esta migración espeja para
-- los negocios que ya existen): Administrador y Encargado reciben los tres
-- —`restaurant:manage` NO está en MANAGER_EXCLUDED_CODES: acomodar las mesas
-- es tarea diaria del encargado, no rediseña el negocio—; el Cajero recibe
-- `:read` y `:attend`, porque aquí quien cobra es quien atiende (decisión de
-- Carlos del 2026-11-27; un rol «Mesero» propio queda pospuesto); Consulta,
-- solo `:read`.
--
-- Por la CLAVE del rol (`roles.system_key`, convención de F10-MANFIX-22),
-- nunca por su nombre: un negocio que renombró su «Cajero» los recibe igual,
-- y un rol personalizado (clave NULL) no gana nada. Idempotente: correrla dos
-- veces no duplica (`ON CONFLICT DO NOTHING`). SQL de conjunto, sin bloques DO:
-- `restaurant-permissions.integration.spec.ts` la reproduce sentencia por
-- sentencia.
--
-- ⚠ GOTCHA CONOCIDO: una migración SQL no puede bumpear el `perm-epoch` de
-- Redis. Quien esté logueado ve el permiso en su próximo refresh (≤ 15 min);
-- al probar a mano, cerrar sesión y volver a entrar.

INSERT INTO permissions (code, module, description) VALUES
  ('restaurant:read',   'restaurant', 'Ver las mesas y las cuentas del restaurante'),
  ('restaurant:manage', 'restaurant', 'Dar de alta y configurar las mesas del restaurante'),
  ('restaurant:attend', 'restaurant', 'Atender mesas: abrir cuentas, pedir y dividir la cuenta')
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
WHERE r.system_key IN ('admin', 'manager')
  AND p.code IN ('restaurant:read', 'restaurant:manage', 'restaurant:attend')
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
WHERE r.system_key = 'seller'
  AND p.code IN ('restaurant:read', 'restaurant:attend')
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
WHERE r.system_key = 'viewer'
  AND p.code = 'restaurant:read'
ON CONFLICT (role_id, permission_id) DO NOTHING;
