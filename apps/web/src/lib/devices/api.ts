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
}

/** Alguien intentó entrar desde un equipo sin autorizar y ve este código en su pantalla. */
export interface DeviceRequest {
  id: string;
  code: string;
  browser: string | null;
  os: string | null;
  requestedAt: string;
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

export async function authorizeThisDevice(name: string): Promise<TrustedDeviceList> {
  const { data } = await api.post<TrustedDeviceList>("/auth/devices", { name });
  return data;
}

export async function approveDevice(id: string, name: string): Promise<TrustedDeviceList> {
  const { data } = await api.post<TrustedDeviceList>(`/auth/devices/${id}/approve`, { name });
  return data;
}

export async function renameDevice(id: string, name: string): Promise<TrustedDeviceList> {
  const { data } = await api.patch<TrustedDeviceList>(`/auth/devices/${id}`, { name });
  return data;
}

/** Quita un equipo o rechaza una solicitud. */
export async function removeDevice(id: string): Promise<TrustedDeviceList> {
  const { data } = await api.delete<TrustedDeviceList>(`/auth/devices/${id}`);
  return data;
}
