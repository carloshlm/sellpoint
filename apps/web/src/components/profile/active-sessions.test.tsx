import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { createI18n } from "@/i18n";
import { type ActiveSession, closeOtherSessions, closeSession, getSessions } from "@/lib/auth/api";
import { createQueryClient } from "@/lib/query-client";
import { ActiveSessions } from "./active-sessions";

vi.mock("@/lib/auth/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/api")>()),
  getSessions: vi.fn(),
  closeSession: vi.fn(),
  closeOtherSessions: vi.fn(),
}));

function session(overrides: Partial<ActiveSession> = {}): ActiveSession {
  return {
    familyId: "fam-1",
    createdAt: "2026-08-12T15:30:00.000Z",
    lastUsedAt: "2026-08-14T15:30:00.000Z",
    expiresAt: "2026-08-21T15:30:00.000Z",
    browser: "Chrome",
    os: "Windows",
    deviceName: null,
    ip: null,
    country: null,
    current: false,
    ...overrides,
  };
}

const HERE = session({ familyId: "fam-aqui", current: true });
const PHONE = session({
  familyId: "fam-celular",
  browser: "Safari",
  os: "iPhone",
  deviceName: "Celular de Ana",
  ip: "189.1.2.3",
  country: "MX",
});

async function renderCard(sessions: ActiveSession[]) {
  vi.mocked(getSessions).mockResolvedValue(sessions);
  render(
    <QueryClientProvider client={createQueryClient()}>
      <I18nextProvider i18n={createI18n()}>
        <ActiveSessions />
      </I18nextProvider>
    </QueryClientProvider>,
  );
  return within(await screen.findByTestId("active-sessions")).getAllByRole("listitem");
}

describe("Sesiones activas (F10-SESS)", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("de cada sesión dice navegador, equipo, último uso, cuándo entró, país e IP; nunca su id", async () => {
    const [here, phone] = await renderCard([HERE, PHONE]);

    expect(phone).toHaveTextContent("Safari · iPhone");
    expect(phone).toHaveTextContent("Equipo autorizado: Celular de Ana");
    expect(phone).toHaveTextContent(
      /Último uso: 14 ago 2026.* · Entró: 12 ago 2026.* · Ubicación: México · IP: 189/,
    );
    expect(phone).not.toHaveTextContent("fam-celular");
    expect(phone).not.toHaveTextContent("Esta sesión");
    // De la suya, solo lo que se sabe; y sin botón: se cierra con «Cerrar sesión».
    expect(here).toHaveTextContent("Esta sesión");
    expect(here).not.toHaveTextContent("IP:");
    expect(here).not.toHaveTextContent("Ubicación:");
    expect(within(here as HTMLElement).queryByRole("button")).not.toBeInTheDocument();
  });

  it("una sesión de antes de guardar el navegador lo dice, sin inventarlo", async () => {
    const [old] = await renderCard([session({ browser: null, os: null })]);
    expect(old).toHaveTextContent("Navegador desconocido");
  });

  it("cierra una, con confirmación, y deja las que quedan", async () => {
    vi.mocked(closeSession).mockResolvedValue([HERE]);
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValue(true);
    await renderCard([HERE, PHONE]);
    const button = screen.getByRole("button", { name: "Cerrar la sesión de Safari · iPhone" });

    await userEvent.click(button);
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("Safari · iPhone"));
    expect(closeSession).not.toHaveBeenCalled();
    await userEvent.click(button);

    expect(await screen.findByTestId("sessions-notice")).toHaveTextContent(
      "Cerramos la sesión de Safari · iPhone.",
    );
    expect(closeSession).toHaveBeenCalledWith("fam-celular");
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    // Ya no hay otras que cerrar.
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("«Cerrar las demás» pide confirmación", async () => {
    vi.mocked(closeOtherSessions).mockResolvedValue([HERE]);
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValue(true);
    await renderCard([HERE, PHONE]);
    const button = screen.getByRole("button", { name: "Cerrar las demás sesiones" });

    await userEvent.click(button);
    expect(confirm).toHaveBeenCalledOnce();
    expect(closeOtherSessions).not.toHaveBeenCalled();

    await userEvent.click(button);
    expect(await screen.findByTestId("sessions-notice")).toHaveTextContent(
      "Cerramos las demás sesiones. Solo queda abierta esta.",
    );
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
  });

  it("si ya estaba cerrada, dice el motivo y vuelve a pedir la lista", async () => {
    vi.mocked(closeSession).mockRejectedValue({
      statusCode: 404,
      message: "Esa sesión ya estaba cerrada",
    });
    vi.spyOn(window, "confirm").mockReturnValue(true);
    await renderCard([HERE, PHONE]);
    vi.mocked(getSessions).mockResolvedValue([HERE]);

    await userEvent.click(screen.getByRole("button", { name: /Safari/ }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Esa sesión ya estaba cerrada");
    await vi.waitFor(() => expect(screen.getAllByRole("listitem")).toHaveLength(1));
  });
});
