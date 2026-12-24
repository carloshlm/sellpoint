import { Inject, Injectable, UnauthorizedException } from "@nestjs/common";
import type {
  AuthenticationResponseJSON,
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON,
} from "@simplewebauthn/server";
import type { AuthChallenge, Prisma, User } from "../../../generated/prisma/client";
import { CLOCK, type ClockPort } from "../../../infrastructure/clock/clock.port";
import { PrismaService } from "../../../infrastructure/prisma/prisma.service";
import type { RequestMeta } from "../auth.service";
import { AuthRepository } from "../repositories/auth.repository";
import { AuthChallengeService, challengeExpired } from "./auth-challenge.service";
import { PasskeysService } from "./passkeys.service";
import { hashRecoveryCode } from "./recovery-codes";
import { WebauthnService } from "./webauthn.service";

/** Lo que responde el login cuando la contraseña está bien y falta la passkey. */
export interface SecondStepRequired {
  passkeyRequired: true;
  challengeToken: string;
  options: PublicKeyCredentialRequestOptionsJSON;
}

/**
 * F10-PASSKEY-03: la contraseña está bien, pero su administrador le exige una
 * passkey y todavía no tiene: la registra ahora, antes de abrir la sesión.
 */
export interface PasskeySetupRequired {
  passkeySetupRequired: true;
  challengeToken: string;
  options: PublicKeyCredentialCreationOptionsJSON;
}

/** Lo que falta para entrar, y el reto con el que se reconoce ese intento en la auditoría. */
export interface PendingSecondStep {
  challengeId: string;
  request: SecondStepRequired | PasskeySetupRequired;
}

/** Un segundo paso ya comprobado, por canjear en la transacción que abre la sesión. */
export interface VerifiedSecondStep {
  kind: "passkey" | "recovery_code" | "new_passkey";
  /** Toma a la persona. Va antes que cualquier otro candado, también el del equipo. */
  hold(tx: Prisma.TransactionClient): Promise<void>;
  /**
   * Con la persona ya tomada, canjea el reto y gasta la passkey o el código (o
   * guarda la passkey nueva). Lanza si otro llegó antes. Devuelve los códigos de
   * respaldo si acaban de nacer: es la única vez que se pueden ver.
   */
  settle(tx: Prisma.TransactionClient): Promise<string[] | undefined>;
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
    private readonly authRepository: AuthRepository,
    private readonly passkeys: PasskeysService,
    @Inject(CLOCK) private readonly clock: ClockPort,
  ) {}

  /**
   * `null` si a la persona le basta su contraseña, como siempre: no tiene
   * passkeys y nadie se la exige. Se lee de la base y no de `person`: pudo
   * cambiar mientras se comprobaba la contraseña.
   */
  async start(person: User): Promise<PendingSecondStep | null> {
    const { tenantId, id: userId } = person;
    const { passkeys, passkeyRequired } = await this.prisma.withTenantContext(tenantId, (tx) =>
      tx.user.findUniqueOrThrow({
        where: { id: userId },
        select: { passkeyRequired: true, passkeys: { orderBy: { createdAt: "asc" } } },
      }),
    );
    if (passkeys.length === 0) {
      return passkeyRequired ? this.startSetup(person) : null;
    }
    const options = await this.webauthn.authenticationOptions(passkeys);
    const { id: challengeId, token: challengeToken } = await this.challenges.issue({
      tenantId,
      userId,
      purpose: "login",
      challenge: options.challenge,
    });
    return { challengeId, request: { passkeyRequired: true, challengeToken, options } };
  }

  announceNewPasskey(person: User, name: string): void {
    this.passkeys.announceAdded(person, name);
  }

  private async startSetup(person: User): Promise<PendingSecondStep> {
    const options = await this.passkeys.setupOptions(person);
    const { id: challengeId, token: challengeToken } = await this.challenges.issue({
      tenantId: person.tenantId,
      userId: person.id,
      purpose: "setup",
      challenge: options.challenge,
    });
    return { challengeId, request: { passkeySetupRequired: true, challengeToken, options } };
  }

  claimAttempt(challengeToken: string, purpose: "login" | "setup"): Promise<AuthChallenge> {
    return this.challenges.claimAttempt(challengeToken, purpose);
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
      hold: (tx) => this.authRepository.holdUserForSession(tx, userId),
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
        return undefined;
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
      hold: (tx) => this.authRepository.holdUserForSession(tx, userId),
      settle: async (tx) => {
        await this.challenges.consume(tx, challenge.id);
        const { count } = await tx.userRecoveryCode.updateMany({
          where,
          data: { usedAt: this.clock.now() },
        });
        if (count !== 1) {
          throw new UnauthorizedException({ message: "auth.recovery_code_invalid" });
        }
        return undefined;
      },
    };
  }

  /**
   * La passkey que alguien registra para poder entrar. Solo vale como PRIMERA:
   * si entre los dos pasos registró otra, desde ahora se entra firmando con
   * ella, y saber la contraseña ya no alcanza para agregar una más.
   */
  async verifyNewPasskey(
    challenge: AuthChallenge,
    input: { name: string; response: RegistrationResponseJSON },
    meta: RequestMeta,
  ): Promise<VerifiedSecondStep> {
    const { tenantId, userId } = challenge;
    const verified = await this.webauthn.verifyRegistration(input.response, challenge.challenge);
    if (!verified) {
      throw new UnauthorizedException({ message: "auth.passkey_not_registered" });
    }
    let registered = 0;
    return {
      kind: "new_passkey",
      hold: async (tx) => {
        registered = (await this.authRepository.lockPasskeys(tx, userId)).count;
      },
      settle: async (tx) => {
        await this.challenges.consume(tx, challenge.id);
        if (registered > 0) {
          throw challengeExpired();
        }
        const { recoveryCodes } = await this.passkeys.addFirst(
          tx,
          { tenantId, userId },
          verified,
          input.name,
          null,
          meta,
        );
        return recoveryCodes;
      },
    };
  }
}
