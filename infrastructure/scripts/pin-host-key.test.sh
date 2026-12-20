#!/usr/bin/env bash
# F10-SEC2-25 — pin-host-key.sh solo confía en la llave con la huella fijada.
#
# Un `ssh-keyscan` de mentira (en el PATH de la prueba) entrega la llave que
# cada caso necesita: la correcta, otra, ninguna. Además se revisa que ningún
# workflow vuelva a usar `ssh-keyscan` directo.
set -euo pipefail

AQUI="$(cd "$(dirname "$0")" && pwd)"
RAIZ="$(cd "$AQUI/../.." && pwd)"
SCRIPT="$AQUI/pin-host-key.sh"
TRABAJO="$(mktemp -d)"
trap 'rm -rf "$TRABAJO"' EXIT

fallas=0
falla() {
  printf 'FALLA: %s\n' "$1"
  fallas=$((fallas + 1))
}

mkdir -p "$TRABAJO/bin"
ssh-keygen -t ed25519 -N '' -q -f "$TRABAJO/buena" -C prueba
ssh-keygen -t ed25519 -N '' -q -f "$TRABAJO/otra" -C prueba
HUELLA_BUENA="$(ssh-keygen -lf "$TRABAJO/buena.pub" | awk '{print $2}')"
printf '# comentario\n%s\n' "$HUELLA_BUENA" > "$TRABAJO/huella"
printf '# sin huella\n' > "$TRABAJO/huella-vacia"

cat > "$TRABAJO/bin/ssh-keyscan" <<STUB
#!/usr/bin/env bash
echo x >> "$TRABAJO/llamadas"
case "\${STUB_MODO:-buena}" in
  buena) printf 'servidor %s\n' "\$(cut -d' ' -f1,2 "$TRABAJO/buena.pub")" ;;
  otra) printf 'servidor %s\n' "\$(cut -d' ' -f1,2 "$TRABAJO/otra.pub")" ;;
  vacia) : ;;
esac
STUB
chmod +x "$TRABAJO/bin/ssh-keyscan"

correr() {
  # correr MODO ARCHIVO_HUELLA → deja salida en $TRABAJO/salida y el código en $codigo
  rm -f "$TRABAJO/llamadas" "$TRABAJO/known_hosts"
  set +e
  STUB_MODO="$1" PIN_HOST_KEY_RETRY_SLEEP=0 PATH="$TRABAJO/bin:$PATH" \
    bash "$SCRIPT" host-secreto-123 "$2" "$TRABAJO/known_hosts" > "$TRABAJO/salida" 2>&1
  codigo=$?
  set -e
}

# 1. La llave correcta se acepta y queda una sola vez en known_hosts.
correr buena "$TRABAJO/huella"
[ "$codigo" -eq 0 ] || falla "la llave correcta se rechazó: $(cat "$TRABAJO/salida")"
lineas=0
[ -f "$TRABAJO/known_hosts" ] && lineas="$(wc -l < "$TRABAJO/known_hosts" | tr -d ' ')"
[ "$lineas" = 1 ] || falla "known_hosts debía tener 1 línea y tiene ${lineas}"
grep -q "host-secreto-123" "$TRABAJO/salida" && falla "el script imprimió el host"

# 2. Otra llave se rechaza y known_hosts no se toca.
correr otra "$TRABAJO/huella"
[ "$codigo" -ne 0 ] || falla "otra llave se aceptó"
[ -f "$TRABAJO/known_hosts" ] && falla "con otra llave se escribió known_hosts"
grep -q "NO coincide" "$TRABAJO/salida" || falla "el rechazo no explica que la huella no coincide"
grep -q "host-secreto-123" "$TRABAJO/salida" && falla "el rechazo imprimió el host"

# 3. Sin respuesta: tres intentos y falla.
correr vacia "$TRABAJO/huella"
[ "$codigo" -ne 0 ] || falla "sin llave del servidor, el script terminó bien"
intentos="$(wc -l < "$TRABAJO/llamadas" | tr -d ' ')"
[ "$intentos" = 3 ] || falla "debía intentar 3 veces y lo hizo ${intentos}"
[ -f "$TRABAJO/known_hosts" ] && falla "sin llave se escribió known_hosts"

# 4. Un archivo sin huella no deja confiar en nada.
correr buena "$TRABAJO/huella-vacia"
[ "$codigo" -ne 0 ] || falla "un archivo sin huella dejó pasar la llave"

# 5. La huella del repo existe.
grep -q '^SHA256:' "$RAIZ/infrastructure/ssh/host-key.sha256" \
  || falla "infrastructure/ssh/host-key.sha256 no tiene una línea SHA256:"

# 6. Ningún workflow confía en el servidor sin la huella.
for wf in "$RAIZ"/.github/workflows/*.yml; do
  if grep -n 'ssh-keyscan' "$wf" > /dev/null; then
    falla "$(basename "$wf") todavía corre ssh-keyscan directo"
  fi
done
cuenta_deploy="$(grep -c 'pin-host-key.sh' "$RAIZ/.github/workflows/deploy.yml" || true)"
[ "$cuenta_deploy" = 2 ] || falla "deploy.yml debía verificar la huella en sus 2 despliegues y lo hace en ${cuenta_deploy}"
cuenta_sitio="$(grep -c 'pin-host-key.sh' "$RAIZ/.github/workflows/site.yml" || true)"
[ "$cuenta_sitio" = 1 ] || falla "site.yml debía verificar la huella 1 vez y lo hace ${cuenta_sitio}"
cuenta_sandbox="$(grep -c 'pin-host-key.sh' "$RAIZ/.github/workflows/deploy-sandbox.yml" || true)"
[ "$cuenta_sandbox" = 1 ] || falla "deploy-sandbox.yml debía verificar la huella 1 vez y lo hace ${cuenta_sandbox}"

if [ "$fallas" -gt 0 ]; then
  printf '%s falla(s) en la verificación de la llave del servidor.\n' "$fallas"
  exit 1
fi
printf 'pin-host-key: los despliegues solo confían en la llave fijada.\n'
