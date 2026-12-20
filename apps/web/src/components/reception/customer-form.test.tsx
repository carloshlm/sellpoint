import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { createI18n } from "@/i18n";
import { createQueryClient } from "@/lib/query-client";
import * as receptionApi from "@/lib/reception/api";
import { routeTree } from "@/routeTree.gen";
import { type AuthUser, useAuthStore } from "@/stores/auth.store";
import { buildAuthUser } from "@/test/auth-fixture";
import { SUBSCRIPTION_PLUS } from "@/test/subscription-fixture";
import { buildTenantBlock } from "@/test/tenant-fixture";

/**
 * F10-SEC2 lote 6 (r2-5) — el formulario de clientes aplica los mismos topes
 * de largo que el API (`upsert-customer.dto.ts`): nombres 120, correo 254 y
 * notas 2,000. El API ya rechazaba lo de más; sin el tope en el campo, quien
 * pegaba un texto largo recibía un error que no explicaba nada.
 */
vi.mock("@/lib/reception/api", () => ({
  listCustomers: vi.fn(),
  getCustomer: vi.fn(),
  createCustomer: vi.fn(),
  updateCustomer: vi.fn(),
  removeCustomer: vi.fn(),
  listTurns: vi.fn(),
  createTurn: vi.fn(),
  attendTurn: vi.fn(),
  waitTurn: vi.fn(),
  printTurnTicket: vi.fn().mockResolvedValue(undefined),
}));
const mocked = vi.mocked(receptionApi);

// México pide los dos apellidos, así que se dibujan los cinco campos de texto.
const demoUser = (): AuthUser =>
  buildAuthUser({
    permissions: ["reception:read", "reception:manage"],
    subscription: { ...SUBSCRIPTION_PLUS, modules: ["reception"] },
    tenant: buildTenantBlock({ country: "MX" }),
  });

async function renderAlta() {
  useAuthStore.getState().setAuth("jwt-demo", demoUser());
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/reception/customers/new"] }),
  });
  await router.load();
  render(
    <I18nextProvider i18n={createI18n()}>
      <QueryClientProvider client={createQueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </I18nextProvider>,
  );
}

beforeEach(() => {
  mocked.listCustomers.mockResolvedValue({ rows: [], total: 0, page: 1, pageSize: 20 });
});

afterEach(() => {
  useAuthStore.getState().clearAuth();
  vi.clearAllMocks();
});

describe("topes de largo del formulario de clientes (F10-SEC2 lote 6)", () => {
  it("cada campo de texto lleva el tope del API", async () => {
    await renderAlta();

    expect(await screen.findByLabelText("Nombre")).toHaveAttribute("maxLength", "120");
    expect(screen.getByLabelText("Apellido paterno")).toHaveAttribute("maxLength", "120");
    expect(screen.getByLabelText("Apellido materno (opcional)")).toHaveAttribute(
      "maxLength",
      "120",
    );
    expect(screen.getByLabelText("Correo")).toHaveAttribute("maxLength", "254");
    expect(screen.getByLabelText("Notas")).toHaveAttribute("maxLength", "2000");
  });

  it("un nombre pegado de 121 caracteres se queda en 120", async () => {
    await renderAlta();
    const user = userEvent.setup();
    const nombre = await screen.findByLabelText("Nombre");

    await user.click(nombre);
    await user.paste("a".repeat(121));

    expect(nombre).toHaveValue("a".repeat(120));
  });
});
