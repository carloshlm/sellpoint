import { BadRequestException, Inject, Injectable } from "@nestjs/common";
import type { AuthChallenge, Prisma } from "../../../generated/prisma/client";
import { CLOCK, type ClockPort } from "../../../infrastructure/clock/clock.port";
import { PrismaService } from "../../../infrastructure/prisma/prisma.service";
import { OneTimeTokenService } from "../services/one-time-token.service";

export type ChallengePurpose = "login" | "register" | "setup";

/** Lo que tarda alguien en buscar su celular, no más. */
export const CHALLENGE_TTL_MS = 5 * 60 * 1000;
export const CHALLENGE_MAX_ATTEMPTS = 5;

/**
 * F10-PASSKEY — el reto entre dos peticiones: entre la contraseña y la passkey
 * (`login`), entre pedir y guardar una passkey nueva en «Mi perfil»
 * (`register`), o entre la contraseña y la passkey que alguien tiene que
 * registrar para entrar (`setup`). Un reto de un tipo no sirve para otro.
 *
 * Vive en Postgres y no en Redis para que un Redis caído no deje sin entrar a
 * quien tiene passkey. Al navegador le llega un token aleatorio; en la base
 * queda solo su huella, igual que con los enlaces de correo.
 */
@Injectable()
export class AuthChallengeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly oneTimeTokenService: OneTimeTokenService,
    @Inject(CLOCK) private readonly clock: ClockPort,
  ) {}

  /** El `token` va al navegador; el `id`, que no abre nada, puede quedar en la auditoría. */
  async issue(input: {
    tenantId: string;
    userId: string;
    purpose: ChallengePurpose;
    challenge: string;
  }): Promise<{ id: string; token: string }> {
    const { token, tokenHash } = this.oneTimeTokenService.generate();
    const { id } = await this.prisma.authChallenge.create({
      data: {
        ...input,
        tokenHash,
        expiresAt: new Date(this.clock.now().getTime() + CHALLENGE_TTL_MS),
      },
      select: { id: true },
    });
    return { id, token };
  }

  /**
   * Gasta un intento ANTES de revisar nada, en un solo UPDATE: de varias
   * peticiones simultáneas con el mismo reto, a lo más cinco llegan a probar.
   * Vencido, usado, agotado o de otro tipo responden lo mismo.
   */
  async claimAttempt(token: string, purpose: ChallengePurpose): Promise<AuthChallenge> {
    const tokenHash = this.oneTimeTokenService.hash(token);
    const { count } = await this.prisma.authChallenge.updateMany({
      where: {
        tokenHash,
        purpose,
        usedAt: null,
        expiresAt: { gt: this.clock.now() },
        attempts: { lt: CHALLENGE_MAX_ATTEMPTS },
      },
      data: { attempts: { increment: 1 } },
    });
    if (count !== 1) {
      throw challengeExpired();
    }
    return this.prisma.authChallenge.findUniqueOrThrow({ where: { tokenHash } });
  }

  /** Lo canjea dentro de la transacción de quien llama; el segundo que llegue pierde. */
  async consume(tx: Prisma.TransactionClient, challengeId: string): Promise<void> {
    const { count } = await tx.authChallenge.updateMany({
      where: { id: challengeId, usedAt: null },
      data: { usedAt: this.clock.now() },
    });
    if (count !== 1) {
      throw challengeExpired();
    }
  }

  async cancelPending(tx: Prisma.TransactionClient, userId: string): Promise<void> {
    await tx.authChallenge.updateMany({
      where: { userId, usedAt: null },
      data: { usedAt: this.clock.now() },
    });
  }
}

export function challengeExpired(): BadRequestException {
  return new BadRequestException({ message: "auth.challenge_expired" });
}
