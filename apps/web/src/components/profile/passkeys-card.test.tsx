import { browserSupportsWebAuthn, startRegistration } from "@simplewebauthn/browser";
import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { createI18n } from "@/i18n";
import { api } from "@/lib/api";
import type { Passkey } from "@/lib/auth/passkeys";
import { createQueryClient } from "@/lib/query-client";
import { useAuthStore } from "@/stores/auth.store";
import { buildAuthUser } from "@/test/auth-fixture";
import { PasskeysCard } from "./passkeys-card";

/** F10-PASSKEY — «Passkeys» en «Mi perfil»: alta, códigos de respaldo, nombre y baja. */
vi.mock("@simplewebauthn/browser", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@simplewebauthn/browser")>()),
  browserSupportsWebAuthn: vi.fn(() => true),
  startRegistration: vi.fn(),
}));

const getSpy = vi.spyOn(api, "get");
const postSpy = vi.spyOn(api, "post");
const patchSpy = vi.spyOn(api, "patch");

const phone: Passkey = {
  id: "pk1",
  name: "Mi celular",
  synced: true,
  createdAt: "2026-12-01T15:00:00.000Z",
  lastUsedAt: null,
};
const CODES = Array.from({ length: 10 }, (_, i) => `AAAA-BBBB-000${i}`);
const RENEWED = { accessToken: "jwt-renovado", expiresIn: 900 };

function mockList(
  passkeys: Passkey[],
  recoveryCodesLeft = passkeys.length ? 10 : 0,
  required = false,
  max = 5,
) {
  getSpy.mockResolvedValue({ data: { passkeys, recoveryCodesLeft, required, max } });
}

function renderCard() {
  useAuthStore.setState({ accessToken: "jwt-viejo", user: buildAuthUser() });
  render(
    <I18nextProvider i18n={createI18n()}>
      <QueryClientProvider client={createQueryClient()}>
        <PasskeysCard />
      </QueryClientProvider>
    </I18nextProvider>,
  );
  return userEvent.setup();
}

async function fillAdd(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole("button", { name: "Agregar passkey" }));
  const dialog = screen.getByRole("dialog");
  await user.type(within(dialog).getByLabelText("Nombre"), " Mi celular ");
  await user.type(within(dialog).getByLabelText("Contraseña actual"), "mi password");
  await user.click(within(dialog).getByRole("button", { name: "Continuar" }));
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(browserSupportsWebAuthn).mockReturnValue(true);
  vi.mocked(startRegistration).mockResolvedValue({ id: "cred-1" } as never);
});

describe("Passkeys en «Mi perfil» (F10-PASSKEY)", () => {
  it("la primera se registra con la contraseña y entrega los códigos, que no se cierran por accidente", async () => {
    mockList([]);
    postSpy.mockImplementation(async (url) => ({
      data:
        url === "/auth/passkeys/options"
          ? { challengeToken: "reto-1", options: { challenge: "cmV0bw" } }
          : { passkey: phone, recoveryCodes: CODES, ...RENEWED },
    }));
    const user = renderCard();
    expect(await screen.findByText("Todavía no tienes passkeys.")).toBeInTheDocument();
    await fillAdd(user);

    const codes = await screen.findByTestId("recovery-codes");
    expect(within(codes).getAllByRole("listitem")).toHaveLength(10);
    expect(postSpy).toHaveBeenCalledWith("/auth/passkeys/options", {
      currentPassword: "mi password",
    });
    expect(postSpy).toHaveBeenCalledWith("/auth/passkeys", {
      challengeToken: "reto-1",
      name: "Mi celular",
      response: { id: "cred-1" },
    });
    // El token anterior murió al cerrar las otras sesiones.
    expect(useAuthStore.getState().accessToken).toBe("jwt-renovado");

    await user.keyboard("{Escape}");
    await user.click(screen.getByTestId("dialog-backdrop"));
    expect(screen.getByTestId("recovery-codes")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Cerrar" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Ya los guardé" }));
    expect(screen.queryByTestId("recovery-codes")).not.toBeInTheDocument();
    expect(screen.getByTestId("passkeys-notice")).toHaveTextContent("cerramos tus otras sesiones");
  });

  it("si su administrador se la exige, la última no se puede quitar y dice por qué", async () => {
    mockList([phone], 10, true);
    renderCard();

    expect(await screen.findByRole("button", { name: "Quitar" })).toBeDisabled();
    expect(screen.getByText(/te pide tener una passkey/)).toBeInTheDocument();
  });

  it("exigida pero con otra registrada, sí se puede quitar una", async () => {
    mockList([phone, { ...phone, id: "pk2", name: "Mi Mac" }], 10, true);
    renderCard();

    for (const button of await screen.findAllByRole("button", { name: "Quitar" })) {
      expect(button).toBeEnabled();
    }
    expect(screen.queryByText(/te pide tener una passkey/)).not.toBeInTheDocument();
  });

  it("al llegar al número que le dio su administrador no se ofrece agregar otra, y dice qué hacer", async () => {
    mockList([phone, { ...phone, id: "pk2", name: "Mi laptop" }], 10, false, 2);
    renderCard();
    expect(await screen.findByRole("button", { name: "Agregar passkey" })).toBeDisabled();
    expect(
      screen.getByText(
        "Puedes tener hasta 2 passkeys. Quita una que ya no uses para agregar otra.",
      ),
    ).toBeInTheDocument();
  });

  it("con lugar todavía, no dice nada del número", async () => {
    mockList([phone], 10, false, 2);
    renderCard();
    expect(await screen.findByRole("button", { name: "Agregar passkey" })).toBeEnabled();
    expect(screen.queryByText(/Puedes tener/)).not.toBeInTheDocument();
  });

  it("con una sola, dice que se quita antes de agregar la nueva", async () => {
    mockList([phone], 10, false, 1);
    renderCard();
    expect(await screen.findByRole("button", { name: "Agregar passkey" })).toBeDisabled();
    expect(
      screen.getByText("Solo puedes tener una passkey. Para cambiarla, quítala y agrega la nueva."),
    ).toBeInTheDocument();
  });

  it("con una sola y exigida, manda con su administrador en vez de pedirle que agregue otra", async () => {
    mockList([phone], 10, true, 1);
    renderCard();
    expect(await screen.findByRole("button", { name: "Quitar" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Agregar passkey" })).toBeDisabled();
    expect(
      screen.getByText(
        "El administrador de tu negocio te pide tener una passkey, y solo puedes tener una. Para cambiar de equipo, pídele que la quite: al volver a entrar registras la nueva.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/agrega otra antes de quitar/)).not.toBeInTheDocument();
  });

  it("los códigos se copian todos juntos", async () => {
    mockList([phone]);
    postSpy.mockResolvedValue({ data: { recoveryCodes: CODES } });
    const user = renderCard();
    await user.click(await screen.findByRole("button", { name: "Generar códigos nuevos" }));
    await user.type(screen.getByLabelText("Contraseña actual"), "mi password");
    await user.click(screen.getByRole("button", { name: "Generar códigos" }));

    await user.click(await screen.findByRole("button", { name: "Copiar" }));
    expect(await screen.findByRole("button", { name: "Copiados" })).toBeInTheDocument();
    expect(await navigator.clipboard.readText()).toBe(CODES.join("\n"));
    expect(postSpy).toHaveBeenCalledWith("/auth/passkeys/recovery-codes", {
      currentPassword: "mi password",
    });
  });

  it("con una contraseña equivocada no se le pregunta nada al equipo", async () => {
    mockList([]);
    postSpy.mockRejectedValue({
      statusCode: 401,
      code: "auth.invalid_credentials",
      message: "Email o contraseña incorrectos",
      error: "Unauthorized",
    });
    const user = renderCard();
    await fillAdd(user);

    expect(await within(screen.getByRole("dialog")).findByRole("alert")).toHaveTextContent(
      "contraseña incorrectos",
    );
    expect(startRegistration).not.toHaveBeenCalled();
  });

  it("un navegador sin passkeys lo dice en vez de quedarse callado", async () => {
    vi.mocked(browserSupportsWebAuthn).mockReturnValue(false);
    mockList([]);
    postSpy.mockResolvedValue({ data: { challengeToken: "reto-1", options: {} } });
    const user = renderCard();
    await fillAdd(user);

    expect(await within(screen.getByRole("dialog")).findByRole("alert")).toHaveTextContent(
      "Este navegador no puede usar passkeys",
    );
  });

  it("quitar la única avisa que se vuelve a entrar solo con la contraseña", async () => {
    mockList([phone]);
    postSpy.mockResolvedValue({ data: RENEWED });
    const user = renderCard();
    await user.click(await screen.findByRole("button", { name: "Quitar" }));

    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("Mi celular");
    expect(dialog).toHaveTextContent("vas a entrar solo con tu contraseña");
    mockList([]);
    await user.type(within(dialog).getByLabelText("Contraseña actual"), "mi password");
    await user.click(within(dialog).getByRole("button", { name: "Quitar passkey" }));

    expect(await screen.findByTestId("passkeys-notice")).toHaveTextContent("Quitamos la passkey");
    expect(await screen.findByText("Todavía no tienes passkeys.")).toBeInTheDocument();
    expect(postSpy).toHaveBeenCalledWith("/auth/passkeys/pk1/remove", {
      currentPassword: "mi password",
    });
    expect(useAuthStore.getState().accessToken).toBe("jwt-renovado");
  });

  it("quitar una de varias no asusta con quedarse sin passkey", async () => {
    mockList([phone, { ...phone, id: "pk2", name: "Mac" }]);
    const user = renderCard();
    const [first] = await screen.findAllByRole("button", { name: "Quitar" });
    await user.click(first as HTMLElement);

    expect(screen.getByRole("dialog")).not.toHaveTextContent("Es tu única passkey");
  });

  it("cambiar el nombre no pide contraseña", async () => {
    mockList([phone]);
    patchSpy.mockResolvedValue({ data: { ...phone, name: "Teléfono" } });
    const user = renderCard();
    await user.click(await screen.findByRole("button", { name: "Cambiar nombre" }));
    const name = screen.getByLabelText("Nombre");
    await user.clear(name);
    await user.type(name, "Teléfono");
    await user.click(screen.getByRole("button", { name: "Guardar" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(patchSpy).toHaveBeenCalledWith("/auth/passkeys/pk1", { name: "Teléfono" });
  });

  it("dice cuántos códigos quedan, también cuando ya no queda ninguno", async () => {
    mockList([phone], 0);
    renderCard();

    expect(await screen.findByText("Ya no te quedan códigos de respaldo.")).toBeInTheDocument();
  });
});
