import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { createI18n } from "@/i18n";
import * as adminApi from "@/lib/admin/api";
import * as billingApi from "@/lib/billing/api";
import * as dashboardApi from "@/lib/dashboard/api";
import { createQueryClient } from "@/lib/query-client";
import * as reportsApi from "@/lib/reports/api";
import * as signInsApi from "@/lib/sign-ins/api";
import { routeTree } from "@/routeTree.gen";
import { type AuthUser, useAuthStore } from "@/stores/auth.store";
import { buildAuthUser } from "@/test/auth-fixture";
import { buildTenantBlock } from "@/test/tenant-fixture";
import { findTrail } from "@/test/trail";

/**
 * F9-ADMIN-06..11 — «Negocios» y el expediente de un negocio: la lista, las
 * pestañas por URL, suspender desde el backoffice, activar un módulo, y el
 * dashboard y los reportes apuntados al negocio mirado.
 */
vi.mock("@/lib/billing/api", async (importOriginal) => ({
  ...(await importOriginal<typeof billingApi>()),
  getAdminTenants: vi.fn(),
  getAdminTenantDetail: vi.fn(),
  getPlans: vi.fn().mockResolvedValue([]),
  enableModule: vi.fn(),
  disableModule: vi.fn(),
  updateCustomPrice: vi.fn(),
  switchRestaurant: vi.fn(),
  switchVariants: vi.fn(),
}));
vi.mock("@/lib/admin/api", () => ({
  getTenantOverview: vi.fn(),
  listTenantUsers: vi.fn(),
  suspendTenantUser: vi.fn(),
  reactivateTenantUser: vi.fn(),
  markTenantInternal: vi.fn(),
  unmarkTenantInternal: vi.fn(),
  viewTenantUserAs: vi.fn(),
  resetTenantUserPasskeys: vi.fn(),
  setTenantUserSupport: vi.fn(),
}));
vi.mock("@/lib/sign-ins/api", () => ({ getSignIns: vi.fn() }));
vi.mock("@/lib/dashboard/api", async (importOriginal) => ({
  ...(await importOriginal<typeof dashboardApi>()),
  getDashboardKpis: vi.fn(),
  getDashboardSeries: vi.fn().mockResolvedValue({ byDay: [], byHour: [] }),
  getDashboardProducts: vi.fn().mockResolvedValue({ topSold: [], topProfit: [] }),
  getDashboardInventory: vi.fn().mockResolvedValue({ outOfStock: 0, belowMin: 0, attention: [] }),
  getDashboardPayments: vi.fn().mockResolvedValue({ methods: [] }),
  getDashboardControl: vi.fn().mockResolvedValue({
    cash: {
      shortage: { amount: "10.00", shifts: 1 },
      overage: { amount: "0.00", shifts: 0 },
      closedShifts: 1,
    },
    discounts: { amount: "0.00", tickets: 0, pctOfSales: 0 },
    cancellations: { count: 0, amount: "0.00" },
    range: { from: "2026-03-01", to: "2026-03-15" },
  }),
}));
vi.mock("@/lib/reports/api", async (importOriginal) => ({
  ...(await importOriginal<typeof reportsApi>()),
  getSalesReport: vi.fn(),
  getStockReport: vi.fn(),
  getShiftsReport: vi.fn(),
  getShiftDetail: vi.fn(),
  getTaxReport: vi.fn(),
  getSalesLinesReport: vi.fn(),
  downloadSalesLinesReport: vi.fn(),
  getItemsReport: vi.fn(),
  downloadItemsReport: vi.fn(),
}));
vi.mock("@/lib/warehouses/api", () => ({
  listWarehouses: vi.fn().mockResolvedValue([]),
}));

const mockedTenants = vi.mocked(billingApi.getAdminTenants);
const mockedOverview = vi.mocked(adminApi.getTenantOverview);
const mockedMarkInternal = vi.mocked(adminApi.markTenantInternal);
const mockedUnmarkInternal = vi.mocked(adminApi.unmarkTenantInternal);
const mockedUsers = vi.mocked(adminApi.listTenantUsers);
const mockedSuspend = vi.mocked(adminApi.suspendTenantUser);
const mockedViewAs = vi.mocked(adminApi.viewTenantUserAs);
const mockedSetSupport = vi.mocked(adminApi.setTenantUserSupport);
const mockedSignIns = vi.mocked(signInsApi.getSignIns);
const mockedPasskeyReset = vi.mocked(adminApi.resetTenantUserPasskeys);
const mockedEnable = vi.mocked(billingApi.enableModule);
const mockedCustomPrice = vi.mocked(billingApi.updateCustomPrice);
const mockedSwitch = vi.mocked(billingApi.switchRestaurant);
const mockedSwitchVariants = vi.mocked(billingApi.switchVariants);
const mockedKpis = vi.mocked(dashboardApi.getDashboardKpis);
const mockedControl = vi.mocked(dashboardApi.getDashboardControl);
const mockedSales = vi.mocked(reportsApi.getSalesReport);
const mockedShifts = vi.mocked(reportsApi.getShiftsReport);
const mockedShiftDetail = vi.mocked(reportsApi.getShiftDetail);
const mockedSalesLines = vi.mocked(reportsApi.getSalesLinesReport);
const mockedSalesLinesExport = vi.mocked(reportsApi.downloadSalesLinesReport);
const mockedItems = vi.mocked(reportsApi.getItemsReport);
const mockedItemsExport = vi.mocked(reportsApi.downloadItemsReport);

const demoUser = (isPlatformAdmin: boolean, permissions = ["tenants:manage"]): AuthUser =>
  buildAuthUser({
    email: "admin@example.com",
    firstName: "Carlos",
    lastName: "H",
    permissions,
    isPlatformAdmin,
    tenant: buildTenantBlock({ name: "SellPointy HQ" }),
  });

async function renderEn(path: string, isPlatformAdmin = true, permissions?: string[]) {
  useAuthStore.getState().setAuth("jwt", demoUser(isPlatformAdmin, permissions));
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

const overview: adminApi.TenantOverview = {
  tenant: {
    name: "Acme",
    country: "MX",
    currency: "MXN",
    timezone: "America/Mexico_City",
    onboarded: true,
    businessType: "restaurant",
    usesRestaurant: false,
    usesVariants: false,
  },
  users: { active: 3, invited: 1, suspended: 0 },
  counts: { products: 120, services: 7, subcatalogs: 4, warehouses: 2 },
  subscription: {
    planCode: "plus",
    planName: "Plus",
    status: "active",
    billingCycle: "monthly",
    dueAt: "2026-10-02T06:00:00.000Z",
    customPrice: null,
  },
  modules: [],
  awaitingCertification: [],
  lifecycle: {
    suspendedAt: null,
    suspendedBy: null,
    reason: null,
    suspendedDays: 0,
    retentionYears: null,
    deletableAt: null,
    deletable: false,
  },
  internal: { isInternal: false, reason: null, markedAt: null, markedBy: null },
};

beforeEach(() => {
  mockedTenants.mockResolvedValue({
    tenants: [
      {
        tenantId: "t1",
        tenantName: "Acme",
        country: "MX",
        currency: "MXN",
        planCode: "plus",
        planName: "Plus",
        status: "active",
        billingCycle: "monthly",
        dueAt: "2026-10-02T06:00:00.000Z",
        lastPaymentAt: null,
        timezone: "America/Mexico_City",
        modules: ["reception"],
        charges: [],
        suspendedAt: null,
        businessType: "restaurant",
        isInternal: false,
      },
      {
        tenantId: "t2",
        tenantName: "Bodega Sur",
        country: "MX",
        currency: "MXN",
        planCode: "basic",
        planName: "Basic",
        status: "active",
        billingCycle: "monthly",
        dueAt: "2026-10-02T06:00:00.000Z",
        lastPaymentAt: null,
        timezone: "America/Mexico_City",
        modules: [],
        charges: [],
        // Desactivado el 1 de agosto a las 10:00 en CDMX (15:00 UTC).
        suspendedAt: "2026-08-01T15:00:00.000Z",
        businessType: null,
        isInternal: false,
      },
    ],
    mrrByCurrency: {},
  });
  mockedOverview.mockResolvedValue(overview);
  mockedUsers.mockResolvedValue([
    {
      id: "u2",
      email: "ana@acme.mx",
      firstName: "Ana",
      lastName: "Pérez",
      secondLastName: null,
      status: "active",
      locale: "es",
      defaultWarehouseId: null,
      passkeyCount: 0,
      passkeyRequired: false,
      maxPasskeys: 5,
      isSupport: false,
      trustedDeviceRequired: false,
      roles: [{ id: "r1", name: "Manager", systemKey: "manager" }],
    },
  ]);
  mockedSuspend.mockResolvedValue({
    id: "u2",
    email: "ana@acme.mx",
    firstName: "Ana",
    lastName: "Pérez",
    secondLastName: null,
    status: "suspended",
    locale: "es",
    defaultWarehouseId: null,
    passkeyCount: 0,
    passkeyRequired: false,
    maxPasskeys: 5,
    isSupport: false,
    trustedDeviceRequired: false,
    roles: [],
  });
  mockedEnable.mockResolvedValue(["reception"]);
  mockedKpis.mockResolvedValue({
    today: { total: "30.00", tickets: 1, averageTicket: "30.00", deltaVsLastWeekPct: null },
    month: { total: "30.00", deltaVsPrevMonthPct: null, goal: null, goalPct: null },
    profit: {
      month: null,
      deltaVsPrevMonthPct: null,
      netMonth: null,
      netDeltaVsPrevMonthPct: null,
    },
  });
  mockedSales.mockResolvedValue({ rows: [], totals: [], total: 0, page: 1, pageSize: 20 });
  mockedSalesLines.mockResolvedValue({ rows: [], totals: null, total: 0, page: 1, pageSize: 20 });
  mockedSalesLinesExport.mockResolvedValue(undefined);
});

afterEach(() => {
  useAuthStore.getState().clearAuth();
  vi.clearAllMocks();
});

describe("«Negocios» (F9-ADMIN-06)", () => {
  it("el menú Backoffice tiene «Negocios» y la lista abre el expediente con sus módulos", async () => {
    await renderEn("/admin/tenants");
    const grupo = await screen.findByRole("group", { name: "Backoffice" });
    expect(within(grupo).getByRole("link", { name: "Negocios" })).toHaveAttribute(
      "href",
      "/admin/tenants",
    );
    const fila = await screen.findByTestId("tenant-row-t1");
    expect(within(fila).getByRole("link", { name: "Acme" }).getAttribute("href")).toContain(
      "/admin/tenants/t1",
    );
    expect(within(fila).getByText("Recepción")).toBeInTheDocument();
  });

  /**
   * Carlos, 2026-10-22: «debería verse como otros listados que tienen tabla y
   * buscador, como el catálogo de productos». Título de página y la tabla
   * directa, no una tarjeta con otra tabla adentro.
   */
  it("se ve como los demás listados: título de página y la tabla sin tarjeta", async () => {
    await renderEn("/admin/tenants");
    await screen.findByTestId("tenant-row-t1");

    const titulo = screen.getByRole("heading", { level: 1, name: "Negocios" });
    expect(titulo.closest("[data-slot=card]")).toBeNull();
    expect(screen.getByRole("table").closest("[data-slot=card]")).toBeNull();
    expect(screen.getByLabelText("Buscar negocio")).toBeInTheDocument();
  });

  /**
   * F7-LIFECYCLE-07 — un negocio desactivado se ve tenue y su Estado dice
   * desde cuándo, en el calendario del negocio; el activo, como siempre.
   */
  it("un negocio desactivado va tenue y dice «Desactivado · fecha»; el activo no", async () => {
    await renderEn("/admin/tenants");
    const desactivado = await screen.findByTestId("tenant-row-t2");
    expect(desactivado).toHaveClass("text-muted-foreground");
    expect(within(desactivado).getByText(/Desactivado · 1\/8\/26/)).toBeInTheDocument();
    const activo = screen.getByTestId("tenant-row-t1");
    expect(activo).not.toHaveClass("text-muted-foreground");
    expect(within(activo).queryByText(/Desactivado/)).not.toBeInTheDocument();
    expect(within(activo).getByText("Activo")).toBeInTheDocument();
  });

  it("sin el flag, ni el link ni la página", async () => {
    const router = await renderEn("/admin/tenants", false);
    await waitFor(() => expect(router.state.location.pathname).toBe("/dashboard"));
    expect(screen.queryByRole("link", { name: "Negocios" })).not.toBeInTheDocument();
  });
});

/**
 * F10-BIZTYPE-04 — el tipo de negocio en la lista y en el expediente: sirve
 * para saber a quién ofrecerle un módulo. El filtro junta «Sin tipo» con los
 * que no lo han elegido.
 */
describe("el tipo de negocio en el backoffice (F10-BIZTYPE-04)", () => {
  it("sin filtro: cada fila dice su tipo, y la que no lo eligió dice «Sin tipo»", async () => {
    await renderEn("/admin/tenants");
    const fonda = await screen.findByTestId("tenant-row-t1");
    expect(within(fonda).getByText("Restaurante, bar o fonda")).toBeInTheDocument();
    expect(within(screen.getByTestId("tenant-row-t2")).getByText("Sin tipo")).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "Tipo de negocio" })).toBeInTheDocument();
    expect(screen.getByLabelText("Tipo de negocio")).toHaveValue("");
  });

  it("filtrar por un tipo deja solo los negocios de ese tipo", async () => {
    await renderEn("/admin/tenants");
    await screen.findByTestId("tenant-row-t1");
    const user = userEvent.setup();

    await user.selectOptions(screen.getByLabelText("Tipo de negocio"), "Restaurante, bar o fonda");

    expect(screen.getByTestId("tenant-row-t1")).toBeInTheDocument();
    expect(screen.queryByTestId("tenant-row-t2")).not.toBeInTheDocument();
  });

  it("filtrar por «Sin tipo» deja solo los que no lo han elegido", async () => {
    await renderEn("/admin/tenants");
    await screen.findByTestId("tenant-row-t1");
    const user = userEvent.setup();

    await user.selectOptions(screen.getByLabelText("Tipo de negocio"), "Sin tipo");

    expect(screen.getByTestId("tenant-row-t2")).toBeInTheDocument();
    expect(screen.queryByTestId("tenant-row-t1")).not.toBeInTheDocument();
  });

  it("el Resumen del expediente dice el tipo de negocio", async () => {
    await renderEn("/admin/tenants/t1?tab=overview");
    const resumen = await screen.findByTestId("tenant-overview");
    expect(within(resumen).getByText("Restaurante, bar o fonda")).toBeInTheDocument();
  });

  it("el Resumen de un negocio sin tipo dice «Sin tipo»", async () => {
    mockedOverview.mockResolvedValue({
      ...overview,
      tenant: { ...overview.tenant, businessType: null },
    });
    await renderEn("/admin/tenants/t1?tab=overview");
    const resumen = await screen.findByTestId("tenant-overview");
    expect(within(resumen).getByText("Sin tipo")).toBeInTheDocument();
  });
});

describe("el expediente (F9-ADMIN-07..11)", () => {
  it("Resumen pinta los conteos y cambiar de pestaña cambia la URL", async () => {
    const router = await renderEn("/admin/tenants/t1?tab=overview");
    const resumen = await screen.findByTestId("tenant-overview");
    expect(within(resumen).getByText("120")).toBeInTheDocument();
    expect(within(resumen).getByText("4")).toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(screen.getByRole("tab", { name: "Usuarios" }));
    await waitFor(() => expect(router.state.location.search).toEqual({ tab: "users" }));
  });

  it("Usuarios: Suspender llama al endpoint del negocio de la URL y un 409 se ve", async () => {
    await renderEn("/admin/tenants/t1?tab=users");
    const user = userEvent.setup();
    const fila = await screen.findByTestId("tenant-user-u2");
    mockedSuspend.mockRejectedValueOnce(
      Object.assign(new Error("Es el último administrador activo."), { status: 409 }),
    );
    await user.click(within(fila).getByRole("button", { name: "Suspender" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/último administrador/);
    expect(mockedSuspend).toHaveBeenCalledWith("t1", "u2");
    expect(within(screen.getByTestId("tenant-user-u2")).getByText("Activo")).toBeInTheDocument();
  });

  it("F10-PASSKEY: «Quitar passkeys» pide el motivo y solo sale en quien tiene alguna", async () => {
    const [ana] = (await mockedUsers("t1")) ?? [];
    if (!ana) throw new Error("sin usuarios de prueba");
    mockedUsers.mockResolvedValue([
      { ...ana, passkeyCount: 1 },
      { ...ana, id: "u3", email: "beto@acme.mx" },
    ]);
    mockedPasskeyReset.mockResolvedValue(undefined);
    await renderEn("/admin/tenants/t1");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("tab", { name: "Usuarios" }));

    const row = await screen.findByTestId("tenant-user-u2");
    expect(
      within(screen.getByTestId("tenant-user-u3")).queryByRole("button", {
        name: "Quitar passkeys",
      }),
    ).not.toBeInTheDocument();
    await user.click(within(row).getByRole("button", { name: "Quitar passkeys" }));

    const dialog = await screen.findByTestId("passkey-rescue-dialog");
    const confirm = within(dialog).getByRole("button", { name: "Quitar passkeys" });
    expect(confirm).toBeDisabled();
    await user.type(within(dialog).getByLabelText("Motivo"), "perdió su celular");
    await user.click(confirm);

    await waitFor(() =>
      expect(screen.queryByTestId("passkey-rescue-dialog")).not.toBeInTheDocument(),
    );
    expect(mockedPasskeyReset).toHaveBeenCalledWith("t1", "u2", "perdió su celular");
  });

  describe("El usuario de soporte (F10-SIGNINS-02)", () => {
    const conSoporte = async () => {
      const [ana] = (await mockedUsers("t1")) ?? [];
      if (!ana) throw new Error("sin usuarios de prueba");
      mockedUsers.mockResolvedValue([
        ana,
        { ...ana, id: "u9", firstName: "Sellpointy", lastName: "Soporte", isSupport: true },
      ]);
    };

    it("Usuarios: marcar explica qué deja de ver el negocio; quitar es de un clic", async () => {
      await conSoporte();
      mockedSetSupport.mockResolvedValue(undefined);
      await renderEn("/admin/tenants/t1?tab=users");
      const user = userEvent.setup();
      const ana = await screen.findByTestId("tenant-user-u2");
      const soporte = screen.getByTestId("tenant-user-u9");
      expect(within(ana).queryByText("Soporte de SellPointy")).not.toBeInTheDocument();
      expect(within(soporte).getByText("Soporte de SellPointy")).toBeInTheDocument();

      await user.click(within(ana).getByRole("button", { name: "Marcar como soporte" }));
      const dialog = await screen.findByTestId("support-user-dialog");
      expect(dialog).toHaveTextContent("El negocio deja de ver los inicios de sesión de Ana Pérez");
      expect(dialog).toHaveTextContent("El negocio ya no puede editar a Ana Pérez");
      expect(dialog).toHaveTextContent("Ana Pérez ya no puede abrir el Consultorio Médico");
      expect(mockedSetSupport).not.toHaveBeenCalled();
      await user.click(within(dialog).getByRole("button", { name: "Marcar como soporte" }));
      await waitFor(() =>
        expect(screen.queryByTestId("support-user-dialog")).not.toBeInTheDocument(),
      );
      expect(mockedSetSupport).toHaveBeenLastCalledWith("t1", "u2", true);

      await user.click(within(soporte).getByRole("button", { name: "Quitar de soporte" }));
      await waitFor(() => expect(mockedSetSupport).toHaveBeenLastCalledWith("t1", "u9", false));
    });

    it("Usuarios: si el servidor falla al marcar, el diálogo lo dice y no se cierra", async () => {
      mockedSetSupport.mockRejectedValue({ message: "No encontramos a ese usuario." });
      await renderEn("/admin/tenants/t1?tab=users");
      const user = userEvent.setup();
      const ana = await screen.findByTestId("tenant-user-u2");
      await user.click(within(ana).getByRole("button", { name: "Marcar como soporte" }));
      const dialog = await screen.findByTestId("support-user-dialog");
      await user.click(within(dialog).getByRole("button", { name: "Marcar como soporte" }));
      expect(await within(dialog).findByRole("alert")).toHaveTextContent(
        "No encontramos a ese usuario.",
      );
    });

    it("Inicios de sesión: pide los del negocio mirado, con soporte marcado y sin la nota del cliente", async () => {
      await conSoporte();
      mockedSignIns.mockResolvedValue({
        rows: [
          {
            id: "s1",
            at: "2026-12-24T18:30:00.000Z",
            user: {
              id: "u9",
              name: "Sellpointy Soporte",
              email: "soporte@example.com",
              isSupport: true,
            },
            result: "entered",
            secondStep: null,
            browser: "Chrome",
            os: "macOS",
            deviceName: null,
            ip: "142.112.0.1",
            country: "CA",
          },
        ],
        total: 1,
        page: 1,
        pageSize: 20,
      });
      await renderEn("/admin/tenants/t1");
      const user = userEvent.setup();
      await user.click(await screen.findByRole("tab", { name: "Inicios de sesión" }));

      const row = await screen.findByTestId("sign-in-s1");
      expect(row).toHaveTextContent("Soporte de SellPointy");
      // En la hora del negocio, no en la del operador.
      expect(row).toHaveTextContent("24/12/26 12:30");
      expect(mockedSignIns).toHaveBeenLastCalledWith({ page: 1 }, "/admin/tenants/t1/sign-ins");
      expect(screen.queryByText(/No incluye los accesos/)).not.toBeInTheDocument();

      await user.selectOptions(screen.getByLabelText("Usuario"), "Sellpointy Soporte");
      await waitFor(() =>
        expect(mockedSignIns).toHaveBeenLastCalledWith(
          { page: 1, userId: "u9" },
          "/admin/tenants/t1/sign-ins",
        ),
      );
    });
  });

  describe("Usuarios: Ver como", () => {
    /** La pestaña que abre `window.open`: una ventana de mentira que anota a dónde va. */
    const pestana = () => ({ opener: window, close: vi.fn(), location: { replace: vi.fn() } });
    const abrirDialogo = async () => {
      await renderEn("/admin/tenants/t1?tab=users");
      const user = userEvent.setup();
      const fila = await screen.findByTestId("tenant-user-u2");
      await user.click(within(fila).getByRole("button", { name: "Ver como" }));
      const dialogo = await screen.findByTestId("view-as-dialog");
      const abrir = within(dialogo).getByRole("button", { name: "Abrir la vista" });
      return { user, dialogo, abrir };
    };

    it("pide el motivo y abre la vista en otra pestaña, sin dejarle control sobre esta", async () => {
      const nueva = pestana();
      const open = vi.spyOn(window, "open").mockReturnValue(nueva as unknown as Window);
      mockedViewAs.mockResolvedValueOnce({
        accessToken: "jwt-vista",
        expiresAt: "2026-12-20T12:30:00.000Z",
      });
      const { user, dialogo, abrir } = await abrirDialogo();
      expect(abrir).toBeDisabled();
      // El título del diálogo no se pinta: a quién se va a ver lo dice el texto.
      expect(within(dialogo).getByText(/lo que ve Ana Pérez/)).toBeInTheDocument();

      await user.type(within(dialogo).getByLabelText(/Motivo/), "  No ve sus productos ");
      await user.click(abrir);

      expect(open).toHaveBeenCalledWith("", "_blank");
      expect(mockedViewAs).toHaveBeenCalledWith("t1", "u2", "No ve sus productos");
      await waitFor(() =>
        expect(nueva.location.replace).toHaveBeenCalledWith(
          `${window.location.origin}/view-as#token=jwt-vista`,
        ),
      );
      expect(nueva.opener).toBeNull();
      await waitFor(() => expect(screen.queryByTestId("view-as-dialog")).not.toBeInTheDocument());
      open.mockRestore();
    });

    it("si el servidor lo rechaza, cierra la pestaña vacía y dice por qué", async () => {
      const nueva = pestana();
      const open = vi.spyOn(window, "open").mockReturnValue(nueva as unknown as Window);
      mockedViewAs.mockRejectedValueOnce(
        Object.assign(new Error("Este negocio está desactivado."), { statusCode: 409 }),
      );
      const { user, dialogo, abrir } = await abrirDialogo();

      await user.type(within(dialogo).getByLabelText(/Motivo/), "No ve sus productos");
      await user.click(abrir);

      expect(await within(dialogo).findByRole("alert")).toHaveTextContent(/está desactivado/);
      expect(nueva.close).toHaveBeenCalled();
      expect(nueva.location.replace).not.toHaveBeenCalled();
      open.mockRestore();
    });

    it("si el navegador bloquea la pestaña, lo dice y no pide la vista", async () => {
      mockedViewAs.mockClear();
      const open = vi.spyOn(window, "open").mockReturnValue(null);
      const { user, dialogo, abrir } = await abrirDialogo();

      await user.type(within(dialogo).getByLabelText(/Motivo/), "No ve sus productos");
      await user.click(abrir);

      expect(await within(dialogo).findByRole("alert")).toHaveTextContent(/ventanas emergentes/);
      expect(mockedViewAs).not.toHaveBeenCalled();
      open.mockRestore();
    });
  });

  it("Plan y módulos: activar exige motivo y manda el precio pactado; el 422 se ve", async () => {
    await renderEn("/admin/tenants/t1?tab=plan");
    const user = userEvent.setup();
    const fila = await screen.findByTestId("module-reception");
    const activar = within(fila).getByRole("button", { name: "Activar" });
    expect(activar).toBeDisabled();

    await user.type(screen.getByLabelText(/Motivo/), "deal VIP");
    await user.type(screen.getByLabelText(/Precio pactado/), "1250.00");
    mockedEnable.mockRejectedValueOnce(
      Object.assign(new Error("Un plan sin precio publicado necesita un precio pactado."), {
        status: 422,
      }),
    );
    await user.click(activar);
    expect(mockedEnable).toHaveBeenCalledWith("t1", {
      moduleKey: "reception",
      reason: "deal VIP",
      customPrice: "1250.00",
    });
    expect(await screen.findByRole("alert")).toHaveTextContent(/precio pactado/);
  });

  /**
   * F9-PLANMOD-05 — un módulo que el plan contratado ya incluye se ve como
   * «Incluido» y no tiene botón; el pactado (Recepción) sigue activable; y en
   * un Basic, Compras se ofrece como add-on.
   */
  it("Plan y módulos: un Plus muestra Compras y Gastos incluidos, sin botón; Recepción sigue activable", async () => {
    await renderEn("/admin/tenants/t1?tab=plan");
    const compras = await screen.findByTestId("module-purchases");
    expect(compras).toHaveTextContent("Incluido en el plan Plus");
    expect(within(compras).queryByRole("button")).not.toBeInTheDocument();
    expect(screen.getByTestId("module-expenses")).toHaveTextContent("Incluido");
    expect(
      within(screen.getByTestId("module-reception")).getByRole("button", { name: "Activar" }),
    ).toBeInTheDocument();
  });

  /**
   * F9-CLINIC-NOM024-06 — en producción el Consultorio no se activa hasta tener
   * la certificación: en lugar del botón, dice por qué.
   */
  describe("Plan y módulos: un módulo que espera su certificación", () => {
    it("no ofrece Activar y dice por qué; los demás siguen igual", async () => {
      mockedOverview.mockResolvedValue({
        ...overview,
        awaitingCertification: ["medical_clinic"],
      });
      await renderEn("/admin/tenants/t1?tab=plan");
      const consultorio = await screen.findByTestId("module-medical_clinic");
      expect(consultorio).toHaveTextContent("Inactivo");
      expect(consultorio).toHaveTextContent(
        "No se puede activar todavía: falta la certificación NOM-024.",
      );
      expect(within(consultorio).queryByRole("button")).not.toBeInTheDocument();

      const recepcion = screen.getByTestId("module-reception");
      expect(within(recepcion).getByRole("button", { name: "Activar" })).toBeInTheDocument();
      expect(recepcion).not.toHaveTextContent("certificación");
    });

    it("si ya estaba activo, lo advierte y se puede desactivar", async () => {
      mockedOverview.mockResolvedValue({
        ...overview,
        modules: ["medical_clinic"],
        awaitingCertification: ["medical_clinic"],
      });
      await renderEn("/admin/tenants/t1?tab=plan");
      const user = userEvent.setup();
      const consultorio = await screen.findByTestId("module-medical_clinic");
      expect(consultorio).toHaveTextContent(
        "Falta la certificación NOM-024: desactívalo para que no se use con pacientes.",
      );
      await user.type(screen.getByLabelText(/Motivo/), "Sin certificación");
      expect(within(consultorio).getByRole("button", { name: "Desactivar" })).toBeEnabled();
    });

    it("donde no espera nada (el sandbox), se activa como cualquier otro", async () => {
      await renderEn("/admin/tenants/t1?tab=plan");
      const consultorio = await screen.findByTestId("module-medical_clinic");
      expect(within(consultorio).getByRole("button", { name: "Activar" })).toBeInTheDocument();
      expect(consultorio).not.toHaveTextContent("certificación");
    });
  });

  /**
   * F9-RESTO-02 — el backoffice lista Restaurante con su nombre: incluido en
   * Plus (sin botón) y, en un Pro, ofrecido como add-on sin tocar el plan.
   */
  it("Plan y módulos: Restaurante sale con su nombre e incluido en un Plus, sin botón", async () => {
    await renderEn("/admin/tenants/t1?tab=plan");
    const restaurante = await screen.findByTestId("module-restaurant");
    expect(within(restaurante).getByText("Restaurante")).toBeInTheDocument();
    expect(restaurante).toHaveTextContent("Incluido en el plan Plus");
    expect(within(restaurante).queryByRole("button")).not.toBeInTheDocument();
  });

  it("Plan y módulos: en un Pro, Restaurante se ofrece como add-on", async () => {
    mockedOverview.mockResolvedValue({
      ...overview,
      subscription: { ...overview.subscription, planCode: "pro", planName: "Pro" },
    });
    await renderEn("/admin/tenants/t1?tab=plan");
    const restaurante = await screen.findByTestId("module-restaurant");
    expect(within(restaurante).getByRole("button", { name: "Activar" })).toBeInTheDocument();
  });

  /**
   * F10-VARIANT-01 — el backoffice lista los modelos con su nombre: incluidos
   * en Plus (sin botón) y, en un Pro, ofrecidos como add-on sin tocar el plan.
   */
  it("Plan y módulos: Modelos con tallas y colores sale con su nombre e incluido en un Plus, sin botón", async () => {
    await renderEn("/admin/tenants/t1?tab=plan");
    const modelos = await screen.findByTestId("module-variants");
    expect(within(modelos).getByText("Modelos con tallas y colores")).toBeInTheDocument();
    expect(modelos).toHaveTextContent("Incluido en el plan Plus");
    expect(within(modelos).queryByRole("button")).not.toBeInTheDocument();
  });

  it("Plan y módulos: en un Pro, Modelos con tallas y colores se ofrece como add-on", async () => {
    mockedOverview.mockResolvedValue({
      ...overview,
      subscription: { ...overview.subscription, planCode: "pro", planName: "Pro" },
    });
    await renderEn("/admin/tenants/t1?tab=plan");
    const modelos = await screen.findByTestId("module-variants");
    expect(within(modelos).getByRole("button", { name: "Activar" })).toBeInTheDocument();
  });

  it("Plan y módulos: en un Basic, Compras se ofrece como add-on y Gastos viene incluido", async () => {
    mockedOverview.mockResolvedValue({
      ...overview,
      subscription: { ...overview.subscription, planCode: "basic", planName: "Basic" },
    });
    await renderEn("/admin/tenants/t1?tab=plan");
    const compras = await screen.findByTestId("module-purchases");
    expect(within(compras).getByRole("button", { name: "Activar" })).toBeInTheDocument();
    expect(screen.getByTestId("module-expenses")).toHaveTextContent("Incluido en el plan Basic");
  });

  /**
   * Carlos (2026-11-14): «me debe dejar cambiar el precio pactado sin necesidad
   * de desactivar o activar módulos». Un botón propio, con el mismo motivo.
   */
  it("Plan y módulos: el precio pactado se guarda solo, sin tocar los módulos", async () => {
    mockedOverview.mockResolvedValue({
      ...overview,
      subscription: {
        ...overview.subscription,
        planCode: "premium",
        planName: "Premium",
        customPrice: "500.00",
      },
      modules: ["reception"],
    });
    mockedCustomPrice.mockResolvedValue(undefined);
    await renderEn("/admin/tenants/t1?tab=plan");
    const user = userEvent.setup();
    const guardar = await screen.findByRole("button", { name: "Guardar precio" });
    // Sin cambio y sin motivo no hay nada que guardar.
    expect(guardar).toBeDisabled();

    const precio = screen.getByLabelText(/Precio pactado/);
    await user.clear(precio);
    await user.type(precio, "650");
    expect(guardar).toBeDisabled();
    await user.type(screen.getByLabelText(/Motivo/), "nuevo acuerdo");
    expect(guardar).toBeEnabled();
    await user.click(guardar);

    await waitFor(() =>
      expect(mockedCustomPrice).toHaveBeenCalledWith("t1", {
        customPrice: "650",
        reason: "nuevo acuerdo",
      }),
    );
    expect(mockedEnable).not.toHaveBeenCalled();
    expect(await screen.findByRole("status")).toHaveTextContent("Precio pactado actualizado");
  });

  it("Plan y módulos: un precio que no es un importe no se puede guardar", async () => {
    mockedOverview.mockResolvedValue({
      ...overview,
      subscription: { ...overview.subscription, customPrice: "500.00" },
    });
    await renderEn("/admin/tenants/t1?tab=plan");
    const user = userEvent.setup();
    const guardar = await screen.findByRole("button", { name: "Guardar precio" });

    const precio = screen.getByLabelText(/Precio pactado/);
    await user.clear(precio);
    await user.type(precio, "6.505");
    await user.type(screen.getByLabelText(/Motivo/), "x");

    expect(guardar).toBeDisabled();
  });

  it("Panel: pide el dashboard del negocio mirado, no el propio", async () => {
    await renderEn("/admin/tenants/t1?tab=dashboard");
    await screen.findByTestId("tenant-dashboard");
    await waitFor(() => expect(mockedKpis).toHaveBeenCalledWith("/admin/tenants/t1"));
  });

  it("Panel: lo vendido bajo costo se lee, pero no enlaza al catálogo propio (F10-KPI-02)", async () => {
    // Aunque el administrador tenga permiso de catálogo en SU negocio, el
    // producto es del negocio mirado: un enlace abriría el catálogo equivocado.
    vi.mocked(dashboardApi.getDashboardProducts).mockResolvedValueOnce({
      topSold: [],
      topProfit: [],
      belowCost: [
        {
          itemId: "p9",
          kind: "product",
          sku: "LEC-1L",
          name: "Leche 1L",
          revenue: "50.00",
          cost: "60.00",
          profit: "-10.00",
          marginPct: -20,
        },
      ],
      belowCostCount: 1,
      uncosted: [],
      uncostedCount: 0,
      range: { from: "2026-12-01", to: "2026-12-24" },
    });
    const user = userEvent.setup();
    await renderEn("/admin/tenants/t1?tab=dashboard", true, [
      "tenants:manage",
      "products:read",
      "services:read",
    ]);

    await user.click(
      await screen.findByRole("button", { name: "1 se vendió por debajo de su costo" }),
    );

    expect(screen.getByText("Leche 1L")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Leche 1L" })).not.toBeInTheDocument();
    // `/reports/below-cost` sería el del negocio propio; el del mirado está en su pestaña.
    expect(screen.queryByRole("link", { name: "Ver todos →" })).not.toBeInTheDocument();
  });

  it("Panel: «Control» carga por el espejo y no enlaza a los reportes propios (F10-KPI-15)", async () => {
    // Los reportes del negocio mirado viven en otra pestaña del expediente: un
    // enlace a /reports/... abriría los del negocio propio.
    await renderEn("/admin/tenants/t1?tab=dashboard");

    const titulo = await screen.findByRole("heading", { name: "Control" });
    const tarjeta = titulo.closest("section") as HTMLElement;
    expect(mockedControl).toHaveBeenCalledWith("month", "/admin/tenants/t1");
    expect(await within(tarjeta).findByText("$10.00")).toBeInTheDocument();
    expect(within(tarjeta).getByText("Faltantes de caja").closest("a")).toBeNull();
    expect(within(tarjeta).queryAllByRole("link")).toHaveLength(0);
  });

  it("Panel: los mosaicos de «Inventario» se leen sin enlazar al stock propio (F10-PEND-07)", async () => {
    // `/reports/stock` es el reporte del negocio propio; el del mirado vive en
    // la pestaña Reportes del expediente.
    vi.mocked(dashboardApi.getDashboardInventory).mockResolvedValueOnce({
      outOfStock: 2,
      belowMin: 3,
      inventoryValue: "53853.00",
      attention: [],
    });
    await renderEn("/admin/tenants/t1?tab=dashboard");

    const titulo = await screen.findByRole("heading", { name: "Inventario" });
    const tarjeta = titulo.closest("section") as HTMLElement;
    expect(await within(tarjeta).findByText("$53,853.00")).toBeInTheDocument();
    expect(
      within(tarjeta)
        .getByText(/Agotados/)
        .closest("a"),
    ).toBeNull();
    expect(within(tarjeta).queryAllByRole("link")).toHaveLength(0);
  });

  it("Reportes: pide las ventas del negocio mirado con el prefijo del expediente", async () => {
    await renderEn("/admin/tenants/t1?tab=reports");
    await screen.findByTestId("tenant-reports");
    await waitFor(() =>
      expect(mockedSales).toHaveBeenCalledWith(
        expect.objectContaining({ page: 1 }),
        "/admin/tenants/t1/reports",
      ),
    );
  });
});

/**
 * F9-RESTO-34 — el backoffice enciende las mesas para un negocio en particular
 * («si en un futuro una ferretería me pide habilitar cobro por mesa…»). La
 * fila «Restaurante» gana el interruptor cuando el negocio tiene el módulo,
 * por plan o por pacto; si su tipo no atiende en mesa, un aviso dice que en
 * Mi perfil no se le ofrecen. Cambiarlo pide motivo, como las demás acciones.
 */
describe("las mesas encendidas desde el backoffice (F9-RESTO-34)", () => {
  const ferreteria: adminApi.TenantOverview = {
    ...overview,
    tenant: { ...overview.tenant, name: "Ferretería Norte", businessType: "hardware" },
  };

  it("una ferretería en Plus: el interruptor apagado y el aviso; encenderlo pide motivo", async () => {
    mockedOverview.mockResolvedValue(ferreteria);
    mockedSwitch.mockResolvedValue({ usesRestaurant: true });
    await renderEn("/admin/tenants/t1?tab=plan");
    const user = userEvent.setup();
    const fila = await screen.findByTestId("module-restaurant");
    const interruptor = within(fila).getByRole("checkbox", { name: "Encendido para este negocio" });
    expect(interruptor).not.toBeChecked();
    expect(fila).toHaveTextContent(
      "Su tipo de negocio no ofrece mesas en Mi perfil; puedes encenderlas aquí.",
    );

    await user.click(interruptor);

    // Tocarlo no cambia nada todavía: primero el motivo.
    const dialogo = screen.getByRole("alertdialog", { name: "Encender las mesas y cuentas" });
    const encender = within(dialogo).getByRole("button", { name: "Encender" });
    expect(encender).toBeDisabled();
    expect(mockedSwitch).not.toHaveBeenCalled();
    await user.type(within(dialogo).getByLabelText("Motivo del cambio"), "ok");
    expect(encender).toBeDisabled();
    await user.type(within(dialogo).getByLabelText("Motivo del cambio"), " por teléfono");
    await user.click(encender);

    await waitFor(() =>
      expect(mockedSwitch).toHaveBeenCalledWith("t1", { on: true, reason: "ok por teléfono" }),
    );
    expect(
      await within(fila).findByRole("checkbox", { name: "Encendido para este negocio" }),
    ).toBeChecked();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("un restaurante no lleva el aviso, y apagarlo manda on: false", async () => {
    mockedOverview.mockResolvedValue({
      ...overview,
      tenant: { ...overview.tenant, usesRestaurant: true },
    });
    mockedSwitch.mockResolvedValue({ usesRestaurant: false });
    await renderEn("/admin/tenants/t1?tab=plan");
    const user = userEvent.setup();
    const fila = await screen.findByTestId("module-restaurant");
    const interruptor = within(fila).getByRole("checkbox", { name: "Encendido para este negocio" });
    expect(interruptor).toBeChecked();
    expect(fila).not.toHaveTextContent("no ofrece mesas");

    await user.click(interruptor);
    const dialogo = screen.getByRole("alertdialog", { name: "Apagar las mesas y cuentas" });
    await user.type(within(dialogo).getByLabelText("Motivo del cambio"), "lo pidió la dueña");
    await user.click(within(dialogo).getByRole("button", { name: "Apagar" }));

    await waitFor(() =>
      expect(mockedSwitch).toHaveBeenCalledWith("t1", { on: false, reason: "lo pidió la dueña" }),
    );
    await waitFor(() => expect(interruptor).not.toBeChecked());
  });

  /** Toca el interruptor, escribe el motivo y confirma: el rechazo queda en el diálogo. */
  async function encenderConRechazo(rechazo: Error) {
    mockedOverview.mockResolvedValue(ferreteria);
    mockedSwitch.mockRejectedValue(rechazo);
    await renderEn("/admin/tenants/t1?tab=plan");
    const user = userEvent.setup();
    const fila = await screen.findByTestId("module-restaurant");
    await user.click(within(fila).getByRole("checkbox", { name: "Encendido para este negocio" }));
    const dialogo = screen.getByRole("alertdialog", { name: "Encender las mesas y cuentas" });
    await user.type(within(dialogo).getByLabelText("Motivo del cambio"), "prueba");
    await user.click(within(dialogo).getByRole("button", { name: "Encender" }));
    return { fila, dialogo };
  }

  it("el rechazo del API se ve dentro del diálogo y el interruptor queda como estaba", async () => {
    const { fila, dialogo } = await encenderConRechazo(
      Object.assign(new Error("Escribe el motivo del cambio."), {
        statusCode: 400,
        code: "billing.invalid_body",
      }),
    );

    expect(await within(dialogo).findByRole("alert")).toHaveTextContent(
      "Escribe el motivo del cambio.",
    );
    expect(
      within(fila).getByRole("checkbox", { name: "Encendido para este negocio" }),
    ).not.toBeChecked();
  });

  it("sin el módulo, el 409 le habla al administrador: pactarlo primero en la fila", async () => {
    // El texto del API es el del dueño («Escríbenos para activarlo»): aquí no sirve.
    const { fila, dialogo } = await encenderConRechazo(
      Object.assign(
        new Error("Este módulo no está activo en tu negocio. Escríbenos para activarlo."),
        { statusCode: 409, code: "billing.module_not_enabled" },
      ),
    );

    const aviso = await within(dialogo).findByRole("alert");
    expect(aviso).toHaveTextContent(
      "Este negocio no tiene el módulo Restaurante: no viene en su plan ni lo tiene pactado. Páctalo primero en esta misma fila.",
    );
    expect(aviso).not.toHaveTextContent("Escríbenos");
    expect(
      within(fila).getByRole("checkbox", { name: "Encendido para este negocio" }),
    ).not.toBeChecked();
  });

  const enPro: adminApi.TenantOverview = {
    ...ferreteria,
    subscription: { ...ferreteria.subscription, planCode: "pro", planName: "Pro" },
  };

  it("sin el módulo (un Pro sin pacto) no hay interruptor ni aviso", async () => {
    mockedOverview.mockResolvedValue(enPro);
    await renderEn("/admin/tenants/t1?tab=plan");
    const fila = await screen.findByTestId("module-restaurant");

    expect(within(fila).getByRole("button", { name: "Activar" })).toBeInTheDocument();
    expect(within(fila).queryByRole("checkbox")).not.toBeInTheDocument();
    expect(fila).not.toHaveTextContent("no ofrece mesas");
  });

  it("con el módulo pactado, un Pro también tiene el interruptor", async () => {
    mockedOverview.mockResolvedValue({ ...enPro, modules: ["restaurant"] });
    await renderEn("/admin/tenants/t1?tab=plan");
    const fila = await screen.findByTestId("module-restaurant");

    expect(within(fila).getByRole("button", { name: "Desactivar" })).toBeInTheDocument();
    expect(
      within(fila).getByRole("checkbox", { name: "Encendido para este negocio" }),
    ).not.toBeChecked();
  });
});

/**
 * F10-VARIANT-08 — el backoffice enciende los modelos con tallas y colores para
 * un negocio en particular, con el molde de las mesas (F9-RESTO-34): la fila
 * «Modelos con tallas y colores» gana el interruptor cuando el negocio tiene el
 * módulo, por plan o por pacto; si su tipo no tiene el rasgo `sellsVariants`,
 * un aviso dice que en Mi perfil no se le ofrecen. Cambiarlo pide motivo.
 */
describe("los modelos con variantes encendidos desde el backoffice (F10-VARIANT-08)", () => {
  const AVISO =
    "Su tipo de negocio no ofrece modelos con tallas y colores en Mi perfil; puedes encenderlos aquí.";
  const papeleria: adminApi.TenantOverview = {
    ...overview,
    tenant: { ...overview.tenant, name: "Papelería Centro", businessType: "stationery" },
  };

  it("una papelería en Plus: el interruptor apagado y el aviso; encenderlo pide motivo", async () => {
    mockedOverview.mockResolvedValue(papeleria);
    mockedSwitchVariants.mockResolvedValue({ usesVariants: true });
    await renderEn("/admin/tenants/t1?tab=plan");
    const user = userEvent.setup();
    const fila = await screen.findByTestId("module-variants");
    const interruptor = within(fila).getByRole("checkbox", { name: "Encendido para este negocio" });
    expect(interruptor).not.toBeChecked();
    expect(fila).toHaveTextContent(AVISO);

    await user.click(interruptor);

    const dialogo = screen.getByRole("alertdialog", {
      name: "Encender los modelos con tallas y colores",
    });
    const encender = within(dialogo).getByRole("button", { name: "Encender" });
    expect(encender).toBeDisabled();
    await user.type(within(dialogo).getByLabelText("Motivo del cambio"), "vende por color");
    await user.click(encender);

    await waitFor(() =>
      expect(mockedSwitchVariants).toHaveBeenCalledWith("t1", {
        on: true,
        reason: "vende por color",
      }),
    );
    expect(mockedSwitch).not.toHaveBeenCalled();
    expect(
      await within(fila).findByRole("checkbox", { name: "Encendido para este negocio" }),
    ).toBeChecked();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("una tienda de ropa no lleva el aviso, y apagarlo manda on: false", async () => {
    mockedOverview.mockResolvedValue({
      ...overview,
      tenant: { ...overview.tenant, businessType: "clothing", usesVariants: true },
    });
    mockedSwitchVariants.mockResolvedValue({ usesVariants: false });
    await renderEn("/admin/tenants/t1?tab=plan");
    const user = userEvent.setup();
    const fila = await screen.findByTestId("module-variants");
    const interruptor = within(fila).getByRole("checkbox", { name: "Encendido para este negocio" });
    expect(interruptor).toBeChecked();
    expect(fila).not.toHaveTextContent(AVISO);

    await user.click(interruptor);
    const dialogo = screen.getByRole("alertdialog", {
      name: "Apagar los modelos con tallas y colores",
    });
    await user.type(within(dialogo).getByLabelText("Motivo del cambio"), "lo pidió la dueña");
    await user.click(within(dialogo).getByRole("button", { name: "Apagar" }));

    await waitFor(() =>
      expect(mockedSwitchVariants).toHaveBeenCalledWith("t1", {
        on: false,
        reason: "lo pidió la dueña",
      }),
    );
    await waitFor(() => expect(interruptor).not.toBeChecked());
  });

  it("sin el módulo, el 409 le habla al administrador: pactarlo primero en la fila", async () => {
    mockedOverview.mockResolvedValue(papeleria);
    mockedSwitchVariants.mockRejectedValue(
      Object.assign(
        new Error("Este módulo no está activo en tu negocio. Escríbenos para activarlo."),
        { statusCode: 409, code: "billing.module_not_enabled" },
      ),
    );
    await renderEn("/admin/tenants/t1?tab=plan");
    const user = userEvent.setup();
    const fila = await screen.findByTestId("module-variants");
    await user.click(within(fila).getByRole("checkbox", { name: "Encendido para este negocio" }));
    const dialogo = screen.getByRole("alertdialog", {
      name: "Encender los modelos con tallas y colores",
    });
    await user.type(within(dialogo).getByLabelText("Motivo del cambio"), "prueba");
    await user.click(within(dialogo).getByRole("button", { name: "Encender" }));

    const aviso = await within(dialogo).findByRole("alert");
    expect(aviso).toHaveTextContent(
      "Este negocio no tiene el módulo Modelos con tallas y colores: no viene en su plan ni lo tiene pactado. Páctalo primero en esta misma fila.",
    );
    expect(
      within(fila).getByRole("checkbox", { name: "Encendido para este negocio" }),
    ).not.toBeChecked();
  });

  it("sin el módulo (un Pro sin pacto) no hay interruptor ni aviso; con el pacto, sí", async () => {
    const enPro: adminApi.TenantOverview = {
      ...papeleria,
      subscription: { ...papeleria.subscription, planCode: "pro", planName: "Pro" },
    };
    mockedOverview.mockResolvedValue(enPro);
    await renderEn("/admin/tenants/t1?tab=plan");
    const fila = await screen.findByTestId("module-variants");

    expect(within(fila).getByRole("button", { name: "Activar" })).toBeInTheDocument();
    expect(within(fila).queryByRole("checkbox")).not.toBeInTheDocument();
    expect(fila).not.toHaveTextContent(AVISO);
  });

  it("con el módulo pactado, un Pro también tiene el interruptor", async () => {
    mockedOverview.mockResolvedValue({
      ...papeleria,
      subscription: { ...papeleria.subscription, planCode: "pro", planName: "Pro" },
      modules: ["variants"],
    });
    await renderEn("/admin/tenants/t1?tab=plan");
    const fila = await screen.findByTestId("module-variants");

    expect(within(fila).getByRole("button", { name: "Desactivar" })).toBeInTheDocument();
    expect(
      within(fila).getByRole("checkbox", { name: "Encendido para este negocio" }),
    ).not.toBeChecked();
  });
});

describe("los reportes del expediente no regresan a Reportes", () => {
  /**
   * Los cuatro reportes son los MISMOS componentes que el cliente, pero aquí
   * `/reports` es la app propia del admin, no el hub del negocio mirado: el
   * enlace no va.
   */
  it("ni en Ventas, ni en las de producto y servicio, ni en Inventario, Cierres o Impuestos", async () => {
    mockedShifts.mockResolvedValue({ rows: [], total: 0, page: 1, pageSize: 20 });
    await renderEn("/admin/tenants/t1?tab=reports");
    const pestana = await screen.findByTestId("tenant-reports");
    const user = userEvent.setup();

    for (const [tab, seccion] of [
      [null, "sales-report"],
      ["Ventas por producto", "sales-by-product-report"],
      ["Ventas por servicio", "sales-by-service-report"],
      ["Inventario", "stock-report"],
      ["Cierres de turno", "shifts-report"],
      ["Impuestos", "tax-report"],
    ] as const) {
      if (tab !== null) {
        await user.click(within(pestana).getByRole("tab", { name: tab }));
      }
      const reporte = await within(pestana).findByTestId(seccion);
      expect(within(reporte).getByRole("heading", { level: 1 })).toBeInTheDocument();
      expect(
        within(pestana).queryByRole("link", { name: /volver a reportes|back to reports/i }),
      ).toBeNull();
    }
    // Cuelgan del negocio que se mira, no de los reportes propios (F10-TRAIL).
    expect(
      (await findTrail(screen.getAllByRole("heading", { level: 1 })[0]?.textContent ?? "")).parents,
    ).toEqual([["Negocios", "/admin/tenants"]]);
  });
});

/**
 * Carlos (2026-11-02): «Ventas por producto» y «Ventas por servicio» también
 * van en el expediente, con los datos y el archivo del negocio mirado.
 */
describe("las ventas por producto y por servicio del negocio mirado", () => {
  it("cada pestaña pide sus líneas y baja su archivo con el prefijo del expediente", async () => {
    await renderEn("/admin/tenants/t1?tab=reports");
    const pestana = await screen.findByTestId("tenant-reports");
    const user = userEvent.setup();

    for (const [tab, kind] of [
      ["Ventas por producto", "product"],
      ["Ventas por servicio", "service"],
    ] as const) {
      mockedSalesLines.mockClear();
      mockedSalesLinesExport.mockClear();
      await user.click(within(pestana).getByRole("tab", { name: tab }));
      const reporte = await within(pestana).findByTestId(`sales-by-${kind}-report`);
      await waitFor(() =>
        expect(mockedSalesLines).toHaveBeenCalledWith(
          kind,
          expect.objectContaining({ page: 1 }),
          "/admin/tenants/t1/reports",
        ),
      );
      // Como Ventas: el backoffice no asume «hoy» ni ofrece el almacén del admin.
      expect(mockedSalesLines.mock.calls[0]?.[1]).not.toHaveProperty("from");
      expect(within(reporte).queryByLabelText("Sucursal")).toBeNull();

      await user.click(within(reporte).getByRole("button", { name: "Exportar Excel" }));
      await waitFor(() =>
        expect(mockedSalesLinesExport).toHaveBeenCalledWith(
          kind,
          expect.any(Object),
          "xlsx",
          "/admin/tenants/t1/reports",
        ),
      );
    }
  });
});

/**
 * F10-RPT-04 — «Más vendidos», «Mayor utilidad» y «Vendidos bajo su costo»
 * también van en el expediente, con los datos y el archivo del negocio mirado.
 */
describe("los reportes por artículo del negocio mirado", () => {
  it("cada pestaña pide su vista y baja su archivo con el prefijo del expediente", async () => {
    mockedItems.mockResolvedValue({
      rows: [
        {
          kind: "product",
          itemId: "3f2b9c1e-8d4a-4b6f-9a1c-2e7d5f0a1b3c",
          code: "QUESO-001",
          name: "Queso Oaxaca",
          quantity: "2.5000",
          baseUnit: "kg",
          revenue: "510.00",
          cost: "375.00",
          profit: "135.00",
          margin: 26.5,
        },
      ],
      totals: { revenue: "510.00", cost: "375.00", profit: "135.00", margin: 26.5 },
      total: 1,
      page: 1,
      pageSize: 20,
    });
    await renderEn("/admin/tenants/t1?tab=reports");
    const pestana = await screen.findByTestId("tenant-reports");
    const user = userEvent.setup();

    for (const [tab, view] of [
      ["Más vendidos", "top-sold"],
      ["Mayor utilidad", "top-profit"],
      ["Vendidos bajo su costo", "below-cost"],
    ] as const) {
      mockedItems.mockClear();
      mockedItemsExport.mockClear();
      await user.click(within(pestana).getByRole("tab", { name: tab }));
      const reporte = await within(pestana).findByTestId(`${view}-report`);
      await waitFor(() =>
        expect(mockedItems).toHaveBeenCalledWith(
          expect.objectContaining({ view, page: 1 }),
          "/admin/tenants/t1/reports",
        ),
      );
      // Como Ventas: el backoffice no asume el mes ni ofrece el almacén del admin.
      expect(mockedItems.mock.calls[0]?.[0]).not.toHaveProperty("from");
      expect(within(reporte).queryByLabelText("Sucursal")).toBeNull();
      expect(within(reporte).getByLabelText("Tipo")).toBeInTheDocument();
      // El artículo se lee sin enlazar: `/reports/*` sería la app propia del admin.
      expect((await within(reporte).findByText("Queso Oaxaca")).closest("a")).toBeNull();
      expect(
        within(pestana).queryByRole("link", { name: /volver a reportes|back to reports/i }),
      ).toBeNull();

      await user.click(within(reporte).getByRole("button", { name: "Exportar Excel" }));
      await waitFor(() =>
        expect(mockedItemsExport).toHaveBeenCalledWith(
          expect.objectContaining({ view }),
          "xlsx",
          "/admin/tenants/t1/reports",
        ),
      );
    }
  });
});

describe("los cierres de turno del negocio mirado (F5-SHIFT-05)", () => {
  it("la pestaña «Cierres de turno» pide los turnos con el prefijo del expediente", async () => {
    mockedShifts.mockResolvedValue({ rows: [], total: 0, page: 1, pageSize: 20 });
    await renderEn("/admin/tenants/t1?tab=reports");
    await screen.findByTestId("tenant-reports");
    const user = userEvent.setup();

    await user.click(screen.getByRole("tab", { name: "Cierres de turno" }));

    await screen.findByTestId("shifts-report");
    await waitFor(() =>
      expect(mockedShifts).toHaveBeenCalledWith(
        expect.objectContaining({ status: "closed", page: 1 }),
        "/admin/tenants/t1/reports",
      ),
    );
    // Desde el backoffice no se asume «hoy»: el negocio mirado es otro.
    const enviado = mockedShifts.mock.calls[0]?.[0] ?? {};
    expect(enviado).not.toHaveProperty("from");
    expect(enviado).not.toHaveProperty("to");
  });

  /**
   * F10-CASHMOV-07 — el espejo usa el MISMO componente: soporte ve las
   * entradas y los retiros del negocio mirado, y el detalle de un turno se
   * pide con el prefijo del expediente.
   */
  it("el espejo muestra las entradas y los retiros, y el detalle trae los movimientos", async () => {
    const turno: reportsApi.ShiftRow = {
      id: "cs1",
      folio: "TUR-000007",
      status: "closed",
      warehouse: { id: "w1", name: "Central" },
      openedBy: { id: "u2", name: "Luis Cajero" },
      openedAt: "2026-09-06T14:00:00.000Z",
      closedBy: { id: "u2", name: "Luis Cajero" },
      closedAt: "2026-09-06T22:00:00.000Z",
      salesCount: 0,
      totals: [],
      openingCash: "0",
      cashExpenses: { total: "0", count: 0 },
      calculatedCash: "0.00",
      declaredCash: "0.00",
      cashDifference: "0.00",
      closingNote: null,
      cashIn: "0",
      cashOut: "500.00",
    };
    mockedShifts.mockResolvedValue({ rows: [turno], total: 1, page: 1, pageSize: 20 });
    mockedShiftDetail.mockResolvedValue({
      ...turno,
      sales: [],
      movements: [
        {
          id: "m1",
          type: "out",
          reason: "safe",
          amount: "500.00",
          note: null,
          authorized: false,
          status: "active",
          createdAt: "2026-09-06T17:30:00.000Z",
          createdBy: { id: "u2", name: "Luis Cajero" },
          canceledAt: null,
          canceledBy: null,
          cancelReason: null,
        },
      ],
    });
    await renderEn("/admin/tenants/t1?tab=reports");
    await screen.findByTestId("tenant-reports");
    const user = userEvent.setup();

    await user.click(screen.getByRole("tab", { name: "Cierres de turno" }));
    const reporte = await screen.findByTestId("shifts-report");
    expect(
      await within(reporte).findByRole("columnheader", { name: "Retiros" }),
    ).toBeInTheDocument();
    expect(within(reporte).getByText("−$500.00")).toBeInTheDocument();

    await user.click(within(reporte).getByRole("button", { name: /ver turno/i }));
    const detalle = await within(reporte).findByTestId("shift-detail");
    expect(await within(detalle).findByText("A la caja fuerte")).toBeInTheDocument();
    expect(within(detalle).getByText("Sin código")).toBeInTheDocument();
    expect(mockedShiftDetail).toHaveBeenCalledWith("cs1", "/admin/tenants/t1/reports");
  });
});

describe("el dashboard del cliente no cambia (no-regresión)", () => {
  it("/dashboard sigue pidiendo /reports sin prefijo", async () => {
    useAuthStore
      .getState()
      .setAuth("jwt", { ...demoUser(false), permissions: ["reports:read", "inventory:read"] });
    const router = createRouter({
      routeTree,
      history: createMemoryHistory({ initialEntries: ["/dashboard"] }),
    });
    await router.load();
    render(
      <I18nextProvider i18n={createI18n()}>
        <QueryClientProvider client={createQueryClient()}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </I18nextProvider>,
    );
    await waitFor(() => expect(mockedKpis).toHaveBeenCalled());
    expect(mockedKpis).toHaveBeenCalledWith();
    // F10-KPI-15: «Control» también pide el propio, sin prefijo.
    await waitFor(() => expect(mockedControl).toHaveBeenCalled());
    expect(mockedControl).toHaveBeenCalledWith("month");
  });
});

/**
 * F10-TZADMIN-01 — Carlos (2026-12-18): «yo pienso que los reportes si
 * deberían ir con la zona del negocio y no verla con la zona del backoffice».
 * El admin tiene su negocio en CDMX y el cliente está en Toronto: el mismo
 * instante de las 05:30 UTC es el 18 a las 0:30 para el cliente y el 17 a las
 * 23:30 para el admin. El expediente lo muestra con la hora del cliente, que
 * es la misma con la que el API corta su filtro Desde/Hasta.
 */
describe("el expediente muestra las horas en la zona del negocio mirado (F10-TZADMIN-01)", () => {
  const INSTANTE = "2026-12-18T05:30:00.000Z";
  const HORA_DEL_CLIENTE = /18\/12\/26,? 0?0:30/;
  const HORA_DEL_ADMIN = "23:30";

  beforeEach(() => {
    mockedOverview.mockResolvedValue({
      ...overview,
      tenant: { ...overview.tenant, timezone: "America/Toronto" },
    });
  });

  /** La premisa de cada prueba: la sesión del admin vive en otra zona. */
  function adminEnCdmx() {
    expect(useAuthStore.getState().user?.tenant.timezone).toBe("America/Mexico_City");
  }

  it("Ventas", async () => {
    mockedSales.mockResolvedValue({
      rows: [
        {
          id: "s1",
          folio: "VTA-000042",
          barcode: null,
          createdAt: INSTANTE,
          status: "completed",
          paymentMethod: "cash",
          total: "100.00",
          taxTotal: "0.00",
          warehouseId: "w1",
          warehouse: { id: "w1", name: "Central" },
          seller: { id: "u2", name: "Luis Cajero" },
        },
      ],
      totals: [],
      total: 1,
      page: 1,
      pageSize: 20,
    });
    await renderEn("/admin/tenants/t1?tab=reports");
    adminEnCdmx();
    const reporte = await screen.findByTestId("sales-report");
    const fila = (await within(reporte).findAllByText("VTA-000042"))[0]?.closest("tr");

    expect(fila).toHaveTextContent(HORA_DEL_CLIENTE);
    expect(fila).not.toHaveTextContent(HORA_DEL_ADMIN);
  });

  it("Ventas por producto", async () => {
    mockedSalesLines.mockResolvedValue({
      rows: [
        {
          id: "l1",
          saleId: "s1",
          folio: "VTA-000042",
          createdAt: INSTANTE,
          warehouseId: "w1",
          warehouse: { id: "w1", name: "Central" },
          seller: { id: "u2", name: "Luis Cajero" },
          code: "QUESO-001",
          barcode: null,
          name: "Queso Oaxaca",
          quantity: "1",
          baseUnit: "kg",
          presentation: null,
          unitPrice: "100.00",
          taxAmount: "0.00",
          lineTotal: "100.00",
        },
      ],
      totals: null,
      total: 1,
      page: 1,
      pageSize: 20,
    });
    await renderEn("/admin/tenants/t1?tab=reports");
    adminEnCdmx();
    const pestana = await screen.findByTestId("tenant-reports");
    await userEvent
      .setup()
      .click(within(pestana).getByRole("tab", { name: "Ventas por producto" }));
    const reporte = await within(pestana).findByTestId("sales-by-product-report");
    const fila = (await within(reporte).findAllByText("Queso Oaxaca"))[0]?.closest("tr");

    expect(fila).toHaveTextContent(HORA_DEL_CLIENTE);
    expect(fila).not.toHaveTextContent(HORA_DEL_ADMIN);
  });

  it("Cierres de turno", async () => {
    mockedShifts.mockResolvedValue({
      rows: [
        {
          id: "cs1",
          folio: "TUR-000007",
          status: "closed",
          warehouse: { id: "w1", name: "Central" },
          openedBy: { id: "u2", name: "Luis Cajero" },
          openedAt: "2026-12-17T14:00:00.000Z",
          closedBy: { id: "u2", name: "Luis Cajero" },
          closedAt: INSTANTE,
          salesCount: 0,
          totals: [],
          openingCash: "0",
          cashExpenses: { total: "0", count: 0 },
          calculatedCash: "0.00",
          declaredCash: "0.00",
          cashDifference: "0.00",
          closingNote: null,
          cashIn: "0",
          cashOut: "0",
        },
      ],
      total: 1,
      page: 1,
      pageSize: 20,
    });
    await renderEn("/admin/tenants/t1?tab=reports");
    adminEnCdmx();
    const pestana = await screen.findByTestId("tenant-reports");
    await userEvent.setup().click(within(pestana).getByRole("tab", { name: "Cierres de turno" }));
    const reporte = await within(pestana).findByTestId("shifts-report");
    const fila = (await within(reporte).findAllByText("TUR-000007"))[0]?.closest("tr");

    expect(fila).toHaveTextContent(HORA_DEL_CLIENTE);
    expect(fila).not.toHaveTextContent(HORA_DEL_ADMIN);
  });
});

/**
 * Cuenta interna (Carlos, 2026-12-20): el negocio del backoffice no vence, no
 * recibe correos de cobro y no cuenta en el MRR. Sale en la lista, con su
 * etiqueta, para poder quitarle la marca.
 */
describe("la cuenta interna en el backoffice (2026-12-20)", () => {
  it("en el listado dice «Cuenta interna» y no muestra vencimiento", async () => {
    const listado = await billingApi.getAdminTenants();
    mockedTenants.mockResolvedValue({
      ...listado,
      tenants: listado.tenants.map((fila) =>
        fila.tenantId === "t1" ? { ...fila, isInternal: true } : fila,
      ),
    });

    await renderEn("/admin/tenants");

    const interna = await screen.findByTestId("tenant-row-t1");
    expect(within(interna).getByText("Cuenta interna")).toBeInTheDocument();
    expect(within(interna).queryByText("Activo")).not.toBeInTheDocument();
    expect(within(interna).queryByText(/2026|10\/1|1\/10/)).not.toBeInTheDocument();
  });

  it("marcarla exige motivo y llama al endpoint del negocio de la URL", async () => {
    mockedMarkInternal.mockResolvedValue({
      isInternal: true,
      reason: "Negocio del backoffice",
      markedAt: "2026-12-20T18:00:00.000Z",
      markedBy: { id: "admin-1", name: "Carlos H." },
    });
    await renderEn("/admin/tenants/t1?tab=overview");
    const user = userEvent.setup();
    const tarjeta = await screen.findByTestId("tenant-internal-card");

    await user.click(within(tarjeta).getByRole("button", { name: "Marcar como cuenta interna" }));
    const dialogo = await screen.findByTestId("tenant-internal-dialog");
    const confirmar = within(dialogo).getByRole("button", { name: "Marcar como cuenta interna" });
    await user.type(within(dialogo).getByLabelText("Motivo"), "abc");
    expect(confirmar).toBeDisabled();
    await user.type(within(dialogo).getByLabelText("Motivo"), " del backoffice");
    await user.click(confirmar);

    await waitFor(() =>
      expect(mockedMarkInternal).toHaveBeenCalledWith("t1", "abc del backoffice"),
    );
  });

  it("marcada: dice desde cuándo, por quién y por qué; el plan no muestra vencimiento y se puede quitar", async () => {
    mockedOverview.mockResolvedValue({
      ...overview,
      internal: {
        isInternal: true,
        reason: "Negocio del backoffice",
        markedAt: "2026-12-20T18:00:00.000Z",
        markedBy: { id: "admin-1", name: "Carlos H." },
      },
    });
    mockedUnmarkInternal.mockResolvedValue({
      isInternal: false,
      reason: null,
      markedAt: null,
      markedBy: null,
    });
    await renderEn("/admin/tenants/t1?tab=overview");
    const user = userEvent.setup();
    const tarjeta = await screen.findByTestId("tenant-internal-card");

    expect(
      within(tarjeta).getByText(/Cuenta interna desde el .* por Carlos H\./),
    ).toBeInTheDocument();
    expect(within(tarjeta).getByText("Motivo: Negocio del backoffice")).toBeInTheDocument();
    const resumen = screen.getByTestId("tenant-overview");
    expect(within(resumen).getByText("Plus · Cuenta interna")).toBeInTheDocument();

    await user.click(within(tarjeta).getByRole("button", { name: "Quitar la marca" }));
    const dialogo = await screen.findByTestId("tenant-internal-dialog");
    await user.type(within(dialogo).getByLabelText("Motivo"), "Ya no es nuestro");
    await user.click(within(dialogo).getByRole("button", { name: "Quitar la marca" }));

    await waitFor(() =>
      expect(mockedUnmarkInternal).toHaveBeenCalledWith("t1", "Ya no es nuestro"),
    );
  });

  it("un 409 del API se ve dentro del diálogo", async () => {
    mockedMarkInternal.mockRejectedValue(
      Object.assign(new Error("Este negocio ya es una cuenta interna."), { status: 409 }),
    );
    await renderEn("/admin/tenants/t1?tab=overview");
    const user = userEvent.setup();
    const tarjeta = await screen.findByTestId("tenant-internal-card");

    await user.click(within(tarjeta).getByRole("button", { name: "Marcar como cuenta interna" }));
    const dialogo = await screen.findByTestId("tenant-internal-dialog");
    await user.type(within(dialogo).getByLabelText("Motivo"), "Negocio del backoffice");
    await user.click(within(dialogo).getByRole("button", { name: "Marcar como cuenta interna" }));

    expect(await within(dialogo).findByText(/ya es una cuenta interna/)).toBeInTheDocument();
  });
});
