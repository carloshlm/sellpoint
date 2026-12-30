import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import type { TenantBlock } from "@/lib/tenant/api";
import type { AuthUser } from "@/stores/auth.store";
import { useAuthStore } from "@/stores/auth.store";
import { useCartStore } from "@/stores/cart.store";
import { buildAuthUser } from "@/test/auth-fixture";
import { buildTenantBlock } from "@/test/tenant-fixture";
import { createI18n } from "../i18n";
import * as posApi from "../lib/pos/api";
import { createQueryClient } from "../lib/query-client";
import { routeTree } from "../routeTree.gen";

/**
 * F4-CART — el carrito en la pantalla de venta.
 *
 * Lo que se prueba es el CAMINO del mostrador: teclear o escanear, que el
 * acierto exacto entre solo, que la presentación escaneada sea la que se cobra
 * y que el numpad obedezca a la unidad. No se prueba que los botones existan.
 */
vi.mock("../lib/pos/api", () => ({
  getSession: vi.fn(),
  openSession: vi.fn(),
  getSessionTotals: vi.fn(),
  closeSession: vi.fn(),
  lookup: vi.fn(),
  createSale: vi.fn(),
  // F10-CHANNEL-09: sin canales, el cobro es el de siempre (las pruebas de
  // los canales viven en `checkout-panel.test.tsx`).
  listSaleChannels: vi.fn().mockResolvedValue([]),
  // Con promesa: al cobrar, el ticket sale solo y la pantalla espera un `.catch`.
  printTicket: vi.fn().mockResolvedValue(undefined),
}));
// `listScopedWarehouses` NO existe: el alcance se pide con
// `listWarehouses({ scoped: true })`. El mock la declaraba y nadie lo notaba
// porque ningún test la USABA — un mock de una función inexistente es una
// mentira que solo se descubre cuando alguien intenta apoyarse en ella.
vi.mock("../lib/warehouses/api", () => ({
  listWarehouses: vi.fn(),
}));

const mocked = vi.mocked(posApi);

const PIEZA: posApi.LookupPresentation = {
  id: "pres-pieza",
  name: "Pieza",
  factor: "1",
  price: "12.50",
  barcode: "7501234567001",
  isDefaultSale: true,
  allowFractionalInput: false,
  isBase: true,
};

const CAJA: posApi.LookupPresentation = {
  id: "pres-caja",
  name: "Caja ×12",
  factor: "12",
  price: "140.00",
  barcode: "7501234567002",
  isDefaultSale: false,
  allowFractionalInput: false,
  isBase: false,
};

const AGUA: posApi.LookupProductItem = {
  type: "product",
  matchedBy: "text",
  id: "prod-agua",
  sku: "AGUA",
  name: "Agua mineral",
  baseUnit: "unit",
  isComposite: false,
  available: "50",
  expired: "0",
  presentations: [PIEZA, CAJA],
  matchedPresentationId: null,
};

const IMPRESION: posApi.LookupServiceItem = {
  type: "service",
  matchedBy: "text",
  id: "srv-impresion",
  code: "IMPRESION001",
  name: "Impresión",
  price: "1.00",
};

const HARINA: posApi.LookupProductItem = {
  ...AGUA,
  id: "prod-harina",
  sku: "HAR",
  name: "Harina a granel",
  baseUnit: "kg",
  presentations: [{ ...PIEZA, id: "pres-kg", name: "Kilo", allowFractionalInput: true }],
};

/** F10-BULK-05: el queso va en kilogramos, con su precio por kilo y un empaque. */
const KILOGRAMO: posApi.LookupPresentation = {
  id: "pres-queso-kg",
  name: "Kilogramo",
  factor: "1",
  price: "185.00",
  barcode: null,
  isDefaultSale: true,
  allowFractionalInput: true,
  isBase: true,
};

const BOLSA: posApi.LookupPresentation = {
  id: "pres-queso-bolsa",
  name: "Bolsa 10 Kg",
  factor: "10",
  price: "1700.00",
  barcode: "7501234567010",
  isDefaultSale: false,
  allowFractionalInput: true,
  isBase: false,
};

/**
 * El caso de Carlos (2026-11-25): el negocio crea «Bolsa 1 Kg» con factor 1 y
 * su propio código de barras. Vale 1, pero NO es la presentación base.
 */
const BOLSA_1KG: posApi.LookupPresentation = {
  id: "pres-queso-bolsa-1",
  name: "Bolsa 1 Kg",
  factor: "1",
  price: "185.00",
  barcode: "7501234567027",
  isDefaultSale: false,
  allowFractionalInput: true,
  isBase: false,
};

const QUESO: posApi.LookupProductItem = {
  ...AGUA,
  id: "prod-queso",
  sku: "QUESO-OAX",
  name: "Queso Oaxaca",
  baseUnit: "kg",
  presentations: [KILOGRAMO, BOLSA],
};

const demoUser = (permissions: string[], tenant: Partial<TenantBlock> = {}): AuthUser =>
  buildAuthUser({
    email: "cajero@demo.test",
    permissions,
    tenant: buildTenantBlock({ id: "t1", name: "Demo", ...tenant }),
  });

const sesion = (): posApi.CashboxSession => ({
  id: "s1",
  folio: "TUR-000001",
  warehouseId: "w1",
  status: "open",
  openedAt: "2026-08-21T15:00:00.000Z",
  closedAt: null,
  openingCash: "0",
  declaredCash: null,
  calculatedCash: null,
  cashDifference: null,
  closingNote: null,
  warehouse: { id: "w1", name: "Almacén Centro" },
});

async function renderPos(usuario: AuthUser = demoUser(["pos:sell"])) {
  useAuthStore.getState().setAuth("jwt", usuario);
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/pos"] }),
  });
  await router.load();
  render(
    <I18nextProvider i18n={createI18n()}>
      <QueryClientProvider client={createQueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </I18nextProvider>,
  );
  await screen.findByLabelText("Buscar");
}

describe("El carrito del POS (F4-CART)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useCartStore.getState().clear();
    mocked.getSession.mockResolvedValue({ session: sesion() });
    mocked.getSessionTotals.mockResolvedValue({
      totals: [],
      cashExpenses: { total: "0", count: 0, items: [] },
      openingCash: "0",
      expectedCash: "0",
      tips: [],
    });
  });

  describe("buscar", () => {
    it("arranca con el carrito vacío y lo dice", async () => {
      await renderPos();

      expect(screen.getByTestId("cart-empty")).toBeInTheDocument();
    });

    it("una búsqueda difusa lista opciones y el clic agrega la línea", async () => {
      mocked.lookup.mockResolvedValue({ warehouseId: "w1", exact: false, items: [AGUA] });
      await renderPos();

      await userEvent.type(screen.getByLabelText("Buscar"), "agua");
      await userEvent.click(await screen.findByRole("button", { name: /Agua mineral/ }));

      expect(useCartStore.getState().lines).toHaveLength(1);
    });

    /**
     * Un acierto exacto no abre una lista de un solo renglón: entra solo. Es lo
     * que hace que escanear se sienta instantáneo.
     */
    it("un acierto EXACTO entra al carrito sin que nadie elija", async () => {
      mocked.lookup.mockResolvedValue({
        warehouseId: "w1",
        exact: true,
        items: [{ ...AGUA, matchedBy: "barcode", matchedPresentationId: CAJA.id }],
      });
      await renderPos();

      await userEvent.type(screen.getByLabelText("Buscar"), "7501234567002");

      await waitFor(() => expect(useCartStore.getState().lines).toHaveLength(1));
    });

    /**
     * ⚠ El código identifica la PRESENTACIÓN. Escanear la caja y cobrar una
     * pieza es un faltante de once unidades que nadie ve hasta el inventario.
     */
    it("escanear la CAJA deja la línea en la caja, no en la pieza", async () => {
      mocked.lookup.mockResolvedValue({
        warehouseId: "w1",
        exact: true,
        items: [{ ...AGUA, matchedBy: "barcode", matchedPresentationId: CAJA.id }],
      });
      await renderPos();

      await userEvent.type(screen.getByLabelText("Buscar"), "7501234567002");

      await waitFor(() => {
        const linea = useCartStore.getState().lines[0];
        expect(linea?.type === "product" && linea.presentationId).toBe(CAJA.id);
      });
    });

    it("sin resultados lo dice, en vez de dejar la pantalla muda", async () => {
      mocked.lookup.mockResolvedValue({ warehouseId: "w1", exact: false, items: [] });
      await renderPos();

      await userEvent.type(screen.getByLabelText("Buscar"), "nada");

      expect(
        await screen.findByText(/No encontramos nada que se pueda vender/),
      ).toBeInTheDocument();
    });
  });

  describe("el carrito", () => {
    it("muestra el subtotal y lo recalcula al cambiar la cantidad", async () => {
      mocked.lookup.mockResolvedValue({ warehouseId: "w1", exact: false, items: [AGUA] });
      await renderPos();
      useCartStore.getState().add(AGUA, { quantity: "2" });

      expect(await screen.findByTestId("cart-total")).toHaveTextContent("25.00");

      const key = useCartStore.getState().lines[0]?.key as string;
      useCartStore.getState().setQuantity(key, "4");

      await waitFor(() => expect(screen.getByTestId("cart-total")).toHaveTextContent("50.00"));
    });

    it("el selector de presentación cambia el renglón sin borrarlo", async () => {
      await renderPos();
      useCartStore.getState().add(AGUA);

      await userEvent.selectOptions(await screen.findByLabelText("Presentación"), CAJA.id);

      expect(useCartStore.getState().lines).toHaveLength(1);
      const linea = useCartStore.getState().lines[0];
      expect(linea?.type === "product" && linea.presentationId).toBe(CAJA.id);
    });

    /**
     * Se MARCA, no se bloquea. Quien decide es el API al cobrar, con el saldo
     * del instante — una pantalla que frena con datos de hace un minuto impide
     * ventas que sí se podían hacer.
     */
    it("avisa cuando se pide más de lo que hay, sin bloquear", async () => {
      await renderPos();
      // 5 cajas ×12 son 60 piezas y hay 50.
      useCartStore.getState().add({ ...AGUA, matchedPresentationId: CAJA.id }, { quantity: "5" });

      expect(await screen.findByRole("alert")).toHaveTextContent(/Más de lo que hay/);
    });

    /**
     * ⚠ Lo destapó la prueba de punta a punta en PRODUCCIÓN (2026-08-21): el
     * carrito decía «1 piezas». Cuatro pantallas pluralizaban sin mirar la
     * cantidad porque cada una llamaba a `unitName(..., { plural: true })` por
     * su cuenta. La decisión vive ahora en `formatQuantityWithUnit`.
     */
    /** Carlos, 2026-09-12: «1 Bolsa 10Kg» se veía como «1.000 kilogramo». */
    it("una presentación con factor se pinta con su nombre y la equivalencia en la base", async () => {
      await renderPos();
      useCartStore.getState().add({ ...AGUA, matchedPresentationId: CAJA.id }, { quantity: "2" });
      const linea = await screen.findByTestId(`cart-qty-${useCartStore.getState().lines[0]?.key}`);
      expect(linea).toHaveTextContent("2 Caja ×12 (24 piezas)");
    });

    it("una sola unidad va en SINGULAR: «1 pieza», no «1 piezas»", async () => {
      await renderPos();
      useCartStore.getState().add(AGUA, { quantity: "1" });

      const linea = await screen.findByTestId(`cart-qty-${useCartStore.getState().lines[0]?.key}`);
      expect(linea).toHaveTextContent("1 pieza");
      expect(linea).not.toHaveTextContent("1 piezas");
    });

    it("dos o más van en plural", async () => {
      await renderPos();
      useCartStore.getState().add(AGUA, { quantity: "2" });

      const linea = await screen.findByTestId(`cart-qty-${useCartStore.getState().lines[0]?.key}`);
      expect(linea).toHaveTextContent("2 piezas");
    });

    it("quitar borra solo ese renglón", async () => {
      await renderPos();
      useCartStore.getState().add(AGUA);
      useCartStore.getState().add(HARINA);

      await userEvent.click((await screen.findAllByLabelText("Quitar"))[0] as HTMLElement);

      expect(useCartStore.getState().lines).toHaveLength(1);
    });
  });

  describe("el numpad (F4-CART-03)", () => {
    /**
     * ⚠ LA INVARIANTE. `allow_fractional_input = false` sale de la categoría de
     * la unidad: media pieza no existe, y el API rechaza esa cantidad. Pintar
     * el punto sería preparar un 422.
     */
    it("en una presentación ENTERA el punto no se pinta", async () => {
      await renderPos();
      useCartStore.getState().add(AGUA);

      await userEvent.click(await screen.findByText("Agua mineral"));

      const numpad = await screen.findByTestId("numpad");
      expect(within(numpad).queryByRole("button", { name: "." })).not.toBeInTheDocument();
    });

    it("en una FRACCIONARIA el punto está", async () => {
      await renderPos();
      useCartStore.getState().add(HARINA);

      await userEvent.click(await screen.findByText("Harina a granel"));

      const numpad = await screen.findByTestId("numpad");
      expect(within(numpad).getByRole("button", { name: "." })).toBeInTheDocument();
    });

    /**
     * ── SERVICIOS: ENTEROS (2026-08-24, corrección de Carlos) ───────────
     *
     * El código decía «un servicio admite decimales: media hora de consulta
     * es media hora» y suena razonable — pero un servicio en este modelo no
     * tiene UNIDAD: solo código, nombre y precio. Sin unidad no hay forma de
     * distinguir «hora de consulta» de «impresión», y Carlos vio 1.7
     * impresiones en el carrito. Enteros es lo coherente con el modelo que
     * hay; el día que un servicio se cobre por fracción, la respuesta es un
     * campo suyo, no un permiso general.
     */
    it("un SERVICIO no ofrece el punto: no se venden 1.7 impresiones", async () => {
      await renderPos();
      useCartStore.getState().add(IMPRESION);

      await userEvent.click(await screen.findByText("Impresión"));

      const numpad = await screen.findByTestId("numpad");
      expect(within(numpad).queryByRole("button", { name: "." })).not.toBeInTheDocument();
    });

    /**
     * ── ABRIR EL TECLADO DESDE CANTIDAD Y PRECIO (2026-08-24) ───────────
     *
     * Carlos: el teclado solo salía tocando el NOMBRE. La cantidad es
     * justamente lo que se va a cambiar, así que es el lugar más natural para
     * tocar — y el importe está pegado a ella.
     */
    it.each(["cantidad", "importe"])("tocar el %s abre el teclado", async (zona) => {
      await renderPos();
      useCartStore.getState().add(AGUA);
      await screen.findByText("Agua mineral");
      const key = useCartStore.getState().lines[0]?.key ?? "";

      await userEvent.click(
        screen.getByTestId(zona === "cantidad" ? `cart-qty-${key}` : `cart-total-${key}`),
      );

      expect(await screen.findByTestId("numpad")).toBeInTheDocument();
    });

    /**
     * ── CERRAR EL TECLADO (2026-08-24) ──────────────────────────────────
     *
     * Ocupa media pantalla y tapa el carrito. Dos salidas, y las dos importan:
     * un botón explícito —descubrible— y volver a tocar la MISMA línea, que
     * es el gesto que uno intenta primero. Sin la segunda, tocar la línea ya
     * seleccionada no hace nada y la pantalla parece trabada.
     */
    it("un botón cierra el teclado", async () => {
      await renderPos();
      useCartStore.getState().add(AGUA);
      await userEvent.click(await screen.findByText("Agua mineral"));
      await screen.findByTestId("numpad");

      await userEvent.click(screen.getByRole("button", { name: /ocultar teclado/i }));

      expect(screen.queryByTestId("numpad")).not.toBeInTheDocument();
    });

    it("volver a tocar la MISMA línea también lo cierra", async () => {
      await renderPos();
      useCartStore.getState().add(AGUA);

      await userEvent.click(await screen.findByText("Agua mineral"));
      await screen.findByTestId("numpad");
      await userEvent.click(screen.getByText("Agua mineral"));

      expect(screen.queryByTestId("numpad")).not.toBeInTheDocument();
    });

    it("tocar OTRA línea NO lo cierra: cambia de línea", async () => {
      await renderPos();
      useCartStore.getState().add(AGUA);
      useCartStore.getState().add(HARINA);

      await userEvent.click(await screen.findByText("Agua mineral"));
      await userEvent.click(screen.getByText("Harina a granel"));

      // Sigue abierto y ahora edita la harina — que sí admite decimales.
      const numpad = await screen.findByTestId("numpad");
      expect(within(numpad).getByRole("button", { name: "." })).toBeInTheDocument();
    });

    it("los dígitos escriben la cantidad de la línea seleccionada", async () => {
      await renderPos();
      useCartStore.getState().add(AGUA);

      await userEvent.click(await screen.findByText("Agua mineral"));
      const numpad = await screen.findByTestId("numpad");
      await userEvent.click(within(numpad).getByRole("button", { name: "3" }));

      // La línea nace en "1"; tocar 3 da "13".
      await waitFor(() => expect(useCartStore.getState().lines[0]?.quantity).toBe("13"));
    });

    /**
     * El numpad esconde el punto; no puede esconder el `Ctrl+V`. Se TRUNCA y
     * se avisa: redondear cobraría una pieza que nadie pidió.
     */
    it("pegar un decimal en una presentación entera lo trunca y lo explica", async () => {
      await renderPos();
      useCartStore.getState().add(AGUA);
      await userEvent.click(await screen.findByText("Agua mineral"));

      const campo = await screen.findByLabelText("Cantidad");
      await userEvent.clear(campo);
      await userEvent.paste("12.7");

      await waitFor(() => expect(useCartStore.getState().lines[0]?.quantity).toBe("12"));
      expect(screen.getByText(/solo admite enteros/i)).toBeInTheDocument();
    });
  });

  /**
   * F10-BULK-05 — vender 250 g escribiendo 250. Carlos (2026-11-23): «desde la
   * venta tiene que elegir el producto y poner la cantidad de gramos». El
   * carrito sigue guardando KILOS —el precio es por kilo y el API no cambia—:
   * el botón «kg | g» del teclado solo cambia la unidad en que se ESCRIBE.
   */
  describe("vender en gramos (F10-BULK-05)", () => {
    const GRAMOS = "Escribir la cantidad en gramos";
    const KILOS = "Escribir la cantidad en kilogramos";
    const RECUERDO = "sellpoint.captureUnit.kg";

    // La unidad elegida se recuerda en el navegador: cada prueba arranca en kg.
    beforeEach(() => localStorage.removeItem(RECUERDO));
    afterEach(() => localStorage.removeItem(RECUERDO));

    async function abrirTeclado(nombre: string): Promise<HTMLElement> {
      await userEvent.click(await screen.findByText(nombre));
      return screen.findByTestId("numpad");
    }

    async function teclear(numpad: HTMLElement, teclas: string[]): Promise<void> {
      for (const tecla of teclas) {
        await userEvent.click(within(numpad).getByRole("button", { name: tecla }));
      }
    }

    it("tocar «g», teclear 250 y confirmar deja 0.25 kg en el carrito y la pista «(250 g)»", async () => {
      await renderPos();
      useCartStore.getState().add(QUESO);

      const numpad = await abrirTeclado("Queso Oaxaca");
      await userEvent.click(within(numpad).getByRole("button", { name: GRAMOS }));
      await teclear(numpad, ["2", "5", "0"]);
      await userEvent.click(screen.getByRole("button", { name: /ocultar teclado/i }));

      const linea = useCartStore.getState().lines[0];
      expect(linea?.quantity).toBe("0.25");
      expect(screen.getByTestId(`cart-qty-${linea?.key}`)).toHaveTextContent(
        "0.250 kilogramos (250 g)",
      );
      // El importe no cambia: 0.250 kg × $185.00.
      expect(screen.getByTestId(`cart-total-${linea?.key}`)).toHaveTextContent("46.25");
      expect(screen.getByTestId("cart-total")).toHaveTextContent("46.25");
    });

    it("al tocar «g» el campo queda vacío y en gris dice los gramos del renglón, sin cambiar lo vendido", async () => {
      await renderPos();
      useCartStore.getState().add(QUESO);

      const numpad = await abrirTeclado("Queso Oaxaca");
      await userEvent.click(within(numpad).getByRole("button", { name: GRAMOS }));

      const campo = within(numpad).getByLabelText("Cantidad");
      expect(campo).toHaveValue("");
      expect(campo).toHaveAttribute("placeholder", "1000");
      expect(useCartStore.getState().lines[0]?.quantity).toBe("1");
      expect(within(numpad).getByRole("button", { name: GRAMOS })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
    });

    it("en «g» acepta un decimal y no el segundo", async () => {
      await renderPos();
      useCartStore.getState().add(QUESO);

      const numpad = await abrirTeclado("Queso Oaxaca");
      await userEvent.click(within(numpad).getByRole("button", { name: GRAMOS }));
      await teclear(numpad, ["2", "5", "0", ".", "5", "5"]);

      expect(within(numpad).getByLabelText("Cantidad")).toHaveValue("250.5");
      expect(useCartStore.getState().lines[0]?.quantity).toBe("0.2505");
    });

    it("en «g» el teclado de la computadora también escribe gramos", async () => {
      await renderPos();
      useCartStore.getState().add(QUESO);

      const numpad = await abrirTeclado("Queso Oaxaca");
      await userEvent.click(within(numpad).getByRole("button", { name: GRAMOS }));
      await userEvent.type(within(numpad).getByLabelText("Cantidad"), "600");

      expect(useCartStore.getState().lines[0]?.quantity).toBe("0.6");
    });

    it("en un empaque no hay botón de unidad: la cantidad son bolsas", async () => {
      await renderPos();
      useCartStore.getState().add({ ...QUESO, matchedPresentationId: BOLSA.id });

      const numpad = await abrirTeclado("Queso Oaxaca");

      expect(
        within(numpad).queryByRole("button", { name: /Escribir la cantidad en/ }),
      ).not.toBeInTheDocument();
    });

    it("en «Bolsa 1 Kg» de factor 1 no hay botón, aunque «g» esté recordado: «2» son 2 bolsas", async () => {
      localStorage.setItem(RECUERDO, "gr");
      await renderPos();
      useCartStore.getState().add({
        ...QUESO,
        presentations: [KILOGRAMO, BOLSA_1KG, BOLSA],
        matchedPresentationId: BOLSA_1KG.id,
      });

      const numpad = await abrirTeclado("Queso Oaxaca");
      expect(
        within(numpad).queryByRole("button", { name: /Escribir la cantidad en/ }),
      ).not.toBeInTheDocument();
      await teclear(numpad, ["Borrar el último dígito", "2"]);

      const linea = useCartStore.getState().lines[0];
      expect(linea?.quantity).toBe("2");
      // Entero: ni la pista en gramos ni «2 kilogramos» a secas.
      expect(screen.getByTestId(`cart-qty-${linea?.key}`)).toHaveTextContent(
        /^2 Bolsa 1 Kg \(2 kilogramos\)$/,
      );
      expect(screen.getByTestId(`cart-total-${linea?.key}`)).toHaveTextContent("370.00");
    });

    it("en la presentación base, el mismo queso sí ofrece el botón", async () => {
      await renderPos();
      useCartStore.getState().add({ ...QUESO, presentations: [KILOGRAMO, BOLSA_1KG, BOLSA] });

      const numpad = await abrirTeclado("Queso Oaxaca");

      expect(within(numpad).getByRole("button", { name: GRAMOS })).toBeInTheDocument();
    });

    it("en un producto por pieza no hay botón de unidad", async () => {
      await renderPos();
      useCartStore.getState().add(AGUA);

      const numpad = await abrirTeclado("Agua mineral");

      expect(
        within(numpad).queryByRole("button", { name: /Escribir la cantidad en/ }),
      ).not.toBeInTheDocument();
    });

    it("con «Solo enteros» en un producto por kilo sigue sin punto y sin botón de unidad", async () => {
      await renderPos();
      useCartStore.getState().add({
        ...QUESO,
        presentations: [{ ...KILOGRAMO, allowFractionalInput: false }],
      });

      const numpad = await abrirTeclado("Queso Oaxaca");

      expect(within(numpad).queryByRole("button", { name: "." })).not.toBeInTheDocument();
      expect(
        within(numpad).queryByRole("button", { name: /Escribir la cantidad en/ }),
      ).not.toBeInTheDocument();
    });

    it("en kg el teclado escribe kilos como siempre", async () => {
      await renderPos();
      useCartStore.getState().add(HARINA);

      const numpad = await abrirTeclado("Harina a granel");
      expect(within(numpad).getByRole("button", { name: KILOS })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await teclear(numpad, ["Borrar el último dígito", "1", ".", "5"]);

      const linea = useCartStore.getState().lines[0];
      expect(linea?.quantity).toBe("1.5");
      const cantidad = screen.getByTestId(`cart-qty-${linea?.key}`);
      expect(cantidad).toHaveTextContent("1.500 kilogramos");
      expect(cantidad).not.toHaveTextContent("(");
    });

    it("lo escrito en kilos debajo de 1 también dice sus gramos", async () => {
      await renderPos();
      useCartStore.getState().add(HARINA, { quantity: "0.35" });

      const key = useCartStore.getState().lines[0]?.key as string;
      expect(await screen.findByTestId(`cart-qty-${key}`)).toHaveTextContent(
        "0.350 kilogramos (350 g)",
      );
    });

    it("la unidad elegida se recuerda en el siguiente renglón por kilo", async () => {
      await renderPos();
      useCartStore.getState().add(QUESO);
      const numpad = await abrirTeclado("Queso Oaxaca");
      await userEvent.click(within(numpad).getByRole("button", { name: GRAMOS }));
      await userEvent.click(screen.getByRole("button", { name: /ocultar teclado/i }));

      useCartStore.getState().add(HARINA);
      const otro = await abrirTeclado("Harina a granel");

      expect(within(otro).getByRole("button", { name: GRAMOS })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await teclear(otro, ["5", "0", "0"]);
      const harina = useCartStore
        .getState()
        .lines.find((l) => l.type === "product" && l.productId === HARINA.id);
      expect(harina?.quantity).toBe("0.5");
    });
  });

  describe("el escáner (F4-CART-04)", () => {
    beforeEach(() => {
      // Desde 2026-09-17 la cámara solo se OFRECE donde el dedo es el puntero
      // principal: en una laptop apunta a la cara, no al anaquel. jsdom no
      // trae `matchMedia`, así que sin esto el componente no pinta nada y la
      // prueba falla por la razón equivocada — la premisa de este bloque es un
      // teléfono, que es donde el botón existe.
      Object.defineProperty(window, "matchMedia", {
        writable: true,
        configurable: true,
        value: (consulta: string) => ({
          matches: consulta.includes("pointer: coarse"),
          media: consulta,
          addEventListener: () => undefined,
          removeEventListener: () => undefined,
          addListener: () => undefined,
          removeListener: () => undefined,
          onchange: null,
          dispatchEvent: () => false,
        }),
      });
    });

    afterEach(() => {
      Reflect.deleteProperty(window, "matchMedia");
    });

    /**
     * jsdom no tiene cámara: `decodeFromVideoDevice` falla y el componente cae
     * en su rama de degradación. Eso es exactamente lo que hay que probar —
     * **la búsqueda manual sigue viva**. Un mostrador no puede quedarse sin
     * vender porque alguien dijo que no a un diálogo del navegador.
     */
    it("sin cámara lo dice y la búsqueda manual sigue funcionando", async () => {
      mocked.lookup.mockResolvedValue({ warehouseId: "w1", exact: false, items: [AGUA] });
      await renderPos();

      await userEvent.click(await screen.findByRole("button", { name: /Escanear/ }));

      expect(await screen.findByTestId("scanner-unavailable")).toBeInTheDocument();

      await userEvent.type(screen.getByLabelText("Buscar"), "agua");
      expect(await screen.findByRole("button", { name: /Agua mineral/ })).toBeInTheDocument();
    });
  });
});

/**
 * F4-UI-01 y F4-UI-02 — la pantalla de venta y el cobro.
 *
 * Lo que se protege son las dos garantías que hacen que un mostrador funcione:
 * que un doble tap **no cobre dos veces**, y que un rechazo del servidor caiga
 * SOBRE el renglón culpable en vez de arriba de todo.
 */
describe("Cobrar (F4-UI-01 / F4-UI-02)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useCartStore.getState().clear();
    mocked.getSession.mockResolvedValue({ session: sesion() });
    mocked.getSessionTotals.mockResolvedValue({
      totals: [],
      cashExpenses: { total: "0", count: 0, items: [] },
      openingCash: "0",
      expectedCash: "0",
      tips: [],
    });
  });

  const venta = (): posApi.Sale => ({
    id: "sale-1",
    folio: "VTA-000007",
    barcode: "202608210007",
    warehouseId: "w1",
    status: "completed",
    paymentMethod: "cash",
    cashReceived: null,
    tipAmount: null,
    tipMethod: null,
    subtotal: "25.00",
    discount: "0.00",
    total: "25.00",
    createdAt: "2026-08-21T16:00:00.000Z",
    items: [],
    annotations: [],
  });

  async function conCarrito(usuario?: AuthUser) {
    await renderPos(usuario);
    useCartStore.getState().add(AGUA, { quantity: "2" }); // 2 × 12.50 = 25.00
    await userEvent.click(await screen.findByRole("button", { name: "Cobrar" }));
    return screen.findByTestId("checkout-panel");
  }

  describe("la pantalla", () => {
    it("sin líneas no deja abrir el cobro: no hay nada que cobrar", async () => {
      await renderPos();

      expect(screen.getByRole("button", { name: "Cobrar" })).toBeDisabled();
    });

    it("con un renglón sin cantidad, Cobrar espera", async () => {
      await renderPos();
      useCartStore.getState().add(AGUA, { quantity: "1" });
      await waitFor(() => expect(screen.getByRole("button", { name: "Cobrar" })).toBeEnabled());

      useCartStore.getState().setQuantity(useCartStore.getState().lines[0]?.key ?? "", "");

      await waitFor(() => expect(screen.getByRole("button", { name: "Cobrar" })).toBeDisabled());
    });

    /**
     * Con un escaneo del lector todavía agregándose (2026-11-16), «Cobrar»
     * espera: el cobro desmonta el buscador y su fila, y la venta saldría sin
     * el último producto.
     */
    it("con un escaneo todavía agregándose, Cobrar espera", async () => {
      await renderPos();
      useCartStore.getState().add(AGUA, { quantity: "1" });
      // Primero habilitado: si no, el aserto de abajo pasaría por el carrito
      // vacío y no por el escaneo pendiente.
      await waitFor(() => expect(screen.getByRole("button", { name: "Cobrar" })).toBeEnabled());

      useCartStore.setState({ pendingScans: 1 });

      await waitFor(() => expect(screen.getByRole("button", { name: "Cobrar" })).toBeDisabled());

      useCartStore.setState({ pendingScans: 0 });

      await waitFor(() => expect(screen.getByRole("button", { name: "Cobrar" })).toBeEnabled());
    });

    /**
     * Filas, unidades y servicios también en el cobro (Carlos, 2026-11-16):
     * discreto, arriba del total, con la misma regla que el ticket.
     */
    it("el cobro dice filas, unidades y servicios arriba del total", async () => {
      await renderPos();
      useCartStore.getState().add(AGUA, { quantity: "3" });
      useCartStore.getState().add(HARINA, { quantity: "0.5" });
      useCartStore.getState().add(IMPRESION, { quantity: "2" });
      await userEvent.click(await screen.findByRole("button", { name: "Cobrar" }));

      const panel = await screen.findByTestId("checkout-panel");
      expect(within(panel).getByText("Filas: 3 · Unidades: 4 · Servicios: 2")).toBeInTheDocument();
    });

    /** «Bolsa 1 Kg» vale lo mismo que el kilo, pero se cuenta por bolsas (Carlos, 2026-12-23). */
    it("5 bolsas de 1 kg son 5 unidades; 2 kg a granel, una", async () => {
      await renderPos();
      const queso = { ...QUESO, presentations: [KILOGRAMO, BOLSA_1KG] };
      const enBolsas = { ...queso, matchedPresentationId: BOLSA_1KG.id };
      useCartStore.getState().add(enBolsas, { quantity: "5" });
      useCartStore.getState().add(queso, { quantity: "2" });
      expect(await screen.findByText("5 Bolsa 1 Kg (5 kilogramos)")).toBeInTheDocument();
      expect(screen.getByText("2 kilogramos")).toBeInTheDocument();
      await userEvent.click(await screen.findByRole("button", { name: "Cobrar" }));

      const panel = await screen.findByTestId("checkout-panel");
      expect(within(panel).getByText("Filas: 2 · Unidades: 6")).toBeInTheDocument();
    });

    it("sin servicios el cobro no dice «Servicios»", async () => {
      const panel = await conCarrito();

      expect(within(panel).getByText("Filas: 1 · Unidades: 2")).toBeInTheDocument();
      expect(within(panel).queryByText(/Servicios/)).not.toBeInTheDocument();
    });

    /**
     * El carrito queda a la VISTA mientras se cobra. Un modal encima taparía
     * justamente lo que hay que verificar antes de cobrar — y, si el servidor
     * rechaza una línea, el renglón culpable ya está en pantalla.
     */
    it("al cobrar, el carrito sigue visible", async () => {
      await conCarrito();

      expect(screen.getByTestId("cart-panel")).toBeInTheDocument();
    });
  });

  describe("el vuelto", () => {
    it("se calcula al escribir cuánto se recibe", async () => {
      await conCarrito();

      await userEvent.type(screen.getByLabelText("Con cuánto paga"), "50");

      expect(screen.getByTestId("checkout-change")).toHaveTextContent("25.00");
    });

    /**
     * Mientras no alcance, lo que hay que ver es cuánto FALTA — no un vuelto
     * negativo, que en un mostrador nadie sabe leer.
     */
    it("con efectivo insuficiente dice cuánto falta y no deja cobrar", async () => {
      await conCarrito();

      await userEvent.type(screen.getByLabelText("Con cuánto paga"), "10");

      expect(screen.getByTestId("checkout-missing")).toHaveTextContent("15.00");
      expect(screen.getByTestId("checkout-change")).toHaveTextContent("0.00");
      expect(screen.getByRole("button", { name: "Cobrar" })).toBeDisabled();
    });

    /**
     * Carlos, 2026-09-09: «Con cuánto paga» se captura como los demás importes
     * — símbolo y código de la moneda en el campo, dos decimales al salir — y
     * una coma no se descarta en silencio («50,5» no es «505»): se marca y no
     * deja cobrar.
     */
    it("va con la moneda del negocio y formatea a dos decimales al salir", async () => {
      await conCarrito();
      const campo = screen.getByLabelText("Con cuánto paga");
      expect(campo).toHaveAccessibleDescription(/MXN/);
      expect(within(screen.getByTestId("checkout-panel")).getByText("$")).toBeInTheDocument();
      await userEvent.type(campo, "50");
      await userEvent.tab();
      expect(campo).toHaveValue("50.00");
      expect(screen.getByTestId("checkout-change")).toHaveTextContent("25.00");
    });

    it("una coma en el importe marca el error y no deja cobrar", async () => {
      await conCarrito();
      await userEvent.type(screen.getByLabelText("Con cuánto paga"), "50,5");
      expect(screen.getByRole("alert")).toHaveTextContent("solo con números y punto decimal");
      expect(screen.getByRole("button", { name: "Cobrar" })).toBeDisabled();
    });

    /**
     * Tarjeta y transferencia se autorizan por su monto exacto fuera del
     * sistema: pedir "con cuánto paga" ahí sería una pregunta sin respuesta.
     */
    it("con tarjeta no se pregunta cuánto se recibe", async () => {
      await conCarrito();

      await userEvent.click(screen.getByRole("button", { name: "Tarjeta" }));

      expect(screen.queryByLabelText("Con cuánto paga")).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Cobrar" })).toBeEnabled();
    });
  });

  describe("el cobro", () => {
    /**
     * F10-MANFIX-15 — la venta en efectivo GUARDA con cuánto pagó el cliente:
     * así el ticket imprime Recibido y Cambio, también al reimprimirse. El
     * cambio no viaja: lo deriva el API del total que él mismo calcula.
     */
    it("en efectivo manda con cuánto pagó el cliente", async () => {
      mocked.createSale.mockResolvedValue(venta());
      await conCarrito();
      await userEvent.type(screen.getByLabelText("Con cuánto paga"), "50");

      await userEvent.click(screen.getByRole("button", { name: "Cobrar" }));

      await waitFor(() => expect(mocked.createSale).toHaveBeenCalledTimes(1));
      expect(mocked.createSale.mock.calls[0]?.[0]).toEqual({
        paymentMethod: "cash",
        lines: [{ productId: "prod-agua", presentationId: PIEZA.id, quantity: 2 }],
        cashReceived: 50,
      });
    });

    it("lo escrito en efectivo no viaja si al final se cobra con tarjeta", async () => {
      mocked.createSale.mockResolvedValue(venta());
      await conCarrito();
      await userEvent.type(screen.getByLabelText("Con cuánto paga"), "50");
      await userEvent.click(screen.getByRole("button", { name: "Tarjeta" }));

      await userEvent.click(screen.getByRole("button", { name: "Cobrar" }));

      await waitFor(() => expect(mocked.createSale).toHaveBeenCalledTimes(1));
      expect(mocked.createSale.mock.calls[0]?.[0]).not.toHaveProperty("cashReceived");
    });

    it("manda ids y cantidades con el método elegido, y avisa el folio", async () => {
      mocked.createSale.mockResolvedValue(venta());
      await conCarrito();
      await userEvent.click(screen.getByRole("button", { name: "Transferencia" }));

      await userEvent.click(screen.getByRole("button", { name: "Cobrar" }));

      await waitFor(() => expect(mocked.createSale).toHaveBeenCalledTimes(1));
      expect(mocked.createSale.mock.calls[0]?.[0]).toEqual({
        paymentMethod: "transfer",
        lines: [{ productId: "prod-agua", presentationId: PIEZA.id, quantity: 2 }],
      });
      expect(await screen.findByTestId("sale-done")).toHaveTextContent("VTA-000007");
    });

    /**
     * (2) Carlos: que el aviso de venta cobrada sea VERDE.
     *
     * Estaba en `bg-primary/10`, el mismo azul que usa la app para cualquier
     * información. Un cobro exitoso es la confirmación que el cajero busca de
     * reojo con el cliente enfrente: el verde se reconoce sin leer. Se usa el
     * token `--success` que ya existe, no un color crudo — la barrera de
     * theming lo exige y ya me cobró una vez.
     */
    it("el aviso de venta cobrada se ve como ÉXITO, no como información", async () => {
      mocked.createSale.mockResolvedValue(venta());
      await conCarrito();
      await userEvent.click(screen.getByRole("button", { name: "Transferencia" }));
      await userEvent.click(screen.getByRole("button", { name: "Cobrar" }));
      await waitFor(() => expect(mocked.createSale).toHaveBeenCalled());

      const aviso = await screen.findByTestId("sale-done");
      expect(aviso.className).toContain("success");
      expect(aviso.className).not.toContain("bg-primary");
    });

    /**
     * Carlos (2026-09-02): el ticket sale SOLO al cobrar, como el papel del
     * turno. El botón «Imprimir ticket» se queda para repetirlo.
     */
    it("cobrada la venta, el ticket se imprime solo, una vez, y el botón queda para repetirlo", async () => {
      mocked.createSale.mockResolvedValue(venta());
      mocked.printTicket.mockResolvedValue(undefined);
      await conCarrito();
      await userEvent.click(screen.getByRole("button", { name: "Transferencia" }));
      await userEvent.click(screen.getByRole("button", { name: "Cobrar" }));

      await screen.findByTestId("sale-done");
      await waitFor(() =>
        expect(mocked.printTicket).toHaveBeenCalledWith("sale", "sale-1", "VTA-000007", undefined),
      );
      expect(mocked.printTicket).toHaveBeenCalledTimes(1);
      expect(screen.getByRole("button", { name: "Imprimir ticket" })).toBeInTheDocument();
    });

    it("cobrada la venta, el carrito queda vacío para el siguiente cliente", async () => {
      mocked.createSale.mockResolvedValue(venta());
      await conCarrito();
      await userEvent.type(screen.getByLabelText("Con cuánto paga"), "50");

      await userEvent.click(screen.getByRole("button", { name: "Cobrar" }));

      await waitFor(() => expect(useCartStore.getState().lines).toHaveLength(0));
    });

    /**
     * F9-RECEP-29 — la venta de un servicio que genera turno (ley 31) trae el
     * número como anotación ENFÁTICA, y la franja verde lo muestra en grande:
     * el cajero se lo dicta al paciente sin esperar el papel. La caja no sabe
     * qué es un turno; traduce la clave que el módulo le mandó.
     */
    it("las anotaciones enfáticas salen en grande en la franja verde: «Turno 7», «Turno 8»", async () => {
      const turno = (value: string) => ({
        sourceModule: "reception" as const,
        labelKey: "reception.saleAnnotation.turn",
        value,
        emphasis: true,
      });
      mocked.createSale.mockResolvedValue({ ...venta(), annotations: [turno("7"), turno("8")] });
      await conCarrito();
      await userEvent.click(screen.getByRole("button", { name: "Transferencia" }));
      await userEvent.click(screen.getByRole("button", { name: "Cobrar" }));

      const aviso = await screen.findByTestId("sale-done");
      expect(
        within(aviso)
          .getAllByTestId("sale-annotation")
          .map((a) => a.textContent),
      ).toEqual(["Turno 7", "Turno 8"]);
      // Sin anotaciones no enfáticas, no hay renglón chico vacío.
      expect(within(aviso).queryByTestId("sale-annotations-minor")).not.toBeInTheDocument();
    });

    /**
     * QA del restaurante (2026-11-28): la franja decía «restaurant.saleAnnotation.table 3».
     * La anotación de cualquier módulo se traduce con el catálogo del web,
     * no solo la de Recepción.
     */
    it("la anotación del restaurante sale traducida: «Mesa 3», no la clave", async () => {
      mocked.createSale.mockResolvedValue({
        ...venta(),
        annotations: [
          {
            sourceModule: "restaurant",
            labelKey: "restaurant.saleAnnotation.table",
            value: "3",
            emphasis: true,
          },
        ],
      });
      await conCarrito();
      await userEvent.click(screen.getByRole("button", { name: "Transferencia" }));
      await userEvent.click(screen.getByRole("button", { name: "Cobrar" }));

      const aviso = await screen.findByTestId("sale-done");
      expect(within(aviso).getByTestId("sale-annotation")).toHaveTextContent(/^Mesa 3$/);
      expect(aviso).not.toHaveTextContent("saleAnnotation");
    });

    /**
     * F10-RESTO-CUENTAS (S3) — cambia la regla de F9-RECEP-29, con el visto
     * bueno de Carlos: lo NO enfático ya no se queda solo en el papel. Sale en
     * la franja, en chico debajo de lo grande, y nunca en grande.
     */
    it("una anotación NO enfática sale en chico en la franja, nunca en grande", async () => {
      mocked.createSale.mockResolvedValue({
        ...venta(),
        annotations: [
          {
            sourceModule: "reception",
            labelKey: "reception.saleAnnotation.turn",
            value: "7",
            emphasis: false,
          },
        ],
      });
      await conCarrito();
      await userEvent.click(screen.getByRole("button", { name: "Transferencia" }));
      await userEvent.click(screen.getByRole("button", { name: "Cobrar" }));

      const aviso = await screen.findByTestId("sale-done");
      expect(within(aviso).queryByTestId("sale-annotation")).not.toBeInTheDocument();
      const chica = within(aviso).getByTestId("sale-annotations-minor");
      expect(chica).toHaveTextContent(/^Turno 7$/);
      expect(chica.className).toContain("text-sm");
      expect(chica.className).not.toContain("text-2xl");
    });

    /**
     * F10-RESTO-CUENTAS (S2, S3) — Carlos: «cuando se cobra e imprime el ticket
     * que aparezca cuántas cuentas faltan por cobrar de esa mesa (ejemplo
     * cobrada 2 de 4)». La mesa sigue en grande; abajo, en chico y en el orden
     * en que el API las manda, la unión, la cuenta y cuántas van cobradas.
     */
    it("la cuenta de una mesa: «Mesa 3» en grande y abajo, en chico, la unión, la cuenta y las cobradas", async () => {
      const restaurante = (labelKey: string, value: string, emphasis = false) => ({
        sourceModule: "restaurant" as const,
        labelKey,
        value,
        emphasis,
      });
      mocked.createSale.mockResolvedValue({
        ...venta(),
        annotations: [
          restaurante("restaurant.saleAnnotation.table", "3", true),
          restaurante("restaurant.saleAnnotation.joined", "Mesa 3, Mesa 4"),
          restaurante("restaurant.saleAnnotation.check", "2 de 4"),
          restaurante("restaurant.saleAnnotation.charged", "2 de 4"),
        ],
      });
      await conCarrito();
      await userEvent.click(screen.getByRole("button", { name: "Transferencia" }));
      await userEvent.click(screen.getByRole("button", { name: "Cobrar" }));

      const aviso = await screen.findByTestId("sale-done");
      expect(
        within(aviso)
          .getAllByTestId("sale-annotation")
          .map((a) => a.textContent),
      ).toEqual(["Mesa 3"]);
      // Cada dato en su renglón (Carlos, 2026-12-01: «tal vez cada item en una línea»).
      expect(
        within(within(aviso).getByTestId("sale-annotations-minor"))
          .getAllByRole("listitem")
          .map((renglon) => renglon.textContent),
      ).toEqual(["Unión de: Mesa 3, Mesa 4", "Cuenta 2 de 4", "Cobradas: 2 de 4"]);
      expect(aviso).not.toHaveTextContent("saleAnnotation");
    });

    it("el botón deshabilitado frena el segundo clic mientras el primero está en vuelo", async () => {
      // Una promesa que no resuelve deja el primer intento colgado.
      mocked.createSale.mockImplementation(() => new Promise(() => {}));
      await conCarrito();
      await userEvent.type(screen.getByLabelText("Con cuánto paga"), "50");

      const boton = screen.getByRole("button", { name: "Cobrar" });
      await userEvent.click(boton);
      await userEvent.click(boton);

      expect(mocked.createSale).toHaveBeenCalledTimes(1);
    });

    /**
     * ⚠ LA INVARIANTE DE LA TAREA, y el test que de verdad la prueba.
     *
     * El botón deshabilitado NO alcanza: solo cubre la ventana en que el primer
     * intento sigue en vuelo. El caso que rompe una caja es el otro — el cobro
     * falla o la red se corta, el cajero vuelve a tocar, y **el servidor ya
     * había asentado la venta**. Ahí lo único que impide cobrar dos veces es que
     * el segundo intento traiga la MISMA clave.
     *
     * Por eso nace al ABRIR el panel y no en el clic. Un primer test que solo
     * hacía dos clics seguidos pasaba con la clave generada en el clic — probaba
     * el botón, no la clave.
     */
    it("tras un fallo, el reintento manda la MISMA clave: es lo que impide el doble cobro", async () => {
      mocked.createSale
        .mockRejectedValueOnce({
          statusCode: 0,
          message: "Network Error",
          error: "Network Error",
        })
        .mockResolvedValueOnce(venta());
      await conCarrito();
      await userEvent.type(screen.getByLabelText("Con cuánto paga"), "50");

      await userEvent.click(screen.getByRole("button", { name: "Cobrar" }));
      await screen.findByRole("alert");
      await userEvent.click(screen.getByRole("button", { name: "Cobrar" }));

      await waitFor(() => expect(mocked.createSale).toHaveBeenCalledTimes(2));
      const [primera, segunda] = mocked.createSale.mock.calls.map((c) => c[1]);
      expect(primera).toBe(segunda);
    });

    it("la clave es un UUID, no un contador ni la hora", async () => {
      mocked.createSale.mockResolvedValue(venta());
      await conCarrito();
      await userEvent.type(screen.getByLabelText("Con cuánto paga"), "50");

      await userEvent.click(screen.getByRole("button", { name: "Cobrar" }));

      await waitFor(() => expect(mocked.createSale).toHaveBeenCalled());
      expect(mocked.createSale.mock.calls[0]?.[1]).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
      );
    });
  });

  /**
   * F4-DISC (Carlos, 2026-09-09): el descuento del ticket se captura como los
   * demás importes y lo AUTORIZA un código que el Admin define en Mi perfil.
   * Sin código configurado el botón no existe —no hay nada que autorizar— y
   * un importe mal tecleado o sin código bloquea Cobrar en vez de descartarse
   * en silencio: «5,5» sin descuento sería un cobro de más que nadie ve.
   */
  describe("el descuento del ticket (F4-DISC)", () => {
    const conPin = (tenant: Partial<TenantBlock> = {}) =>
      demoUser(["pos:sell"], { discountCodeSetAt: "2026-09-09T15:00:00.000Z", ...tenant });

    it("sin código configurado no hay forma de aplicar descuento", async () => {
      await conCarrito();

      expect(screen.queryByRole("button", { name: "Aplicar descuento" })).not.toBeInTheDocument();
    });

    it("con código: el importe baja el total, se pinta la línea y viaja con código y motivo", async () => {
      mocked.createSale.mockResolvedValue(venta());
      const panel = within(await conCarrito(conPin()));
      await userEvent.click(panel.getByRole("button", { name: "Aplicar descuento" }));

      const importe = panel.getByLabelText("Descuento");
      expect(importe).toHaveAccessibleDescription(/MXN/);
      await userEvent.type(importe, "5");
      await userEvent.tab();
      expect(importe).toHaveValue("5.00");
      await userEvent.type(panel.getByLabelText("Código de autorización"), "1234");
      await userEvent.type(panel.getByLabelText("Motivo (opcional)"), " Cliente frecuente ");

      expect(screen.getByTestId("checkout-discount-lines")).toHaveTextContent(/−.*5\.00/);
      expect(screen.getByTestId("checkout-total")).toHaveTextContent("20.00");

      await userEvent.click(screen.getByRole("button", { name: "Transferencia" }));
      await userEvent.click(screen.getByRole("button", { name: "Cobrar" }));

      await waitFor(() => expect(mocked.createSale).toHaveBeenCalledTimes(1));
      expect(mocked.createSale.mock.calls[0]?.[0]).toEqual({
        paymentMethod: "transfer",
        lines: [{ productId: "prod-agua", presentationId: PIEZA.id, quantity: 2 }],
        discount: { amount: 5, code: "1234", reason: "Cliente frecuente" },
      });
    });

    it("el vuelto se calcula sobre el total ya descontado", async () => {
      const panel = within(await conCarrito(conPin()));
      await userEvent.click(panel.getByRole("button", { name: "Aplicar descuento" }));
      await userEvent.type(panel.getByLabelText("Descuento"), "5");
      await userEvent.type(panel.getByLabelText("Código de autorización"), "1234");

      await userEvent.type(panel.getByLabelText("Con cuánto paga"), "50");

      expect(screen.getByTestId("checkout-change")).toHaveTextContent("30.00");
    });

    /**
     * Visto al grabar el tutorial de descuentos (2026-12-16): el cobro decía
     * $450.00 y el carrito de la derecha seguía en $500.00, y el cajero no
     * sabía cuál cobrar.
     */
    it("con el descuento puesto, el carrito de la derecha también lo resta", async () => {
      const panel = within(await conCarrito(conPin()));
      await userEvent.click(panel.getByRole("button", { name: "Aplicar descuento" }));
      await userEvent.type(panel.getByLabelText("Descuento"), "5");
      await userEvent.type(panel.getByLabelText("Código de autorización"), "1234");

      expect(screen.getByTestId("checkout-total")).toHaveTextContent("20.00");
      expect(screen.getByTestId("cart-discount")).toHaveTextContent(/Descuento.*−.*5\.00/);
      expect(screen.getByTestId("cart-total")).toHaveTextContent("20.00");
    });

    it("un descuento que no vale (más que el subtotal) tampoco se resta en el carrito", async () => {
      const panel = within(await conCarrito(conPin()));
      await userEvent.click(panel.getByRole("button", { name: "Aplicar descuento" }));
      await userEvent.type(panel.getByLabelText("Descuento"), "30");
      await userEvent.type(panel.getByLabelText("Código de autorización"), "1234");

      expect(screen.queryByTestId("cart-discount")).not.toBeInTheDocument();
      expect(screen.getByTestId("cart-total")).toHaveTextContent("25.00");
    });

    it("al cancelar el cobro, el carrito vuelve al total sin descuento", async () => {
      const panel = within(await conCarrito(conPin()));
      await userEvent.click(panel.getByRole("button", { name: "Aplicar descuento" }));
      await userEvent.type(panel.getByLabelText("Descuento"), "5");
      await userEvent.type(panel.getByLabelText("Código de autorización"), "1234");
      expect(screen.getByTestId("cart-total")).toHaveTextContent("20.00");

      await userEvent.click(panel.getByRole("button", { name: "Cancelar" }));

      expect(screen.queryByTestId("checkout-panel")).not.toBeInTheDocument();
      expect(screen.queryByTestId("cart-discount")).not.toBeInTheDocument();
      expect(screen.getByTestId("cart-total")).toHaveTextContent("25.00");
    });

    it("con el impuesto aparte, el carrito resta el descuento antes de sumar el impuesto, igual que el cobro", async () => {
      const GST_PST: posApi.LookupItemTax = {
        groupCode: "GST_PST",
        components: [
          { code: "GST", name: "GST 5%", rate: "5" },
          { code: "PST", name: "PST 7%", rate: "7" },
        ],
      };
      await renderPos(conPin({ taxMode: "excluded", currency: "CAD" }));
      useCartStore.getState().add({ ...AGUA, tax: GST_PST }, { quantity: "8" }); // 100.00
      await userEvent.click(await screen.findByRole("button", { name: "Cobrar" }));
      const panel = within(await screen.findByTestId("checkout-panel"));
      await userEvent.click(panel.getByRole("button", { name: "Aplicar descuento" }));
      await userEvent.type(panel.getByLabelText("Descuento"), "10");
      await userEvent.type(panel.getByLabelText("Código de autorización"), "1234");

      expect(screen.getByTestId("cart-subtotal")).toHaveTextContent("100.00");
      expect(screen.getByTestId("cart-discount")).toHaveTextContent(/−.*10\.00/);
      // (100 − 10) × 1.12
      expect(screen.getByTestId("checkout-total")).toHaveTextContent("100.80");
      expect(screen.getByTestId("cart-total")).toHaveTextContent("100.80");
    });

    it("más que el subtotal se marca, no baja el total y no deja cobrar", async () => {
      const panel = within(await conCarrito(conPin()));
      await userEvent.click(panel.getByRole("button", { name: "Aplicar descuento" }));
      await userEvent.type(panel.getByLabelText("Descuento"), "26");
      await userEvent.type(panel.getByLabelText("Código de autorización"), "1234");
      await userEvent.click(screen.getByRole("button", { name: "Transferencia" }));

      expect(
        screen.getByText("El descuento no puede ser mayor que el subtotal"),
      ).toBeInTheDocument();
      expect(screen.getByTestId("checkout-total")).toHaveTextContent("25.00");
      expect(screen.getByRole("button", { name: "Cobrar" })).toBeDisabled();
    });

    it("una coma en el descuento no se descarta en silencio: bloquea Cobrar", async () => {
      const panel = within(await conCarrito(conPin()));
      await userEvent.click(panel.getByRole("button", { name: "Aplicar descuento" }));
      await userEvent.type(panel.getByLabelText("Descuento"), "5,5");
      await userEvent.click(screen.getByRole("button", { name: "Transferencia" }));

      expect(screen.getByTestId("checkout-total")).toHaveTextContent("25.00");
      expect(screen.getByRole("button", { name: "Cobrar" })).toBeDisabled();
    });

    it("el tope del negocio se respeta: 10 % de 25.00 son 2.50", async () => {
      const panel = within(await conCarrito(conPin({ discountMaxPercent: "10.00" })));
      await userEvent.click(panel.getByRole("button", { name: "Aplicar descuento" }));
      const importe = panel.getByLabelText("Descuento");
      expect(importe).toHaveAccessibleDescription(/10 %/);

      await userEvent.type(importe, "5");
      expect(screen.getByText(/supera el tope del negocio \(10 %/)).toBeInTheDocument();
      expect(screen.getByTestId("checkout-total")).toHaveTextContent("25.00");

      await userEvent.clear(importe);
      await userEvent.type(importe, "2.50");
      expect(screen.queryByText(/supera el tope/)).not.toBeInTheDocument();
      expect(screen.getByTestId("checkout-total")).toHaveTextContent("22.50");
    });

    it("sin código no se cobra: el descuento lo autoriza alguien, no el cajero", async () => {
      const panel = within(await conCarrito(conPin()));
      await userEvent.click(panel.getByRole("button", { name: "Aplicar descuento" }));
      await userEvent.type(panel.getByLabelText("Descuento"), "5");
      await userEvent.click(screen.getByRole("button", { name: "Transferencia" }));

      expect(screen.getByText("Escribe el código de 4 a 8 dígitos")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Cobrar" })).toBeDisabled();

      const codigo = panel.getByLabelText("Código de autorización");
      await userEvent.type(codigo, "12ab34");
      expect(codigo).toHaveValue("1234");
      expect(screen.getByRole("button", { name: "Cobrar" })).toBeEnabled();
    });

    it("«Quitar descuento» devuelve el total y no manda nada al servidor", async () => {
      mocked.createSale.mockResolvedValue(venta());
      const panel = within(await conCarrito(conPin()));
      await userEvent.click(panel.getByRole("button", { name: "Aplicar descuento" }));
      await userEvent.type(panel.getByLabelText("Descuento"), "5");
      await userEvent.type(panel.getByLabelText("Código de autorización"), "1234");
      expect(screen.getByTestId("checkout-total")).toHaveTextContent("20.00");

      await userEvent.click(panel.getByRole("button", { name: "Quitar descuento" }));

      expect(screen.getByTestId("checkout-total")).toHaveTextContent("25.00");
      expect(screen.queryByTestId("checkout-discount-lines")).not.toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: "Transferencia" }));
      await userEvent.click(screen.getByRole("button", { name: "Cobrar" }));
      await waitFor(() => expect(mocked.createSale).toHaveBeenCalledTimes(1));
      expect(mocked.createSale.mock.calls[0]?.[0]).not.toHaveProperty("discount");
    });
  });

  describe("el rechazo del servidor", () => {
    /**
     * ⚠ Lección del confirm mudo de F3: el error NUNCA se traga.
     */
    it("un rechazo se pinta, no deja el botón muerto", async () => {
      mocked.createSale.mockRejectedValue({
        statusCode: 422,
        message: "No hay suficiente existencia de «AGUA»: hay 1 y se piden 2.",
        error: "Unprocessable Entity",
        code: "inventory.insufficient_stock",
        sku: "AGUA",
      });
      await conCarrito();
      await userEvent.type(screen.getByLabelText("Con cuánto paga"), "50");

      await userEvent.click(screen.getByRole("button", { name: "Cobrar" }));

      expect(await screen.findByText(/No hay suficiente existencia/)).toBeInTheDocument();
    });

    /**
     * ⚠ LA OTRA INVARIANTE. En un carrito de ocho renglones, un mensaje que no
     * señala CUÁL obliga a revisarlos uno por uno con el cliente enfrente. El
     * `sku` viaja como dato en el cuerpo, no dentro del texto traducido.
     */
    it("el renglón culpable queda marcado, no solo el mensaje de arriba", async () => {
      mocked.createSale.mockRejectedValue({
        statusCode: 422,
        message: "No hay suficiente existencia de «AGUA».",
        error: "Unprocessable Entity",
        code: "inventory.insufficient_stock",
        sku: "AGUA",
      });
      await renderPos();
      useCartStore.getState().add(AGUA, { quantity: "2" });
      useCartStore.getState().add(HARINA, { quantity: "1" });
      await userEvent.click(await screen.findByRole("button", { name: "Cobrar" }));
      await userEvent.type(await screen.findByLabelText("Con cuánto paga"), "500");

      await userEvent.click(screen.getByRole("button", { name: "Cobrar" }));

      await waitFor(() => expect(useCartStore.getState().errorSku).toBe("AGUA"));
      const marcados = document.querySelectorAll("[data-rejected='true']");
      // UNO marcado, no los dos: señalar todos es no señalar ninguno.
      expect(marcados).toHaveLength(1);
    });

    it("corregir la cantidad borra la marca: el rechazo hablaba del estado viejo", async () => {
      mocked.createSale.mockRejectedValue({
        statusCode: 422,
        message: "No hay suficiente existencia.",
        error: "Unprocessable Entity",
        code: "inventory.insufficient_stock",
        sku: "AGUA",
      });
      await conCarrito();
      await userEvent.type(screen.getByLabelText("Con cuánto paga"), "50");
      await userEvent.click(screen.getByRole("button", { name: "Cobrar" }));
      await waitFor(() => expect(useCartStore.getState().errorSku).toBe("AGUA"));

      const key = useCartStore.getState().lines[0]?.key as string;
      useCartStore.getState().setQuantity(key, "1");

      expect(useCartStore.getState().errorSku).toBeNull();
    });

    it("un rechazo NO vacía el carrito: lo que se corrige es la línea", async () => {
      mocked.createSale.mockRejectedValue({
        statusCode: 422,
        message: "No hay suficiente existencia.",
        error: "Unprocessable Entity",
        code: "inventory.insufficient_stock",
      });
      await conCarrito();
      await userEvent.type(screen.getByLabelText("Con cuánto paga"), "50");

      await userEvent.click(screen.getByRole("button", { name: "Cobrar" }));

      await waitFor(() => expect(screen.getByRole("alert")).toBeInTheDocument());
      expect(useCartStore.getState().lines).toHaveLength(1);
    });
  });
});

/**
 * F4-TAX-17 — lo que el cajero ve y lo que cobra. En `included` el total es
 * el bruto y abajo dice cuánto va incluido; en `excluded` aparecen Subtotal,
 * una fila por componente y el TOTAL con el impuesto sumado, y el vuelto sale
 * de ESE total.
 */
describe("el impuesto en el carrito y en el cobro (F4-TAX-17)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useCartStore.getState().clear();
    mocked.getSession.mockResolvedValue({ session: sesion() });
    mocked.getSessionTotals.mockResolvedValue({
      totals: [],
      cashExpenses: { total: "0", count: 0, items: [] },
      openingCash: "0",
      expectedCash: "0",
      tips: [],
    });
  });

  const IVA: posApi.LookupItemTax = {
    groupCode: "VAT16",
    components: [{ code: "VAT", name: "IVA 16%", rate: "16" }],
  };
  const GST_PST: posApi.LookupItemTax = {
    groupCode: "GST_PST",
    components: [
      { code: "GST", name: "GST 5%", rate: "5" },
      { code: "PST", name: "PST 7%", rate: "7" },
    ],
  };

  it("incluido: el total es el bruto y la nota dice cuánto IVA va incluido", async () => {
    await renderPos();
    useCartStore.getState().add({ ...AGUA, tax: IVA }, { quantity: "8" });

    expect(await screen.findByTestId("cart-total")).toHaveTextContent("100.00");
    expect(screen.getByTestId("cart-tax-included")).toHaveTextContent("IVA 16% incluido");
    expect(screen.getByTestId("cart-tax-included")).toHaveTextContent("13.79");
    expect(screen.queryByTestId("cart-subtotal")).not.toBeInTheDocument();
  });

  it("excluido: Subtotal, GST y PST aparte, y el total con el impuesto sumado; pagar justo no marca faltante", async () => {
    const usuario = demoUser(["pos:sell", "pos:view"]);
    await renderPos({
      ...usuario,
      tenant: { ...usuario.tenant, taxMode: "excluded", currency: "CAD" },
    });
    useCartStore.getState().add({ ...AGUA, tax: GST_PST }, { quantity: "8" });

    expect(await screen.findByTestId("cart-subtotal")).toHaveTextContent("100.00");
    const filas = screen.getAllByTestId("cart-tax").map((f) => f.textContent);
    expect(filas[0]).toContain("GST 5%");
    expect(filas[0]).toContain("5.00");
    expect(filas[1]).toContain("PST 7%");
    expect(filas[1]).toContain("7.00");
    expect(screen.getByTestId("cart-total")).toHaveTextContent("112.00");

    await userEvent.click(screen.getByRole("button", { name: "Cobrar" }));
    expect(await screen.findByTestId("checkout-total")).toHaveTextContent("112.00");
    expect(screen.getAllByTestId("checkout-tax")).toHaveLength(2);
    await userEvent.type(screen.getByLabelText("Con cuánto paga"), "112");
    expect(screen.queryByTestId("checkout-missing")).not.toBeInTheDocument();
    expect(screen.getByTestId("checkout-change")).toHaveTextContent("0.00");
    expect(screen.getByRole("button", { name: "Cobrar" })).toBeEnabled();
  });
});

/**
 * F10-NOPRICE-02. La caja ya rechaza al cobrar lo que no tiene precio, pero
 * hasta ese momento el renglón decía «$0.00» como si fuera un precio. Carlos
 * (2026-11-24): «si hazlo» — que diga «Sin precio» desde que se escanea.
 */
describe("lo que no tiene precio lo dice antes de cobrar (F10-NOPRICE-02)", () => {
  const BISTEC: posApi.LookupProductItem = {
    ...AGUA,
    id: "prod-bistec",
    sku: "BISTEC-X",
    name: "Bistec",
    presentations: [{ ...PIEZA, id: "pres-bolsa", name: "Bistec 10Kg", price: null }],
  };

  beforeEach(() => {
    vi.clearAllMocks();
    useCartStore.getState().clear();
    mocked.getSession.mockResolvedValue({ session: sesion() });
    mocked.getSessionTotals.mockResolvedValue({
      totals: [],
      cashExpenses: { total: "0", count: 0, items: [] },
      openingCash: "0",
      expectedCash: "0",
      tips: [],
    });
  });

  const lineaUnica = () => {
    const key = useCartStore.getState().lines[0]?.key;
    return screen.getByTestId(`cart-line-${key}`);
  };

  it("un producto sin precio dice «Sin precio» en su renglón y en su importe, no $0.00", async () => {
    mocked.lookup.mockResolvedValue({
      warehouseId: "w1",
      exact: true,
      items: [{ ...BISTEC, matchedBy: "barcode" }],
    });
    await renderPos();

    await userEvent.type(screen.getByLabelText("Buscar"), "21000000001239");
    await waitFor(() => expect(useCartStore.getState().lines).toHaveLength(1));

    const key = useCartStore.getState().lines[0]?.key;
    expect(screen.getByTestId(`cart-total-${key}`)).toHaveTextContent("Sin precio");
    expect(lineaUnica()).toHaveTextContent("BISTEC-X · Sin precio");
    expect(lineaUnica()).not.toHaveTextContent("$0.00");
  });

  it("con precio, el renglón sigue diciendo su importe", async () => {
    mocked.lookup.mockResolvedValue({
      warehouseId: "w1",
      exact: true,
      items: [{ ...AGUA, matchedBy: "barcode" }],
    });
    await renderPos();

    await userEvent.type(screen.getByLabelText("Buscar"), "7501234567001");
    await waitFor(() => expect(useCartStore.getState().lines).toHaveLength(1));

    const key = useCartStore.getState().lines[0]?.key;
    expect(screen.getByTestId(`cart-total-${key}`)).toHaveTextContent("$12.50");
    expect(lineaUnica()).not.toHaveTextContent("Sin precio");
  });

  it("en la lista de resultados, el producto sin precio dice «Sin precio»", async () => {
    mocked.lookup.mockResolvedValue({ warehouseId: "w1", exact: false, items: [BISTEC, AGUA] });
    await renderPos();

    await userEvent.type(screen.getByLabelText("Buscar"), "bi");

    expect(await screen.findByRole("button", { name: /Bistec.*Sin precio/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Agua mineral.*\$12\.50/ })).toBeInTheDocument();
  });

  it("un servicio sin precio sigue como antes: la regla es de los productos", async () => {
    mocked.lookup.mockResolvedValue({
      warehouseId: "w1",
      exact: false,
      items: [{ ...IMPRESION, price: null }],
    });
    await renderPos();

    await userEvent.type(screen.getByLabelText("Buscar"), "imp");

    expect(await screen.findByRole("button", { name: /Impresión.*\$0\.00/ })).toBeInTheDocument();
  });
});
