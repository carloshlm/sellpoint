import { modulesAwaitingCertification } from "./module-certification";

/**
 * F9-CLINIC-NOM024-06 — en qué ambientes está cerrado un módulo que espera su
 * certificación. La dirección de la aplicación (`APP_URL`) es lo único que
 * distingue al sandbox: su `NODE_ENV` también es `production`.
 */
describe("modulesAwaitingCertification (F9-CLINIC-NOM024-06)", () => {
  it("en producción, el Consultorio espera su certificación", () => {
    expect(modulesAwaitingCertification("production", "https://app.sellpointy.com")).toEqual([
      "medical_clinic",
    ]);
  });

  it("en el sandbox no espera nada: ahí se prueba", () => {
    expect(modulesAwaitingCertification("production", "https://sandbox.sellpointy.com")).toEqual(
      [],
    );
  });

  it("en desarrollo y en las pruebas tampoco", () => {
    expect(modulesAwaitingCertification("development", "http://localhost:5173")).toEqual([]);
    expect(modulesAwaitingCertification("test", "http://localhost:5173")).toEqual([]);
  });

  it.each([
    "https://sellpointy.com",
    "https://app.sellpointy.com/sandbox.",
    "https://app.sellpointy.com?x=sandbox.",
    "https://sandbox@app.sellpointy.com",
    "https://notsandbox.sellpointy.com",
  ])("ante la duda queda cerrado: %s no es el sandbox", (appUrl) => {
    expect(modulesAwaitingCertification("production", appUrl)).toEqual(["medical_clinic"]);
  });
});
