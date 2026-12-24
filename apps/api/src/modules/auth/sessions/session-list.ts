import type { RequestMeta } from "../auth.service";
import { describeBrowser } from "../trusted-devices/describe-browser";

/**
 * Una «sesión activa» NO es un refresh token: es una FAMILIA. Cada rotación
 * (AD-6) crea una fila nueva dentro de la misma familia, así que una sesión de
 * una semana puede tener decenas de filas. `groupSessionsByFamily` las junta:
 *
 * - `createdAt`: la fila MÁS VIEJA, cuándo entró.
 * - Lo demás, de la MÁS NUEVA: su último uso, cuándo vence si no la usa y desde
 *   dónde. El navegador se actualiza solo, así que el último es el que vale.
 *
 * Pura a propósito, y el `tokenHash` nunca sale: la salida se arma campo por
 * campo.
 */

/** Lo que hace falta de cada `RefreshToken` vivo. */
export interface RefreshTokenFamilyRow {
  familyId: string;
  createdAt: Date;
  expiresAt: Date;
  userAgent: string | null;
  ip: string | null;
  device: { name: string | null } | null;
}

export interface SessionSummary {
  familyId: string;
  createdAt: Date;
  /** La última vez que se abrió o se renovó: en uso, se renueva cada quince minutos. */
  lastUsedAt: Date;
  expiresAt: Date;
  /** `null` en una sesión de antes de guardarlo, hasta que se renueva. */
  browser: string | null;
  os: string | null;
  /** El nombre del equipo autorizado desde el que se usa, si lo es. */
  deviceName: string | null;
  ip: string | null;
  /** «MX». `null` en una red local o si no se sabe. */
  country: string | null;
  /** La sesión desde la que se está mirando la lista. */
  current: boolean;
}

export function groupSessionsByFamily(
  rows: readonly RefreshTokenFamilyRow[],
  currentFamilyId: string | null,
  countryOf: (ip: string | null) => string | null,
): SessionSummary[] {
  const byFamily = new Map<string, { first: Date; last: RefreshTokenFamilyRow }>();

  for (const row of rows) {
    const found = byFamily.get(row.familyId);
    if (!found) {
      byFamily.set(row.familyId, { first: row.createdAt, last: row });
      continue;
    }
    if (row.createdAt < found.first) found.first = row.createdAt;
    if (row.createdAt > found.last.createdAt) found.last = row;
  }

  return [...byFamily.entries()]
    .map(([familyId, { first, last }]) => ({
      familyId,
      createdAt: first,
      lastUsedAt: last.createdAt,
      expiresAt: last.expiresAt,
      ...describeBrowser(last.userAgent),
      deviceName: last.device?.name ?? null,
      ip: last.ip,
      country: countryOf(last.ip),
      current: familyId === currentFamilyId,
    }))
    .sort((a, b) => b.lastUsedAt.getTime() - a.lastUsedAt.getTime());
}

/** Node escribe `::ffff:1.2.3.4` una IPv4 que llega por un puerto IPv6. */
export function plainIp(ip: string | null | undefined): string | null {
  return ip?.replace(/^::ffff:/, "") ?? null;
}

/** Lo que se guarda de la petición que abre o renueva una sesión. */
export function sessionOrigin({ ip, userAgent }: RequestMeta): {
  ip: string | null;
  userAgent: string | null;
} {
  return {
    ip: plainIp(ip)?.slice(0, 45) ?? null,
    userAgent: userAgent?.slice(0, 512) ?? null,
  };
}
