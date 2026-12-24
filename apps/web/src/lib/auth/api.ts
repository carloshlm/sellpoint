import type {
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
} from "@simplewebauthn/browser";
import { api } from "@/lib/api";
import { forgetViewAs } from "@/lib/auth/view-as";
import type { AuthUser } from "@/stores/auth.store";

/** Contratos reales del AuthController (apps/api) — verificados contra el código. */

export interface LoginInput {
  email: string;
  password: string;
}

export interface LoginResponse {
  accessToken: string;
  expiresIn: number;
  user: AuthUser;
}

/** F10-PASSKEY: la contraseña está bien y falta la passkey; todavía no hay sesión. */
export interface PasskeyRequired {
  passkeyRequired: true;
  challengeToken: string;
  options: PublicKeyCredentialRequestOptionsJSON;
}

/**
 * F10-PASSKEY-03: la contraseña está bien, pero su administrador le exige una
 * passkey y no tiene ninguna. Tampoco hay sesión: primero la registra.
 */
export interface PasskeySetupRequired {
  passkeySetupRequired: true;
  challengeToken: string;
  options: PublicKeyCredentialCreationOptionsJSON;
}

/**
 * F10-PASSKEY-05: la contraseña está bien, pero su administrador lo limita a los
 * equipos autorizados y este no lo es. El código es el que aprueba el
 * administrador.
 */
export interface DeviceApprovalRequired {
  deviceApprovalRequired: true;
  code: string;
}

/** Lo que sigue a acertar la contraseña. */
export type LoginStep =
  | LoginResponse
  | PasskeyRequired
  | PasskeySetupRequired
  | DeviceApprovalRequired;

export interface RegisterTenantInput {
  email: string;
  password: string;
  firstName: string;
  lastName: string;
  secondLastName?: string;
  locale?: "es" | "en";
  /**
   * F11-SITE-LEGAL-02: la casilla. Solo viaja cuando los términos están
   * encendidos; el API la exige o la ignora según su propia constante, no
   * según lo que mande el navegador.
   */
  acceptTerms?: boolean;
  acceptPrivacy?: boolean;
}

export interface RegisterTenantResponse {
  tenantId: string;
  userId: string;
}

/**
 * F11-SITE-LEGAL-03: lo que devuelve `POST /auth/accept-terms`. Con los
 * términos dormidos los dos campos vienen en null — el endpoint existe pero no
 * hay nada que aceptar.
 */
export interface TermsAcceptanceResponse {
  termsVersion: string | null;
  acceptedAt: string | null;
}

export async function acceptTerms(): Promise<TermsAcceptanceResponse> {
  const { data } = await api.post<TermsAcceptanceResponse>("/auth/accept-terms");
  return data;
}

export async function login(input: LoginInput): Promise<LoginStep> {
  const { data } = await api.post<LoginStep>("/auth/login", input);
  // Entrar en una pestaña de «Ver como» ya terminada la vuelve normal: si no, la
  // siguiente recarga diría que la vista terminó. Si falta la passkey todavía no
  // se entró: lo hace el segundo paso (`lib/auth/passkeys.ts`).
  if ("accessToken" in data) {
    forgetViewAs();
  }
  return data;
}

export async function registerTenant(input: RegisterTenantInput): Promise<RegisterTenantResponse> {
  const { data } = await api.post<RegisterTenantResponse>("/auth/register-tenant", input);
  return data;
}

export async function verifyEmail(token: string): Promise<void> {
  await api.post("/auth/verify-email", { token });
}

/** 202 SIEMPRE (anti-enumeración): mismo resultado exista o no el email. */
export async function forgotPassword(email: string): Promise<void> {
  await api.post("/auth/forgot-password", { email });
}

/**
 * F10-MANFIX-11: otro correo de verificación. 202 SIEMPRE, igual que
 * forgot-password: el mismo resultado exista o no la cuenta y esté o no
 * verificada. Comparte con él el límite de intentos del API.
 */
export async function resendVerification(email: string): Promise<void> {
  await api.post("/auth/resend-verification", { email });
}

export async function resetPassword(token: string, password: string): Promise<void> {
  await api.post("/auth/reset-password", { token, password });
}

export interface RefreshResponse {
  accessToken: string;
  expiresIn: number;
}

/**
 * Refresh EXPLÍCITO para el bootstrap de sesión (tras reload no hay token en
 * memoria; autentica la cookie httpOnly). Va por la instancia principal SIN
 * riesgo de recursión: `/auth/refresh` está en PUBLIC_AUTH_PATHS del
 * interceptor, así que su propio 401 nunca dispara otro refresh.
 */
export async function refreshSession(): Promise<RefreshResponse> {
  const { data } = await api.post<RefreshResponse>("/auth/refresh");
  return data;
}

/** GET /me — identidad fresca del user autenticado (el JWT no trae email/firstName). */
export async function getMe(): Promise<AuthUser> {
  const { data } = await api.get<AuthUser>("/me");
  return data;
}

/** Revoca la familia de refresh tokens y limpia la cookie httpOnly (204). */
export async function logout(): Promise<void> {
  await api.post("/auth/logout");
}

export interface ChangePasswordInput {
  currentPassword: string;
  newPassword: string;
}

/**
 * F1-WEB-AUTH-10. Devuelve un access token NUEVO que el llamador DEBE guardar:
 * el backend bumpea `perm-epoch:{userId}` para matar las otras sesiones, y ese
 * bump también invalida el token con el que se hizo esta request. El token
 * devuelto se firmó después del bump, así que es el único vivo.
 */
export async function changePassword(input: ChangePasswordInput): Promise<RefreshResponse> {
  const { data } = await api.post<RefreshResponse>("/auth/change-password", input);
  return data;
}

/**
 * F10-SESS — una sesión es una FAMILIA de refresh tokens viva. Lo que falta en
 * `null` es de una sesión de antes de guardarlo, hasta que se renueva.
 */
export interface ActiveSession {
  familyId: string;
  createdAt: string;
  lastUsedAt: string;
  expiresAt: string;
  browser: string | null;
  os: string | null;
  /** El nombre del equipo autorizado, si se usa desde uno. */
  deviceName: string | null;
  ip: string | null;
  /** «MX», según la IP. `null` si no se sabe. */
  country: string | null;
  /** La sesión desde la que estás mirando. */
  current: boolean;
}

export async function getSessions(): Promise<ActiveSession[]> {
  const { data } = await api.get<ActiveSession[]>("/auth/sessions");
  return data;
}

/** Cierra una. Devuelve las que quedan, como las demás de sesiones. */
export async function closeSession(familyId: string): Promise<ActiveSession[]> {
  const { data } = await api.delete<ActiveSession[]>(`/auth/sessions/${familyId}`);
  return data;
}

/** Cierra todas menos desde la que se pide. */
export async function closeOtherSessions(): Promise<ActiveSession[]> {
  const { data } = await api.post<ActiveSession[]>("/auth/sessions/close-others");
  return data;
}

/** F1-LOCALE-08: `PATCH /me` persiste el idioma preferido del usuario. */
export async function updateMyLocale(locale: "es" | "en"): Promise<{ locale: string }> {
  const { data } = await api.patch<{ locale: string }>("/me", { locale });
  return data;
}

/**
 * "Tus datos" editable (2026-08-26): nombre y apellidos por el mismo
 * `PATCH /me`. El email NO viaja — es la identidad de acceso y el backend
 * lo rechaza. `secondLastName: null` lo borra (es opcional del registro).
 */
export interface UpdateMyProfileInput {
  firstName?: string;
  lastName?: string;
  secondLastName?: string | null;
}

export interface MyProfileSummary {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  secondLastName: string | null;
  status: string;
  locale: string;
}

export async function updateMyProfile(input: UpdateMyProfileInput): Promise<MyProfileSummary> {
  const { data } = await api.patch<MyProfileSummary>("/me", input);
  return data;
}
