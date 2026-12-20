import { randomUUID } from "node:crypto";
import type { HttpException, Logger } from "@nestjs/common";
import { Redis } from "ioredis";
import type { HashPort } from "../../infrastructure/crypto/hash.port";
import { AuthorizationCodeService, authorizationAttemptsKey } from "./authorization-code.service";

/**
 * F10-CASHMOV-02 — la verificación del código de autorización salió de
 * `SalesService.autorizarDescuento` sin cambiar nada: la misma llave de Redis,
 * el mismo tope de cinco intentos por quince minutos, los mismos mensajes y
 * estados, y el mismo aviso en el log con el logger de quien llama.
 */
describe("AuthorizationCodeService (F4-DISC, F10-CASHMOV-02)", () => {
  const user = { tenantId: "t1", userId: "u1", permissions: [], locale: "es" as const };
  const LLAVE = "pos:discount-attempts:t1:u1";
  // F10-SEC2-11: contar el intento es UN script de Redis (`eval`) que responde
  // 1 si cabe y 0 si la cuenta ya llegó al tope. Cómo cuenta lo prueban
  // `attempt-counter.spec.ts` y el bloque de abajo, con un Redis de verdad.
  const redis = { eval: jest.fn(), del: jest.fn() };
  const hasher = { hash: jest.fn(), verify: jest.fn() };
  const logger = { warn: jest.fn() };
  const service = new AuthorizationCodeService(
    hasher as unknown as HashPort,
    redis as unknown as Redis,
  );
  const verificar = (code: string) =>
    service.verify(user, "hash-del-negocio", code, logger as unknown as Logger);

  beforeEach(() => {
    for (const fn of [...Object.values(redis), ...Object.values(hasher), logger.warn]) {
      fn.mockReset();
    }
    redis.eval.mockResolvedValue(1);
  });

  it("la llave es la del descuento, por negocio y persona", () => {
    expect(authorizationAttemptsKey("t1", "u1")).toBe(LLAVE);
  });

  it("el acierto borra la cuenta de intentos", async () => {
    hasher.verify.mockResolvedValue(true);

    await expect(verificar("1234")).resolves.toBeUndefined();

    expect(hasher.verify).toHaveBeenCalledWith("hash-del-negocio", "1234");
    expect(redis.del).toHaveBeenCalledWith(LLAVE);
  });

  it("cada intento se cuenta antes de comparar el código, también el bueno: tope 5, quince minutos", async () => {
    hasher.verify.mockResolvedValue(true);

    await expect(verificar("1234")).resolves.toBeUndefined();

    expect(redis.eval).toHaveBeenCalledWith(expect.any(String), 1, LLAVE, 5, 15 * 60);
    const [contar = 0] = redis.eval.mock.invocationCallOrder;
    const [comparar = 0] = hasher.verify.mock.invocationCallOrder;
    expect(contar).toBeGreaterThan(0);
    expect(contar).toBeLessThan(comparar);
  });

  it("el código equivocado es 403, queda contado y avisa en el log", async () => {
    hasher.verify.mockResolvedValue(false);

    await expect(verificar("9999")).rejects.toMatchObject({
      status: 403,
      response: { message: "pos.discount_code_invalid" },
    });

    expect(redis.eval).toHaveBeenCalledWith(expect.any(String), 1, LLAVE, 5, 15 * 60);
    expect(logger.warn).toHaveBeenCalledWith(
      { tenantId: "t1", userId: "u1" },
      "pos.discount_code_invalid",
    );
    expect(redis.del).not.toHaveBeenCalled();
  });

  it("si la cuenta ya llegó al tope es 429 y ni siquiera verifica: aunque sea el bueno", async () => {
    redis.eval.mockResolvedValue(0);
    hasher.verify.mockResolvedValue(true);

    await expect(verificar("1234")).rejects.toMatchObject({
      status: 429,
      response: { message: "pos.discount_code_locked" },
    });

    expect(hasher.verify).not.toHaveBeenCalled();
    expect(redis.del).not.toHaveBeenCalled();
  });

  describe("si Redis no responde (F10-SEC2-05)", () => {
    const caido = new Error("Stream isn't writeable and enableOfflineQueue options is false");

    it("sin la cuenta de intentos el código no se revisa: 503 y ni se compara", async () => {
      redis.eval.mockRejectedValue(caido);

      await expect(verificar("1234")).rejects.toMatchObject({
        status: 503,
        response: { message: "pos.authorization_code_unavailable" },
      });
      expect(hasher.verify).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledTimes(1);
    });

    it.each([
      ["equivocado", false],
      ["bueno", true],
    ])(
      "si Redis deja leer pero no anotar el intento, el código %s ni se compara: 503",
      async (_caso, valido) => {
        redis.eval.mockRejectedValue(
          new Error("MISCONF Redis is configured to save RDB snapshots"),
        );
        hasher.verify.mockResolvedValue(valido);

        await expect(verificar("0000")).rejects.toMatchObject({
          status: 503,
          response: { message: "pos.authorization_code_unavailable" },
        });
        expect(hasher.verify).not.toHaveBeenCalled();
        expect(logger.warn).toHaveBeenCalledTimes(1);
      },
    );

    it("si Redis se cae al borrar la cuenta, el acierto vale igual", async () => {
      hasher.verify.mockResolvedValue(true);
      redis.del.mockRejectedValue(caido);

      await expect(verificar("1234")).resolves.toBeUndefined();
    });
  });

  // F10-SEC2-11: el candado tiene que aguantar peticiones simultáneas, y eso
  // solo lo muestra un Redis de verdad (el de las pruebas).
  describe("con peticiones simultáneas, contra un Redis de verdad (F10-SEC2-11)", () => {
    let redisReal: Redis;

    beforeAll(() => {
      redisReal = new Redis(process.env.REDIS_URL as string);
    });

    afterAll(async () => {
      await redisReal.quit();
    });

    it("veinte códigos equivocados a la vez: solo cinco se comparan y los demás reciben 429", async () => {
      const persona = { ...user, userId: `u-${randomUUID()}` };
      // argon2 tarda: el doble también, para que las veinte se crucen.
      const hasherLento = {
        hash: jest.fn(),
        verify: jest.fn(() => new Promise((resolve) => setTimeout(() => resolve(false), 20))),
      };
      const real = new AuthorizationCodeService(hasherLento as unknown as HashPort, redisReal);

      const resultados = await Promise.allSettled(
        Array.from({ length: 20 }, (_, i) =>
          real.verify(persona, "hash-del-negocio", String(1000 + i), logger as unknown as Logger),
        ),
      );

      const estados = resultados.map((r) =>
        r.status === "rejected" ? (r.reason as HttpException).getStatus() : 200,
      );
      expect(estados.filter((s) => s === 403)).toHaveLength(5);
      expect(estados.filter((s) => s === 429)).toHaveLength(15);
      expect(hasherLento.verify).toHaveBeenCalledTimes(5);

      const llave = authorizationAttemptsKey(persona.tenantId, persona.userId);
      expect(await redisReal.get(llave)).toBe("5");
      await redisReal.del(llave);
    });

    it("con cuatro intentos fallidos el quinto todavía se compara; con cinco, ni el bueno", async () => {
      const persona = { ...user, userId: `u-${randomUUID()}` };
      const llave = authorizationAttemptsKey(persona.tenantId, persona.userId);
      const hasherBueno = { hash: jest.fn(), verify: jest.fn().mockResolvedValue(true) };
      const real = new AuthorizationCodeService(hasherBueno as unknown as HashPort, redisReal);
      const verificarReal = () =>
        real.verify(persona, "hash-del-negocio", "1234", logger as unknown as Logger);

      await redisReal.set(llave, "4", "EX", 15 * 60);
      await expect(verificarReal()).resolves.toBeUndefined();
      expect(await redisReal.exists(llave)).toBe(0);

      await redisReal.set(llave, "5", "EX", 15 * 60);
      await expect(verificarReal()).rejects.toMatchObject({ status: 429 });
      expect(hasherBueno.verify).toHaveBeenCalledTimes(1);
      await redisReal.del(llave);
    });
  });
});
