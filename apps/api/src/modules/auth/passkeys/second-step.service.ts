import { Inject, Injectable, UnauthorizedException } from "@nestjs/common";
import type {
  AuthenticationResponseJSON,
  PublicKeyCredentialRequestOptionsJSON,
} from "@simplewebauthn/server";
import type { AuthChallenge, Prisma } from "../../../generated/prisma/client";
import { CLOCK, type ClockPort } from "../../../infrastructure/clock/clock.port";
import { PrismaService } from "../../../infrastructure/prisma/prisma.service";
import { AuthChallengeService } from "./auth-challenge.service";
import { hashRecoveryCode } from "./recovery-codes";
import { WebauthnService } from "./webauthn.service";

/** Lo que responde el login cuando la contraseña está bien y falta la passkey. */
export interface SecondStepRequired {
  passkeyRequired: true;
  challengeToken: string;
  options: PublicKeyCredentialRequestOptionsJSON;
}

/** Un segundo paso ya comprobado, por canjear en la transacción que abre la sesión. */
export interface VerifiedSecondStep {
  kind: "passkey" | "recovery_code";
  /** Canjea el reto y gasta la passkey o el código. Lanza si otro llegó antes. */
  settle(tx: Prisma.TransactionClient): Promise<void>;
}

/**
 * F10-PASSKEY — el segundo paso del login: qué se le pide a quien ya acertó su
 * contraseña y cómo se comprueba. No abre sesiones: eso lo hace `AuthService`,
 * con las mismas revisiones para quien tiene passkey y para quien no.
 */
@Injectable()
export class SecondStepService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly webauthn: WebauthnService,
    private readonly challenges: AuthChallengeService,
    @Inject(CLOCK) private readonly clock: ClockPort,
  ) {}

  /** `null` si la persona no tiene passkeys: su contraseña basta, como siempre. */
  async start(tenantId: string, userId: string): Promise<SecondStepRequired | null> {
    const passkeys = await this.prisma.withTenantContext(tenantId, (tx) =>
      tx.userPasskey.findMany({ where: { userId }, orderBy: { createdAt: "asc" } }),
    );
    if (passkeys.length === 0) {
      return null;
    }
    const options = await this.webauthn.authenticationOptions(passkeys);
    const challengeToken = await this.challenges.issue({
      tenantId,
      userId,
      purpose: "login",
      challenge: options.challenge,
    });
    return { passkeyRequired: true, challengeToken, options };
  }

  claimAttempt(challengeToken: string): Promise<AuthChallenge> {
    return this.challenges.claimAttempt(challengeToken, "login");
  }

  /** Al cambiar la contraseña: lo que se empezó con la anterior ya no se termina. */
  cancelPending(tx: Prisma.TransactionClient, userId: string): Promise<void> {
    return this.challenges.cancelPending(tx, userId);
  }

  /**
   * La passkey se busca entre las de la persona del RETO, no entre todas: la de
   * un cajero que firma el reto del administrador es, para el sistema, una
   * passkey que no existe.
   */
  async verifyPasskey(
    challenge: AuthChallenge,
    response: AuthenticationResponseJSON,
  ): Promise<VerifiedSecondStep> {
    const { tenantId, userId } = challenge;
    const passkey = await this.prisma.withTenantContext(tenantId, (tx) =>
      tx.userPasskey.findFirst({ where: { userId, credentialId: response.id } }),
    );
    const counter =
      passkey && (await this.webauthn.verifyAuthentication(response, challenge.challenge, passkey));
    if (!passkey || counter === null) {
      throw new UnauthorizedException({ message: "auth.passkey_invalid" });
    }
    return {
      kind: "passkey",
      settle: async (tx) => {
        await this.challenges.consume(tx, challenge.id);
        const { count } = await tx.userPasskey.updateMany({
          where: { id: passkey.id, userId },
          data: { counter, lastUsedAt: this.clock.now() },
        });
        // La quitaron entre la firma y este punto: ya no abre nada.
        if (count !== 1) {
          throw new UnauthorizedException({ message: "auth.passkey_invalid" });
        }
      },
    };
  }

  async verifyRecoveryCode(challenge: AuthChallenge, code: string): Promise<VerifiedSecondStep> {
    const { tenantId, userId } = challenge;
    const where = { userId, codeHash: hashRecoveryCode(userId, code), usedAt: null };
    const available = await this.prisma.withTenantContext(tenantId, (tx) =>
      tx.userRecoveryCode.count({ where }),
    );
    if (available !== 1) {
      throw new UnauthorizedException({ message: "auth.recovery_code_invalid" });
    }
    return {
      kind: "recovery_code",
      settle: async (tx) => {
        await this.challenges.consume(tx, challenge.id);
        const { count } = await tx.userRecoveryCode.updateMany({
          where,
          data: { usedAt: this.clock.now() },
        });
        if (count !== 1) {
          throw new UnauthorizedException({ message: "auth.recovery_code_invalid" });
        }
      },
    };
  }
}
