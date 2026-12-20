import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { KardexTab } from "@/components/inventory/kardex-tab";
import { StockTab } from "@/components/inventory/stock-tab";
import type { StockRow } from "@/lib/inventory/kardex-api";
import { buildAuthUser } from "@/test/auth-fixture";
import { SUBSCRIPTION_PLUS } from "@/test/subscription-fixture";
import { buildTenantBlock } from "@/test/tenant-fixture";
import { buildWarehouse } from "@/test/warehouse-fixture";
import { createI18n } from "../i18n";
import type { KardexRow, StockSummary } from "../lib/inventory/kardex-api";
import * as kardexApi from "../lib/inventory/kardex-api";
import { createQueryClient } from "../lib/query-client";
import * as warehousesApi from "../lib/warehouses/api";
import { type AuthUser, useAuthStore } from "../stores/auth.store";

/**
 * F3-KARDEX-02/05 — las dos tabs del detalle de producto.
 *
 * El kardex existe por `balanceAfter`: la lista de movimientos la da
 * cualquiera, pero el saldo que quedó después de cada línea es lo que permite
 * auditar. Y el stock por almacén muestra los almacenes EN CERO, porque
 * "nunca llegó acá" y "se agotó acá" piden decisiones distintas.
 */
vi.mock("../lib/inventory/kardex-api", () => ({
  getKardex: vi.fn(),
  getStock: vi.fn(),
  getInTransit: vi.fn(),
  updateLot: vi.fn(),
  assignLots: vi.fn(),
  downloadKardex: vi.fn(),
}));
vi.mock("../lib/warehouses/api", () => ({ listWarehouses: vi.fn() }));

const mocked = vi.mocked(kardexApi);

/** El trial Plus de siempre; `features` apaga lo que el plan simulado no incluye. */
const demoUser = (
  permissions: string[],
  features: Partial<typeof SUBSCRIPTION_PLUS.features> = {},
  timezone?: string,
): AuthUser =>
  buildAuthUser({
    permissions,
    ...(timezone ? { tenant: buildTenantBlock({ timezone }) } : {}),
    subscription: {
      ...SUBSCRIPTION_PLUS,
      features: { ...SUBSCRIPTION_PLUS.features, ...features },
    },
  });

const movimiento = (overrides: Partial<KardexRow> = {}): KardexRow => ({
  id: "m1",
  createdAt: "2026-08-19T10:00:00.000Z",
  direction: "entry",
  reasonCode: "invoice",
  reasonNote: null,
  reference: "F-8891",
  quantity: "50",
  unitCost: "15.50",
  location: null,
  balanceAfter: "50",
  document: { id: "doc-1", folio: "ENT-000042", type: "entry", status: "confirmed" },
  warehouse: { id: "w1", name: "Central" },
  linkedWarehouse: null,
  presentation: null,
  lot: null,
  parentProduct: null,
  createdBy: { id: "u9", name: "María López" },
  ...overrides,
});

const resumen = (overrides: Partial<StockSummary> = {}): StockSummary => ({
  isComposite: false,
  rows: [
    { warehouseId: "w1", name: "Central", quantity: "50", updatedAt: "2026-08-19T10:00:00.000Z" },
    { warehouseId: "w2", name: "Norte", quantity: "0", updatedAt: null },
  ],
  total: "50",
  stockMin: "0",
  belowMin: false,
  baseUnit: "unit",
  ...overrides,
});

/**
 * Las tabs usan `<Link>` de TanStack Router, que exige un `RouterProvider`
 * arriba. Se monta un router mínimo cuya raíz ES el componente bajo prueba:
 * más honesto que stubbear `Link`, porque así el `href` que se verifica es el
 * que el router genera de verdad.
 */
function renderTab(
  node: React.ReactNode,
  permissions: string[] = ["inventory:read"],
  features: Partial<typeof SUBSCRIPTION_PLUS.features> = {},
  timezone?: string,
) {
  useAuthStore.getState().setAuth("jwt-demo", demoUser(permissions, features, timezone));
  const rootRoute = createRootRoute({ component: () => <>{node}</> });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  render(
    <I18nextProvider i18n={createI18n()}>
      <QueryClientProvider client={createQueryClient()}>
        <RouterProvider router={router as never} />
      </QueryClientProvider>
    </I18nextProvider>,
  );
  return userEvent.setup();
}

beforeEach(() => {
  mocked.getKardex.mockReset();
  mocked.getStock.mockReset();
  mocked.getInTransit.mockReset();
  mocked.updateLot.mockReset();
  mocked.assignLots.mockReset();
  vi.mocked(warehousesApi.listWarehouses).mockReset();
  vi.mocked(warehousesApi.listWarehouses).mockResolvedValue([
    buildWarehouse(),
    buildWarehouse({ id: "w2", code: "ALM-002", name: "Norte" }),
  ]);
  mocked.getKardex.mockResolvedValue({
    rows: [movimiento()],
    total: 1,
    page: 1,
    pageSize: 50,
    isComposite: false,
  });
  mocked.getStock.mockResolvedValue(resumen());
  mocked.downloadKardex.mockResolvedValue(undefined);
  mocked.getInTransit.mockResolvedValue({ rows: [] });
});

afterEach(() => {
  useAuthStore.getState().clearAuth();
});

describe("Tab Kardex (F3-KARDEX-02)", () => {
  it("muestra el movimiento con su folio y el saldo que quedó", async () => {
    renderTab(<KardexTab productId="p1" tracksLots={false} isComposite={false} baseUnit="unit" />);

    const fila = (await screen.findByText("ENT-000042")).closest("tr") as HTMLElement;

    expect(within(fila).getByText("50")).toBeInTheDocument();
    expect(within(fila).getByTestId("balance-after")).toHaveTextContent("50");
    expect(within(fila).getByText("María López")).toBeInTheDocument();
  });

  // Carlos (2026-09-02): un instante se ve en la hora del NEGOCIO, no en la del
  // navegador (16:00 UTC = 01:00 del 22 en Tokio, UTC+9 sin horario de verano).
  it("la fecha y hora del movimiento salen en la zona del negocio, no en la del navegador", async () => {
    mocked.getKardex.mockResolvedValue({
      rows: [movimiento({ createdAt: "2026-08-21T16:00:00.000Z" })],
      total: 1,
      page: 1,
      pageSize: 50,
      isComposite: false,
    });
    renderTab(
      <KardexTab productId="p1" tracksLots={false} isComposite={false} baseUnit="unit" />,
      ["inventory:read"],
      {},
      "Asia/Tokyo",
    );

    expect(await screen.findByText("22/8/26 1:00")).toBeInTheDocument();
  });

  it("el folio enlaza al documento", async () => {
    renderTab(<KardexTab productId="p1" tracksLots={false} isComposite={false} baseUnit="unit" />);

    const enlace = await screen.findByRole("link", { name: "ENT-000042" });

    expect(enlace).toHaveAttribute("href", "/movements/documents/doc-1");
  });

  /**
   * El orden de los filtros lo pidió Carlos (2026-08-24): primero se elige
   * DÓNDE y QUÉ tipo de movimiento —lo que acota de verdad la lista— y el
   * rango de fechas cierra. Antes las fechas abrían la barra, que es empezar
   * por el filtro más fino sobre el conjunto más grande.
   */
  it("los filtros van en orden: Sucursal, Motivo, Movimiento y al final las fechas", async () => {
    renderTab(<KardexTab productId="p1" tracksLots={false} isComposite={false} baseUnit="unit" />);

    const barra = (await screen.findByLabelText(/motivo/i)).closest("div.flex-wrap") as HTMLElement;
    const etiquetas = [...barra.querySelectorAll("label")].map((l) => l.textContent?.trim());

    expect(etiquetas).toEqual(["Sucursal", "Motivo", "Movimiento", "Desde", "Hasta"]);
  });

  /**
   * F5-KDX-02 — exportar el kardex desde su propia pantalla.
   *
   * No hay pantalla nueva en Reportes: la tarjeta del hub enlaza acá. Duplicar
   * esta vista con otros filtros sería mantener dos que dicen lo mismo, y el
   * kardex necesita un producto elegido — que es justo lo que esta pantalla ya
   * resuelve.
   */
  describe("el export (F5-KDX-02)", () => {
    it("exporta CON los filtros que están puestos", async () => {
      const user = renderTab(
        <KardexTab productId="p1" tracksLots={false} isComposite={false} baseUnit="unit" />,
      );
      await screen.findByText("ENT-000042");

      await user.selectOptions(screen.getByLabelText(/motivo/i), "loss");
      await user.click(screen.getByRole("button", { name: /exportar/i }));

      await waitFor(() =>
        expect(mocked.downloadKardex).toHaveBeenCalledWith(
          "p1",
          expect.objectContaining({ reasonCode: "loss" }),
        ),
      );
    });

    /**
     * El export no pagina y su schema es `.strict()`: mandarle `page` responde
     * 400. Es el mismo bug que apareció en producción con los reportes de
     * stock y ventas (2026-08-24) — acá se fija antes de que pase.
     */
    it("NO manda la paginación de la pantalla", async () => {
      const user = renderTab(
        <KardexTab productId="p1" tracksLots={false} isComposite={false} baseUnit="unit" />,
      );
      await screen.findByText("ENT-000042");

      await user.click(screen.getByRole("button", { name: /exportar/i }));

      await waitFor(() => expect(mocked.downloadKardex).toHaveBeenCalled());
      const enviado = mocked.downloadKardex.mock.calls[0]?.[1] ?? {};
      expect(enviado).not.toHaveProperty("page");
      expect(enviado).not.toHaveProperty("pageSize");
    });

    it("un compuesto no ofrece exportar: no tiene kardex propio", async () => {
      renderTab(<KardexTab productId="p1" tracksLots={false} isComposite baseUnit="unit" />);

      await waitFor(() =>
        expect(screen.queryByRole("button", { name: /exportar/i })).not.toBeInTheDocument(),
      );
    });
  });

  /**
   * La paginación del kardex (2026-08-25): el server pagina a 50 y la pestaña
   * no tenía botones — un producto con más de 50 movimientos en el rango
   * perdía los excedentes sin aviso. Lo mitigaba el rango inicial de 30 días,
   * que es esconder el problema, no resolverlo.
   */
  describe("la paginación (2026-08-25)", () => {
    it("con más de una página, pasar de página consulta al servidor", async () => {
      mocked.getKardex.mockResolvedValue({
        rows: [movimiento()],
        total: 120,
        page: 1,
        pageSize: 50,
        isComposite: false,
      });
      const user = renderTab(
        <KardexTab productId="p1" tracksLots={false} isComposite={false} baseUnit="unit" />,
      );
      await screen.findByText("ENT-000042");

      await user.click(screen.getByRole("button", { name: /siguiente/i }));

      await waitFor(() =>
        expect(mocked.getKardex).toHaveBeenLastCalledWith(
          "p1",
          expect.objectContaining({ page: 2 }),
        ),
      );
    });

    it("cambiar un filtro vuelve a la página 1", async () => {
      mocked.getKardex.mockResolvedValue({
        rows: [movimiento()],
        total: 120,
        page: 1,
        pageSize: 50,
        isComposite: false,
      });
      const user = renderTab(
        <KardexTab productId="p1" tracksLots={false} isComposite={false} baseUnit="unit" />,
      );
      await screen.findByText("ENT-000042");

      await user.click(screen.getByRole("button", { name: /siguiente/i }));
      await user.selectOptions(screen.getByLabelText(/motivo/i), "loss");

      await waitFor(() =>
        expect(mocked.getKardex).toHaveBeenLastCalledWith(
          "p1",
          expect.objectContaining({ page: 1 }),
        ),
      );
    });
  });

  it("cambiar el motivo dispara el request con ese filtro", async () => {
    const user = renderTab(
      <KardexTab productId="p1" tracksLots={false} isComposite={false} baseUnit="unit" />,
    );
    await screen.findByText("ENT-000042");

    await user.selectOptions(screen.getByLabelText(/motivo/i), "loss");

    await waitFor(() => {
      expect(mocked.getKardex).toHaveBeenLastCalledWith(
        "p1",
        expect.objectContaining({ reasonCode: "loss" }),
      );
    });
  });

  /** Las columnas de lote solo estorban en un producto que no los maneja. */
  it("sin lotes no muestra la columna de lote", async () => {
    renderTab(<KardexTab productId="p1" tracksLots={false} isComposite={false} baseUnit="unit" />);

    await screen.findByText("ENT-000042");
    expect(screen.queryByRole("columnheader", { name: /lote/i })).not.toBeInTheDocument();
  });

  it("con lotes sí la muestra", async () => {
    mocked.getKardex.mockResolvedValue({
      rows: [movimiento({ lot: { id: "l1", lotCode: "st10", expiresAt: "2026-07-01" } })],
      total: 1,
      page: 1,
      pageSize: 50,
      isComposite: false,
    });
    renderTab(<KardexTab productId="p1" tracksLots={true} isComposite={false} baseUnit="unit" />);

    await screen.findByText("ENT-000042");
    expect(screen.getByRole("columnheader", { name: /lote/i })).toBeInTheDocument();
    expect(screen.getByText("st10")).toBeInTheDocument();
  });

  /**
   * Un compuesto no tiene movimientos propios: se arma al consumirlo. Mostrar
   * una tabla vacía haría pensar que nunca se movió.
   */
  it("un compuesto explica que no tiene kardex propio", async () => {
    renderTab(<KardexTab productId="p1" tracksLots={false} isComposite={true} baseUnit="unit" />);

    expect(await screen.findByText(/no tienen kardex propio/i)).toBeInTheDocument();
    expect(mocked.getKardex).not.toHaveBeenCalled();
  });

  it("sin movimientos muestra un estado vacío", async () => {
    mocked.getKardex.mockResolvedValue({
      rows: [],
      total: 0,
      page: 1,
      pageSize: 50,
      isComposite: false,
    });
    renderTab(<KardexTab productId="p1" tracksLots={false} isComposite={false} baseUnit="unit" />);

    expect(await screen.findByText(/sin movimientos/i)).toBeInTheDocument();
  });
});

/**
 * (3) Carlos: «cuando el movimiento de salida es por venta me aparece dos
 * veces el folio».
 *
 * El API pone `reference: folio` al crear los movimientos de una venta, y la
 * celda pinta el folio como ENLACE y la referencia como texto gris al lado —
 * así que el mismo `VTA-000003` salía duplicado. La referencia sigue siendo
 * útil cuando dice algo distinto (número de factura, remisión); lo que sobra
 * es repetir lo que el enlace ya dice.
 *
 * Se arregla en la VISTA y no en el API a propósito: así también quedan
 * limpios los movimientos YA guardados, que son los que Carlos está viendo.
 */
describe("Tab Kardex: la referencia (F3-KARDEX-02)", () => {
  it("no repite el folio cuando la referencia dice lo mismo", async () => {
    mocked.getKardex.mockResolvedValue({
      rows: [
        movimiento({
          reference: "VTA-000003",
          document: { id: "s1", folio: "VTA-000003", type: "exit", status: "confirmed" },
        }),
      ],
      total: 1,
      page: 1,
      pageSize: 50,
      isComposite: false,
    });
    renderTab(<KardexTab productId="p1" tracksLots={false} isComposite={false} baseUnit="unit" />);

    const celda = (await screen.findByRole("link", { name: "VTA-000003" })).closest("td");

    expect(celda?.textContent?.match(/VTA-000003/g)).toHaveLength(1);
  });

  it("una referencia DISTINTA sí se muestra: es dato, no ruido", async () => {
    renderTab(<KardexTab productId="p1" tracksLots={false} isComposite={false} baseUnit="unit" />);

    // El fixture trae folio ENT-000042 y referencia F-8891 (una factura).
    expect(await screen.findByText("F-8891")).toBeInTheDocument();
  });
});

describe("Tab Stock por sucursal (F3-KARDEX-05)", () => {
  // La silueta es para la espera, no para el error (2026-12-08): antes, si la
  // consulta fallaba, el «Cargando…» se quedaba para siempre; con la silueta
  // habría quedado latiendo para siempre. Con el error, la pestaña no pinta nada,
  // como las tarjetas del panel.
  it("si la consulta falla, la silueta se quita y no se queda latiendo", async () => {
    mocked.getStock.mockRejectedValue({ statusCode: 403, message: "forbidden" });
    renderTab(<StockTab productId="p1" />);

    // Primero espera con su silueta; cuando llega el error, se quita.
    expect(await screen.findByRole("status")).toHaveTextContent("Cargando…");
    await waitFor(() => expect(screen.queryByRole("status")).not.toBeInTheDocument());
    expect(document.querySelector('[aria-busy="true"]')).toBeNull();
  });

  // Carlos (2026-09-02): la fecha del último movimiento es la del NEGOCIO
  // (16:00 UTC del 21 ya es el 22 en Tokio).
  it("la fecha de la última actualización sale en la zona del negocio, sin hora", async () => {
    mocked.getStock.mockResolvedValue(
      resumen({
        rows: [
          {
            warehouseId: "w1",
            name: "Central",
            quantity: "50",
            updatedAt: "2026-08-21T16:00:00.000Z",
          },
        ],
      }),
    );
    renderTab(<StockTab productId="p1" />, ["inventory:read"], {}, "Asia/Tokyo");

    expect(await screen.findByText("22/8/26")).toBeInTheDocument();
  });

  it("lista las sucursales, incluidas las que están en cero", async () => {
    renderTab(<StockTab productId="p1" />);

    expect(await screen.findByText("Central")).toBeInTheDocument();
    // Norte está en cero y aparece igual: "nunca llegó acá" y "se agotó acá"
    // piden decisiones distintas.
    expect(screen.getByText("Norte")).toBeInTheDocument();
  });

  /**
   * ── LA FILA DEL ALMACÉN SE DISTINGUE (2026-08-24, pedido de Carlos) ────
   *
   * Con varios almacenes y sus lotes intercalados, la tabla era una lista
   * plana donde «Almacén Sur» y «ST1» pesaban lo mismo. La fila del almacén
   * es un ENCABEZADO de grupo: banda con fondo y nombre en negrita; los
   * lotes cuelgan debajo, claros e indentados. Se fija por clases porque
   * jsdom no calcula estilos — lo que se protege es que el contraste exista.
   */
  it("la fila de la sucursal se ve como encabezado y la del lote no", async () => {
    mocked.getStock.mockResolvedValue(
      resumen({
        rows: [
          {
            warehouseId: "w1",
            name: "Central",
            quantity: "50",
            updatedAt: "2026-08-19T10:00:00.000Z",
            lots: [
              {
                lotId: "l1",
                lotCode: "ST1",
                quantity: "50",
                expiresAt: "2026-09-30",
                location: "",
                expired: false,
                expiringSoon: false,
              },
            ],
          },
        ],
      }),
    );
    renderTab(<StockTab productId="p1" />);

    const almacen = await screen.findByTestId("warehouse-row-w1");
    expect(almacen.className).toContain("bg-muted");
    expect(almacen.className).toContain("font-medium");

    // El lote NO comparte el tratamiento: el contraste es lo que agrupa.
    const lote = screen.getByText("ST1").closest("tr");
    expect(lote?.className ?? "").not.toContain("bg-muted");
    expect(lote?.className ?? "").not.toContain("font-medium");
  });

  it("marca el total bajo mínimo", async () => {
    mocked.getStock.mockResolvedValue(resumen({ total: "5", stockMin: "100", belowMin: true }));
    renderTab(<StockTab productId="p1" />);

    expect(await screen.findByTestId("below-min")).toBeInTheDocument();
  });

  it("sin estar bajo mínimo no hay badge", async () => {
    renderTab(<StockTab productId="p1" />);

    await screen.findByText("Central");
    expect(screen.queryByTestId("below-min")).not.toBeInTheDocument();
  });

  /** El primero FEFO es el que el sistema va a descontar: se dice. */
  it("con lotes marca el que se descuenta primero y el que vence pronto", async () => {
    mocked.getStock.mockResolvedValue(
      resumen({
        rows: [
          {
            warehouseId: "w1",
            name: "Central",
            quantity: "8",
            updatedAt: "2026-08-19T10:00:00.000Z",
            lots: [
              {
                lotId: "l1",
                lotCode: "st10",
                expiresAt: "2026-07-01",
                location: "A-1",
                quantity: "3",
                expired: false,
                expiringSoon: true,
              },
              {
                lotId: "l2",
                lotCode: "st30",
                expiresAt: "2027-01-01",
                location: "B-2",
                quantity: "5",
                expired: false,
                expiringSoon: false,
              },
            ],
          },
        ],
      }),
    );
    renderTab(<StockTab productId="p1" />);

    const primero = (await screen.findByText("st10")).closest("tr") as HTMLElement;
    const segundo = screen.getByText("st30").closest("tr") as HTMLElement;

    expect(within(primero).getByTestId("fefo-first")).toBeInTheDocument();
    expect(within(primero).getByTestId("expiring-soon")).toBeInTheDocument();
    expect(within(segundo).queryByTestId("fefo-first")).not.toBeInTheDocument();
  });

  /** Un lote vencido la venta se lo salta: no puede decir «Se descuenta primero». */
  it("el lote vencido no lleva «Se descuenta primero»: lo lleva el primero que sí se vende", async () => {
    mocked.getStock.mockResolvedValue(
      resumen({
        rows: [
          {
            warehouseId: "w1",
            name: "Central",
            quantity: "8",
            updatedAt: "2026-08-19T10:00:00.000Z",
            lots: [
              {
                lotId: "l1",
                lotCode: "vencido",
                expiresAt: "2026-01-01",
                location: "A-1",
                quantity: "3",
                expired: true,
                expiringSoon: false,
              },
              {
                lotId: "l2",
                lotCode: "vigente",
                expiresAt: "2027-01-01",
                location: "B-2",
                quantity: "5",
                expired: false,
                expiringSoon: false,
              },
            ],
          },
        ],
      }),
    );
    renderTab(<StockTab productId="p1" />);

    const vencido = (await screen.findByText("vencido")).closest("tr") as HTMLElement;
    const vigente = screen.getByText("vigente").closest("tr") as HTMLElement;

    expect(within(vencido).getByTestId("expired")).toBeInTheDocument();
    expect(within(vencido).queryByTestId("fefo-first")).not.toBeInTheDocument();
    expect(within(vigente).getByTestId("fefo-first")).toBeInTheDocument();
  });

  /**
   * Hallazgo de Carlos (2026-08-20): un lote YA VENCIDO se pintaba «Vence
   * pronto» en amarillo. Son dos cosas distintas y el color tiene que
   * distinguirlas — el vencido va en ROJO, porque FEFO lo despacha PRIMERO y
   * es justo el que alguien va a dejar salir creyendo que sirve.
   */
  it("un lote YA VENCIDO se marca distinto —y en rojo— que uno por vencer", async () => {
    mocked.getStock.mockResolvedValue(
      resumen({
        rows: [
          {
            warehouseId: "w1",
            name: "Central",
            quantity: "62",
            updatedAt: "2026-08-20T10:00:00.000Z",
            lots: [
              {
                lotId: "l1",
                lotCode: "cad12",
                expiresAt: "2026-08-01",
                location: "",
                quantity: "12",
                expired: true,
                expiringSoon: false,
              },
              {
                lotId: "l2",
                lotCode: "st1",
                expiresAt: "2026-08-23",
                location: "",
                quantity: "50",
                expired: false,
                expiringSoon: true,
              },
            ],
          },
        ],
      }),
    );
    renderTab(<StockTab productId="p1" />);

    const vencido = (await screen.findByText("cad12")).closest("tr") as HTMLElement;
    const porVencer = screen.getByText("st1").closest("tr") as HTMLElement;

    // El vencido dice VENCIDO, no "vence pronto".
    const marca = within(vencido).getByTestId("expired");
    expect(within(vencido).queryByTestId("expiring-soon")).not.toBeInTheDocument();
    // Y en rojo, no en amarillo: el color es la mitad del mensaje.
    expect(marca.className).toContain("destructive");

    // El que de verdad está por vencer conserva su aviso amarillo.
    expect(within(porVencer).getByTestId("expiring-soon")).toBeInTheDocument();
    expect(within(porVencer).queryByTestId("expired")).not.toBeInTheDocument();
  });

  /**
   * Carlos (2026-10-31): un producto con lote puede tener existencias SIN
   * lote —lo que había antes de encender el control—. La sucursal decía 13 y
   * debajo solo aparecía el lote de 4; los otros 9 no estaban en ningún
   * renglón. Ahora tienen el suyo, y como la venta los toma antes que a los
   * lotes, es el que lleva «Se descuenta primero».
   */
  describe("lo que no tiene lote", () => {
    const conLote = (unlottedQuantity: string | null): StockRow => ({
      warehouseId: "w1",
      name: "Central",
      quantity: "13",
      updatedAt: "2026-10-31T10:00:00.000Z",
      unlottedQuantity,
      lots: [
        {
          lotId: "l1",
          lotCode: "L-4",
          expiresAt: "2027-05-01",
          location: "",
          quantity: "4",
          expired: false,
          expiringSoon: false,
        },
      ],
    });

    it("muestra la fila «Sin lote» con su cantidad, sin caducidad y como la que se descuenta primero", async () => {
      mocked.getStock.mockResolvedValue(resumen({ rows: [conLote("9")], total: "13" }));
      renderTab(<StockTab productId="p1" />, ["inventory:read", "inventory:movement"]);

      const sinLote = (await screen.findByText("Sin lote")).closest("tr") as HTMLElement;
      const lote = screen.getByText("L-4").closest("tr") as HTMLElement;

      expect(within(sinLote).getByText("9")).toBeInTheDocument();
      expect(within(sinLote).getByText("—")).toBeInTheDocument();
      expect(within(sinLote).getByTestId("fefo-first")).toBeInTheDocument();
      expect(within(lote).queryByTestId("fefo-first")).not.toBeInTheDocument();
      // No es un lote: no hay código ni caducidad que corregir.
      expect(within(sinLote).queryByRole("button", { name: /editar lote/i })).toBeNull();
      // Va antes que los lotes, igual que en la venta.
      expect(sinLote.compareDocumentPosition(lote) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      // El total no cambia: los 13 de siempre.
      expect(screen.getByText("Total").closest("tr")).toHaveTextContent("13");
    });

    it("si los lotes cubren el saldo no hay fila «Sin lote» y el primer lote sigue marcado", async () => {
      mocked.getStock.mockResolvedValue(resumen({ rows: [conLote(null)], total: "4" }));
      renderTab(<StockTab productId="p1" />);

      const lote = (await screen.findByText("L-4")).closest("tr") as HTMLElement;

      expect(screen.queryByText("Sin lote")).not.toBeInTheDocument();
      expect(within(lote).getByTestId("fefo-first")).toBeInTheDocument();
    });

    it("en inglés la fila dice «No lot»", async () => {
      mocked.getStock.mockResolvedValue(resumen({ rows: [conLote("9")], total: "13" }));
      useAuthStore.getState().setAuth("jwt-demo", demoUser(["inventory:read"]));
      const i18n = createI18n();
      await i18n.changeLanguage("en");
      const rootRoute = createRootRoute({ component: () => <StockTab productId="p1" /> });
      const router = createRouter({
        routeTree: rootRoute,
        history: createMemoryHistory({ initialEntries: ["/"] }),
      });
      render(
        <I18nextProvider i18n={i18n}>
          <QueryClientProvider client={createQueryClient()}>
            <RouterProvider router={router as never} />
          </QueryClientProvider>
        </I18nextProvider>,
      );

      expect(await screen.findByText("No lot")).toBeInTheDocument();
    });
  });

  it("muestra lo que está en tránsito", async () => {
    mocked.getInTransit.mockResolvedValue({
      rows: [
        {
          productId: "p1",
          sku: "PAR-500",
          name: "Paracetamol",
          baseUnit: "unit",
          quantity: "12",
          transfers: 2,
        },
      ],
    });
    renderTab(<StockTab productId="p1" />);

    const enTransito = await screen.findByTestId("in-transit");

    expect(enTransito).toHaveTextContent("12");
  });

  it("un compuesto muestra unidades armables y no la tabla", async () => {
    mocked.getStock.mockResolvedValue(
      resumen({
        isComposite: true,
        rows: [],
        availability: {
          units: 5,
          limitingComponent: { productId: "p9", sku: "AZU-1", name: "Azúcar" },
        },
      }),
    );
    renderTab(<StockTab productId="p1" />);

    expect(await screen.findByText(/se pueden armar 5/i)).toBeInTheDocument();
    expect(screen.getByText(/AZU-1/)).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("sin `inventory:movement` no ofrece registrar movimientos", async () => {
    renderTab(<StockTab productId="p1" />, ["inventory:read"]);

    await screen.findByText("Central");
    expect(screen.queryByRole("link", { name: /registrar entrada/i })).not.toBeInTheDocument();
  });

  it("con `inventory:movement` sí", async () => {
    renderTab(<StockTab productId="p1" />, ["inventory:read", "inventory:movement"]);

    expect(await screen.findByRole("link", { name: /registrar entrada/i })).toBeInTheDocument();
  });
});

/**
 * F3-LOTS-04 — corregir un lote desde la tab de stock.
 *
 * **Cambiar la caducidad reordena qué se vende primero.** Por eso la pantalla
 * lo advierte ANTES de guardar: quien corrige un typo en un código no está
 * haciendo lo mismo que quien corrige una fecha, aunque el formulario sea el
 * mismo.
 */
describe("Editar un lote (F3-LOTS-04)", () => {
  const conLotes = () =>
    resumen({
      rows: [
        {
          warehouseId: "w1",
          name: "Central",
          quantity: "5",
          updatedAt: "2026-08-19T10:00:00.000Z",
          lots: [
            {
              lotId: "l1",
              lotCode: "st10",
              expiresAt: "2027-01-01",
              location: "A-1",
              quantity: "5",
              expired: false,
              expiringSoon: false,
            },
          ],
        },
      ],
    });

  it("sin `inventory:movement` no ofrece editar", async () => {
    mocked.getStock.mockResolvedValue(conLotes());
    renderTab(<StockTab productId="p1" />, ["inventory:read"]);

    await screen.findByText("st10");
    expect(screen.queryByRole("button", { name: /editar lote/i })).not.toBeInTheDocument();
  });

  /**
   * F10-MANFIX-06 — corregir un lote es de Plus (`@RequiresFeature("lots")`).
   * Un negocio que bajó de Plus sigue VIENDO sus lotes, pero el botón no
   * puede llevarlo a un 402: se ve apagado y el aviso dice por qué, como el
   * interruptor de compuestos (F9-PLANLIST-04).
   */
  it("sin `lots` en el plan, «Editar lote» se ve apagado y el aviso dice por qué", async () => {
    mocked.getStock.mockResolvedValue(conLotes());
    const user = renderTab(<StockTab productId="p1" />, ["inventory:read", "inventory:movement"], {
      lots: false,
    });
    await screen.findByText("st10");

    const boton = screen.getByRole("button", { name: /editar lote/i });
    expect(boton).toBeDisabled();
    expect(
      screen.getByText("Corregir el código o la caducidad de un lote es de un plan superior."),
    ).toBeInTheDocument();

    // Apagado de verdad: el clic no abre el editor, así que no hay 402 posible.
    await user.click(boton);
    expect(screen.queryByLabelText(/código de lote/i)).not.toBeInTheDocument();
    expect(mocked.updateLot).not.toHaveBeenCalled();
  });

  it("sin `lots` y sin lotes en la tabla, no hay aviso que dar", async () => {
    renderTab(<StockTab productId="p1" />, ["inventory:read", "inventory:movement"], {
      lots: false,
    });

    await screen.findByText("Central");
    expect(screen.queryByText(/de un plan superior/)).not.toBeInTheDocument();
  });

  it("con `lots` en el plan, «Editar lote» se puede usar y no hay aviso", async () => {
    mocked.getStock.mockResolvedValue(conLotes());
    renderTab(<StockTab productId="p1" />, ["inventory:read", "inventory:movement"]);
    await screen.findByText("st10");

    expect(screen.getByRole("button", { name: /editar lote/i })).toBeEnabled();
    expect(screen.queryByText(/de un plan superior/)).not.toBeInTheDocument();
  });

  it("cambiar solo el código guarda sin preguntar", async () => {
    mocked.getStock.mockResolvedValue(conLotes());
    mocked.updateLot.mockResolvedValue({ id: "l1", lotCode: "L-0001", expiresAt: "2027-01-01" });
    const user = renderTab(<StockTab productId="p1" />, ["inventory:read", "inventory:movement"]);
    await screen.findByText("st10");

    await user.click(screen.getByRole("button", { name: /editar lote/i }));
    const codigo = await screen.findByLabelText(/código/i);
    await user.clear(codigo);
    await user.type(codigo, "L-0001");
    await user.click(screen.getByRole("button", { name: /^guardar$/i }));

    await waitFor(() => {
      expect(mocked.updateLot).toHaveBeenCalledWith("p1", "l1", { lotCode: "L-0001" });
    });
    // Un typo en el código no cambia de dónde sale la mercancía: no hay
    // por qué frenar a nadie con un diálogo.
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  /** Cambiar la fecha SÍ pregunta: reordena de qué partida sale la próxima venta. */
  it("cambiar la caducidad advierte antes de guardar", async () => {
    mocked.getStock.mockResolvedValue(conLotes());
    mocked.updateLot.mockResolvedValue({ id: "l1", lotCode: "st10", expiresAt: "2026-06-01" });
    const user = renderTab(<StockTab productId="p1" />, ["inventory:read", "inventory:movement"]);
    await screen.findByText("st10");

    await user.click(screen.getByRole("button", { name: /editar lote/i }));
    const fecha = await screen.findByLabelText(/caducidad/i);
    await user.clear(fecha);
    await user.type(fecha, "2026-06-01");
    await user.click(screen.getByRole("button", { name: /^guardar$/i }));

    const dialogo = await screen.findByRole("alertdialog");
    expect(within(dialogo).getByText(/se vende primero/i)).toBeInTheDocument();
    // Todavía no se guardó nada.
    expect(mocked.updateLot).not.toHaveBeenCalled();

    await user.click(within(dialogo).getByRole("button", { name: /cambiar la caducidad/i }));

    await waitFor(() => {
      expect(mocked.updateLot).toHaveBeenCalledWith("p1", "l1", { expiresAt: "2026-06-01" });
    });
  });

  it("un código repetido se explica sobre el formulario", async () => {
    mocked.getStock.mockResolvedValue(conLotes());
    // El filtro del API devuelve el mensaje YA traducido (mismo contrato que
    // `fieldErrorsOf`): el mock lo replica en vez de mandar solo el código.
    mocked.updateLot.mockRejectedValue({
      statusCode: 409,
      code: "inventory.lot_code_taken",
      message: "Ese código de lote ya lo usa otro lote de este producto.",
    });
    const user = renderTab(<StockTab productId="p1" />, ["inventory:read", "inventory:movement"]);
    await screen.findByText("st10");

    await user.click(screen.getByRole("button", { name: /editar lote/i }));
    const codigo = await screen.findByLabelText(/código/i);
    await user.clear(codigo);
    await user.type(codigo, "repetido");
    await user.click(screen.getByRole("button", { name: /^guardar$/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/ya lo usa otro lote/i);
  });

  /**
   * Reportado por Carlos (2026-09-14): el renglón de stock es lote + almacén +
   * ubicación, y el MISMO lote aparece en varios. «Editar lote» en uno abría un
   * editor bajo CADA renglón de ese lote —tres a la vez— y Chrome marcaba seis
   * `id` repetidos.
   */
  it("el mismo lote en varios renglones abre UN editor, bajo el renglón tocado", async () => {
    const st11 = {
      lotId: "l1",
      lotCode: "ST11",
      expiresAt: "2026-08-23",
      quantity: "5",
      expired: false,
      expiringSoon: false,
    };
    mocked.getStock.mockResolvedValue(
      resumen({
        rows: [
          {
            warehouseId: "w1",
            name: "Central",
            quantity: "410",
            updatedAt: "2026-09-12T10:00:00.000Z",
            lots: [
              { ...st11, location: "" },
              { ...st11, location: "A-03-45", quantity: "405" },
            ],
          },
          {
            warehouseId: "w2",
            name: "Sur",
            quantity: "30",
            updatedAt: "2026-09-13T10:00:00.000Z",
            lots: [{ ...st11, location: "", quantity: "30" }],
          },
        ],
      }),
    );
    const user = renderTab(<StockTab productId="p1" />, ["inventory:read", "inventory:movement"]);
    await screen.findByText("A-03-45");

    // El PRIMERO de Central: el editor tiene que quedar entre él y el de A-03-45.
    const tocado = screen.getAllByText("ST11")[0]?.closest("tr") as HTMLElement;
    await user.click(within(tocado).getByRole("button", { name: /editar lote/i }));

    expect(await screen.findAllByRole("button", { name: /^guardar$/i })).toHaveLength(1);
    // Debajo del renglón que se tocó, no del primero que comparte el lote.
    const editor = screen.getByLabelText(/código de lote/i).closest("tr") as HTMLElement;
    expect(tocado.nextElementSibling).toBe(editor);

    const ids = [...document.querySelectorAll("[id]")].map((el) => el.id);
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
  });

  /**
   * F10-MANFIX-18 — en un celular de 320 px la tabla se desliza y el editor
   * salía cortado, con «Guardar» fuera de la vista. La caja con scroll ancla
   * a lo visible el panel de una fila de UNA sola celda (`ui/table.tsx`).
   */
  it("el editor va solo en su fila, dentro de la caja con scroll: así se queda a la vista en el celular", async () => {
    mocked.getStock.mockResolvedValue(conLotes());
    const user = renderTab(<StockTab productId="p1" />, ["inventory:read", "inventory:movement"]);
    await screen.findByText("st10");

    await user.click(screen.getByRole("button", { name: /editar lote/i }));
    const celda = (await screen.findByLabelText(/código de lote/i)).closest("td") as HTMLElement;

    expect(celda.matches("td[colspan]:only-child")).toBe(true);
    expect(celda.children).toHaveLength(1);
    expect(celda.closest('[data-testid="scrollable-table"]')).not.toBeNull();
  });
});

/**
 * Reportado por Carlos mirando el kardex de ADVIL: `+12.0000` y saldo
 * `262.0000` para un producto que se cuenta en piezas. El `.0000` no lo
 * decidía nadie — la columna de la base es `numeric(_,4)` y la pantalla
 * pintaba el string tal cual.
 *
 * La precisión es una propiedad de lo que se MIDE, no del número que salió
 * hoy: piezas no tienen mitades, kilos sí.
 */
describe("Los decimales los decide la unidad (F3-KARDEX)", () => {
  const conMovimiento = () => {
    mocked.getKardex.mockResolvedValue({
      rows: [movimiento({ quantity: "12.0000", balanceAfter: "262.0000" })],
      total: 1,
      page: 1,
      pageSize: 50,
      isComposite: false,
    });
    mocked.getStock.mockResolvedValue(resumen());
    mocked.downloadKardex.mockResolvedValue(undefined);
    mocked.getInTransit.mockResolvedValue({ rows: [] });
  };

  it("un producto en piezas no muestra decimales", async () => {
    conMovimiento();
    renderTab(<KardexTab productId="p1" tracksLots={false} isComposite={false} baseUnit="unit" />);

    // Sin etiqueta de unidad (Carlos, 2026-09-02, revisado): «+12» a secas.
    expect(await screen.findByText(/\+12$/)).toBeInTheDocument();
    expect(await screen.findByTestId("balance-after")).toHaveTextContent(/^262$/);
  });

  // Carlos (2026-11-23): un valor redondo va entero también en kilos.
  it("el MISMO valor en kilos va entero: es redondo", async () => {
    conMovimiento();
    renderTab(<KardexTab productId="p1" tracksLots={false} isComposite={false} baseUnit="kg" />);

    expect(await screen.findByTestId("balance-after")).toHaveTextContent(/^262$/);
  });

  it("en kilos, un saldo con fracción lleva los tres decimales de su unidad", async () => {
    mocked.getKardex.mockResolvedValue({
      rows: [movimiento({ quantity: "-0.5000", balanceAfter: "480.3000" })],
      total: 1,
      page: 1,
      pageSize: 50,
      isComposite: false,
    });
    mocked.getStock.mockResolvedValue(resumen());
    mocked.downloadKardex.mockResolvedValue(undefined);
    mocked.getInTransit.mockResolvedValue({ rows: [] });
    renderTab(<KardexTab productId="p1" tracksLots={false} isComposite={false} baseUnit="kg" />);

    expect(await screen.findByTestId("balance-after")).toHaveTextContent(/^480\.300$/);
  });

  /**
   * La válvula de seguridad. Media pieza es un dato imposible —una importación
   * torcida, una migración a medias— y redondearlo a 263 lo ESCONDERÍA. En un
   * libro de inventario, un formato que tapa una inconsistencia es peor que
   * uno feo: el número raro tiene que verse raro.
   */
  it("media pieza se MUESTRA en vez de redondearse", async () => {
    mocked.getKardex.mockResolvedValue({
      rows: [movimiento({ quantity: "12.0000", balanceAfter: "262.5000" })],
      total: 1,
      page: 1,
      pageSize: 50,
      isComposite: false,
    });
    mocked.getStock.mockResolvedValue(resumen());
    mocked.downloadKardex.mockResolvedValue(undefined);
    mocked.getInTransit.mockResolvedValue({ rows: [] });
    renderTab(<KardexTab productId="p1" tracksLots={false} isComposite={false} baseUnit="unit" />);

    expect(await screen.findByTestId("balance-after")).toHaveTextContent(/^262\.5$/);
  });
});

/**
 * Carlos (2026-09-02, revisado): la columna Cantidad va SIN etiqueta de
 * unidad, y la segunda parte —lo que se tecleó en la presentación— solo
 * cuando la presentación no es de factor 1: «50 Pieza» al lado de «+50» es
 * decir lo mismo dos veces; «3 Caja ×12» al lado de «+36» sí cuenta algo.
 */
describe("la cantidad y su presentación", () => {
  it("con una presentación de factor 1, solo el número", async () => {
    mocked.getInTransit.mockResolvedValue({ rows: [] });
    mocked.getKardex.mockResolvedValue({
      rows: [
        movimiento({
          id: "m1",
          quantity: "50",
          presentation: {
            id: "pr1",
            name: "Pieza",
            factor: "1.0000",
            quantityInPresentation: "50",
          },
        }),
      ],
      total: 1,
      page: 1,
      pageSize: 50,
      isComposite: false,
    });
    renderTab(<KardexTab productId="p1" tracksLots={false} isComposite={false} baseUnit="unit" />);

    const celda = (await screen.findByText(/^\+50$/)).closest("td");
    expect(celda).toHaveTextContent(/^\+50$/);
    expect(screen.queryByText(/50 Pieza/)).not.toBeInTheDocument();
  });

  it("con una presentación de otro factor, el número y lo que se tecleó", async () => {
    mocked.getInTransit.mockResolvedValue({ rows: [] });
    mocked.getKardex.mockResolvedValue({
      rows: [
        movimiento({
          id: "m1",
          quantity: "36",
          presentation: {
            id: "pr2",
            name: "Caja ×12",
            factor: "12.0000",
            quantityInPresentation: "3",
          },
        }),
      ],
      total: 1,
      page: 1,
      pageSize: 50,
      isComposite: false,
    });
    renderTab(<KardexTab productId="p1" tracksLots={false} isComposite={false} baseUnit="unit" />);

    expect(await screen.findByText(/^\+36$/)).toBeInTheDocument();
    expect(screen.getByText("3 Caja ×12")).toBeInTheDocument();
  });
});

/**
 * Las piezas que entraron ANTES de prender el control por lote quedan como
 * «Sin lote», y no había forma de ponerles su lote (un cliente, 2026-12-19).
 * «Asignar lote» las reparte en uno o varios lotes, cada uno con su código,
 * su caducidad y su cantidad, sin cambiar el total.
 */
describe("Asignar lote a lo que quedó sin lote", () => {
  const conSinLote = () =>
    resumen({
      rows: [
        {
          warehouseId: "w1",
          name: "Central",
          quantity: "13",
          updatedAt: "2026-10-31T10:00:00.000Z",
          unlottedQuantity: "9",
          lots: [
            {
              lotId: "l1",
              lotCode: "L-4",
              expiresAt: "2037-05-01",
              location: "",
              quantity: "4",
              expired: false,
              expiringSoon: false,
            },
          ],
        },
      ],
      total: "13",
    });

  const sinLote = async () => (await screen.findByText("Sin lote")).closest("tr") as HTMLElement;

  /** Abre el formulario y devuelve sus renglones de lote. */
  async function abrir(user: ReturnType<typeof userEvent.setup>) {
    await user.click(within(await sinLote()).getByRole("button", { name: /asignar lote/i }));
    return () => screen.getAllByTestId("assign-lot-row");
  }

  it("sin `inventory:movement` no ofrece asignar", async () => {
    mocked.getStock.mockResolvedValue(conSinLote());
    renderTab(<StockTab productId="p1" />, ["inventory:read"]);

    expect(within(await sinLote()).queryByRole("button", { name: /asignar lote/i })).toBeNull();
  });

  it("sin `lots` en el plan, «Asignar lote» se ve apagado y el aviso dice por qué", async () => {
    mocked.getStock.mockResolvedValue(conSinLote());
    renderTab(<StockTab productId="p1" />, ["inventory:read", "inventory:movement"], {
      lots: false,
    });

    const boton = within(await sinLote()).getByRole("button", { name: /asignar lote/i });
    expect(boton).toBeDisabled();
    expect(boton).toHaveAttribute("title", expect.stringMatching(/plan superior/));
  });

  it("reparte lo sin lote en dos lotes y manda código, caducidad y cantidad de cada uno", async () => {
    mocked.getStock.mockResolvedValue(conSinLote());
    mocked.assignLots.mockResolvedValue({ document: { id: "d1", folio: "ENT-000050" } });
    const user = renderTab(<StockTab productId="p1" />, ["inventory:read", "inventory:movement"]);

    const renglones = await abrir(user);
    // Arranca con UN renglón que se lleva todo lo que hay sin lote.
    expect(renglones()).toHaveLength(1);
    const primero = within(renglones()[0] as HTMLElement);
    expect(primero.getByLabelText(/cantidad/i)).toHaveValue(9);

    await user.type(primero.getByLabelText(/código de lote/i), "a-1");
    await user.type(primero.getByLabelText(/caducidad/i), "2038-03-01");
    await user.clear(primero.getByLabelText(/cantidad/i));
    await user.type(primero.getByLabelText(/cantidad/i), "5");

    await user.click(screen.getByRole("button", { name: /agregar otro lote/i }));
    const segundo = within(renglones()[1] as HTMLElement);
    // El nuevo renglón propone lo que falta por asignar.
    expect(segundo.getByLabelText(/cantidad/i)).toHaveValue(4);
    await user.type(segundo.getByLabelText(/código de lote/i), "B-2");
    await user.type(segundo.getByLabelText(/caducidad/i), "2038-06-01");

    await user.click(screen.getByRole("button", { name: /^guardar$/i }));

    await waitFor(() => {
      expect(mocked.assignLots).toHaveBeenCalledWith("p1", {
        warehouseId: "w1",
        // F10-SEC2 lote 6: lo que mostraba «Sin lote», para que un reintento
        // no reparta dos veces.
        expectedUnlotted: 9,
        lots: [
          { lotCode: "A-1", expiresAt: "2038-03-01", quantity: 5 },
          { lotCode: "B-2", expiresAt: "2038-06-01", quantity: 4 },
        ],
      });
    });
    // Caducidades por venir: nada que advertir.
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("no deja guardar más de lo que hay sin lote", async () => {
    mocked.getStock.mockResolvedValue(conSinLote());
    const user = renderTab(<StockTab productId="p1" />, ["inventory:read", "inventory:movement"]);

    const renglones = await abrir(user);
    const primero = within(renglones()[0] as HTMLElement);
    await user.type(primero.getByLabelText(/código de lote/i), "A-1");
    await user.type(primero.getByLabelText(/caducidad/i), "2038-03-01");
    await user.clear(primero.getByLabelText(/cantidad/i));
    await user.type(primero.getByLabelText(/cantidad/i), "10");

    expect(screen.getByText(/solo hay 9 sin lote/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^guardar$/i })).toBeDisabled();
  });

  it("un código que ya existe trae su caducidad", async () => {
    mocked.getStock.mockResolvedValue(conSinLote());
    const user = renderTab(<StockTab productId="p1" />, ["inventory:read", "inventory:movement"]);

    const renglones = await abrir(user);
    const primero = within(renglones()[0] as HTMLElement);
    await user.type(primero.getByLabelText(/código de lote/i), "l-4");

    expect(primero.getByLabelText(/caducidad/i)).toHaveValue("2037-05-01");
  });

  /**
   * Como «Editar lote», una fecha pasada se acepta (Carlos, 2026-12-19), pero
   * se pregunta: esas piezas quedan caducadas y la venta ya no las toma.
   */
  it("una caducidad pasada pregunta antes de guardar", async () => {
    mocked.getStock.mockResolvedValue(conSinLote());
    mocked.assignLots.mockResolvedValue({ document: { id: "d1", folio: "ENT-000051" } });
    const user = renderTab(<StockTab productId="p1" />, ["inventory:read", "inventory:movement"]);

    const renglones = await abrir(user);
    const primero = within(renglones()[0] as HTMLElement);
    await user.type(primero.getByLabelText(/código de lote/i), "VIEJO");
    await user.type(primero.getByLabelText(/caducidad/i), "2020-01-15");
    await user.click(screen.getByRole("button", { name: /^guardar$/i }));

    const dialogo = await screen.findByRole("alertdialog");
    expect(within(dialogo).getByText(/ya caducó/i)).toBeInTheDocument();
    expect(mocked.assignLots).not.toHaveBeenCalled();

    await user.click(within(dialogo).getByRole("button", { name: /asignar de todos modos/i }));
    await waitFor(() => {
      expect(mocked.assignLots).toHaveBeenCalledWith("p1", {
        warehouseId: "w1",
        expectedUnlotted: 9,
        lots: [{ lotCode: "VIEJO", expiresAt: "2020-01-15", quantity: 9 }],
      });
    });
  });

  /**
   * F10-SEC2 lote 6 (r3-9): si «Sin lote» cambió mientras se asignaba (otra
   * persona, una venta, o este mismo envío que se reintentó porque se perdió
   * la respuesta), el API responde 409 con lo que hay ahora. La pantalla lo
   * explica, vuelve a pedir el stock, y el siguiente intento se compara con
   * esa cantidad nueva, que es la que la persona ya revisó.
   */
  it("si «Sin lote» cambió, explica el 409, vuelve a pedir el stock y el reintento manda lo nuevo", async () => {
    mocked.getStock.mockResolvedValue(conSinLote());
    mocked.assignLots.mockRejectedValueOnce({
      statusCode: 409,
      code: "inventory.lot_assign_unlotted_changed",
      message:
        "Las piezas sin lote cambiaron mientras asignabas: ahora hay 4. Revisa y vuelve a intentarlo.",
      error: "Conflict",
      unlotted: "4",
    });
    mocked.assignLots.mockResolvedValueOnce({ document: { id: "d1", folio: "ENT-000052" } });
    const user = renderTab(<StockTab productId="p1" />, ["inventory:read", "inventory:movement"]);

    const renglones = await abrir(user);
    const primero = within(renglones()[0] as HTMLElement);
    await user.type(primero.getByLabelText(/código de lote/i), "A-1");
    await user.type(primero.getByLabelText(/caducidad/i), "2038-03-01");
    await user.clear(primero.getByLabelText(/cantidad/i));
    await user.type(primero.getByLabelText(/cantidad/i), "4");
    const pedidasAntes = mocked.getStock.mock.calls.length;
    await user.click(screen.getByRole("button", { name: /^guardar$/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /cambiaron mientras asignabas: ahora hay 4/i,
    );
    await waitFor(() => expect(mocked.getStock.mock.calls.length).toBeGreaterThan(pedidasAntes));

    await user.click(screen.getByRole("button", { name: /^guardar$/i }));
    await waitFor(() => expect(mocked.assignLots).toHaveBeenCalledTimes(2));
    expect(mocked.assignLots.mock.calls[0]?.[1]).toMatchObject({ expectedUnlotted: 9 });
    expect(mocked.assignLots.mock.calls[1]?.[1]).toMatchObject({ expectedUnlotted: 4 });
  });

  it("el error del API se explica sobre el formulario", async () => {
    mocked.getStock.mockResolvedValue(conSinLote());
    mocked.assignLots.mockRejectedValue({
      statusCode: 409,
      code: "inventory.lot_expiry_mismatch",
      message: "El lote «L-4» ya existe con otra fecha de caducidad.",
    });
    const user = renderTab(<StockTab productId="p1" />, ["inventory:read", "inventory:movement"]);

    const renglones = await abrir(user);
    const primero = within(renglones()[0] as HTMLElement);
    await user.type(primero.getByLabelText(/código de lote/i), "L-4");
    await user.clear(primero.getByLabelText(/caducidad/i));
    await user.type(primero.getByLabelText(/caducidad/i), "2039-01-01");
    await user.click(screen.getByRole("button", { name: /^guardar$/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/otra fecha de caducidad/i);
  });
});
