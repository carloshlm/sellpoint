import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useAuthStore } from "@/stores/auth.store";
import { buildAuthUser } from "@/test/auth-fixture";
import { buildTenantBlock } from "@/test/tenant-fixture";
import { buildWarehouse } from "@/test/warehouse-fixture";
import { createI18n } from "../i18n";
import * as posApi from "../lib/pos/api";
import { createQueryClient } from "../lib/query-client";
import * as rbacApi from "../lib/rbac/api";
import * as reportsApi from "../lib/reports/api";
import * as warehousesApi from "../lib/warehouses/api";
import { routeTree } from "../routeTree.gen";

vi.mock("../lib/reports/api");
vi.mock("../lib/warehouses/api");
vi.mock("../lib/rbac/api");
vi.mock("../lib/pos/api");

const mocked = vi.mocked(reportsApi);

type Movimiento = NonNullable<reportsApi.ShiftDetail["movements"]>[number];

const TURNO: reportsApi.ShiftRow = {
  id: "cs1",
  folio: "TUR-000007",
  status: "closed",
  warehouse: { id: "w1", name: "Central" },
  openedBy: { id: "u2", name: "Luis Cajero" },
  openedAt: "2026-09-06T14:00:00.000Z",
  closedBy: { id: "u2", name: "Luis Cajero" },
  closedAt: "2026-09-06T22:00:00.000Z",
  salesCount: 0,
  totals: [{ method: "cash", total: "0.00", count: 0 }],
  openingCash: "1000",
  cashExpenses: { total: "0", count: 0 },
  cashIn: "200.00",
  cashOut: "500.00",
  calculatedCash: "700.00",
  declaredCash: "700.00",
  cashDifference: "0.00",
  closingNote: "Cuadró al centavo",
};

const movimiento = (overrides: Partial<Movimiento> = {}): Movimiento => ({
  id: "m1",
  type: "out",
  reason: "safe",
  amount: "500.00",
  note: null,
  authorized: true,
  status: "active",
  createdAt: "2026-09-06T17:30:00.000Z",
  createdBy: { id: "u2", name: "Luis Cajero" },
  canceledAt: null,
  canceledBy: null,
  cancelReason: null,
  ...overrides,
});

/** Abre «Cierres de turno», el detalle del único turno, y devuelve su tabla de movimientos. */
async function abrirMovimientos() {
  useAuthStore.getState().setAuth(
    "jwt",
    buildAuthUser({
      permissions: ["reports:read"],
      tenant: buildTenantBlock({ id: "t1", name: "Demo" }),
    }),
  );
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/reports/shifts"] }),
  });
  await router.load();
  render(
    <I18nextProvider i18n={createI18n()}>
      <QueryClientProvider client={createQueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </I18nextProvider>,
  );
  await screen.findByText("Cuadró al centavo");
  await userEvent.setup().click(screen.getByRole("button", { name: /ver turno/i }));
  const detalle = await screen.findByTestId("shift-detail");
  return within(detalle).findByRole("table", { name: "Entradas y retiros de efectivo" });
}

beforeEach(() => {
  vi.clearAllMocks();
  useAuthStore.getState().clearAuth();
  vi.mocked(posApi.listSaleChannels).mockResolvedValue([]);
  vi.mocked(warehousesApi.listWarehouses).mockResolvedValue([
    buildWarehouse({ id: "w1", name: "Central" }),
  ]);
  vi.mocked(rbacApi.listUsers).mockResolvedValue([]);
  mocked.getShiftsReport.mockResolvedValue({ rows: [TURNO], total: 1, page: 1, pageSize: 20 });
});

/**
 * F10-CASHCAT — con el módulo de Gastos, entradas Y retiros llevan categoría
 * (las sembradas guardan su motivo fijo; una propia, `other`). El detalle de
 * «Cierres de turno» dice el nombre de la categoría, no el del motivo que
 * guarda; un movimiento sin categoría sigue con la etiqueta de siempre.
 */
describe("«Cierres de turno»: movimientos con categoría (F10-CASHCAT)", () => {
  it("un retiro con categoría dice su nombre; uno sin categoría, el motivo fijo", async () => {
    mocked.getShiftDetail.mockResolvedValue({
      ...TURNO,
      sales: [],
      movements: [
        movimiento({
          id: "m1",
          reason: "bank_deposit",
          category: { id: "w2", name: "Bolsa al banco" },
        }),
        movimiento({
          id: "m2",
          type: "in",
          reason: "change_fund",
          amount: "200.00",
          category: { id: "e1", name: "Monedas del banco" },
          createdAt: "2026-09-06T16:00:00.000Z",
        }),
        movimiento({ id: "m3", createdAt: "2026-09-06T15:00:00.000Z" }),
      ],
    });

    const tabla = await abrirMovimientos();
    const [retiro, entrada, sinCategoria] = within(tabla).getAllByRole("row").slice(1) as [
      HTMLElement,
      HTMLElement,
      HTMLElement,
    ];
    expect(retiro).toHaveTextContent("Retiro");
    expect(retiro).toHaveTextContent("Bolsa al banco");
    expect(retiro).not.toHaveTextContent("Depósito al banco");
    expect(entrada).toHaveTextContent("Monedas del banco");
    expect(entrada).not.toHaveTextContent("Fondo para cambio");
    expect(sinCategoria).toHaveTextContent("A la caja fuerte");
  });
});
