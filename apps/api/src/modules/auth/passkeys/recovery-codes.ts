import { createHash, randomInt } from "node:crypto";

/** Cuántos códigos de respaldo se entregan de una vez. */
export const RECOVERY_CODE_COUNT = 10;

// El alfabeto de Crockford: sin I, L, O ni U, que se confunden al copiarlos a
// mano. 32 símbolos × 12 lugares = 60 bits: no se adivina.
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const GROUPS = 3;
const GROUP_LENGTH = 4;

/** Un código nuevo, como lo ve la persona: `7K2M-9QXD-4HTA`. */
export function generateRecoveryCode(): string {
  return Array.from({ length: GROUPS }, () =>
    Array.from({ length: GROUP_LENGTH }, () => ALPHABET[randomInt(ALPHABET.length)]).join(""),
  ).join("-");
}

/**
 * La huella que se guarda. Lleva el `userId` para que dos personas con el
 * mismo código no compartan huella, y para que quien tuviera la base no pueda
 * probar un código contra todas las cuentas a la vez.
 *
 * Se acepta escrito como sea: minúsculas, espacios, sin guiones, y con la O o
 * la I que alguien leyó donde había un 0 o un 1.
 */
export function hashRecoveryCode(userId: string, code: string): string {
  const normalized = code
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, "")
    .replaceAll("O", "0")
    .replace(/[IL]/g, "1");
  return createHash("sha256").update(`${userId}:${normalized}`).digest("hex");
}
