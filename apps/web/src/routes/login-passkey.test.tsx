import { startAuthentication, startRegistration, WebAuthnError } from "@simplewebauthn/browser";
import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { createI18n } from "@/i18n";
import { api } from "@/lib/api";
import { __resetSessionBootstrapForTests } from "@/lib/auth/session-bootstrap";
import { createQueryClient } from "@/lib/query-client";
import { routeTree } from "@/routeTree.gen";
import { useAuthStore } from "@/stores/auth.store";
import { buildAuthUser } from "@/test/auth-fixture";

/**
 * F10-PASSKEY — entrar con contraseña y después passkey. El equipo de la persona
 * es de mentira (`startAuthentication`); lo que se prueba es qué pide la pantalla,
 * qué manda al API y a dónde lleva cada respuesta.
 */
vi.mock("@simplewebauthn/browser", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@simplewebauthn/browser")>()),
  browserSupportsWebAuthn: vi.fn(() => true),
  startAuthentication: vi.fn(),
  startRegistration: vi.fn(),
}));

const deviceMock = vi.mocked(startAuthentication);
const createMock = vi.mocked(startRegistration);
const postSpy = vi.spyOn(api, "post");

const OPTIONS = { challenge: "cmV0bw", allowCredentials: [] };
const STEP = { passkeyRequired: true, challengeToken: "reto-1", options: OPTIONS };
const SIGNED = { id: "cred-1", type: "public-key" };
const demoUser = buildAuthUser();
const SESSION = { accessToken: "jwt-nuevo", expiresIn: 900, user: demoUser };

/** Lo que responde cada ruta del API; un valor con `statusCode` es un rechazo. */
let responses: Record<string, unknown>;

function calls(path: string) {
  return postSpy.mock.calls.filter(([url]) => url === path).map(([, body]) => body);
}

function dismissedPrompt(): WebAuthnError {
  const cause = new Error("cerrado");
  cause.name = "NotAllowedError";
  return new WebAuthnError({
    message: "cerrado",
    code: "ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY",
    cause,
  });
}

async function submitPassword() {
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/login"] }),
  });
  await router.load();
  render(
    <I18nextProvider i18n={createI18n()}>
      <QueryClientProvider client={createQueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </I18nextProvider>,
  );
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText("Email"), "ana@acme.mx");
  await user.type(screen.getByLabelText("Contraseña"), "una password larga");
  await user.click(screen.getByRole("button", { name: "Entrar" }));
  return { user, router };
}

beforeEach(() => {
  vi.clearAllMocks();
  useAuthStore.getState().clearAuth();
  __resetSessionBootstrapForTests();
  responses = {
    "/auth/refresh": { statusCode: 401, message: "", error: "Unauthorized" },
    "/auth/login": STEP,
    "/auth/login/passkey": SESSION,
    "/auth/login/recovery-code": SESSION,
  };
  postSpy.mockImplementation(async (url) => {
    const response = responses[url];
    if (response && typeof response === "object" && "statusCode" in response) {
      throw response;
    }
    return { data: response };
  });
  deviceMock.mockResolvedValue(SIGNED as never);
  createMock.mockResolvedValue(SIGNED as never);
});

describe("Entrar con contraseña y passkey (F10-PASSKEY)", () => {
  it("pide la passkey en cuanto la contraseña es correcta, y con ella abre la sesión", async () => {
    const { router } = await submitPassword();

    await waitFor(() => expect(router.state.location.pathname).toBe("/dashboard"));
    expect(deviceMock).toHaveBeenCalledTimes(1);
    expect(deviceMock).toHaveBeenCalledWith({ optionsJSON: OPTIONS });
    expect(calls("/auth/login/passkey")).toEqual([{ challengeToken: "reto-1", response: SIGNED }]);
    expect(useAuthStore.getState().accessToken).toBe("jwt-nuevo");
  });

  it("mientras falta la passkey no hay sesión, y dice de quién es la que pide", async () => {
    deviceMock.mockReturnValue(new Promise(() => {}));
    const { router } = await submitPassword();

    expect(await screen.findByText("Confirma que eres tú")).toBeInTheDocument();
    expect(screen.getByText(/passkey de ana@acme\.mx/)).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/login");
    expect(useAuthStore.getState().accessToken).toBeNull();
  });

  it("si la persona cierra el cuadro, lo explica y deja repetir con el mismo reto", async () => {
    deviceMock.mockRejectedValueOnce(dismissedPrompt());
    const { user, router } = await submitPassword();

    expect(await screen.findByTestId("second-step-error")).toHaveTextContent("No se completó");
    expect(calls("/auth/login/passkey")).toEqual([]);
    await user.click(screen.getByRole("button", { name: "Usar mi passkey" }));

    await waitFor(() => expect(router.state.location.pathname).toBe("/dashboard"));
    expect(calls("/auth/login")).toHaveLength(1);
  });

  it("una passkey rechazada por el servidor se cuenta ahí mismo", async () => {
    responses["/auth/login/passkey"] = {
      statusCode: 401,
      code: "auth.passkey_invalid",
      message: "No pudimos comprobar tu passkey. Inténtalo de nuevo",
      error: "Unauthorized",
    };
    await submitPassword();

    expect(await screen.findByTestId("second-step-error")).toHaveTextContent(
      "No pudimos comprobar tu passkey",
    );
    expect(useAuthStore.getState().accessToken).toBeNull();
  });

  it("sin la passkey a la mano, entra con un código de respaldo", async () => {
    deviceMock.mockRejectedValueOnce(dismissedPrompt());
    const { user, router } = await submitPassword();
    await screen.findByTestId("second-step-error");

    await user.click(screen.getByRole("button", { name: "Usar un código de respaldo" }));
    expect(screen.queryByTestId("second-step-error")).not.toBeInTheDocument();
    await user.type(screen.getByLabelText("Código de respaldo"), "7k2m-9qxd-4hta");
    await user.click(screen.getByRole("button", { name: "Entrar" }));

    await waitFor(() => expect(router.state.location.pathname).toBe("/dashboard"));
    expect(calls("/auth/login/recovery-code")).toEqual([
      { challengeToken: "reto-1", code: "7k2m-9qxd-4hta" },
    ]);
  });

  it("si el intento venció, vuelve a la contraseña con el motivo y sin la contraseña escrita", async () => {
    responses["/auth/login/passkey"] = {
      statusCode: 400,
      code: "auth.challenge_expired",
      message: "Pasó demasiado tiempo o hubo muchos intentos. Empieza de nuevo",
      error: "Bad Request",
    };
    await submitPassword();

    expect(await screen.findByTestId("login-api-error")).toHaveTextContent("Empieza de nuevo");
    expect(screen.getByLabelText("Email")).toHaveValue("ana@acme.mx");
    expect(screen.getByLabelText("Contraseña")).toHaveValue("");
  });

  it("«Entrar con otra cuenta» regresa a la contraseña aunque el equipo siga esperando", async () => {
    deviceMock.mockReturnValue(new Promise(() => {}));
    const { user } = await submitPassword();
    await user.click(await screen.findByRole("button", { name: "Entrar con otra cuenta" }));

    expect(await screen.findByRole("button", { name: "Entrar" })).toBeInTheDocument();
    expect(screen.queryByTestId("login-api-error")).not.toBeInTheDocument();
  });

  it("quien no tiene passkey entra igual que siempre: el equipo no pregunta nada", async () => {
    responses["/auth/login"] = SESSION;
    const { router } = await submitPassword();

    await waitFor(() => expect(router.state.location.pathname).toBe("/dashboard"));
    expect(deviceMock).not.toHaveBeenCalled();
  });
});

/** F10-PASSKEY-03 — su administrador se la exige y no tiene: la registra para entrar. */
describe("Registrar la passkey al entrar", () => {
  const CREATION = { challenge: "YWx0YQ", rp: { name: "SellPointy" } };
  const CODES = Array.from({ length: 10 }, (_, i) => `AAAA-BBBB-000${i}`);

  beforeEach(() => {
    responses["/auth/login"] = {
      passkeySetupRequired: true,
      challengeToken: "reto-alta",
      options: CREATION,
    };
    responses["/auth/login/new-passkey"] = { ...SESSION, recoveryCodes: CODES };
  });

  async function register(user: ReturnType<typeof userEvent.setup>) {
    await user.type(await screen.findByLabelText("Nombre"), " Mi celular ");
    await user.click(screen.getByRole("button", { name: "Registrar mi passkey" }));
  }

  it("explica qué le piden antes de abrir el cuadro del equipo, y sin nombre no avanza", async () => {
    await submitPassword();

    expect(await screen.findByText("Registra tu passkey")).toBeInTheDocument();
    expect(screen.getByText(/pide que ana@acme\.mx entre con passkey/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Registrar mi passkey" })).toBeDisabled();
    expect(createMock).not.toHaveBeenCalled();
    expect(useAuthStore.getState().accessToken).toBeNull();
  });

  it("la registra, enseña los códigos y no pasa al panel hasta que dice que los guardó", async () => {
    const { user, router } = await submitPassword();
    await register(user);

    const codes = await screen.findByTestId("recovery-codes");
    expect(codes.querySelectorAll("li")).toHaveLength(10);
    expect(createMock).toHaveBeenCalledWith({ optionsJSON: CREATION });
    expect(calls("/auth/login/new-passkey")).toEqual([
      { challengeToken: "reto-alta", name: "Mi celular", response: SIGNED },
    ]);
    expect(router.state.location.pathname).toBe("/login");

    await user.click(screen.getByRole("button", { name: "Ya los guardé" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/dashboard"));
    expect(useAuthStore.getState().accessToken).toBe("jwt-nuevo");
  });

  it("si cierra el cuadro del equipo, lo explica y puede repetir con el mismo reto", async () => {
    createMock.mockRejectedValueOnce(dismissedPrompt());
    const { user } = await submitPassword();
    await register(user);

    expect(await screen.findByTestId("passkey-setup-error")).toHaveTextContent("No se completó");
    await user.click(screen.getByRole("button", { name: "Registrar mi passkey" }));
    expect(await screen.findByTestId("recovery-codes")).toBeInTheDocument();
    expect(calls("/auth/login")).toHaveLength(1);
  });

  it("si el reto venció, vuelve a la contraseña con el motivo", async () => {
    responses["/auth/login/new-passkey"] = {
      statusCode: 400,
      code: "auth.challenge_expired",
      message: "Este paso venció. Vuelve a empezar",
      error: "Bad Request",
    };
    const { user } = await submitPassword();
    await register(user);

    expect(await screen.findByTestId("login-api-error")).toHaveTextContent("Este paso venció");
    expect(screen.getByLabelText("Email")).toHaveValue("ana@acme.mx");
    expect(screen.getByLabelText("Contraseña")).toHaveValue("");
  });

  it("puede volver para entrar con otra cuenta", async () => {
    const { user } = await submitPassword();
    await user.click(await screen.findByRole("button", { name: "Entrar con otra cuenta" }));

    expect(await screen.findByLabelText("Contraseña")).toHaveValue("");
    expect(screen.queryByTestId("login-api-error")).not.toBeInTheDocument();
  });
});
