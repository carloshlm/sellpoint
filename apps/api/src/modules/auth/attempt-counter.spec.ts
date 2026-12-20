import { randomUUID } from "node:crypto";
import { Redis } from "ioredis";
import { consumeAttempt, refundAttempt } from "./attempt-counter";

/**
 * F10-SEC2-11 — la cuenta de intentos de una credencial, contra un Redis de
 * verdad (el de las pruebas): lo que importa aquí es lo que hace Redis cuando
 * llegan muchas peticiones juntas, y eso un doble no lo puede mostrar.
 */
describe("cuenta de intentos (F10-SEC2-11)", () => {
  let redis: Redis;
  const llaves: string[] = [];
  const llave = () => {
    const nueva = `test:attempts:${randomUUID()}`;
    llaves.push(nueva);
    return nueva;
  };

  beforeAll(() => {
    redis = new Redis(process.env.REDIS_URL as string);
  });

  afterAll(async () => {
    if (llaves.length > 0) {
      await redis.del(...llaves);
    }
    await redis.quit();
  });

  describe("consumeAttempt", () => {
    it("deja pasar hasta el tope; después rechaza sin sumar", async () => {
      const k = llave();

      const resultados: boolean[] = [];
      for (let i = 0; i < 7; i += 1) {
        resultados.push(await consumeAttempt(redis, k, 5, 900));
      }

      expect(resultados).toEqual([true, true, true, true, true, false, false]);
      expect(await redis.get(k)).toBe("5");
    });

    it("cada intento contado lleva su vencimiento: la cuenta nunca queda sin TTL", async () => {
      const k = llave();

      await consumeAttempt(redis, k, 5, 900);

      const vence = await redis.ttl(k);
      expect(vence).toBeGreaterThan(0);
      expect(vence).toBeLessThanOrEqual(900);
    });

    it("con ventana fija, un intento nuevo no renueva el vencimiento que puso el primero", async () => {
      const k = llave();
      await redis.set(k, "2", "EX", 100);

      await expect(consumeAttempt(redis, k, 5, 900, "fixed")).resolves.toBe(true);

      expect(await redis.get(k)).toBe("3");
      expect(await redis.ttl(k)).toBeLessThanOrEqual(100);
    });

    it("con ventana fija, el primer intento pone el vencimiento completo", async () => {
      const k = llave();

      await expect(consumeAttempt(redis, k, 5, 900, "fixed")).resolves.toBe(true);

      expect(await redis.ttl(k)).toBeGreaterThan(800);
    });

    it("sin decir la ventana, cada intento contado renueva el vencimiento", async () => {
      const k = llave();
      await redis.set(k, "2", "EX", 100);

      await expect(consumeAttempt(redis, k, 5, 900)).resolves.toBe(true);

      expect(await redis.ttl(k)).toBeGreaterThan(800);
    });

    it("un intento rechazado no alarga el candado", async () => {
      const k = llave();
      await redis.set(k, "5", "EX", 100);

      await expect(consumeAttempt(redis, k, 5, 900)).resolves.toBe(false);

      expect(await redis.ttl(k)).toBeLessThanOrEqual(100);
    });

    it("una cuenta bloqueada que quedó sin vencimiento recupera el suyo", async () => {
      const k = llave();
      await redis.set(k, "5");

      await expect(consumeAttempt(redis, k, 5, 900)).resolves.toBe(false);

      expect(await redis.ttl(k)).toBeGreaterThan(0);
    });

    it("veinte intentos a la vez: solo el tope pasa, los demás quedan rechazados", async () => {
      const k = llave();

      const resultados = await Promise.all(
        Array.from({ length: 20 }, () => consumeAttempt(redis, k, 5, 900)),
      );

      expect(resultados.filter(Boolean)).toHaveLength(5);
      expect(await redis.get(k)).toBe("5");
    });
  });

  describe("refundAttempt", () => {
    it("devuelve un intento de cada cuenta y conserva su vencimiento", async () => {
      const a = llave();
      const b = llave();
      await redis.set(a, "3", "EX", 100);
      await redis.set(b, "7", "EX", 200);

      await refundAttempt(redis, a, b);

      expect(await redis.get(a)).toBe("2");
      expect(await redis.get(b)).toBe("6");
      const venceA = await redis.ttl(a);
      expect(venceA).toBeGreaterThan(0);
      expect(venceA).toBeLessThanOrEqual(100);
    });

    it("no baja de cero ni crea una cuenta que ya venció", async () => {
      const enCero = llave();
      const vencida = llave();
      await redis.set(enCero, "0", "EX", 100);

      await refundAttempt(redis, enCero, vencida);

      expect(await redis.get(enCero)).toBe("0");
      expect(await redis.exists(vencida)).toBe(0);
    });
  });
});
