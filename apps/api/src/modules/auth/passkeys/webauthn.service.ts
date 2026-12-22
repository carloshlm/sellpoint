import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import {
  type AuthenticationResponseJSON,
  type AuthenticatorTransport,
  generateAuthenticationOptions,
  generateRegistrationOptions,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  type RegistrationResponseJSON,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import type { Env } from "../../../config/env.schema";
import type { UserPasskey } from "../../../generated/prisma/client";

const RELYING_PARTY_NAME = "SellPointy";

export type StoredPasskey = Pick<
  UserPasskey,
  "id" | "credentialId" | "publicKey" | "counter" | "transports"
>;

export interface NewPasskey {
  credentialId: string;
  publicKey: Uint8Array<ArrayBuffer>;
  counter: bigint;
  transports: string[];
  deviceType: string;
  backedUp: boolean;
}

/**
 * F10-PASSKEY — la única pieza que habla con `@simplewebauthn/server`.
 *
 * El sitio al que pertenece una passkey (`rpId`) y el origen que se acepta
 * salen de `APP_URL`: una passkey de sandbox no sirve en producción, y una
 * página con otro dominio no puede pedir una firma válida.
 *
 * `userVerification: required` en las dos ceremonias: el equipo tiene que
 * comprobar la huella, el rostro o el PIN. Sin eso, bastaría con tener el
 * equipo desbloqueado en la mano.
 *
 * Una respuesta que no se puede verificar devuelve `null`, nunca una
 * excepción: la librería lanza por cada detalle (reto, origen, firma) y quien
 * llama responde lo mismo en todos los casos.
 */
@Injectable()
export class WebauthnService {
  private readonly logger = new Logger(WebauthnService.name);
  private readonly origin: string;
  private readonly rpId: string;

  constructor(configService: ConfigService<Env, true>) {
    const appUrl = new URL(configService.get("APP_URL", { infer: true }));
    this.origin = appUrl.origin;
    this.rpId = appUrl.hostname;
  }

  registrationOptions(
    user: { id: string; email: string; displayName: string },
    existing: readonly StoredPasskey[],
  ): Promise<PublicKeyCredentialCreationOptionsJSON> {
    return generateRegistrationOptions({
      rpName: RELYING_PARTY_NAME,
      rpID: this.rpId,
      // Un identificador por persona: por eso una misma máquina puede guardar
      // la passkey del administrador y la del cajero sin que una pise a la otra.
      userID: new Uint8Array(Buffer.from(user.id.replaceAll("-", ""), "hex")),
      userName: user.email,
      userDisplayName: user.displayName,
      attestationType: "none",
      excludeCredentials: existing.map(toDescriptor),
      authenticatorSelection: { residentKey: "preferred", userVerification: "required" },
    });
  }

  async verifyRegistration(
    response: RegistrationResponseJSON,
    challenge: string,
  ): Promise<NewPasskey | null> {
    try {
      const { verified, registrationInfo } = await verifyRegistrationResponse({
        response,
        expectedChallenge: challenge,
        expectedOrigin: this.origin,
        expectedRPID: this.rpId,
        requireUserVerification: true,
      });
      if (!verified) return null;
      const { credential, credentialDeviceType, credentialBackedUp } = registrationInfo;
      return {
        credentialId: credential.id,
        publicKey: credential.publicKey,
        counter: BigInt(credential.counter),
        transports: credential.transports ?? [],
        deviceType: credentialDeviceType,
        backedUp: credentialBackedUp,
      };
    } catch (error) {
      this.logRejection("alta", error);
      return null;
    }
  }

  /** Solo se ofrecen las passkeys de ESA persona: las demás del equipo ni aparecen. */
  authenticationOptions(
    passkeys: readonly StoredPasskey[],
  ): Promise<PublicKeyCredentialRequestOptionsJSON> {
    return generateAuthenticationOptions({
      rpID: this.rpId,
      allowCredentials: passkeys.map(toDescriptor),
      userVerification: "required",
    });
  }

  /** El contador nuevo si la firma es auténtica; `null` si no. */
  async verifyAuthentication(
    response: AuthenticationResponseJSON,
    challenge: string,
    passkey: StoredPasskey,
  ): Promise<bigint | null> {
    try {
      const { verified, authenticationInfo } = await verifyAuthenticationResponse({
        response,
        expectedChallenge: challenge,
        expectedOrigin: this.origin,
        expectedRPID: this.rpId,
        requireUserVerification: true,
        credential: {
          id: passkey.credentialId,
          publicKey: new Uint8Array(passkey.publicKey),
          counter: Number(passkey.counter),
          transports: passkey.transports as AuthenticatorTransport[],
        },
      });
      return verified ? BigInt(authenticationInfo.newCounter) : null;
    } catch (error) {
      this.logRejection("entrada", error);
      return null;
    }
  }

  /** El motivo va al log y no al usuario: le diría a un atacante qué corregir. */
  private logRejection(ceremony: string, error: unknown): void {
    this.logger.warn(
      `Passkey rechazada (${ceremony}): ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function toDescriptor({ credentialId, transports }: StoredPasskey) {
  return { id: credentialId, transports: transports as AuthenticatorTransport[] };
}
