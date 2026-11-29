import {
  BadRequestException,
  ConflictException,
  Injectable,
  type Logger,
  UnprocessableEntityException,
} from "@nestjs/common";
import { type Currency, formatMoney, isDiscountCode } from "@sellpoint/shared";
import { Prisma } from "../../generated/prisma/client";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";
import type { AuthUser } from "../auth/types/auth-user";
import { AuthorizationCodeService } from "./authorization-code.service";
import { CashboxService, type TurnoDelArqueo } from "./cashbox.service";

/**
 * F10-CASHREASON-03 — las protecciones del cajón, en UN solo lugar: el código
 * de autorización del negocio, el turno tomado con `FOR UPDATE` y «no dejar
 * el cajón debajo de cero». Eran métodos privados de `CashMovementsService`
 * (`autorizar`, `tomarTurno` y `assertAlcanza`) y salieron sin cambiar su
 * orden ni sus mensajes, para que el retiro de efectivo y el pago desde la
 * caja (Gastos, F10-CASHREASON-04) usen la MISMA fórmula (invariante 7).
 *
 * `PosModule` lo exporta: Gastos importa al POS, nunca al revés (ley 16).
 *
 * ── El orden que espera quien llama ────────────────────────────────────
 *
 * 1. `authorize` ANTES de abrir la transacción: argon2 (~50 ms) no tiene por
 *    qué alargar el candado del turno.
 * 2. Dentro de la transacción, `lockOpenSession` primero y `assertDrawerCovers`
 *    después: el esperado se calcula ya con el turno tomado, así que un cierre
 *    o un retiro simultáneo no se cuela entre la cuenta y la escritura.
 */
@Injectable()
export class CashDrawerGuardService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cashbox: CashboxService,
    private readonly authorizationCode: AuthorizationCodeService,
  ) {}

  /**
   * El código de autorización, si el negocio lo tiene. Sin código configurado
   * no hay nada que pedir: pasa sin autorización (`false`). Con código, sin
   * mandarlo es 422; mandado, lo verifica `AuthorizationCodeService` con la
   * cuenta de intentos del descuento. Devuelve si pasó por el código.
   *
   * F10-PEND-02: la FORMA del código (4 a 8 dígitos) se revisa aquí y no en el
   * DTO, porque solo aquí se sabe si hace falta. En el DTO, un código mal
   * escrito tumbaba una entrada o la anulación de un retiro, que no lo piden.
   * Sigue siendo 400 y no gasta un intento, como en el descuento.
   *
   * Quien llama pasa su `logger`: el aviso del código equivocado sale con su
   * contexto, como antes de mover esto aquí.
   */
  async authorize(
    user: AuthUser,
    code: string | null | undefined,
    logger: Logger,
  ): Promise<boolean> {
    const tenant = await this.prisma.tenant.findUnique({
      where: { id: user.tenantId },
      select: { discountCodeHash: true },
    });
    if (tenant?.discountCodeHash == null) {
      return false;
    }
    if (code == null) {
      throw new UnprocessableEntityException({ message: "pos.cash_movement_code_required" });
    }
    if (!isDiscountCode(code)) {
      // Con su `errors`, como lo respondía el DTO: el 400 conserva su forma.
      throw new BadRequestException({
        message: "pos.discount_code_invalid",
        errors: [{ key: "code", message: "pos.discount_code_invalid" }],
      });
    }
    await this.authorizationCode.verify(user, tenant.discountCodeHash, code, logger);
    return true;
  }

  /**
   * Toma la fila del turno con `FOR UPDATE` y comprueba, YA con ella tomada,
   * que siga abierto: el cierre pudo ganar entre la lectura y este punto. Si
   * no, 409 con `closedMessage` (cada llamador dice lo suyo).
   */
  async lockOpenSession(
    tx: Prisma.TransactionClient,
    user: AuthUser,
    sessionId: string,
    closedMessage: string,
  ): Promise<void> {
    const filas = await tx.$queryRaw<{ status: string }[]>`
      SELECT status FROM cashbox_sessions
       WHERE id = ${sessionId}::uuid AND tenant_id = ${user.tenantId}::uuid
       FOR UPDATE`;
    if (filas[0]?.status !== "open") {
      throw new ConflictException({ message: closedMessage });
    }
  }

  /**
   * Que lo que sale no deje el esperado debajo de cero. El esperado sale del
   * MISMO arqueo que el cierre (`CashboxService.arqueo`), dentro de la
   * transacción de quien llama y con el turno tomado: no hay una segunda
   * fórmula. Si no alcanza, 422 `pos.cash_out_exceeds_drawer` con lo que hay.
   */
  async assertDrawerCovers(
    tx: Prisma.TransactionClient,
    user: AuthUser,
    session: TurnoDelArqueo,
    outgoing: Prisma.Decimal,
  ): Promise<void> {
    const esperado = new Prisma.Decimal(
      (await this.cashbox.arqueo(tx, user.tenantId, session)).expectedCash,
    );
    if (esperado.minus(outgoing).greaterThanOrEqualTo(0)) {
      return;
    }
    const tenant = await tx.tenant.findUnique({
      where: { id: user.tenantId },
      select: { currency: true },
    });
    // Un esperado que ya era negativo (un gasto mal cargado) se dice como $0:
    // es lo que de verdad se puede sacar del cajón.
    const hay = Prisma.Decimal.max(esperado, 0).toNumber();
    throw new UnprocessableEntityException({
      message: "pos.cash_out_exceeds_drawer",
      args: { available: formatMoney(hay, tenant?.currency as Currency | undefined, user.locale) },
    });
  }
}
