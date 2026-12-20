/**
 * Formato de las claves del throttle de auth, en UN solo lugar.
 *
 * Las escribe `AuthEmailThrottlerGuard` (al contar intentos) y las toca
 * `AuthService.login` cuando la autenticación tiene éxito (borra la del correo
 * en esa IP y devuelve su intento a las demás) — dos archivos distintos
 * operando sobre las mismas claves, así que el formato no puede vivir
 * duplicado en literales.
 */

const MAX_THROTTLE_EMAIL_LENGTH = 254;

/** Todo `/auth/*` salvo las exenciones: 5 cada 15 min por IP (por omisión). */
export function authIpThrottleKey(ip: string | undefined): string {
  return `throttle:auth-ip:${ip}`;
}

/**
 * F10-SEC2-11: al entrar, el límite por correo (10/h por omisión) se cuenta
 * por correo E IP. La IP va primero y nunca lleva «/», así que la diagonal
 * separa sin ambigüedad aunque la IP sea IPv6 (lleva «:») o el correo traiga
 * cualquier cosa.
 */
export function authEmailIpThrottleKey(ip: string | undefined, email: string): string {
  return `throttle:auth-email-ip:${ip}/${email}`;
}

/** Al entrar: el tope por correo, sume de las IP que sume. */
export function authEmailThrottleKey(email: string): string {
  return `throttle:auth-email:${email}`;
}

/**
 * Los correos que se mandan a ese correo (nueva contraseña y reenviar la
 * verificación): su propio presupuesto, aparte del de entrar (F10-SEC2-11).
 */
export function authMailThrottleKey(email: string): string {
  return `throttle:auth-mail:${email}`;
}

/** Misma normalización en el guard y en el borrado: si difieren, no matchean. */
export function normalizeThrottleEmail(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const normalized = value.trim().toLowerCase();
  // Un correo real mide a lo sumo 254 caracteres: uno más largo no puede ser
  // válido, así que no genera clave por correo (el límite por IP sigue
  // aplicando) y la clave de Redis no crece con el texto que mande quien sea.
  if (normalized === "" || normalized.length > MAX_THROTTLE_EMAIL_LENGTH) {
    return undefined;
  }
  return normalized;
}
