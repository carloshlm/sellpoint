import { Test } from "@nestjs/testing";
import { I18nModule, I18nService } from "nestjs-i18n";
import { renderMailTemplate } from "../modules/mail/templates/render";
import { i18nOptions } from "./i18n.config";

/**
 * El texto que escribe una persona (su nombre) viaja como argumento de una
 * traducción. nestjs-i18n resuelve las referencias `$t(clave)` DESPUÉS de
 * insertar los argumentos, así que un nombre con esa forma se leía como
 * plantilla y el correo mostraba otra cosa. Se prueba con el servicio real.
 */
describe("texto de usuario en los correos (i18n real)", () => {
  let i18n: I18nService;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [I18nModule.forRoot(i18nOptions)],
    }).compile();
    await moduleRef.init();
    i18n = moduleRef.get(I18nService);
  });

  /** Lo que la persona ve: sin los caracteres invisibles de la neutralización. */
  const visible = (value: string) => value.replace(/\u2060/g, "");

  it("un nombre con $t(...) sale literal en el saludo y no como la traducción", () => {
    const name = "$t(emails.resetPassword.subject)";
    const mail = renderMailTemplate(
      i18n,
      "reset-password",
      { firstName: name, link: "https://app.example.com/x" },
      "es",
    );

    expect(visible(mail.text)).toContain(`Hola ${name},`);
    expect(mail.text).not.toContain("Restablece tu contraseña de SellPointy");
    expect(visible(mail.html)).toContain(name);
  });

  it("un nombre con símbolos raros (llaves, comillas, acentos) sale igual", () => {
    const name = `Zoë {x} {0} "O'Brien" <b>&`;
    const mail = renderMailTemplate(
      i18n,
      "verify-email",
      { firstName: name, link: "https://app.example.com/x" },
      "en",
    );

    expect(mail.text).toContain(`Hi ${name},`);
  });

  it("un correo normal se renderiza como siempre", () => {
    const mail = renderMailTemplate(
      i18n,
      "verify-email",
      { firstName: "Ana", link: "https://app.example.com/x" },
      "es",
    );

    expect(mail.text).toContain("Hola Ana,");
    expect(mail.subject).toBe("Verifica tu cuenta de SellPointy");
  });
});
