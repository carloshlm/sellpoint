import { generateRecoveryCode, hashRecoveryCode } from "./recovery-codes";

describe("códigos de respaldo", () => {
  it("salen en tres grupos de cuatro, sin letras que se confundan", () => {
    for (let i = 0; i < 200; i += 1) {
      expect(generateRecoveryCode()).toMatch(/^([0-9A-HJKMNP-TV-Z]{4}-){2}[0-9A-HJKMNP-TV-Z]{4}$/);
    }
  });

  it("la huella no depende de cómo se escriba", () => {
    const expected = hashRecoveryCode("ana", "70K1-9QXD-4HTA");
    for (const typed of ["70k1-9qxd-4hta", " 70K1 9QXD 4HTA ", "7OKI9QXD4HTA", "7oKl-9QXD-4HTA"]) {
      expect(hashRecoveryCode("ana", typed)).toBe(expected);
    }
  });

  it("el mismo código da otra huella para otra persona", () => {
    expect(hashRecoveryCode("ana", "70K1-9QXD-4HTA")).not.toBe(
      hashRecoveryCode("luis", "70K1-9QXD-4HTA"),
    );
  });
});
