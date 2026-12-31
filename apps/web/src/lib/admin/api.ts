import type { BusinessType, ModuleKey } from "@sellpoint/shared";
import { api } from "@/lib/api";
import type { UserDetail } from "@/lib/rbac/api";

/** Espejo de `TenantOverview` del API (F9-ADMIN-02). */
export interface TenantOverview {
  tenant: {
    name: string;
    country: string | null;
    currency: string;
    timezone: string;
    onboarded: boolean;
    /** F10-BIZTYPE-04 — el tipo de negocio, o null si no lo ha elegido. */
    businessType: BusinessType | null;
    /**
     * F9-RESTO-34 — las mesas encendidas para este negocio (`tenants.uses_restaurant`).
     * Se cambia con `switchRestaurant`, sin mirar el tipo de negocio.
     */
    usesRestaurant: boolean;
    /**
     * F10-VARIANT-08 — los modelos con variantes encendidos para este negocio
     * (`tenants.uses_variants`). Se cambia con `switchVariants`.
     */
    usesVariants: boolean;
  };
  users: { active: number; invited: number; suspended: number };
  counts: { products: number; services: number; subcatalogs: number; warehouses: number };
  subscription: {
    planCode: string;
    planName: string | null;
    status: string;
    billingCycle: string | null;
    dueAt: string | null;
    customPrice: string | null;
  };
  modules: ModuleKey[];
  /** F9-CLINIC-NOM024-06 — los módulos que hoy no se pueden activar a ningún negocio. */
  awaitingCertification: ModuleKey[];
  lifecycle: TenantLifecycleView;
  internal: TenantInternalView;
}

/**
 * Cuenta interna (2026-12-20): sin vencimiento, sin correos de cobro y fuera
 * del MRR. Espejo de `TenantInternalView` del API.
 */
export interface TenantInternalView {
  isInternal: boolean;
  reason: string | null;
  markedAt: string | null;
  markedBy: { id: string; name: string } | null;
}

export async function markTenantInternal(
  tenantId: string,
  reason: string,
): Promise<TenantInternalView> {
  const { data } = await api.post<TenantInternalView>(`/admin/tenants/${tenantId}/internal/mark`, {
    reason,
  });
  return data;
}

export async function unmarkTenantInternal(
  tenantId: string,
  reason: string,
): Promise<TenantInternalView> {
  const { data } = await api.post<TenantInternalView>(
    `/admin/tenants/${tenantId}/internal/unmark`,
    { reason },
  );
  return data;
}

/**
 * F7-LIFECYCLE-07 — el ciclo de vida como lo calcula el API (el web NUNCA
 * compara fechas: `deletable` y `deletableAt` vienen resueltos).
 */
export interface TenantLifecycleView {
  suspendedAt: string | null;
  suspendedBy: { id: string; name: string } | null;
  reason: string | null;
  suspendedDays: number;
  /** F7-LIFECYCLE-10 — años de retención legal si es CLIENTE; `null` si nunca pagó. */
  retentionYears: number | null;
  deletableAt: string | null;
  deletable: boolean;
}

export async function suspendTenant(
  tenantId: string,
  reason: string,
): Promise<TenantLifecycleView> {
  const { data } = await api.post<TenantLifecycleView>(`/admin/tenants/${tenantId}/suspend`, {
    reason,
  });
  return data;
}

export async function reactivateTenant(tenantId: string): Promise<TenantLifecycleView> {
  const { data } = await api.post<TenantLifecycleView>(`/admin/tenants/${tenantId}/reactivate`);
  return data;
}

/** Irreversible: el nombre exacto y la contraseña del PROPIO administrador. */
export async function deleteTenant(
  tenantId: string,
  input: { password: string; confirmName: string },
): Promise<{ purged: true; name: string }> {
  const { data } = await api.delete<{ purged: true; name: string }>(`/admin/tenants/${tenantId}`, {
    data: input,
  });
  return data;
}

/**
 * F9-ADMIN-07/08 — el expediente del negocio. Vive aparte de `lib/rbac`,
 * que apunta a `/users` del negocio PROPIO: mezclar los dos sería la forma
 * más fácil de suspender al usuario equivocado.
 */
export async function getTenantOverview(tenantId: string): Promise<TenantOverview> {
  const { data } = await api.get<TenantOverview>(`/admin/tenants/${tenantId}/overview`);
  return data;
}

export async function listTenantUsers(tenantId: string): Promise<UserDetail[]> {
  const { data } = await api.get<UserDetail[]>(`/admin/tenants/${tenantId}/users`);
  return data;
}

export async function suspendTenantUser(tenantId: string, userId: string): Promise<UserDetail> {
  const { data } = await api.post<UserDetail>(`/admin/tenants/${tenantId}/users/${userId}/suspend`);
  return data;
}

export interface ViewAsSession {
  accessToken: string;
  expiresAt: string;
}

/** «Ver como este usuario»: solo lectura, 30 minutos; el motivo va a la bitácora. */
export async function viewTenantUserAs(
  tenantId: string,
  userId: string,
  reason: string,
): Promise<ViewAsSession> {
  const { data } = await api.post<ViewAsSession>(
    `/admin/tenants/${tenantId}/users/${userId}/view-as`,
    { reason },
  );
  return data;
}

/** F10-PASSKEY: el rescate de quien perdió su passkey y sus códigos. */
export async function resetTenantUserPasskeys(
  tenantId: string,
  userId: string,
  reason: string,
): Promise<void> {
  await api.post(`/admin/tenants/${tenantId}/users/${userId}/passkeys/reset`, { reason });
}

/** F10-SIGNINS-02: el negocio deja de ver, o vuelve a ver, los accesos de este usuario. */
export async function setTenantUserSupport(
  tenantId: string,
  userId: string,
  isSupport: boolean,
): Promise<void> {
  const action = isSupport ? "mark" : "unmark";
  await api.post(`/admin/tenants/${tenantId}/users/${userId}/support/${action}`);
}

export async function reactivateTenantUser(tenantId: string, userId: string): Promise<UserDetail> {
  const { data } = await api.post<UserDetail>(
    `/admin/tenants/${tenantId}/users/${userId}/reactivate`,
  );
  return data;
}
