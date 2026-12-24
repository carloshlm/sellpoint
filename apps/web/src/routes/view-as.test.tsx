import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { createI18n } from "@/i18n";
import * as authApi from "@/lib/auth/api";
import {
  __resetSessionBootstrapForTests,
  bootstrapSession,
  useSessionStore,
} from "@/lib/auth/session-bootstrap";
import { closeViewAs, isViewAsTab, startViewAs, viewAsToken } from "@/lib/auth/view-as";
import { createQueryClient } from "@/lib/query-client";
import { routeTree } from "@/routeTree.gen";
import { type AuthUser, useAuthStore } from "@/stores/auth.store";
import { buildAuthUser } from "@/test/auth-fixture";
import { buildTenantBlock } from "@/test/tenant-fixture";

vi.mock("@/lib/auth/api", async (importOriginal) => ({
  ...(await importOriginal<typeof authApi>()),
  refreshSession: vi.fn(),
  getMe: vi.fn(),
  logout: vi.fn(),
}));

const EN_MEDIA_HORA = () => new Date(Date.now() + 30 * 60_000).toISOString();

const visto = (expiresAt = EN_MEDIA_HORA()): AuthUser =>
  buildAuthUser({
    firstName: "Ana",
    lastName: "Pérez",
    tenant: buildTenantBlock({ name: "Farmacia La Paz" }),
    viewAs: { expiresAt },
  });

async function renderEn(path: string) {
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  await router.load();
  render(
    <I18nextProvider i18n={createI18n()}>
      <QueryClientProvider client={createQueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </I18nextProvider>,
  );
  return router;
}

/** `window.location` no se puede espiar en jsdom: se cambia entero y se devuelve. */
function conUbicacion(partes: Partial<Location>) {
  const real = window.location;
  const replace = vi.fn();
  Object.defineProperty(window, "location", {
    configurable: true,
    value: {
      origin: real.origin,
      hostname: real.hostname,
      hash: "",
      search: "",
      replace,
      ...partes,
    },
  });
  return {
    replace,
    restaurar: () => Object.defineProperty(window, "location", { configurable: true, value: real }),
  };
}

/** «Ver como este usuario» (2026-12-20): la pestaña donde el operador mira. */
describe("la pestaña de «Ver como»", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    // La puerta limpia la dirección de verdad: sin esto, la siguiente prueba arranca en ella.
    window.history.replaceState(null, "", "/");
    useAuthStore.getState().clearAuth();
    __resetSessionBootstrapForTests();
  });
  afterEach(() => {
    vi.useRealTimers();
    sessionStorage.clear();
  });

  describe("la entrada (/view-as)", () => {
    it("guarda el token del enlace y vuelve a cargar la aplicación entera", async () => {
      const ubicacion = conUbicacion({ pathname: "/view-as", hash: "#token=jwt-vista" });
      try {
        await renderEn("/view-as");

        await waitFor(() => expect(ubicacion.replace).toHaveBeenCalledWith("/"));
        expect(viewAsToken()).toBe("jwt-vista");
        expect(authApi.refreshSession).not.toHaveBeenCalled();
      } finally {
        ubicacion.restaurar();
      }
    });

    it("sin token en el enlace, dice que no hay vista y no entra a ninguna cuenta", async () => {
      const ubicacion = conUbicacion({ pathname: "/view-as" });
      try {
        await renderEn("/view-as");

        expect(await screen.findByTestId("view-as-ended")).toBeInTheDocument();
        expect(ubicacion.replace).not.toHaveBeenCalled();
      } finally {
        ubicacion.restaurar();
      }
    });
  });

  describe("la franja", () => {
    const entrar = async (user = visto()) => {
      startViewAs("jwt-vista");
      vi.mocked(authApi.getMe).mockResolvedValue(user);
      await bootstrapSession();
      return renderEn("/profile");
    };

    it("dice a quién se está viendo, de qué negocio y que es solo lectura", async () => {
      await entrar();

      const franja = await screen.findByTestId("view-as-banner");
      expect(franja).toHaveTextContent("Ana Pérez");
      expect(franja).toHaveTextContent("Farmacia La Paz");
      expect(franja).toHaveTextContent(/solo lectura/i);
    });

    it("dice cuánto mide, para que el menú fijo empiece debajo de ella", async () => {
      const measured: ResizeObserverCallback[] = [];
      vi.stubGlobal(
        "ResizeObserver",
        class {
          constructor(callback: ResizeObserverCallback) {
            measured.push(callback);
          }
          observe() {}
          unobserve() {}
          disconnect() {}
        },
      );
      const height = () => document.documentElement.style.getPropertyValue("--view-as-height");

      try {
        await entrar();
        const franja = await screen.findByTestId("view-as-banner");
        Object.defineProperty(franja, "offsetHeight", { value: 36 });
        for (const callback of measured) callback([], {} as ResizeObserver);
        expect(height()).toBe("36px");

        cleanup();
        expect(height()).toBe("");
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it("una sesión normal no la tiene", async () => {
      useAuthStore.getState().setAuth("jwt", buildAuthUser());
      useSessionStore.setState({ status: "authenticated" });
      await renderEn("/profile");

      expect(screen.queryByTestId("view-as-banner")).not.toBeInTheDocument();
    });

    it("«Salir de la vista» la termina sin cerrar la sesión de nadie", async () => {
      await entrar();
      const user = userEvent.setup();
      const franja = await screen.findByTestId("view-as-banner");

      await user.click(
        [...franja.querySelectorAll("button")].find((b) =>
          /Salir de la vista/.test(b.textContent ?? ""),
        ) as Element,
      );

      expect(await screen.findByTestId("view-as-ended")).toBeInTheDocument();
      expect(viewAsToken()).toBeNull();
      expect(authApi.logout).not.toHaveBeenCalled();
    });

    it("el menú de la persona ofrece salir de la vista, no cerrar su sesión", async () => {
      await entrar();
      const user = userEvent.setup();

      await user.click(await screen.findByRole("button", { name: "Ana" }));
      expect(screen.queryByRole("menuitem", { name: "Cerrar sesión" })).not.toBeInTheDocument();
      await user.click(screen.getByRole("menuitem", { name: "Salir de la vista" }));

      expect(await screen.findByTestId("view-as-ended")).toBeInTheDocument();
      expect(authApi.logout).not.toHaveBeenCalled();
    });

    it("al llegar la hora se cierra sola, aunque nadie toque nada", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      await entrar(visto(EN_MEDIA_HORA()));
      expect(await screen.findByTestId("view-as-banner")).toBeInTheDocument();

      await act(() => vi.advanceTimersByTimeAsync(30 * 60_000 + 1_000));

      expect(await screen.findByTestId("view-as-ended")).toBeInTheDocument();
      expect(useAuthStore.getState().user).toBeNull();
    });

    it("si la computadora estuvo suspendida, se cierra al despertar y no media hora después", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      await entrar(visto(EN_MEDIA_HORA()));
      expect(await screen.findByTestId("view-as-banner")).toBeInTheDocument();

      // Suspendida, el reloj de la pared avanza y los temporizadores no.
      vi.setSystemTime(Date.now() + 31 * 60_000);
      await act(() => vi.advanceTimersByTimeAsync(1_000));

      expect(await screen.findByTestId("view-as-ended")).toBeInTheDocument();
    });

    it("Cmd+clic en un enlace abre otra pestaña de la vista, no la cuenta del operador", async () => {
      const open = vi.spyOn(window, "open").mockReturnValue(null);
      await entrar();
      await screen.findByTestId("view-as-banner");
      const [link] = await screen.findAllByRole("link");

      fireEvent.click(link as HTMLElement, { metaKey: true });

      expect(open).toHaveBeenCalledExactlyOnceWith((link as HTMLAnchorElement).href, "_blank");
      open.mockRestore();
    });

    it("en una sesión normal, Cmd+clic lo sigue atendiendo el navegador", async () => {
      const open = vi.spyOn(window, "open").mockReturnValue(null);
      useAuthStore.getState().setAuth("jwt", buildAuthUser());
      useSessionStore.setState({ status: "authenticated" });
      await renderEn("/profile");
      const [link] = await screen.findAllByRole("link");
      const stay = (event: Event) => event.preventDefault();
      window.addEventListener("click", stay);

      fireEvent.click(link as HTMLElement, { metaKey: true });

      expect(open).not.toHaveBeenCalled();
      window.removeEventListener("click", stay);
      open.mockRestore();
    });
  });

  it("terminada, recargar enseña el aviso y no manda al inicio de sesión", async () => {
    startViewAs("jwt-vista");
    closeViewAs();
    await bootstrapSession();

    const router = await renderEn("/dashboard");

    expect(await screen.findByTestId("view-as-ended")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/dashboard");
  });

  it("desde el aviso se vuelve al backoffice con la sesión del operador", async () => {
    startViewAs("jwt-vista");
    closeViewAs();
    await bootstrapSession();
    await renderEn("/dashboard");
    const boton = await screen.findByRole("button", { name: "Ir al backoffice" });
    const ubicacion = conUbicacion({ pathname: "/dashboard" });
    try {
      await userEvent.setup().click(boton);

      expect(ubicacion.replace).toHaveBeenCalledWith("/admin/tenants");
      expect(isViewAsTab()).toBe(false);
    } finally {
      ubicacion.restaurar();
    }
  });
});
