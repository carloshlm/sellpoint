/**
 * Formato de las claves del throttle de auth, en UN solo lugar.
 *
 * Las escribe `AuthEmailThrottlerGuard` (al contar intentos) y las BORRA
 * `AuthService.login` cuando la autenticación tiene éxito — dos archivos
 * distintos operando sobre las mismas claves, así que el formato no puede
 * vivir duplicado en literales.
 */

const MAX_THROTTLE_EMAIL_LENGTH = 254;

export function authIpThrottleKey(ip: string | undefined): string {
  return `throttle:auth-ip:${ip}`;
}

export function authEmailThrottleKey(email: string): string {
  return `throttle:auth-email:${email}`;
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
