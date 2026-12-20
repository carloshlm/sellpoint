import type { Redis } from "ioredis";

/**
 * F10-SEC2-11 — la cuenta de intentos de una credencial corta (el código de
 * autorización del negocio, la contraseña que confirma borrar un negocio), en
 * UN solo paso de Redis.
 *
 * Leer cuántos intentos van, comparar y sumar en pasos separados no aguanta
 * peticiones simultáneas: todas leen el mismo número. Con un solo paso, de
 * las que lleguen juntas como mucho el tope llega a revisar la credencial y
 * el resto queda bloqueado. Y el vencimiento se pone en el mismo paso que la
 * suma: ningún corte deja una cuenta sin vencimiento (un candado para siempre).
 *
 * El script lo hace todo dentro de Redis, que lo corre de una sola vez:
 *
 * - si la cuenta ya llegó al tope, no suma ni alarga el candado y rechaza; si
 *   por un corte viejo quedó sin vencimiento, se lo pone;
 * - si no, suma uno y pone el vencimiento según la ventana:
 *   - `"sliding"` (por omisión): lo renueva en cada intento contado; el
 *     candado vence `windowSeconds` después del último. Así cuenta el código
 *     de autorización desde antes de F10-SEC2-11.
 *   - `"fixed"`: lo pone solo el primer intento; la ventana corre desde el
 *     primer fallo. Así contaba la contraseña que confirma borrar un negocio,
 *     y así sigue.
 *
 * Quien llama decide qué hacer si Redis no responde: el código de autorización
 * falla cerrado (503), porque sin cuenta se podría adivinar sin límite.
 */
const CONSUME_ATTEMPT_SCRIPT = `
local current = tonumber(redis.call("GET", KEYS[1]) or "0")
if current >= tonumber(ARGV[1]) then
  if redis.call("TTL", KEYS[1]) == -1 then
    redis.call("EXPIRE", KEYS[1], ARGV[2])
  end
  return 0
end
local total = redis.call("INCR", KEYS[1])
if ARGV[3] ~= "fixed" or total == 1 or redis.call("TTL", KEYS[1]) == -1 then
  redis.call("EXPIRE", KEYS[1], ARGV[2])
end
return 1
`;

/** Cómo corre la ventana de una cuenta de intentos (ver el script de arriba). */
export type AttemptWindow = "sliding" | "fixed";

/**
 * Cuenta un intento en `key`. Devuelve `true` si cabe (ya quedó contado y se
 * puede revisar la credencial) o `false` si la cuenta ya llegó a
 * `maxAttempts` (no se revisa nada: bloqueado). Lanza si Redis no responde.
 */
export async function consumeAttempt(
  redis: Redis,
  key: string,
  maxAttempts: number,
  windowSeconds: number,
  window: AttemptWindow = "sliding",
): Promise<boolean> {
  const allowed =
    window === "fixed"
      ? await redis.eval(CONSUME_ATTEMPT_SCRIPT, 1, key, maxAttempts, windowSeconds, "fixed")
      : await redis.eval(CONSUME_ATTEMPT_SCRIPT, 1, key, maxAttempts, windowSeconds);
  return allowed === 1;
}

/**
 * Resta uno a cada cuenta que siga viva, sin bajar de cero y sin tocar su
 * vencimiento (`DECR` lo conserva). Una cuenta que ya venció no se crea de
 * nuevo: quedaría sin vencimiento.
 */
const REFUND_ATTEMPT_SCRIPT = `
for _, key in ipairs(KEYS) do
  local current = tonumber(redis.call("GET", key) or "0")
  if current > 0 then
    redis.call("DECR", key)
  end
end
return 0
`;

/**
 * Devuelve el intento que salió bien (F10-SEC2-11). Un login correcto no
 * borra la cuenta de su IP: le resta solo su propio intento, y los fallos de
 * antes siguen contando. Así entrar no gasta el límite y tampoco lo reinicia.
 * Lanza si Redis no responde.
 */
export async function refundAttempt(redis: Redis, ...keys: string[]): Promise<void> {
  if (keys.length === 0) {
    return;
  }
  await redis.eval(REFUND_ATTEMPT_SCRIPT, keys.length, ...keys);
}
