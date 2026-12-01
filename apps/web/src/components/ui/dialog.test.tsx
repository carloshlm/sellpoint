import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { I18nextProvider } from "react-i18next";
import { createI18n } from "../../i18n";
import { Dialog } from "./dialog";

/**
 * F7-WEB-03 — el primer overlay real de la app (los "modales" previos eran
 * secciones inline). Lo que un diálogo accesible NO puede dejar de hacer:
 * anunciarse (role/aria-modal), cerrarse con Escape y con el backdrop, y
 * arrancar el foco ADENTRO — un lector de pantalla que se queda detrás del
 * overlay está atrapado en una página que ya no existe.
 */
function Demo({ onClose = () => {} }: { onClose?: () => void }) {
  const [open, setOpen] = useState(true);
  const close = () => {
    setOpen(false);
    onClose();
  };
  return (
    // El provider es por el botón de cerrar del propio Dialog, que traduce su
    // etiqueta accesible; el resto del contenido llega ya traducido de fuera.
    <I18nextProvider i18n={createI18n()}>
      <Dialog open={open} onClose={close} title="Elige tu plan">
        <button type="button">Contratar</button>
      </Dialog>
    </I18nextProvider>
  );
}

describe("Dialog (F7-WEB-03)", () => {
  it("se anuncia como diálogo modal con su título", () => {
    render(<Demo />);
    const dialog = screen.getByRole("dialog", { name: "Elige tu plan" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
  });

  it("cerrado no deja NADA en el DOM (portal desmontado)", () => {
    function Cerrado() {
      const [open] = useState(false);
      return (
        <Dialog open={open} onClose={() => {}} title="Nada">
          <p>invisible</p>
        </Dialog>
      );
    }
    render(<Cerrado />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  /**
   * Carlos (2026-09-01): en celular el panel llena la pantalla — no queda
   * backdrop que tocar, y Escape no existe en un teléfono. Sin un botón
   * visible, el diálogo es una trampa táctil.
   */
  it("tiene un botón de cerrar visible: en un teléfono no hay Escape ni backdrop", async () => {
    const onClose = vi.fn();
    render(<Demo onClose={onClose} />);
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Cerrar" }));

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("Escape cierra", async () => {
    const onClose = vi.fn();
    render(<Demo onClose={onClose} />);
    await userEvent.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalled();
  });

  it("el click en el backdrop cierra; el click DENTRO no", async () => {
    const onClose = vi.fn();
    render(<Demo onClose={onClose} />);

    await userEvent.click(screen.getByRole("button", { name: "Contratar" }));
    expect(onClose).not.toHaveBeenCalled();

    await userEvent.click(screen.getByTestId("dialog-backdrop"));
    expect(onClose).toHaveBeenCalled();
  });

  it("el foco arranca dentro del diálogo", () => {
    render(<Demo />);
    expect(screen.getByRole("dialog").contains(document.activeElement)).toBe(true);
  });

  /**
   * ── EL FOCO QUE SE ROBABA A SÍ MISMO (2026-08-29) ────────────────────
   *
   * El `focus()` de apertura compartía efecto con el listener de Escape, que
   * dependía de `onClose` — una función que el padre recrea en CADA render.
   * Resultado: cada cambio de estado del padre devolvía el cursor al panel.
   *
   * Con campos no controlados nadie lo vio, porque escribir no re-renderiza
   * al padre. En cuanto un diálogo tuvo un input controlado (el autocálculo
   * del cobro), solo entraba la PRIMERA letra de lo que se tecleaba.
   */
  it("escribir en un campo NO devuelve el foco al panel en cada tecla", async () => {
    function ConOnCloseNuevoCadaRender() {
      const [valor, setValor] = useState("");
      return (
        <Dialog open onClose={() => undefined} title="Cobro">
          <label htmlFor="monto">Monto</label>
          <input id="monto" value={valor} onChange={(e) => setValor(e.target.value)} />
        </Dialog>
      );
    }

    render(<ConOnCloseNuevoCadaRender />);
    const user = userEvent.setup();

    await user.type(screen.getByLabelText("Monto"), "499");

    // Las TRES teclas llegaron: sin el arreglo, aquí habría un "4".
    expect(screen.getByLabelText("Monto")).toHaveValue("499");
    expect(screen.getByLabelText("Monto")).toHaveFocus();
  });
});

/**
 * F11-SITE-LEGAL-03 — el modo OBLIGATORIO.
 *
 * Una pared, no un diálogo: se usa cuando seguir usando la aplicación sin
 * responder sería el problema. Estas pruebas custodian las cuatro salidas que
 * tiene que tapar, porque cualquiera de ellas abierta convierte «hay que
 * aceptar» en «hay que aceptar, salvo que sepas el truco».
 */
describe("Dialog obligatorio (dismissible=false)", () => {
  function Obligatorio({ onClose = () => {} }: { onClose?: () => void }) {
    return (
      <I18nextProvider i18n={createI18n()}>
        <Dialog open onClose={onClose} title="Acepta los términos" dismissible={false}>
          <button type="button">Aceptar</button>
          <button type="button">Cerrar sesión</button>
        </Dialog>
      </I18nextProvider>
    );
  }

  it("Escape NO cierra", async () => {
    const onClose = vi.fn();
    render(<Obligatorio onClose={onClose} />);

    await userEvent.keyboard("{Escape}");

    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("el click en el backdrop NO cierra", async () => {
    const onClose = vi.fn();
    render(<Obligatorio onClose={onClose} />);

    await userEvent.click(screen.getByTestId("dialog-backdrop"));

    expect(onClose).not.toHaveBeenCalled();
  });

  it("no hay X: una X que no cierra es peor que ninguna", () => {
    render(<Obligatorio />);

    expect(screen.queryByRole("button", { name: "Cerrar" })).not.toBeInTheDocument();
  });

  it("el foco queda ATRAPADO: al llegar al último, Tab vuelve al primero", async () => {
    render(<Obligatorio />);
    const user = userEvent.setup();

    await user.tab();
    expect(screen.getByRole("button", { name: "Aceptar" })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "Cerrar sesión" })).toHaveFocus();
    // El tercer Tab saldría de la página en un diálogo normal; acá vuelve.
    await user.tab();
    expect(screen.getByRole("button", { name: "Aceptar" })).toHaveFocus();
  });

  it("Shift+Tab desde el primero va al último, no al fondo de la página", async () => {
    render(<Obligatorio />);
    const user = userEvent.setup();

    await user.tab();
    await user.tab({ shift: true });

    expect(screen.getByRole("button", { name: "Cerrar sesión" })).toHaveFocus();
  });
});

/**
 * F10-RESTO-CUENTAS — un formulario mediano o grande no se pierde por un clic
 * de más. Carlos (2026-12-01): «hay modales como este que no deberían cerrarse
 * al dar click fuera de la ventana modal, sólo deben poder cerrarse cuando dan
 * clic a la X de la esquina superior derecha». Con `closeOnOutside={false}`, ni
 * el fondo ni Escape lo cierran; la X sí, y el foco queda atrapado adentro
 * (sin Escape, quien usa teclado no tendría por dónde volver).
 */
describe("Dialog con formulario (closeOnOutside=false)", () => {
  function Protegido({ onClose = () => {} }: { onClose?: () => void }) {
    return (
      <I18nextProvider i18n={createI18n()}>
        <button type="button">Detrás</button>
        <Dialog open onClose={onClose} title="Pedir la cuenta" closeOnOutside={false}>
          <label htmlFor="nombre">Nombre de la cuenta</label>
          <input id="nombre" />
          <button type="button">Pedir</button>
        </Dialog>
      </I18nextProvider>
    );
  }

  it("el clic en el fondo NO lo cierra", async () => {
    const onClose = vi.fn();
    render(<Protegido onClose={onClose} />);
    await userEvent.click(screen.getByTestId("dialog-backdrop"));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "Pedir la cuenta" })).toBeInTheDocument();
  });

  it("Escape NO lo cierra", async () => {
    const onClose = vi.fn();
    render(<Protegido onClose={onClose} />);
    await userEvent.keyboard("{Escape}");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("la X sí lo cierra", async () => {
    const onClose = vi.fn();
    render(<Protegido onClose={onClose} />);
    await userEvent.click(screen.getByRole("button", { name: "Cerrar" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("el foco no se escapa a la página de atrás con Tab", async () => {
    render(<Protegido />);
    const user = userEvent.setup();
    const dialogo = screen.getByRole("dialog");
    for (let i = 0; i < 6; i++) {
      await user.tab();
      expect(dialogo.contains(document.activeElement)).toBe(true);
    }
    expect(screen.getByRole("button", { name: "Detrás" })).not.toHaveFocus();
  });
});
