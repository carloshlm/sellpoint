import * as argon2 from "argon2";
import { ARGON2_OPTIONS, Argon2Hasher } from "./argon2.hasher";

describe("Argon2Hasher", () => {
  describe("canario de infra (f1-auth R5/AD-1 del design)", () => {
    it("usa exactamente {type: argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1}", () => {
      // Si alguien sube memoryCost (ej. al default de 65536), este test
      // rompe ANTES de que la api se OOM-kilee en prod: mem_limit: 512M del
      // compose contempla 19456, no más.
      expect(ARGON2_OPTIONS).toEqual({
        type: argon2.argon2id,
        memoryCost: 19456,
        timeCost: 2,
        parallelism: 1,
      });
    });
  });

  it("hash/verify hacen roundtrip correcto", async () => {
    const hasher = new Argon2Hasher();

    const hash = await hasher.hash("password-de-prueba-123");

    await expect(hasher.verify(hash, "password-de-prueba-123")).resolves.toBe(true);
    await expect(hasher.verify(hash, "otra-password-cualquiera")).resolves.toBe(false);
  });

  it("el hash generado codifica los parámetros del contrato duro", async () => {
    const hasher = new Argon2Hasher();

    const hash = await hasher.hash("password-de-prueba-123");

    expect(hash).toContain("m=19456");
    expect(hash).toContain("t=2");
    expect(hash).toContain("p=1");
  });

  /**
   * F10-TIPS-REG (2026-12-01): argon2 0.45.1 quedó deprecada por su autor
   * («generates invalid hashes»): escribía los parámetros como `m,p,t` y el
   * formato PHC pide `m,t,p` (PR #562). El hash y la sal no cambian, así que
   * las contraseñas guardadas con la 0.45.1 tienen que seguir entrando.
   */
  describe("contraseñas guardadas con argon2 0.45.1", () => {
    const HASH_DE_LA_0_45_1 =
      "$argon2id$v=19$m=19456,p=1,t=2$H3kSizqg7woU/Ncclz6WfQ$FzRop4wNn0R61hFDlrEhJZtnp8TPc0Tp08bNUgZ8mQ0";

    it("un hash con el orden viejo m,p,t se sigue verificando", async () => {
      const hasher = new Argon2Hasher();

      await expect(hasher.verify(HASH_DE_LA_0_45_1, "hash-de-la-0.45.1")).resolves.toBe(true);
      await expect(hasher.verify(HASH_DE_LA_0_45_1, "otra-password")).resolves.toBe(false);
    });

    it("un hash nuevo escribe los parámetros en el orden PHC m,t,p", async () => {
      const hash = await new Argon2Hasher().hash("password-de-prueba-123");

      expect(hash).toContain("$m=19456,t=2,p=1$");
    });
  });
});
