import { describeBrowser } from "./describe-browser";
import { parseCredential, serializeCredential } from "./device-credential";

const CHROME = "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";

describe("describeBrowser (F10-PASSKEY-05)", () => {
  it.each([
    [`Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${CHROME}`, "Chrome", "Windows"],
    [`Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${CHROME} Edg/140.0.0.0`, "Edge", "Windows"],
    [`Mozilla/5.0 (Linux; Android 14; SM-A155M) ${CHROME}`, "Chrome", "Android"],
    [
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1",
      "Safari",
      "iPhone",
    ],
    [
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:140.0) Gecko/20100101 Firefox/140.0",
      "Firefox",
      "Mac",
    ],
  ])("%s", (userAgent, browser, os) => {
    expect(describeBrowser(userAgent)).toEqual({ browser, os });
  });

  it("si no lo reconoce, no inventa", () => {
    expect(describeBrowser("curl/8.7.1")).toEqual({ browser: null, os: null });
    expect(describeBrowser(null)).toEqual({ browser: null, os: null });
  });
});

describe("la credencial del equipo", () => {
  const credential = { series: "s".repeat(43), secret: "k".repeat(43) };

  it("va y vuelve por la cookie", () => {
    expect(parseCredential(serializeCredential(credential))).toEqual(credential);
  });

  it.each([
    undefined,
    "",
    "corta.corta",
    `${credential.series}.${credential.secret}x`,
    `${credential.series}.${credential.secret}.${credential.secret}`,
    { series: credential.series } as unknown as string,
  ])("lo que no tiene su forma cuenta como si no hubiera cookie (%p)", (raw) => {
    expect(parseCredential(raw)).toBeNull();
  });
});
