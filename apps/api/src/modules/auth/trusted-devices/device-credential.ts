import type { Request, Response } from "express";
import { buildRefreshCookieOptions, type RefreshCookieEnv } from "../cookie/refresh-cookie";

/** Lo más que un navegador guarda una cookie. Se renueva cada vez que se entra. */
const DEVICE_COOKIE_MAX_AGE_MS = 400 * 24 * 60 * 60 * 1000;
const CREDENTIAL = /^([\w-]{43})\.([\w-]{43})$/;

/** `series` identifica al equipo y no cambia; `secret` cambia al entrar. */
export interface DeviceCredential {
  series: string;
  secret: string;
}

/** La credencial que el navegador tiene que guardar. */
export interface DeviceCookie {
  tenantId: string;
  value: string;
}

export type DeviceCookieReader = (tenantId: string) => string | undefined;

/**
 * Una cookie por NEGOCIO: en un navegador que usan dos, autorizarlo en uno no
 * borra la autorización del otro. Por eso se lee hasta saber de qué negocio es
 * quien entra.
 */
const cookieName = (tenantId: string) => `sp_device_${tenantId}`;

export function deviceCookieReader(request: Request): DeviceCookieReader {
  return (tenantId) => request.cookies?.[cookieName(tenantId)] as string | undefined;
}

export function sendDeviceCookie(
  response: Response,
  env: RefreshCookieEnv,
  cookie: DeviceCookie | undefined,
): void {
  if (cookie) {
    response.cookie(
      cookieName(cookie.tenantId),
      cookie.value,
      buildRefreshCookieOptions(env, DEVICE_COOKIE_MAX_AGE_MS),
    );
  }
}

export const serializeCredential = ({ series, secret }: DeviceCredential) => `${series}.${secret}`;

/** `null` si no hay cookie o no tiene la forma de las nuestras. */
export function parseCredential(raw: string | undefined): DeviceCredential | null {
  const [, series, secret] = (typeof raw === "string" && CREDENTIAL.exec(raw)) || [];
  return series && secret ? { series, secret } : null;
}
