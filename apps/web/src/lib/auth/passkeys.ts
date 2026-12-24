import {
  browserSupportsWebAuthn,
  type PublicKeyCredentialCreationOptionsJSON,
  startAuthentication,
  startRegistration,
  WebAuthnAbortService,
  WebAuthnError,
} from "@simplewebauthn/browser";
import { type ApiError, api } from "@/lib/api";
import type {
  LoginResponse,
  PasskeyRequired,
  PasskeySetupRequired,
  RefreshResponse,
} from "@/lib/auth/api";
import { forgetViewAs } from "@/lib/auth/view-as";

/**
 * F10-PASSKEY — las passkeys: lo que se le pide al API y al equipo de la
 * persona (huella, rostro o PIN). El navegador nunca ve la llave privada: solo
 * recibe la firma y la pasa al API, que es quien la comprueba.
 */
export interface Passkey {
  id: string;
  name: string;
  /** `true` si se copia a los demás equipos de la misma cuenta (iCloud, Google…). */
  synced: boolean;
  createdAt: string;
  lastUsedAt: string | null;
}

export interface PasskeyList {
  passkeys: Passkey[];
  recoveryCodesLeft: number;
  /** Su administrador se la exige: no puede quedarse sin ninguna. */
  required: boolean;
  /** Cuántas puede tener. Puede tener más, si se lo bajaron después. */
  max: number;
}

export interface PasskeyAdded extends RefreshResponse {
  passkey: Passkey;
  /** Solo con la primera, y solo esta vez: después nadie los puede volver a ver. */
  recoveryCodes?: string[];
}

/** El equipo no completó el paso: no llegó al API, así que no trae su mensaje. */
export class PasskeyPromptError extends Error {
  readonly reason: "unsupported" | "cancelled" | "alreadyRegistered" | "failed";

  constructor(reason: PasskeyPromptError["reason"]) {
    super(reason);
    this.name = "PasskeyPromptError";
    this.reason = reason;
  }
}

/** Lo que puede fallar en una acción que habla con el equipo y con el API. */
export type PasskeyError = ApiError | PasskeyPromptError;

export function passkeyErrorMessage(t: (key: string) => string, error: PasskeyError): string {
  if (error instanceof PasskeyPromptError) {
    return t(`auth.passkeys.errors.${error.reason}`);
  }
  return error.statusCode === 0 ? t("common.errors.network") : error.message;
}

/** Sin respuesta del servidor, passkey o código equivocados, o demasiados intentos. */
const RETRYABLE_STATUS = [0, 401, 429];

/**
 * Si repetir el segundo paso ahí mismo puede servir. Lo demás (el reto venció, o
 * suspendieron la cuenta o el negocio entre los dos pasos) obliga a empezar por
 * la contraseña.
 */
export function canRetryPasskeyStep(error: PasskeyError): boolean {
  return error instanceof PasskeyPromptError || RETRYABLE_STATUS.includes(error.statusCode);
}

/**
 * El navegador no distingue «lo cancelé» de «se acabó el tiempo» ni de «aquí no
 * hay ninguna passkey tuya»: las tres llegan como `NotAllowedError`, a propósito,
 * para no contarle a una página qué hay guardado en el equipo.
 */
async function askDevice<T>(ceremony: () => Promise<T>): Promise<T> {
  if (!browserSupportsWebAuthn()) {
    throw new PasskeyPromptError("unsupported");
  }
  try {
    return await ceremony();
  } catch (error) {
    if (
      error instanceof WebAuthnError &&
      error.code === "ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED"
    ) {
      throw new PasskeyPromptError("alreadyRegistered");
    }
    const name = error instanceof Error ? error.name : "";
    throw new PasskeyPromptError(
      name === "NotAllowedError" || name === "AbortError" ? "cancelled" : "failed",
    );
  }
}

/** Cierra el cuadro del navegador: la persona eligió otro camino. */
export function cancelPasskeyPrompt(): void {
  WebAuthnAbortService.cancelCeremony();
}

// ── Entrar ─────────────────────────────────────────────────────────────────

export async function signInWithPasskey(step: PasskeyRequired): Promise<LoginResponse> {
  const response = await askDevice(() => startAuthentication({ optionsJSON: step.options }));
  const { data } = await api.post<LoginResponse>("/auth/login/passkey", {
    challengeToken: step.challengeToken,
    response,
  });
  forgetViewAs();
  return data;
}

export async function signInWithRecoveryCode(input: {
  challengeToken: string;
  code: string;
}): Promise<LoginResponse> {
  const { data } = await api.post<LoginResponse>("/auth/login/recovery-code", input);
  forgetViewAs();
  return data;
}

/** Entrar registrando la primera: los códigos vienen aquí y no se vuelven a ver. */
export interface SignedInWithNewPasskey extends LoginResponse {
  recoveryCodes: string[];
}

export async function signInWithNewPasskey({
  step,
  name,
}: {
  step: PasskeySetupRequired;
  name: string;
}): Promise<SignedInWithNewPasskey> {
  const response = await askDevice(() => startRegistration({ optionsJSON: step.options }));
  const { data } = await api.post<SignedInWithNewPasskey>("/auth/login/new-passkey", {
    challengeToken: step.challengeToken,
    name,
    response,
  });
  forgetViewAs();
  return data;
}

// ── «Mi perfil» ────────────────────────────────────────────────────────────

export async function getPasskeys(): Promise<PasskeyList> {
  const { data } = await api.get<PasskeyList>("/auth/passkeys");
  return data;
}

export async function addPasskey(input: {
  name: string;
  currentPassword: string;
}): Promise<PasskeyAdded> {
  const { data: start } = await api.post<{
    challengeToken: string;
    options: PublicKeyCredentialCreationOptionsJSON;
  }>("/auth/passkeys/options", { currentPassword: input.currentPassword });
  const response = await askDevice(() => startRegistration({ optionsJSON: start.options }));
  const { data } = await api.post<PasskeyAdded>("/auth/passkeys", {
    challengeToken: start.challengeToken,
    name: input.name,
    response,
  });
  return data;
}

export async function renamePasskey(id: string, name: string): Promise<Passkey> {
  const { data } = await api.patch<Passkey>(`/auth/passkeys/${id}`, { name });
  return data;
}

export async function removePasskey(id: string, currentPassword: string): Promise<RefreshResponse> {
  const { data } = await api.post<RefreshResponse>(`/auth/passkeys/${id}/remove`, {
    currentPassword,
  });
  return data;
}

export async function renewRecoveryCodes(currentPassword: string): Promise<string[]> {
  const { data } = await api.post<{ recoveryCodes: string[] }>("/auth/passkeys/recovery-codes", {
    currentPassword,
  });
  return data.recoveryCodes;
}
