import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { render, screen } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { createI18n } from "@/i18n";
import * as adminApi from "@/lib/admin/api";
import * as billingApi from "@/lib/billing/api";
import { createQueryClient } from "@/lib/query-client";
import * as siteApi from "@/lib/site/api";
import { routeTree } from "@/routeTree.gen";
import { useAuthStore } from "@/stores/auth.store";
import { buildAuthUser } from "@/test/auth-fixture";

/**
 * F10-PASSKEY-04 — quien administra la plataforma y entró solo con su
 * contraseña no ve una pantalla vacía: ve qué le falta y dónde hacerlo.
 */
vi.mock("@/lib/billing/api", async (importOriginal) => ({
  ...(await importOriginal<typeof billingApi>()),
  getAdminTenants: vi.fn(),
  getPlans: vi.fn().mockResolvedValue([]),
}));
vi.mock("@/lib/admin/api", async (importOriginal) => ({
  ...(await importOriginal<typeof adminApi>()),
  getTenantOverview: vi.fn(),
}));
vi.mock("@/lib/site/api", () => ({ getSiteLeads: vi.fn(), getSiteEventsSummary: vi.fn() }));

const requests = [
  vi.mocked(billingApi.getAdminTenants),
  vi.mocked(adminApi.getTenantOverview),
  vi.mocked(siteApi.getSiteLeads),
  vi.mocked(siteApi.getSiteEventsSummary),
];

async function renderAt(path: string, code: string) {
  for (const mocked of requests) {
    mocked.mockRejectedValue({ statusCode: 403, code, message: "No se puede" });
  }
  useAuthStore
    .getState()
    .setAuth("jwt", buildAuthUser({ permissions: ["tenants:manage"], isPlatformAdmin: true }));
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
}

afterEach(() => {
  useAuthStore.getState().clearAuth();
  vi.clearAllMocks();
});

describe("Backoffice sin passkey (F10-PASSKEY-04)", () => {
  it.each([
    "/admin/tenants",
    "/admin/tenants/11111111-1111-1111-1111-111111111111",
    "/admin/billing",
    "/admin/site/leads",
    "/admin/site/metrics",
  ])("%s dice que falta la passkey y lleva a «Mi perfil»", async (path) => {
    await renderAt(path, "billing.passkey_required");

    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: "Registra una passkey para abrir el backoffice",
      }),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Ir a «Mi perfil»" })).toHaveAttribute(
      "href",
      "/profile",
    );
  });

  it("otro error no habla de la passkey", async () => {
    await renderAt("/admin/tenants", "billing.not_platform_admin");

    await screen.findByRole("heading", { level: 1, name: "Negocios" });
    await vi.waitFor(() => expect(billingApi.getAdminTenants).toHaveBeenCalled());
    expect(screen.queryByTestId("backoffice-needs-passkey")).not.toBeInTheDocument();
  });
});
