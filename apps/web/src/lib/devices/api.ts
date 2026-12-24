import { api } from "@/lib/api";

/**
 * F10-PASSKEY-05 — los equipos autorizados del negocio (Sistema → Equipos
 * autorizados). Espejo de `TrustedDevicesController`: todo lo que cambia algo
 * responde la lista completa.
 *
 * La ruta va bajo `/auth` porque la cookie que reconoce a este navegador solo
 * viaja ahí.
 */
export interface TrustedDevice {
  id: string;
  name: string;
  browser: string | null;
  os: string | null;
  authorizedAt: string;
  authorizedBy: string | null;
  lastUsedAt: string | null;
  lastUsedBy: string | null;
  /** El navegador desde el que se mira la lista. */
  current: boolean;
  /** F10-PASSKEY-07: quiénes pueden entrar desde él; `null` = todos. */
  users: { id: string; name: string }[] | null;
}

/** El nombre del equipo y quién entra desde él; `null` = todos. */
export interface DeviceSettings {
  name: string;
  userIds: string[] | null;
}

/** Alguien intentó entrar desde un equipo sin autorizar y ve este código en su pantalla. */
export interface DeviceRequest {
  id: string;
  code: string;
  browser: string | null;
  os: string | null;
  requestedAt: string;
  requestedById: string | null;
  requestedBy: string | null;
}

export interface TrustedDeviceList {
  devices: TrustedDevice[];
  requests: DeviceRequest[];
}

export async function getTrustedDevices(): Promise<TrustedDeviceList> {
  const { data } = await api.get<TrustedDeviceList>("/auth/devices");
  return data;
}

export async function authorizeThisDevice(settings: DeviceSettings): Promise<TrustedDeviceList> {
  const { data } = await api.post<TrustedDeviceList>("/auth/devices", settings);
  return data;
}

export async function approveDevice(
  id: string,
  settings: DeviceSettings,
): Promise<TrustedDeviceList> {
  const { data } = await api.post<TrustedDeviceList>(`/auth/devices/${id}/approve`, settings);
  return data;
}

export async function updateDevice(
  id: string,
  settings: DeviceSettings,
): Promise<TrustedDeviceList> {
  const { data } = await api.patch<TrustedDeviceList>(`/auth/devices/${id}`, settings);
  return data;
}

/** Quita un equipo o rechaza una solicitud. */
export async function removeDevice(id: string): Promise<TrustedDeviceList> {
  const { data } = await api.delete<TrustedDeviceList>(`/auth/devices/${id}`);
  return data;
}
