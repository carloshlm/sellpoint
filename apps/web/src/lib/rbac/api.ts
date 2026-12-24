import { api } from "@/lib/api";
import type { ActiveSession } from "@/lib/auth/api";
import type { PasskeyList } from "@/lib/auth/passkeys";

/**
 * Espejo EXACTO de los DTO del API (F1-RBAC-03/04/05). Gemelo estructural de
 * `lib/auth/api.ts`: tipos + fetchers, sin lógica de React acá.
 */

export interface UserRoleRef {
  id: string;
  name: string;
  /** F10-MANFIX-22: la clave del rol de fábrica; `null` en uno personalizado. */
  systemKey: string | null;
}

export interface UserDetail {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  secondLastName: string | null;
  status: "invited" | "active" | "suspended";
  locale: string;
  /** F3-HOME-01. El almacén desde el que opera por defecto (uno solo). */
  defaultWarehouseId: string | null;
  roles: UserRoleRef[];
  /** F10-PASSKEY: cuántas tiene registradas; con una o más, su contraseña sola no abre sesión. */
  passkeyCount: number;
  /** F10-PASSKEY-03: si no tiene ninguna, la registra la próxima vez que entre. */
  passkeyRequired: boolean;
  /** F10-PASSKEY-05: solo entra desde los equipos autorizados. Cuenta mientras haya módulo. */
  trustedDeviceRequired: boolean;
  /** F10-PASSKEY-06: cuántas passkeys puede tener, de 1 a 5. */
  maxPasskeys: number;
  /** F10-SIGNINS-02: es de SellPointy, para dar soporte. Solo lo cambia el backoffice. */
  isSupport: boolean;
}

export interface CreateUserInput {
  email: string;
  firstName: string;
  lastName: string;
  secondLastName?: string;
  locale?: "es" | "en";
  roleIds: string[];
  defaultWarehouseId?: string | null;
  passkeyRequired?: boolean;
  trustedDeviceRequired?: boolean;
  maxPasskeys?: number;
}

/**
 * `update-user.dto.ts` NO acepta `email` ni `status`: PATCH parcial, solo
 * estos campos (D7 del design). `roleIds`, cuando viene, reemplaza el set
 * completo — no es un delta.
 */
export type UpdateUserInput = Partial<Pick<UserDetail, "firstName" | "lastName">> & {
  /** F1-NAME-10: `null` BORRA — igual que en «Tus datos», que ya lo permitía. */
  secondLastName?: string | null;
  locale?: "es" | "en";
  roleIds?: string[];
  /** `null` explícito lo quita. */
  defaultWarehouseId?: string | null;
  passkeyRequired?: boolean;
  trustedDeviceRequired?: boolean;
  maxPasskeys?: number;
};

export interface RoleSummary {
  id: string;
  /** Nace en el idioma del negocio y el negocio lo puede cambiar: se pinta, no se compara. */
  name: string;
  /**
   * F10-MANFIX-22: la clave fija de un rol de fábrica (`admin`, `manager`,
   * `seller`, `viewer`); `null` en uno personalizado. Sobrevive a un renombre.
   */
  systemKey: string | null;
  permissionCodes: string[];
  userCount: number;
}

export interface CreateRoleInput {
  name: string;
  permissionCodes: string[];
}

export interface UpdateRoleInput {
  name?: string;
  permissionCodes?: string[];
}

export interface PermissionGroup {
  module: string;
  permissions: Array<{ code: string; description: string | null }>;
}

export async function listUsers(): Promise<UserDetail[]> {
  const { data } = await api.get<UserDetail[]>("/users");
  return data;
}

export async function createUser(input: CreateUserInput): Promise<UserDetail> {
  const { data } = await api.post<UserDetail>("/users", input);
  return data;
}

export async function updateUser(id: string, input: UpdateUserInput): Promise<UserDetail> {
  const { data } = await api.patch<UserDetail>(`/users/${id}`, input);
  return data;
}

// 200 (no 204): el backend devuelve el UserDetail actualizado tras la
// transición de estado — evita un GET extra para refrescar la fila.
export async function suspendUser(id: string): Promise<UserDetail> {
  const { data } = await api.post<UserDetail>(`/users/${id}/suspend`);
  return data;
}

export async function reactivateUser(id: string): Promise<UserDetail> {
  const { data } = await api.post<UserDetail>(`/users/${id}/reactivate`);
  return data;
}

export async function resendInvitation(id: string): Promise<UserDetail> {
  const { data } = await api.post<UserDetail>(`/users/${id}/resend-invitation`);
  return data;
}

/** F10-PASSKEY: las passkeys de alguien del negocio. */
export async function getUserPasskeys(id: string): Promise<PasskeyList> {
  const { data } = await api.get<PasskeyList>(`/users/${id}/passkeys`);
  return data;
}

/** Le quita TODAS las passkeys y los códigos, y cierra sus sesiones. */
export async function resetUserPasskeys(id: string): Promise<PasskeyList> {
  const { data } = await api.post<PasskeyList>(`/users/${id}/passkeys/reset`);
  return data;
}

/** F10-SESS: dónde tiene abierta su cuenta alguien del negocio. */
export async function getUserSessions(id: string): Promise<ActiveSession[]> {
  const { data } = await api.get<ActiveSession[]>(`/users/${id}/sessions`);
  return data;
}

/** Le cierra una, o todas con `null`. Devuelve las que quedan. */
export async function closeUserSessions(
  id: string,
  familyId: string | null,
): Promise<ActiveSession[]> {
  const { data } = await api.delete<ActiveSession[]>(
    familyId ? `/users/${id}/sessions/${familyId}` : `/users/${id}/sessions`,
  );
  return data;
}

/**
 * F2-SCOPE-02 / F3-NAV-03 — alcance por almacén de un usuario (CU-SYS-04).
 *
 * Lista VACÍA es un estado válido y SIGNIFICATIVO: sin filas el interceptor
 * del API le da todos los almacenes (default permisivo). O sea que "quitarle
 * todos los alcances" es literalmente "sacarle la restricción", no dejarlo
 * sin ver nada.
 */
export async function getWarehouseScope(userId: string): Promise<string[]> {
  const { data } = await api.get<string[]>(`/users/${userId}/warehouse-scope`);
  return data;
}

/** Reemplaza el SET completo, no un delta — la UI manda lo que quedó marcado. */
export async function replaceWarehouseScope(
  userId: string,
  warehouseIds: string[],
): Promise<string[]> {
  const { data } = await api.put<string[]>(`/users/${userId}/warehouse-scope`, { warehouseIds });
  return data;
}

export async function listRoles(): Promise<RoleSummary[]> {
  const { data } = await api.get<RoleSummary[]>("/roles");
  return data;
}

export async function createRole(input: CreateRoleInput): Promise<RoleSummary> {
  const { data } = await api.post<RoleSummary>("/roles", input);
  return data;
}

export async function updateRole(id: string, input: UpdateRoleInput): Promise<RoleSummary> {
  const { data } = await api.patch<RoleSummary>(`/roles/${id}`, input);
  return data;
}

export async function deleteRole(id: string): Promise<void> {
  await api.delete(`/roles/${id}`);
}

/** `roles:read` alcanza (F1-RBAC-05): el único consumidor es el editor de roles. */
export async function listPermissions(): Promise<PermissionGroup[]> {
  const { data } = await api.get<PermissionGroup[]>("/permissions");
  return data;
}
