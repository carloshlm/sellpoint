import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { buildAuthUser } from "@/test/auth-fixture";
import { SUBSCRIPTION_PLUS } from "@/test/subscription-fixture";
import { createI18n } from "../i18n";
import * as dashboardApi from "../lib/dashboard/api";
import * as inventoryApi from "../lib/inventory/api";
import { createQueryClient } from "../lib/query-client";
import { routeTree } from "../routeTree.gen";
import { type AuthUser, useAuthStore } from "../stores/auth.store";

/**
 * El panel mientras carga (Carlos, 2026-12-08: «cuando se entra en el panel
 * tarda en cargar las graficas y cards, mientras muestra la página en
 * blanco»). Cada tarjeta que la persona VA a ver pinta su silueta mientras
 * llega su dato; la que no le toca, ni silueta. Si la consulta falla, la
 * silueta no se queda latiendo: la tarjeta vuelve a no pintarse, como antes.
 *
 * Las promesas del API quedan sin resolver a propósito: es el panel a media
 * carga, el que Carlos veía en blanco.
 */
vi.mock("../lib/dashboard/api", () => ({
  getDashboardKpis: vi.fn(),
  getDashboardSeries: vi.fn(),
  getDashboardProducts: vi.fn(),
  getDashboardInventory: vi.fn(),
  getDashboardPayments: vi.fn(),
  getDashboardControl: vi.fn(),
}));
vi.mock("../lib/inventory/api", () => ({
  listExpiring: vi.fn(),
}));

const mocked = vi.mocked(dashboardApi);
const mockedExpiring = vi.mocked(inventoryApi.listExpiring);

const KPIS: dashboardApi.DashboardKpis = {
  today: { total: "1000", tickets: 4, averageTicket: "250", deltaVsLastWeekPct: -14 },
  month: { total: "50000", deltaVsPrevMonthPct: 5, goal: null, goalPct: null },
  profit: {
    month: "12000",
    deltaVsPrevMonthPct: null,
    netMonth: null,
    netDeltaVsPrevMonthPct: null,
  },
};

const SERIES: dashboardApi.DashboardSeries = {
  byDay: [{ day: 1, current: "100", previous: "80" }],
  byHour: Array.from({ length: 24 }, (_, hour) => ({ hour, total: hour === 11 ? "200" : "0" })),
};

const PRODUCTS: dashboardApi.DashboardProducts = { topSold: [], topProfit: [] };

const INVENTORY: dashboardApi.DashboardInventory = {
  outOfStock: 0,
  belowMin: 0,
  inventoryValue: "1000",
  attention: [],
};

const PAYMENTS: dashboardApi.DashboardPayments = {
  methods: [{ method: "cash", total: "1000", pct: 100 }],
};

const CONTROL: dashboardApi.DashboardControl = {
  cash: {
    shortage: { amount: "0.00", shifts: 0 },
    overage: { amount: "0.00", shifts: 0 },
    closedShifts: 0,
  },
  discounts: { amount: "0.00", tickets: 0, pctOfSales: null },
  cancellations: { count: 0, amount: "0.00" },
  range: { from: "2026-03-01", to: "2026-03-15" },
};

/** Una respuesta del API que no llega nunca: el panel a media carga. */
const pendiente = <T,>() => new Promise<T>(() => {});

/** Una respuesta que llega cuando la prueba lo decide. */
function diferida<T>() {
  let resolver!: (valor: T) => void;
  const promesa = new Promise<T>((resolve) => {
    resolver = resolve;
  });
  return { promesa, resolver };
}

/** El 404 de un API anterior: un 4xx no se reintenta, así que falla de una vez. */
const NO_EXISTE = { statusCode: 404, message: "Not Found", code: "not_found" };

/** Las siluetas del panel, en el orden en que aparecen en la pantalla. */
const ESQUELETOS = [
  "kpi-row-skeleton",
  "sales-charts-skeleton",
  "control-card-skeleton",
  "top-products-skeleton",
  "inventory-widgets-skeleton",
  "payment-donut-skeleton",
] as const;

const demoUser = (permissions: string[], modules: string[] = []): AuthUser =>
  buildAuthUser({
    permissions,
    ...(modules.length > 0 && {
      subscription: { ...SUBSCRIPTION_PLUS, modules: modules as never },
    }),
  });

async function renderDashboard(
  permissions: string[] = ["reports:read", "inventory:read"],
  modules: string[] = [],
) {
  useAuthStore.getState().setAuth("jwt-demo", demoUser(permissions, modules));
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
  await screen.findByTestId("dashboard-title");
}

/** Los `data-testid` de lo que está cargando ahora mismo, en orden de pantalla. */
function ocupados(): (string | null)[] {
  return [...document.querySelectorAll('[aria-busy="true"]')].map((nodo) =>
    nodo.getAttribute("data-testid"),
  );
}

/** Todo el panel a media carga: ninguna respuesta llega. */
function todoPendiente() {
  mocked.getDashboardKpis.mockReturnValue(pendiente());
  mocked.getDashboardSeries.mockReturnValue(pendiente());
  mocked.getDashboardProducts.mockReturnValue(pendiente());
  mocked.getDashboardInventory.mockReturnValue(pendiente());
  mocked.getDashboardPayments.mockReturnValue(pendiente());
  mocked.getDashboardControl.mockReturnValue(pendiente());
  mockedExpiring.mockReturnValue(pendiente());
}

beforeEach(() => {
  for (const fn of Object.values(mocked)) {
    fn.mockReset();
  }
  mockedExpiring.mockReset();
  mocked.getDashboardKpis.mockResolvedValue(KPIS);
  mocked.getDashboardSeries.mockResolvedValue(SERIES);
  mocked.getDashboardProducts.mockResolvedValue(PRODUCTS);
  mocked.getDashboardInventory.mockResolvedValue(INVENTORY);
  mocked.getDashboardPayments.mockResolvedValue(PAYMENTS);
  mocked.getDashboardControl.mockResolvedValue(CONTROL);
  mockedExpiring.mockResolvedValue([]);
});

afterEach(() => {
  useAuthStore.getState().clearAuth();
});

describe("el panel mientras carga: una silueta por tarjeta", () => {
  it("la dueña ve la silueta de cada tarjeta suya, ocupada y con «Cargando…» para el lector", async () => {
    todoPendiente();
    await renderDashboard();

    for (const id of ESQUELETOS) {
      const esqueleto = await screen.findByTestId(id);
      expect(esqueleto).toHaveAttribute("aria-busy", "true");
      expect(within(esqueleto).getByText("Cargando…")).toHaveClass("sr-only");
      // Sin `role="status"`: seis tarjetas no anuncian seis «Cargando…».
      expect(within(esqueleto).queryByRole("status")).not.toBeInTheDocument();
    }
    // Y nada más está ocupado: los avisos y «Próximos a vencer» solo aparecen
    // cuando hay algo que decir, así que no tienen silueta.
    expect(ocupados()).toEqual([...ESQUELETOS]);
    expect(screen.queryByRole("list", { name: "Avisos" })).not.toBeInTheDocument();
    expect(screen.queryByTestId("expiring-card")).not.toBeInTheDocument();
  });

  it("los recuadros de las siluetas están escondidos del lector de pantalla", async () => {
    todoPendiente();
    await renderDashboard();
    await screen.findByTestId("payment-donut-skeleton");

    for (const id of ESQUELETOS) {
      const recuadros = screen.getByTestId(id).querySelectorAll('[data-slot="skeleton"]');
      expect(recuadros.length).toBeGreaterThan(0);
      for (const recuadro of recuadros) {
        expect(recuadro).toHaveAttribute("aria-hidden", "true");
      }
    }
  });

  it("la silueta de los KPIs usa la rejilla de la fila: sin Gastos, cuatro mosaicos", async () => {
    todoPendiente();
    await renderDashboard();
    const fila = await screen.findByTestId("kpi-row-skeleton");
    expect(fila).toHaveClass("grid", "gap-3", "sm:grid-cols-2", "xl:grid-cols-4");
    expect(fila.querySelectorAll('[data-slot="kpi-skeleton-tile"]')).toHaveLength(4);
  });

  it("con el módulo de Gastos, la silueta de los KPIs trae el quinto mosaico", async () => {
    todoPendiente();
    await renderDashboard(["reports:read", "inventory:read"], ["expenses"]);
    const fila = await screen.findByTestId("kpi-row-skeleton");
    expect(fila).toHaveClass("grid", "gap-3", "sm:grid-cols-2", "xl:grid-cols-5");
    expect(fila.querySelectorAll('[data-slot="kpi-skeleton-tile"]')).toHaveLength(5);
  });

  it("al llegar los datos, cada silueta deja su lugar a la tarjeta", async () => {
    const kpis = diferida<dashboardApi.DashboardKpis>();
    mocked.getDashboardKpis.mockReturnValue(kpis.promesa);
    await renderDashboard();
    const silueta = await screen.findByTestId("kpi-row-skeleton");

    kpis.resolver(KPIS);

    expect(await screen.findByText("Ventas de hoy")).toBeInTheDocument();
    expect(silueta).not.toBeInTheDocument();
    // Las demás ya llegaron: el panel completo no deja nada ocupado.
    await waitFor(() => {
      expect(ocupados()).toEqual([]);
    });
    expect(screen.getByText("Métodos de pago")).toBeInTheDocument();
    expect(screen.getByText("Ventas: mes actual vs anterior")).toBeInTheDocument();
  });
});

describe("sin permiso, sin silueta", () => {
  it("sin reports:read solo carga el inventario: ni tarjetas de dinero ni sus siluetas", async () => {
    todoPendiente();
    await renderDashboard(["inventory:read"]);

    expect(await screen.findByTestId("inventory-widgets-skeleton")).toHaveAttribute(
      "aria-busy",
      "true",
    );
    // El respaldo del `Suspense` de las gráficas tiene su propia prueba
    // (`skeletons.test.tsx`): aquí el código perezoso puede llegar antes.
    expect(ocupados()).toEqual(["inventory-widgets-skeleton"]);
    expect(mocked.getDashboardKpis).not.toHaveBeenCalled();
  });

  it("sin inventory:read, el inventario no tiene silueta y las de dinero sí", async () => {
    todoPendiente();
    await renderDashboard(["reports:read"]);

    await screen.findByTestId("payment-donut-skeleton");
    expect(screen.queryByTestId("inventory-widgets-skeleton")).not.toBeInTheDocument();
    expect(ocupados()).toEqual(ESQUELETOS.filter((id) => id !== "inventory-widgets-skeleton"));
    expect(mocked.getDashboardInventory).not.toHaveBeenCalled();
  });

  it("el cajero, sin reportes ni inventario, no ve las siluetas de las tarjetas: solo la de su turno", async () => {
    todoPendiente();
    await renderDashboard(["pos:sell"]);

    expect(await screen.findByTestId("seller-panel")).toBeInTheDocument();
    // Su turno todavía no responde: «Tu turno» lleva su propia silueta
    // (Carlos, 2026-12-08), y es lo único ocupado del panel.
    expect(ocupados()).toEqual(["seller-panel"]);
    for (const id of ESQUELETOS) {
      expect(screen.queryByTestId(id)).not.toBeInTheDocument();
    }
  });
});

describe("si una consulta falla, su silueta no se queda latiendo", () => {
  const CASOS = [
    {
      tarjeta: "la fila de KPIs",
      falla: () => mocked.getDashboardKpis.mockRejectedValue(NO_EXISTE),
      id: "kpi-row-skeleton",
      texto: "Ventas de hoy",
    },
    {
      tarjeta: "la serie de las gráficas",
      falla: () => mocked.getDashboardSeries.mockRejectedValue(NO_EXISTE),
      id: "sales-charts-skeleton",
      texto: "Ventas: mes actual vs anterior",
    },
    {
      tarjeta: "la tarjeta «Control»",
      falla: () => mocked.getDashboardControl.mockRejectedValue(NO_EXISTE),
      id: "control-card-skeleton",
      texto: "Control",
    },
    {
      tarjeta: "la lista de más vendidos",
      falla: () => mocked.getDashboardProducts.mockRejectedValue(NO_EXISTE),
      id: "top-products-skeleton",
      texto: "Más vendidos",
    },
    {
      tarjeta: "el inventario",
      falla: () => mocked.getDashboardInventory.mockRejectedValue(NO_EXISTE),
      id: "inventory-widgets-skeleton",
      texto: "Inventario",
    },
    {
      tarjeta: "el donut de pagos",
      falla: () => mocked.getDashboardPayments.mockRejectedValue(NO_EXISTE),
      id: "payment-donut-skeleton",
      texto: "Métodos de pago",
    },
  ];

  for (const { tarjeta, falla, id, texto } of CASOS) {
    it(`si falla ${tarjeta}, ni silueta ni tarjeta: como antes`, async () => {
      falla();
      await renderDashboard();

      // Las demás tarjetas llegaron: el panel ya terminó de cargar.
      await waitFor(() => {
        expect(ocupados()).toEqual([]);
      });
      expect(screen.queryByTestId(id)).not.toBeInTheDocument();
      // Dentro de `main`: el menú también dice «Inventario».
      expect(
        within(screen.getByRole("main")).queryByText(texto, { exact: true }),
      ).not.toBeInTheDocument();
    });
  }
});
