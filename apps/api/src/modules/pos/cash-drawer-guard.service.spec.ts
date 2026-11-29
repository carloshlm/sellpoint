import type { Logger } from "@nestjs/common";
import type { PrismaService } from "../../infrastructure/prisma/prisma.service";
import type { AuthorizationCodeService } from "./authorization-code.service";
import { CashDrawerGuardService } from "./cash-drawer-guard.service";
import type { CashboxService } from "./cashbox.service";

/**
 * F10-CASHREASON-03 — las protecciones del cajón, en un servicio que otros
 * módulos pueden usar (Gastos, para pagar desde la caja). Salieron de
 * `CashMovementsService` sin cambiar nada; lo que ya probaban las specs de los
 * movimientos sigue en ellas. Aquí, lo que solo se ve desde el servicio:
 *
 *  - el código se revisa SIN abrir una transacción: argon2 (~50 ms) no tiene
 *    por qué alargar el candado del turno, así que quien llama lo pide antes;
 *  - el turno se toma con `FOR UPDATE` y, si ya no está abierto, es 409 con el
 *    mensaje que pide quien llama.
 */
describe("CashDrawerGuardService (F10-CASHREASON-03)", () => {
  const user = { tenantId: "t1", userId: "u1", permissions: ["pos:sell"], locale: "es" as const };
  const logger = { warn: jest.fn() } as unknown as Logger;
  const abrirTransaccion = jest.fn(() => {
    throw new Error("el código no debe abrir una transacción");
  });
  const prisma = {
    tenant: { findUnique: jest.fn() },
    withTenantContext: abrirTransaccion,
    $transaction: abrirTransaccion,
  };
  const authorizationCode = { verify: jest.fn() };
  const guard = new CashDrawerGuardService(
    prisma as unknown as PrismaService,
    {} as CashboxService,
    authorizationCode as unknown as AuthorizationCodeService,
  );

  beforeEach(() => {
    prisma.tenant.findUnique.mockReset();
    authorizationCode.verify.mockReset();
    abrirTransaccion.mockClear();
  });

  it("el código se revisa antes y fuera de la transacción, con el logger de quien llama", async () => {
    prisma.tenant.findUnique.mockResolvedValue({ discountCodeHash: "hash-del-negocio" });

    await expect(guard.authorize(user, "1234", logger)).resolves.toBe(true);
    expect(authorizationCode.verify).toHaveBeenCalledWith(user, "hash-del-negocio", "1234", logger);

    await expect(guard.authorize(user, undefined, logger)).rejects.toMatchObject({
      status: 422,
      response: { message: "pos.cash_movement_code_required" },
    });
    await expect(guard.authorize(user, "12", logger)).rejects.toMatchObject({
      status: 400,
      response: { message: "pos.discount_code_invalid" },
    });
    // Sin código en el negocio no hay nada que pedir: pasa sin autorización.
    prisma.tenant.findUnique.mockResolvedValue({ discountCodeHash: null });
    await expect(guard.authorize(user, "1234", logger)).resolves.toBe(false);

    expect(authorizationCode.verify).toHaveBeenCalledTimes(1);
    expect(abrirTransaccion).not.toHaveBeenCalled();
  });

  it("toma el turno con FOR UPDATE; cerrado o ajeno al negocio es 409 con el mensaje pedido", async () => {
    const queryRaw = jest.fn();
    const tx = { $queryRaw: queryRaw } as never;

    queryRaw.mockResolvedValueOnce([{ status: "open" }]);
    await expect(guard.lockOpenSession(tx, user, "s1", "pos.no_session")).resolves.toBeUndefined();
    const sql = (queryRaw.mock.calls[0][0] as readonly string[]).join("?");
    expect(sql).toContain("FOR UPDATE");
    expect(queryRaw.mock.calls[0].slice(1)).toEqual(["s1", "t1"]);

    queryRaw.mockResolvedValueOnce([{ status: "closed" }]);
    await expect(
      guard.lockOpenSession(tx, user, "s1", "pos.cash_movement_session_closed"),
    ).rejects.toMatchObject({
      status: 409,
      response: { message: "pos.cash_movement_session_closed" },
    });
    queryRaw.mockResolvedValueOnce([]);
    await expect(guard.lockOpenSession(tx, user, "s1", "pos.no_session")).rejects.toMatchObject({
      status: 409,
      response: { message: "pos.no_session" },
    });
  });
});
