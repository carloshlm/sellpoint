import type { AuthenticationResponseJSON, RegistrationResponseJSON } from "@simplewebauthn/server";
import { z } from "zod";

const challengeToken = z.string().min(1).max(128);
const currentPassword = z.string().min(1).max(1024);
const name = z.string().trim().min(1).max(60);

// Lo que arma el navegador. Aquí solo se comprueba la forma y se ponen topes de
// tamaño; si es auténtico lo decide `WebauthnService`, que verifica la firma.
const base64url = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .regex(/^[A-Za-z0-9_-]+$/);
const credentialBase = {
  id: base64url(1500),
  rawId: base64url(1500),
  type: z.literal("public-key"),
  clientExtensionResults: z.record(z.string(), z.unknown()).default({}),
  authenticatorAttachment: z.enum(["platform", "cross-platform"]).nullish(),
};

const authenticationResponse = z
  .object({
    ...credentialBase,
    response: z.object({
      clientDataJSON: base64url(4000),
      authenticatorData: base64url(4000),
      signature: base64url(8000),
      userHandle: base64url(200).nullish(),
    }),
  })
  .transform((value) => value as unknown as AuthenticationResponseJSON);

const registrationResponse = z
  .object({
    ...credentialBase,
    response: z.object({
      clientDataJSON: base64url(4000),
      attestationObject: base64url(24_000),
      transports: z.array(z.string().max(32)).max(10).optional(),
    }),
  })
  .transform((value) => value as unknown as RegistrationResponseJSON);

export const passkeyLoginSchema = z.object({ challengeToken, response: authenticationResponse });
export type PasskeyLoginDto = z.infer<typeof passkeyLoginSchema>;

// F10-PASSKEY-03: quien tiene que registrar una passkey para poder entrar.
export const passkeySetupSchema = z.object({
  challengeToken,
  name,
  response: registrationResponse,
});
export type PasskeySetupDto = z.infer<typeof passkeySetupSchema>;

export const recoveryCodeLoginSchema = z.object({
  challengeToken,
  code: z.string().trim().min(1).max(64),
});
export type RecoveryCodeLoginDto = z.infer<typeof recoveryCodeLoginSchema>;

export const confirmPasswordSchema = z.object({ currentPassword });
export type ConfirmPasswordDto = z.infer<typeof confirmPasswordSchema>;

export const addPasskeySchema = z.object({ challengeToken, name, response: registrationResponse });
export type AddPasskeyDto = z.infer<typeof addPasskeySchema>;

export const renamePasskeySchema = z.object({ name });
export type RenamePasskeyDto = z.infer<typeof renamePasskeySchema>;
