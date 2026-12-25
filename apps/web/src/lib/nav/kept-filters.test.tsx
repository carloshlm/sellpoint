import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { createI18n } from "@/i18n";
import * as inventoryApi from "@/lib/inventory/api";
import type { DocumentDetail } from "@/lib/inventory/types";
import { createQueryClient } from "@/lib/query-client";
import * as suppliersApi from "@/lib/suppliers/api";
import { routeTree } from "@/routeTree.gen";
import { type AuthUser, useAuthStore } from "@/stores/auth.store";
import { buildAuthUser } from "@/test/auth-fixture";
import { SUBSCRIPTION_PLUS } from "@/test/subscription-fixture";
import { buildTenantBlock } from "@/test/tenant-fixture";

/**
 * F10-KEEPFILTERS — al regresar, la lista está como la dejaste (Carlos,
 * 2026-12-25). Se prueba con las pantallas de verdad y sin API: los filtros se
 * pintan aunque la consulta falle, y son ellos lo que importa aquí.
 */
vi.mock("@/lib/inventory/api", async (original) => ({
  ...(await original<typeof inventoryApi>()),
  getDocument: vi.fn(),
}));
vi.mock("@/lib/suppliers/api", async (original) => ({
  ...(await original<typeof suppliersApi>()),
  listSuppliers: vi.fn(),
}));

const PERMISSIONS = [
  "pos:sell",
  "pos:quote",
  "pos:view",
  "reports:read",
  "products:read",
  "products:manage",
  "suppliers:read",
  "suppliers:manage",
  "inventory:read",
  "inventory:movement",
  "reception:read",
  "reception:manage",
  "medical_clinic:read",
  "medical_clinic:attend",
  "purchases:read",
  "purchases:manage",
  "expenses:read",
  "expenses:manage",
];

const owner = (overrides: Partial<AuthUser> = {}): AuthUser =>
  buildAuthUser({
    permissions: PERMISSIONS,
    tenant: buildTenantBlock({ usesRestaurant: true, usesPurchaseOrders: true }),
    subscription: {
      ...SUBSCRIPTION_PLUS,
      modules: ["reception", "medical_clinic", "purchases", "expenses", "restaurant"],
    },
    ...overrides,
  });

async function open(path: string) {
  useAuthStore.getState().setAuth("jwt-demo", owner());
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/dashboard", path], initialIndex: 1 }),
  });
  await router.load();
  render(
    <I18nextProvider i18n={createI18n()}>
      <QueryClientProvider client={createQueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </I18nextProvider>,
  );
  await screen.findByRole("navigation", { name: "Navegación principal" });
  return router;
}

type Router = Awaited<ReturnType<typeof open>>;

/** Va a otra pantalla como lo hace un enlace. */
const go = (router: Router, to: string) =>
  act(async () => {
    await router.navigate({ to });
  });
const goBack = async (router: Router, to: string) => {
  act(() => router.history.back());
  await waitFor(() => expect(router.state.location.pathname).toBe(to));
};
const up = async (name: string) => {
  await userEvent.click(await screen.findByRole("link", { name: `Regresar a ${name}` }));
};

const field = async (selector: string) =>
  waitFor(() => {
    const input = document.querySelector<HTMLInputElement>(selector);
    if (input === null) throw new Error(`no está ${selector}`);
    return input;
  });

const buildDocument = (overrides: Partial<DocumentDetail>): DocumentDetail => ({
  id: "d1",
  folio: "ENT-000001",
  type: "entry",
  status: "confirmed",
  warehouse: { id: "w1", name: "Central" },
  reasonCode: "adjustment",
  reference: null,
  reasonNote: null,
  authorizedBy: null,
  linkedWarehouseId: null,
  transferId: null,
  source: null,
  lineCount: 0,
  createdAt: "2026-12-20T19:42:00.000Z",
  createdBy: null,
  confirmedAt: "2026-12-20T19:50:00.000Z",
  canceledAt: null,
  rows: [],
  products: [],
  summary: { lines: 0, products: 0, newLots: 0, errors: 0 },
  ...overrides,
});

const supplier: suppliersApi.Supplier = {
  id: "s1",
  code: "PRV-001",
  name: "Distribuidora del Valle",
  taxId: null,
  contactName: null,
  jobTitle: null,
  phone: null,
  email: null,
  address: null,
  addressLine2: null,
  city: null,
  region: null,
  postalCode: null,
  notes: null,
  attributes: {},
  contacts: [],
  isActive: true,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
};

beforeEach(() => {
  vi.mocked(inventoryApi.getDocument).mockReset();
  vi.mocked(suppliersApi.listSuppliers).mockReset();
  vi.mocked(suppliersApi.listSuppliers).mockImplementation(async ({ page = 1 } = {}) => ({
    rows: [supplier],
    total: 60,
    page,
    pageSize: 20,
  }));
});
afterEach(() => {
  cleanup();
  useAuthStore.getState().clearAuth();
});

/** Cada lista desde la que se abre algo, y por dónde se regresa a ella. */
const LISTS: { list: string; name: string; input: string; child: string }[] = [
  { list: "/suppliers", name: "Proveedores", input: "#supplier-search", child: "/suppliers/new" },
  { list: "/purchases", name: "Compras", input: "#purchases-folio", child: "/purchases/new" },
  {
    list: "/purchase-orders",
    name: "Órdenes de compra",
    input: "#purchase-orders-folio",
    child: "/purchase-orders/new",
  },
  { list: "/expenses", name: "Gastos", input: "#expenses-search", child: "/expenses/new" },
  {
    list: "/reception/customers",
    name: "Registro de cliente",
    input: "#customer-search",
    child: "/reception/customers/new",
  },
  { list: "/pos/quotes", name: "Cotización", input: "#quotes-folio", child: "/pos/quotes/new" },
  {
    list: "/catalog/products",
    name: "Productos",
    input: "#product-search",
    child: "/catalog/products/quick",
  },
  {
    list: "/reports/margins",
    name: "Costo contra precio",
    input: "#margins-search",
    child: "/reports/below-cost",
  },
];

describe("al regresar, la lista está como la dejaste", () => {
  it.each(LISTS)("$list, con la ruta de arriba", async ({ list, name, input, child }) => {
    const router = await open(list);
    await userEvent.type(await field(input), "valle");

    await go(router, child);
    await up(name);

    expect(await field(input)).toHaveValue("valle");
  });

  it.each([
    ...LISTS,
    { list: "/movements/entries", input: "#document-list-folio", child: "/movements/documents/d1" },
    {
      list: "/medical-clinic/records",
      input: "main input[type=search]",
      child: "/medical-clinic/records/r1",
    },
    {
      list: "/reports/out-of-stock",
      input: "#out-of-stock-search",
      child: "/catalog/products",
    },
  ])("$list, con el botón de atrás", async ({ list, input, child }) => {
    const router = await open(list);
    await userEvent.type(await field(input), "valle");

    await go(router, child);
    await goBack(router, list);

    expect(await field(input)).toHaveValue("valle");
  });

  it("también la página en la que ibas", async () => {
    const router = await open("/suppliers");
    await userEvent.type(await field("#supplier-search"), "valle");
    await userEvent.click(await screen.findByRole("button", { name: "Siguiente" }));
    expect(await screen.findByText("Página 2 de 3")).toBeInTheDocument();

    await go(router, "/suppliers/new");
    await up("Proveedores");

    expect(await screen.findByText("Página 2 de 3")).toBeInTheDocument();
    expect(suppliersApi.listSuppliers).toHaveBeenLastCalledWith(
      expect.objectContaining({ query: "valle", page: 2 }),
    );
  });

  it("y un filtro nuevo sigue volviendo a la página 1", async () => {
    const router = await open("/suppliers");
    await userEvent.click(await screen.findByRole("button", { name: "Siguiente" }));
    await go(router, "/suppliers/new");
    await up("Proveedores");
    expect(await screen.findByText("Página 2 de 3")).toBeInTheDocument();

    await userEvent.type(await field("#supplier-search"), "v");

    expect(await screen.findByText("Página 1 de 3")).toBeInTheDocument();
  });

  // De qué lista cuelga un documento solo se sabe al cargarlo: mientras tanto
  // no se suelta nada.
  it("con un detalle que tarda en decir de dónde cuelga", async () => {
    let arrive = (_: DocumentDetail) => {};
    vi.mocked(inventoryApi.getDocument).mockReturnValue(
      new Promise((resolve) => {
        arrive = resolve;
      }),
    );
    const router = await open("/movements/exits");
    await userEvent.type(await field("#document-list-folio"), "SAL-7");
    await go(router, "/movements/documents/d1");

    await act(async () => arrive(buildDocument({ type: "exit", folio: "SAL-000007" })));
    await up("Salidas");

    expect(await field("#document-list-folio")).toHaveValue("SAL-7");
  });
});

describe("lo que no es una caja de búsqueda", () => {
  // La ficha de un producto se abre dentro de su lista, sin cambiar de ruta.
  it("Productos, al subir desde la ficha", async () => {
    const router = await open("/catalog/products");
    await userEvent.type(await field("#product-search"), "leche");

    await act(async () => {
      await router.navigate({ to: "/catalog/products", search: { open: "p1" } });
    });
    await waitFor(() => expect(document.querySelector("#product-search")).toBeNull());
    await goBack(router, "/catalog/products");

    expect(await field("#product-search")).toHaveValue("leche");
  });

  it("Traspasos, la pestaña en la que estabas", async () => {
    vi.mocked(inventoryApi.getDocument).mockResolvedValue(
      buildDocument({ type: "exit", reasonCode: "transfer", folio: "SAL-000007" }),
    );
    const router = await open("/movements/transfers");
    await userEvent.click(await screen.findByRole("tab", { name: /^Cancelados/ }));

    await go(router, "/movements/documents/d1");
    await up("Traspasos");

    expect(await screen.findByRole("tab", { name: /^Cancelados/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  // El aviso del Panel pide los pendientes: lo que diga el enlace manda sobre lo
  // que se haya elegido antes, y al regresar de un gasto sigue ahí.
  it("Gastos, el filtro con el que la abrió un enlace", async () => {
    const router = await open("/expenses");
    await userEvent.selectOptions(await field("#expenses-payment"), "paid");
    await go(router, "/dashboard");

    await act(async () => {
      await router.navigate({ to: "/expenses", search: { paymentStatus: "pending" } });
    });
    expect(await field("#expenses-payment")).toHaveValue("pending");

    await go(router, "/expenses/new");
    await up("Gastos");
    expect(await field("#expenses-payment")).toHaveValue("pending");
  });
});

describe("al entrar de nuevo, la lista empieza limpia", () => {
  const menu = () => within(screen.getByRole("navigation", { name: "Navegación principal" }));

  it("por el menú, aunque vengas de uno de sus detalles", async () => {
    const router = await open("/suppliers");
    await userEvent.type(await field("#supplier-search"), "valle");
    await go(router, "/suppliers/new");

    await userEvent.click(menu().getByRole("link", { name: "Proveedores" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/suppliers"));

    expect(await field("#supplier-search")).toHaveValue("");
  });

  // Buscar en Productos, irse a un reporte y abrir de ahí otra cosa que cuelga
  // de Productos: subir no puede traer la búsqueda de hace rato.
  it("si entre tanto estuviste en otra parte", async () => {
    const router = await open("/catalog/products");
    await userEvent.type(await field("#product-search"), "leche");
    await go(router, "/reports/margins");
    await screen.findByRole("link", { name: "Regresar a Reportes" });
    await go(router, "/catalog/products/quick");

    await up("Productos");

    expect(await field("#product-search")).toHaveValue("");
  });

  it("entradas no hereda lo que buscaste en salidas", async () => {
    const router = await open("/movements/exits");
    await userEvent.type(await field("#document-list-folio"), "SAL-7");

    await go(router, "/movements/entries");

    expect(await field("#document-list-folio")).toHaveValue("");
  });

  it("si entró otra persona en esta pestaña", async () => {
    const router = await open("/reception/customers");
    await userEvent.type(await field("#customer-search"), "María");
    await go(router, "/reception/customers/new");

    act(() => useAuthStore.getState().setAuth("jwt-otro", owner({ id: "otra-persona" })));
    await goBack(router, "/reception/customers");

    expect(await field("#customer-search")).toHaveValue("");
  });
});
