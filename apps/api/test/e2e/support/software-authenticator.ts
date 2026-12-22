import {
  createHash,
  createSign,
  generateKeyPairSync,
  type KeyObject,
  randomBytes,
} from "node:crypto";
import type {
  AuthenticationResponseJSON,
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON,
} from "@simplewebauthn/server";

/** El origen de las pruebas: el valor por omisión de `APP_URL`. */
export const TEST_ORIGIN = "http://localhost:5173";

const FLAG_USER_PRESENT = 0x01;
const FLAG_USER_VERIFIED = 0x04;
const FLAG_BACKUP_ELIGIBLE = 0x08;
const FLAG_BACKED_UP = 0x10;
const FLAG_ATTESTED_DATA = 0x40;

export interface CeremonyOverrides {
  /** Otra página pidiendo la firma (phishing). */
  origin?: string;
  /** El equipo no comprobó la huella ni el PIN. */
  userVerified?: boolean;
  /** Firma un reto distinto del que se pidió. */
  challenge?: string;
}

/**
 * F10-PASSKEY — un autenticador de mentira para los e2e: hace con `node:crypto`
 * lo que hace el equipo del usuario (crear un par de llaves ES256 y firmar el
 * reto). El API no sabe la diferencia, así que la verificación que corre es la
 * de verdad. Lo único que no cubre es el aparato: eso se prueba en sandbox.
 */
export class SoftwarePasskey {
  readonly credentialId = randomBytes(32).toString("base64url");
  private readonly privateKey: KeyObject;
  private readonly publicJwk: { x: string; y: string };
  private counter = 0;

  constructor() {
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    this.privateKey = privateKey;
    this.publicJwk = publicKey.export({ format: "jwk" }) as { x: string; y: string };
  }

  register(
    options: PublicKeyCredentialCreationOptionsJSON,
    overrides: CeremonyOverrides = {},
  ): RegistrationResponseJSON {
    const clientData = clientDataJson("webauthn.create", options.challenge, overrides);
    const id = Buffer.from(this.credentialId, "base64url");
    const idLength = Buffer.alloc(2);
    idLength.writeUInt16BE(id.length);

    const authData = Buffer.concat([
      this.authenticatorData(options.rp.id ?? "localhost", overrides, FLAG_ATTESTED_DATA),
      Buffer.alloc(16), // aaguid en ceros: «no digo qué equipo soy»
      idLength,
      id,
      this.coseKey(),
    ]);

    return {
      id: this.credentialId,
      rawId: this.credentialId,
      type: "public-key",
      clientExtensionResults: {},
      response: {
        clientDataJSON: clientData.toString("base64url"),
        attestationObject: attestationObject(authData).toString("base64url"),
        transports: ["internal", "hybrid"],
      },
    };
  }

  authenticate(
    options: PublicKeyCredentialRequestOptionsJSON,
    overrides: CeremonyOverrides = {},
  ): AuthenticationResponseJSON {
    const clientData = clientDataJson("webauthn.get", options.challenge, overrides);
    const authData = this.authenticatorData(options.rpId ?? "localhost", overrides, 0);
    const clientDataHash = createHash("sha256").update(clientData).digest();
    const signature = createSign("sha256")
      .update(Buffer.concat([authData, clientDataHash]))
      .sign(this.privateKey);

    return {
      id: this.credentialId,
      rawId: this.credentialId,
      type: "public-key",
      clientExtensionResults: {},
      response: {
        clientDataJSON: clientData.toString("base64url"),
        authenticatorData: authData.toString("base64url"),
        signature: signature.toString("base64url"),
      },
    };
  }

  private authenticatorData(rpId: string, overrides: CeremonyOverrides, extraFlags: number) {
    this.counter += 1;
    const flags =
      FLAG_USER_PRESENT |
      (overrides.userVerified === false ? 0 : FLAG_USER_VERIFIED) |
      FLAG_BACKUP_ELIGIBLE |
      FLAG_BACKED_UP |
      extraFlags;
    const counter = Buffer.alloc(4);
    counter.writeUInt32BE(this.counter);
    return Buffer.concat([
      createHash("sha256").update(rpId).digest(),
      Buffer.from([flags]),
      counter,
    ]);
  }

  /** La llave pública en COSE: {1: 2 (EC2), 3: -7 (ES256), -1: 1 (P-256), -2: x, -3: y}. */
  private coseKey(): Buffer {
    return Buffer.concat([
      Buffer.from([0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21]),
      cborBytes(Buffer.from(this.publicJwk.x, "base64url")),
      Buffer.from([0x22]),
      cborBytes(Buffer.from(this.publicJwk.y, "base64url")),
    ]);
  }
}

function clientDataJson(
  type: "webauthn.create" | "webauthn.get",
  challenge: string,
  overrides: CeremonyOverrides,
): Buffer {
  return Buffer.from(
    JSON.stringify({
      type,
      challenge: overrides.challenge ?? challenge,
      origin: overrides.origin ?? TEST_ORIGIN,
      crossOrigin: false,
    }),
  );
}

/** CBOR de `{fmt: "none", attStmt: {}, authData}`: lo único que hace falta codificar. */
function attestationObject(authData: Buffer): Buffer {
  return Buffer.concat([
    Buffer.from([0xa3]),
    cborText("fmt"),
    cborText("none"),
    cborText("attStmt"),
    Buffer.from([0xa0]),
    cborText("authData"),
    cborBytes(authData),
  ]);
}

function cborText(value: string): Buffer {
  return Buffer.concat([Buffer.from([0x60 + value.length]), Buffer.from(value)]);
}

function cborBytes(value: Buffer): Buffer {
  const header =
    value.length < 256
      ? Buffer.from([0x58, value.length])
      : Buffer.from([0x59, value.length >> 8, value.length & 0xff]);
  return Buffer.concat([header, value]);
}
