import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { createI18n } from "@/i18n";
import * as devicesApi from "@/lib/devices/api";
import { createQueryClient } from "@/lib/query-client";
import { routeTree } from "@/routeTree.gen";
import { useAuthStore } from "@/stores/auth.store";
import { buildAuthUser } from "@/test/auth-fixture";

vi.mock("@/lib/devices/api", () => ({
  getTrustedDevices: vi.fn(),
  authorizeThisDevice: vi.fn(),
  approveDevice: vi.fn(),
  renameDevice: vi.fn(),
  removeDevice: vi.fn(),
}));

const mocked = vi.mocked(devicesApi);

const TILL: devicesApi.TrustedDevice = {
  id: "d1",
  name: "Caja 1",
  browser: "Chrome",
  os: "Windows",
  authorizedAt: "2026-12-20T15:00:00.000Z",
  authorizedBy: "Ana Pérez",
  lastUsedAt: null,
  lastUsedBy: null,
  current: false,
};
const REQUEST: devicesApi.DeviceRequest = {
  id: "r1",
  code: "0427",
  browser: "Safari",
  os: "iPhone",
  requestedAt: "2026-12-22T15:00:00.000Z",
  requestedBy: "Luis Mora",
};

async function open({
  permissions = ["users:read", "users:manage"],
  modules = ["trusted_devices" as const],
}: {
  permissions?: string[];
  modules?: "trusted_devices"[];
} = {}) {
  const subscription = { ...buildAuthUser().subscription, modules };
  useAuthStore.getState().setAuth("jwt-demo", buildAuthUser({ permissions, subscription }));
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/system/devices"] }),
  });
  await router.load();
  render(
    <I18nextProvider i18n={createI18n()}>
      <QueryClientProvider client={createQueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </I18nextProvider>,
  );
  return userEvent.setup();
}

const navLink = () => screen.queryByRole("link", { name: "Equipos autorizados" });

describe("Sistema → Equipos autorizados (F10-PASSKEY-05)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.getState().clearAuth();
    mocked.getTrustedDevices.mockResolvedValue({ devices: [TILL], requests: [REQUEST] });
  });

  it("autoriza el equipo en el que está, con su nombre, y el botón desaparece", async () => {
    mocked.authorizeThisDevice.mockResolvedValue({
      devices: [TILL, { ...TILL, id: "d2", name: "Caja 2", current: true }],
      requests: [],
    });
    const user = await open();
    await user.click(await screen.findByRole("button", { name: "Autorizar este equipo" }));
    const dialog = await screen.findByRole("dialog");
    const submit = within(dialog).getByRole("button", { name: "Autorizar" });
    expect(submit).toBeDisabled();
    await user.type(within(dialog).getByLabelText("Nombre del equipo"), " Caja 2 ");
    await user.click(submit);

    expect(await screen.findByTestId("devices-notice")).toHaveTextContent("Caja 2");
    expect(mocked.authorizeThisDevice).toHaveBeenCalledWith("Caja 2", expect.anything());
    expect(within(screen.getByTestId("device-d2")).getByText("Este equipo")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Autorizar este equipo" })).not.toBeInTheDocument();
  });

  it("aprueba una solicitud comparando el código, y deja de estar en espera", async () => {
    mocked.approveDevice.mockResolvedValue({
      devices: [TILL, { ...TILL, id: "r1", name: "Celular de Luis" }],
      requests: [],
    });
    const user = await open();
    const requests = await screen.findByTestId("device-requests");
    expect(within(requests).getByText("0427")).toBeInTheDocument();
    expect(within(requests).getByText("Luis Mora")).toBeInTheDocument();

    await user.click(within(requests).getByRole("button", { name: "Aprobar" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/¿Luis Mora ve el código 0427/)).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText("Nombre del equipo"), "Celular de Luis");
    await user.click(within(dialog).getByRole("button", { name: "Autorizar" }));

    await waitFor(() => expect(screen.queryByTestId("device-requests")).not.toBeInTheDocument());
    expect(mocked.approveDevice).toHaveBeenCalledWith("r1", "Celular de Luis");
  });

  it("rechaza una solicitud y quita un equipo, diciendo antes qué pasa", async () => {
    mocked.removeDevice
      .mockResolvedValueOnce({ devices: [TILL], requests: [] })
      .mockResolvedValueOnce({ devices: [], requests: [] });
    const user = await open();
    await user.click(await screen.findByRole("button", { name: "Rechazar" }));
    let dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/pídele que cambie su contraseña/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Rechazar" }));
    expect(await screen.findByTestId("devices-notice")).toHaveTextContent("Rechazaste");

    await user.click(
      within(screen.getByTestId("device-d1")).getByRole("button", { name: "Quitar" }),
    );
    dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByText(/Se cierran las sesiones abiertas en «Caja 1»/),
    ).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Quitar" }));
    expect(await screen.findByText(/Todavía no hay equipos autorizados/)).toBeInTheDocument();
    expect(mocked.removeDevice.mock.calls.map(([id]) => id)).toEqual(["r1", "d1"]);
  });

  it("cambia el nombre, y si alguien ya quitó el equipo dice por qué no pudo y actualiza la lista", async () => {
    mocked.renameDevice.mockRejectedValue({
      statusCode: 404,
      code: "auth.device_not_found",
      message: "Ese equipo ya no está en la lista",
    });
    const user = await open();
    await user.click(await screen.findByRole("button", { name: "Cambiar nombre" }));
    const dialog = await screen.findByRole("dialog");
    const name = within(dialog).getByLabelText("Nombre del equipo");
    expect(name).toHaveValue("Caja 1");
    await user.clear(name);
    await user.type(name, "Mostrador");
    await user.click(within(dialog).getByRole("button", { name: "Guardar" }));

    expect(await within(dialog).findByRole("alert")).toHaveTextContent("ya no está en la lista");
    expect(mocked.renameDevice).toHaveBeenCalledWith("d1", "Mostrador");
    await waitFor(() => expect(mocked.getTrustedDevices).toHaveBeenCalledTimes(2));
  });

  it("sin el módulo no pide nada ni sale en el menú; quien no administra usuarios tampoco la ve", async () => {
    await open({ modules: [] });
    expect(await screen.findByTestId("devices-gate")).toHaveTextContent("desde el plan Pro");
    expect(navLink()).not.toBeInTheDocument();
    expect(mocked.getTrustedDevices).not.toHaveBeenCalled();
  });

  it("con el módulo sale en el menú solo a quien administra usuarios", async () => {
    await open({ permissions: ["users:read"] });
    expect(await screen.findByRole("link", { name: "Usuarios" })).toBeInTheDocument();
    expect(navLink()).not.toBeInTheDocument();
    expect(mocked.getTrustedDevices).not.toHaveBeenCalled();
  });
});
