#!/usr/bin/env bash
# Copia la CONFIGURACIÓN y los CATÁLOGOS de UN negocio de producción al sandbox.
#
# Corre EN el servidor: lo sube y lo ejecuta `tenant-copy-to-sandbox.sh` (skill
# `sellpoint-copy-tenant-to-sandbox`). Los datos de producción nunca salen del
# servidor: viajan de un contenedor de Postgres al otro, por una tubería.
#
# Uso: bash tenant-copy-to-sandbox-remote.sh <tenant-id | correo de un usuario> [check|run]
#   check (por omisión): carga, reporta y DESHACE la transacción. No cambia nada.
#   run: lo mismo, y la confirma.
#
# Qué copia: el perfil del negocio, su suscripción (el plan se mapea por CÓDIGO: los
# ids de `plans` difieren entre las dos bases), los módulos pactados, sucursales,
# roles y sus permisos (mapeados por código), usuarios con su contraseña de
# producción y sus roles, impuestos, ajustes del ticket, catálogos personalizados,
# proveedores, categorías de gastos (con los roles que ven cada una en la caja),
# productos con presentaciones y recetas,
# servicios, y los ajustes y catálogos de los módulos.
#
# Qué NO copia: ventas, cotizaciones, compras, movimientos, existencias, lotes,
# turnos de caja, clientes, expedientes, folios, sesiones, tokens ni auditoría.
#
# Solo INSERTA o ACTUALIZA por llave primaria: nunca borra nada del sandbox. Un
# usuario cuyo correo ya existe en el sandbox con OTRO id se salta (el correo es
# único en toda la base) y se reporta. Una tabla que no existe en las dos bases
# se salta (por ejemplo, una tabla nueva que todavía no llega a producción).
set -euo pipefail

WHO="${1:?Uso: tenant-copy-to-sandbox-remote.sh <tenant-id | correo> [check|run]}"
MODE="${2:-check}"

PROD_CT=sellpoint-postgres
PROD_DB=sellpoint_prod
SBX_CT=sellpoint-sandbox-postgres
SBX_DB=sellpoint_sandbox
SBX_REDIS=sellpoint-sandbox-redis

prod() { docker exec "$PROD_CT" psql -U sellpoint -d "$PROD_DB" -v ON_ERROR_STOP=1 -qtAX "$@"; }
sbx() { docker exec -i "$SBX_CT" psql -U sellpoint -d "$SBX_DB" -v ON_ERROR_STOP=1 -qtAX "$@"; }

if [[ "$MODE" != check && "$MODE" != run ]]; then
  echo "Modo inválido: $MODE (check | run)" >&2
  exit 2
fi

UUID_RE='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
EMAIL_RE='^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+$'
if [[ "$WHO" =~ $UUID_RE ]]; then
  TENANT="$WHO"
elif [[ "$WHO" =~ $EMAIL_RE ]]; then
  TENANT="$(prod -c "SELECT tenant_id FROM users WHERE lower(email) = lower('$WHO')")"
  [[ -n "$TENANT" ]] || { echo "No hay un usuario $WHO en producción." >&2; exit 3; }
else
  echo "Ni tenant-id ni correo válido: $WHO" >&2
  exit 2
fi

NAME="$(prod -c "SELECT name FROM tenants WHERE id = '$TENANT'")"
[[ -n "$NAME" ]] || { echo "No existe el negocio $TENANT en producción." >&2; exit 3; }
SBX_NAME="$(sbx -c "SELECT name FROM tenants WHERE id = '$TENANT'")"
echo "Negocio: «$NAME» ($TENANT) · en el sandbox: ${SBX_NAME:+«$SBX_NAME»}${SBX_NAME:-no existe, se crea} · modo: $MODE"

T="'$TENANT'"
# En orden de llaves foráneas. «tabla|filtro sobre producción».
TABLES=(
  "tenants|id = $T"
  "warehouses|tenant_id = $T"
  "roles|tenant_id = $T"
  "users|tenant_id = $T"
  "user_roles|user_id IN (SELECT id FROM users WHERE tenant_id = $T)"
  "role_permissions|role_id IN (SELECT id FROM roles WHERE tenant_id = $T)"
  "tax_groups|tenant_id = $T"
  "tax_rates|tenant_id = $T"
  "ticket_settings|tenant_id = $T"
  "catalogs|tenant_id = $T"
  "catalog_fields|tenant_id = $T"
  "catalog_records|tenant_id = $T"
  "suppliers|tenant_id = $T"
  "supplier_contacts|tenant_id = $T"
  "expense_categories|tenant_id = $T"
  # F10-CASHCAT-02: sus dos llaves foráneas (la categoría y el rol) se corrigen
  # con el mapa de ids, como cualquier otra, si el sandbox ya tenía la categoría
  # o el rol con otro id.
  "expense_category_roles|tenant_id = $T"
  "products|tenant_id = $T"
  "product_presentations|tenant_id = $T"
  "product_compositions|tenant_id = $T"
  "services|tenant_id = $T"
  "service_warehouses|tenant_id = $T"
  "medical_clinic_settings|tenant_id = $T"
  "medical_clinic_lab_studies|tenant_id = $T"
  "medical_clinic_diagnostic_studies|tenant_id = $T"
  "reception_settings|tenant_id = $T"
  "sale_channels|tenant_id = $T"
  "restaurant_settings|tenant_id = $T"
  "restaurant_tables|tenant_id = $T"
  "tenant_modules|tenant_id = $T"
  "tenant_subscriptions|tenant_id = $T"
)

COPIED=","
for entry in "${TABLES[@]}"; do COPIED+="${entry%%|*},"; done

cleanup() { sbx -c "DROP SCHEMA IF EXISTS copy_staging CASCADE" >/dev/null 2>&1 || true; }
trap cleanup EXIT
cleanup
sbx -c "CREATE SCHEMA copy_staging" >/dev/null

# Los catálogos globales que se mapean por código (sus ids difieren entre bases).
sbx -c "CREATE TABLE copy_staging.__prod_plans (id uuid, code text); CREATE TABLE copy_staging.__prod_permissions (id uuid, code text)" >/dev/null
prod -c "\\copy (SELECT id, code FROM plans) TO STDOUT WITH (FORMAT csv)" |
  sbx -c "\\copy copy_staging.__prod_plans FROM STDIN WITH (FORMAT csv)"
prod -c "\\copy (SELECT id, code FROM permissions) TO STDOUT WITH (FORMAT csv)" |
  sbx -c "\\copy copy_staging.__prod_permissions FROM STDIN WITH (FORMAT csv)"

# Cuando una fila ya existe en el sandbox con OTRO id pero la misma llave única
# (el grupo de impuestos VAT0 que una migración creó en cada base por separado, el
# ticket o la suscripción de un negocio), se queda el id del sandbox y las tablas
# que dependen de ella se corrigen con este mapa.
sbx -c "CREATE TABLE copy_staging.__idmap (tbl text, old_id uuid, new_id uuid, PRIMARY KEY (tbl, old_id))" >/dev/null

TX="$(mktemp)"
trap 'rm -f "$TX"; cleanup' EXIT
echo "BEGIN;" > "$TX"

for entry in "${TABLES[@]}"; do
  t="${entry%%|*}"
  filter="${entry#*|}"
  if [[ -z "$(prod -c "SELECT to_regclass('public.$t')")" || -z "$(sbx -c "SELECT to_regclass('public.$t')")" ]]; then
    echo "  · $t: no existe en las dos bases, se salta"
    continue
  fi
  prod_cols="$(prod -c "SELECT string_agg(quote_literal(column_name), ',') FROM information_schema.columns WHERE table_schema = 'public' AND table_name = '$t'")"
  cols="$(sbx -c "SELECT string_agg(quote_ident(column_name), ',' ORDER BY ordinal_position) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = '$t' AND column_name IN ($prod_cols)")"
  pk="$(sbx -c "SELECT string_agg(quote_ident(a.attname), ',' ORDER BY array_position(i.indkey::int2[], a.attnum)) FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey) WHERE i.indrelid = 'public.$t'::regclass AND i.indisprimary")"
  [[ -n "$pk" ]] || { echo "La tabla $t no tiene llave primaria en el sandbox." >&2; exit 4; }

  sbx -c "CREATE TABLE copy_staging.$t AS SELECT $cols FROM public.$t WITH NO DATA" >/dev/null
  prod -c "\\copy (SELECT $cols FROM public.$t WHERE $filter) TO STDOUT WITH (FORMAT csv)" |
    sbx -c "\\copy copy_staging.$t ($cols) FROM STDIN WITH (FORMAT csv)"

  # 1. Las llaves foráneas que apuntan a filas cuyo id cambió por el mapa. Las que
  #    apuntan a la misma tabla se repiten al final del paso 3.
  self_fk=""
  while IFS='|' read -r fk_col fk_parent; do
    [[ -n "$fk_col" ]] || continue
    [[ ",$cols," == *",$fk_col,"* ]] || continue
    # Solo las que apuntan a una tabla que se copia: `units`, `plans` y
    # `permissions` son catálogos globales y no entran en el mapa.
    [[ "$COPIED" == *",$fk_parent,"* ]] || continue
    line="UPDATE copy_staging.$t s SET $fk_col = m.new_id FROM copy_staging.__idmap m WHERE m.tbl = '$fk_parent' AND m.old_id = s.$fk_col;"
    echo "$line" >> "$TX"
    [[ "$fk_parent" == "$t" ]] && self_fk+="$line"$'\n'
  done <<<"$(sbx -c "SELECT quote_ident(a.attname) || '|' || replace(c.confrelid::regclass::text, 'public.', '') FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1] WHERE c.contype = 'f' AND c.conrelid = 'public.$t'::regclass AND array_length(c.conkey, 1) = 1")"

  # 2. Ajustes propios de algunas tablas.
  case "$t" in
    users)
      # El correo es único en TODA la base: el mismo correo en el mismo negocio es la
      # misma persona (se mapea); en otro negocio no se toca y se reporta.
      cat >> "$TX" <<SQL
INSERT INTO copy_staging.__idmap SELECT 'users', s.id, u.id FROM copy_staging.users s JOIN public.users u ON lower(u.email) = lower(s.email) AND u.id <> s.id AND u.tenant_id = s.tenant_id ON CONFLICT DO NOTHING;
UPDATE copy_staging.users s SET id = m.new_id FROM copy_staging.__idmap m WHERE m.tbl = 'users' AND m.old_id = s.id;
SELECT '  · usuarios saltados (su correo es de un usuario de OTRO negocio en el sandbox): ' || coalesce(string_agg(s.email, ', '), 'ninguno')
  FROM copy_staging.users s WHERE EXISTS (SELECT 1 FROM public.users u WHERE lower(u.email) = lower(s.email) AND u.id <> s.id);
DELETE FROM copy_staging.users s WHERE EXISTS (SELECT 1 FROM public.users u WHERE lower(u.email) = lower(s.email) AND u.id <> s.id);
SQL
      ;;
    user_roles)
      echo "DELETE FROM copy_staging.user_roles r WHERE NOT EXISTS (SELECT 1 FROM copy_staging.users u WHERE u.id = r.user_id) AND NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id = r.user_id);" >> "$TX"
      ;;
    role_permissions)
      cat >> "$TX" <<SQL
UPDATE copy_staging.role_permissions s SET permission_id = sp.id
  FROM copy_staging.__prod_permissions pp JOIN public.permissions sp ON sp.code = pp.code
 WHERE pp.id = s.permission_id;
DELETE FROM copy_staging.role_permissions s WHERE NOT EXISTS (SELECT 1 FROM public.permissions p WHERE p.id = s.permission_id);
SQL
      ;;
    tenant_subscriptions)
      echo "UPDATE copy_staging.tenant_subscriptions s SET plan_id = sp.id FROM copy_staging.__prod_plans pp JOIN public.plans sp ON sp.code = pp.code WHERE pp.id = s.plan_id;" >> "$TX"
      ;;
    tenants)
      # Quien suspendió el negocio puede ser un admin de plataforma que no existe en el sandbox.
      if [[ ",$cols," == *",suspended_by,"* ]]; then
        echo "UPDATE copy_staging.tenants s SET suspended_by = NULL WHERE suspended_by IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id = s.suspended_by);" >> "$TX"
      fi
      ;;
  esac

  # 3. La misma fila con otro id: se reconoce por cada llave única simple (sin
  #    expresiones ni WHERE) y se queda el id del sandbox.
  if [[ "$pk" != *,* ]]; then
    while read -r ukey; do
      [[ -n "$ukey" ]] || continue
      ok=1
      for k in ${ukey//,/ }; do [[ ",$cols," == *",$k,"* ]] || ok=0; done
      [[ "$ok" == 1 ]] || continue
      on_clause="$(for k in ${ukey//,/ }; do printf 'p.%s = s.%s AND ' "$k" "$k"; done)"
      cat >> "$TX" <<SQL
INSERT INTO copy_staging.__idmap SELECT '$t', s.$pk, p.$pk FROM copy_staging.$t s JOIN public.$t p ON ${on_clause} p.$pk <> s.$pk ON CONFLICT DO NOTHING;
UPDATE copy_staging.$t s SET $pk = m.new_id FROM copy_staging.__idmap m WHERE m.tbl = '$t' AND m.old_id = s.$pk;
SQL
    done <<< "$(sbx -c "SELECT string_agg(quote_ident(a.attname), ',' ORDER BY array_position(i.indkey::int2[], a.attnum)) FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey) WHERE i.indrelid = 'public.$t'::regclass AND i.indisunique AND NOT i.indisprimary AND i.indpred IS NULL AND NOT (0 = ANY(i.indkey::int2[])) GROUP BY i.indexrelid")"
    printf '%s' "$self_fk" >> "$TX"
  fi

  first_pk="${pk%%,*}"
  set_list="$(sbx -c "SELECT string_agg(format('%1\$s = EXCLUDED.%1\$s', c), ', ') FROM unnest(string_to_array('$cols', ',')) c WHERE c <> ALL (string_to_array('$pk', ','))")"
  conflict="DO NOTHING"
  [[ -n "$set_list" ]] && conflict="DO UPDATE SET $set_list"
  cat >> "$TX" <<SQL
SELECT format('  · %-34s %5s nuevas · %5s ya existían', '$t', count(*) FILTER (WHERE p.$first_pk IS NULL), count(*) FILTER (WHERE p.$first_pk IS NOT NULL))
  FROM copy_staging.$t s LEFT JOIN public.$t p USING ($pk);
INSERT INTO public.$t ($cols) SELECT $cols FROM copy_staging.$t ON CONFLICT ($pk) $conflict;
SQL
done

if [[ "$MODE" == run ]]; then
  echo "COMMIT;" >> "$TX"
else
  echo "ROLLBACK;" >> "$TX"
fi

sbx < "$TX"

if [[ "$MODE" == run ]]; then
  # Las facultades del negocio viven en caché: sin esto, el plan nuevo tarda en verse.
  docker exec "$SBX_REDIS" sh -c 'REDISCLI_AUTH="${REDIS_PASSWORD:-}" redis-cli DEL "entitlements:'"$TENANT"'"' >/dev/null 2>&1 || true
  echo "Listo: confirmado en el sandbox. Quien tenga sesión abierta debe volver a entrar."
else
  echo "Revisión terminada: no se cambió nada (modo check)."
fi
