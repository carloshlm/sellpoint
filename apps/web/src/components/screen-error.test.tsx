import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { i18n } from "@/i18n";
import { ScreenError } from "./screen-error";

/**
 * F10-SCREENERR — la pantalla que sale cuando otra no se puede mostrar. Antes
 * salía la de fábrica del enrutador: «Something went wrong! Show Error», en
 * inglés y sin nada que hacer (lo reportó un cliente el 2026-12-25).
 */
describe("ScreenError", () => {
  beforeEach(async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await i18n.changeLanguage("es");
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("dice qué hacer en español, con el detalle a la vista para la foto que manda el cliente", () => {
    render(<ScreenError error={new Error("Failed to fetch x.js")} />);

    expect(
      screen.getByRole("heading", { name: "No pudimos mostrar esta pantalla" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Recarga la página para continuar.");
    expect(screen.getByRole("alert")).toHaveTextContent("Lo que ya guardaste sigue ahí.");
    expect(screen.getByText(/Failed to fetch x\.js/)).toBeVisible();
  });

  it("lo dice en inglés a quien usa la app en inglés", async () => {
    await act(() => i18n.changeLanguage("en"));
    render(<ScreenError error={new Error("boom")} />);

    expect(
      screen.getByRole("heading", { name: "We couldn't show this screen" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reload the page" })).toBeInTheDocument();
  });

  it("su botón recarga la página", async () => {
    const reload = vi.fn();
    vi.stubGlobal("location", { ...window.location, reload });
    render(<ScreenError error={new Error("boom")} />);

    await userEvent.click(screen.getByRole("button", { name: "Recargar la página" }));

    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("aguanta que lo lanzado no sea un Error", () => {
    render(<ScreenError error={undefined} />);

    expect(screen.getByRole("button", { name: "Recargar la página" })).toBeInTheDocument();
  });

  it("el enrutador la usa cuando una pantalla truena, y avisa de la falla", async () => {
    const onCatch = vi.fn();
    const root = createRootRoute();
    const broken = createRoute({
      getParentRoute: () => root,
      path: "/",
      component: () => {
        throw new Error("tronó el panel");
      },
    });
    const router = createRouter({
      routeTree: root.addChildren([broken]),
      history: createMemoryHistory(),
      defaultErrorComponent: ScreenError,
      defaultOnCatch: onCatch,
    });
    render(<RouterProvider router={router as never} />);

    expect(
      await screen.findByRole("heading", { name: "No pudimos mostrar esta pantalla" }),
    ).toBeInTheDocument();
    expect(screen.queryByText("Something went wrong!")).toBeNull();
    expect(onCatch).toHaveBeenCalledWith(
      expect.objectContaining({ message: "tronó el panel" }),
      expect.anything(),
    );
  });

  it("main.tsx se la pone al enrutador, con el aviso al registro de fallas", () => {
    const main = readFileSync(join(__dirname, "../main.tsx"), "utf-8");

    expect(main).toMatch(/defaultErrorComponent:\s*ScreenError\b/);
    expect(main).toMatch(/defaultOnCatch:\s*reportError\b/);
  });
});
