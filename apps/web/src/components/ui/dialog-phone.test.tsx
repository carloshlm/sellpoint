import {
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
  useNavigate,
} from "@tanstack/react-router";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { I18nextProvider } from "react-i18next";
import { createI18n } from "../../i18n";
import { Dialog, DialogFooter } from "./dialog";

/**
 * F10-DIALOG-PHONE — la misma ventana, en un teléfono: el botón (o el gesto) de
 * regresar la cierra sin sacar de la pantalla, y el teclado no la tapa.
 *
 * Con el historial REAL del navegador (jsdom lo tiene): el de memoria no pasa
 * por `popstate`, que es justo lo que dispara el botón de regresar.
 */
function Report() {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  return (
    <>
      <h1>Reporte</h1>
      <button type="button" onClick={() => setOpen(true)}>
        Editar
      </button>
      <Dialog open={open} onClose={() => setOpen(false)} title="Editar precio">
        <button type="button" onClick={() => setConfirming(true)}>
          Quitar
        </button>
        <button type="button" onClick={() => void navigate({ to: "/saved" } as never)}>
          Guardar
        </button>
      </Dialog>
      <Dialog open={confirming} onClose={() => setConfirming(false)} title="Confirmar">
        ¿Seguro?
      </Dialog>
    </>
  );
}

function Mandatory() {
  return (
    <Dialog open onClose={() => undefined} title="Términos" dismissible={false}>
      <button type="button">Aceptar</button>
    </Dialog>
  );
}

function renderApp() {
  window.history.replaceState(null, "", "/");
  const root = createRootRoute();
  const page = (path: string, component: () => React.ReactNode) =>
    createRoute({ getParentRoute: () => root, path, component });
  const router = createRouter({
    routeTree: root.addChildren([
      page("/", () => <h1>Inicio</h1>),
      page("/report", Report),
      page("/saved", () => <h1>Guardado</h1>),
      page("/terms", Mandatory),
    ]),
    history: createBrowserHistory(),
  });
  render(
    <I18nextProvider i18n={createI18n()}>
      {/* El árbol de rutas de la prueba no es el de la app. */}
      <RouterProvider router={router as never} />
    </I18nextProvider>,
  );
  return router;
}

const goTo = async (router: ReturnType<typeof renderApp>, to: string) => {
  await screen.findByRole("heading", { name: "Inicio" });
  await act(() => router.navigate({ to } as never));
};

/** El botón de regresar del teléfono: el historial del navegador, no el de la app. */
const pressBack = () => act(() => window.history.back());

describe("Dialog en un teléfono: regresar (F10-DIALOG-PHONE)", () => {
  it("cierra la ventana y se queda en la misma pantalla", async () => {
    const user = userEvent.setup();
    const router = renderApp();
    await goTo(router, "/report");
    await user.click(await screen.findByRole("button", { name: "Editar" }));

    pressBack();

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(window.location.pathname).toBe("/report"));
    expect(screen.getByRole("heading", { name: "Reporte" })).toBeInTheDocument();
  });

  it("ya cerrada, regresar vuelve a la pantalla anterior como siempre", async () => {
    const user = userEvent.setup();
    const router = renderApp();
    await goTo(router, "/report");
    await user.click(await screen.findByRole("button", { name: "Editar" }));
    pressBack();
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(window.location.pathname).toBe("/report"));

    pressBack();

    expect(await screen.findByRole("heading", { name: "Inicio" })).toBeInTheDocument();
    expect(window.location.pathname).toBe("/");
  });

  it("con una ventana sobre otra, cierra solo la de encima", async () => {
    const user = userEvent.setup();
    const router = renderApp();
    await goTo(router, "/report");
    await user.click(await screen.findByRole("button", { name: "Editar" }));
    await user.click(screen.getByRole("button", { name: "Quitar" }));
    expect(screen.getByRole("dialog", { name: "Confirmar" })).toBeInTheDocument();

    pressBack();

    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Confirmar" })).not.toBeInTheDocument(),
    );
    expect(screen.getByRole("dialog", { name: "Editar precio" })).toBeInTheDocument();
    await waitFor(() => expect(window.location.pathname).toBe("/report"));
  });

  it("no estorba al pasar a otra pantalla desde la ventana", async () => {
    const user = userEvent.setup();
    const router = renderApp();
    await goTo(router, "/report");
    await user.click(await screen.findByRole("button", { name: "Editar" }));

    await user.click(screen.getByRole("button", { name: "Guardar" }));

    expect(await screen.findByRole("heading", { name: "Guardado" })).toBeInTheDocument();
  });

  it("la ventana obligatoria no se queda con el botón de regresar", async () => {
    const router = renderApp();
    await goTo(router, "/terms");
    expect(await screen.findByRole("dialog", { name: "Términos" })).toBeInTheDocument();

    pressBack();

    expect(await screen.findByRole("heading", { name: "Inicio" })).toBeInTheDocument();
  });
});

/** Lo visible de la pantalla, como lo dice el navegador cuando sale el teclado. */
class FakeViewport extends EventTarget {
  height = 800;
  offsetTop = 0;
  scale = 1;
  change(next: Partial<Pick<FakeViewport, "height" | "offsetTop" | "scale">>) {
    Object.assign(this, next);
    this.dispatchEvent(new Event("resize"));
  }
}

describe("Dialog en un teléfono: el teclado (F10-DIALOG-PHONE)", () => {
  let viewport: FakeViewport;

  beforeEach(() => {
    viewport = new FakeViewport();
    vi.stubGlobal("visualViewport", viewport);
    // jsdom no calcula medidas: la pantalla mide 800 px de alto.
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(800);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const renderDialog = () => {
    render(
      <I18nextProvider i18n={createI18n()}>
        <Dialog open onClose={() => undefined} title="Editar precio">
          <input aria-label="Precio" />
          <DialogFooter>
            <button type="button">Guardar</button>
          </DialogFooter>
        </Dialog>
      </I18nextProvider>,
    );
    const { style } = screen.getByTestId("dialog-backdrop");
    return {
      top: () => style.getPropertyValue("--dialog-inset-top"),
      bottom: () => style.getPropertyValue("--dialog-inset-bottom"),
    };
  };

  it("deja libre el alto que tapa el teclado, y lo devuelve al esconderse", () => {
    const inset = renderDialog();
    expect(inset.bottom()).toBe("0px");

    viewport.change({ height: 480 });
    expect(inset.bottom()).toBe("320px");

    viewport.change({ height: 800 });
    expect(inset.bottom()).toBe("0px");
  });

  it("si el navegador subió la pantalla para enseñar el campo, la ventana la sigue", () => {
    const inset = renderDialog();

    viewport.change({ height: 480, offsetTop: 120 });

    expect(inset.top()).toBe("120px");
    expect(inset.bottom()).toBe("200px");
  });

  it("acercar la pantalla con los dedos no es un teclado", () => {
    const inset = renderDialog();

    viewport.change({ height: 400, scale: 2 });

    expect(inset.top()).toBe("0px");
    expect(inset.bottom()).toBe("0px");
  });

  it("deja a la vista el campo donde se está escribiendo", async () => {
    renderDialog();
    const field = screen.getByLabelText("Precio");
    // jsdom no lo implementa.
    const scrollIntoView = vi.fn();
    field.scrollIntoView = scrollIntoView;
    await userEvent.click(field);

    viewport.change({ height: 480 });

    expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
  });
});
