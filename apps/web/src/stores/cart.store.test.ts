import type {
  LookupConceptItem,
  LookupItemTax,
  LookupProductItem,
  LookupQuoteItem,
  LookupServiceItem,
} from "@/lib/pos/api";
import { buildAuthUser } from "@/test/auth-fixture";
import { useAuthStore } from "./auth.store";
import {
  aLineasDeVenta,
  type CartLine,
  type CartProductLine,
  type CartServiceLine,
  excedeElStock,
  impuestosDelCarrito,
  precioDeLinea,
  subtotalDelCarrito,
  totalDeLinea,
  totalDelCarrito,
  useCartStore,
} from "./cart.store";

/**
 * F4-CART-02 — el carrito.
 *
 * Lo que se protege acá no es "que se puedan agregar cosas" sino las tres
 * reglas que hacen que un ticket cuadre: que escanear dos veces sume en vez de
 * duplicar el renglón, que la presentación escaneada sea la que se cobra, y
 * que la aritmética no se desvíe.
 */

const PIEZA = {
  id: "pres-pieza",
  name: "Pieza",
  factor: "1",
  price: "12.50",
  barcode: "7501234567001",
  isDefaultSale: true,
  allowFractionalInput: false,
};

const CAJA = {
  id: "pres-caja",
  name: "Caja ×12",
  factor: "12",
  price: "140.00",
  barcode: "7501234567002",
  isDefaultSale: false,
  allowFractionalInput: false,
};

const AGUA: LookupProductItem = {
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

const MASAJE: LookupServiceItem = {
  type: "service",
  matchedBy: "service",
  id: "svc-masaje",
  code: "MAS",
  name: "Masaje",
  price: "400.00",
};

const COTIZACION: LookupQuoteItem = {
  type: "quote",
  matchedBy: "quote",
  id: "quote-1",
  folio: "COT-000001",
  status: "open",
  total: "500.00",
  lineCount: 2,
};

/** F4-CONCEPT-08: la línea de concepto llega SOLO desde una cotización cargada. */
const FLETE: LookupConceptItem = {
  type: "concept",
  matchedBy: "quote",
  id: "ql-flete",
  description: "Flete a domicilio",
  unitPrice: "150.00",
  sourceModule: null,
};

const carrito = () => useCartStore.getState();

describe("useCartStore (F4-CART-02)", () => {
  beforeEach(() => {
    useCartStore.getState().clear();
  });

  /**
   * F4-CONCEPT-08 — la tercera línea. Se identifica por la línea de la
   * cotización (`quoteLineId`): es lo que la venta manda, y lo único que
   * manda — el precio lo copia el servidor de la cotización.
   */
  describe("concepto", () => {
    it("agregar dos veces el mismo quoteLineId funde cantidades en un renglón", () => {
      carrito().add(FLETE, { quantity: "1" });
      carrito().add(FLETE, { quantity: "1" });

      expect(carrito().lines).toHaveLength(1);
      expect(carrito().lines[0]).toMatchObject({
        type: "concept",
        quoteLineId: "ql-flete",
        description: "Flete a domicilio",
        quantity: "2",
      });
    });

    it("pinta el precio del papel y nunca marca faltante", () => {
      carrito().add(FLETE);
      const linea = carrito().lines[0]!;

      expect(precioDeLinea(linea)).toBe("150.00");
      expect(totalDeLinea(linea)).toBe(150);
      expect(excedeElStock(linea)).toBe(false);
    });

    it("el payload lleva quoteLineId y cantidad, NUNCA precio ni descripción", () => {
      carrito().add(FLETE, { quantity: "2" });

      expect(aLineasDeVenta(carrito().lines)).toEqual([{ quoteLineId: "ql-flete", quantity: 2 }]);
    });
  });

  /**
   * F4-CONCEPT-10 — una línea cargada desde una cotización recuerda de qué
   * renglón salió. El servidor usa ese id para guardar el origen (qué módulo
   * lo emitió) sin cambiar de dónde sale el precio: del catálogo.
   */
  describe("el renglón que vino de una cotización", () => {
    it("manda su quoteLineId junto al producto, y una línea de búsqueda no", () => {
      const carrito = useCartStore.getState;
      carrito().add({ ...AGUA, matchedBy: "quote", quoteLineId: "ql-agua" });
      expect(aLineasDeVenta(carrito().lines)).toEqual([
        {
          productId: "prod-agua",
          presentationId: "pres-pieza",
          quoteLineId: "ql-agua",
          quantity: 1,
        },
      ]);

      carrito().clear();
      carrito().add(AGUA);
      expect(aLineasDeVenta(carrito().lines)).toEqual([
        { productId: "prod-agua", presentationId: "pres-pieza", quantity: 1 },
      ]);
    });

    it("no se funde con el mismo producto agregado por búsqueda: son renglones distintos", () => {
      const carrito = useCartStore.getState;
      carrito().add({ ...AGUA, matchedBy: "quote", quoteLineId: "ql-agua" });
      carrito().add(AGUA);
      expect(carrito().lines).toHaveLength(2);
      expect(aLineasDeVenta(carrito().lines)).toEqual([
        {
          productId: "prod-agua",
          presentationId: "pres-pieza",
          quoteLineId: "ql-agua",
          quantity: 1,
        },
        { productId: "prod-agua", presentationId: "pres-pieza", quantity: 1 },
      ]);
    });
  });

  describe("agregar", () => {
    it("una línea de producto nace con la presentación PREDETERMINADA", () => {
      carrito().add(AGUA);

      const linea = carrito().lines[0] as CartProductLine;
      expect(linea.type).toBe("product");
      expect(linea.presentationId).toBe(PIEZA.id);
      expect(linea.quantity).toBe("1");
    });

    /**
     * ⚠ LA INVARIANTE. El código de barras identifica la PRESENTACIÓN. Escanear
     * la caja de 12 y que el carrito preseleccione la pieza cobraría una en vez
     * de doce, y nadie lo notaría hasta el arqueo.
     */
    it("escanear la CAJA preselecciona la caja, no la predeterminada", () => {
      carrito().add({ ...AGUA, matchedBy: "barcode", matchedPresentationId: CAJA.id });

      expect((carrito().lines[0] as CartProductLine).presentationId).toBe(CAJA.id);
    });

    it("escanear DOS VECES el mismo código suma, no duplica el renglón", () => {
      carrito().add(AGUA);
      carrito().add(AGUA);

      expect(carrito().lines).toHaveLength(1);
      expect(carrito().lines[0]?.quantity).toBe("2");
    });

    /**
     * La caja de 12 y la pieza suelta son DOS renglones del ticket: distinto
     * precio, distinta cantidad. Fundirlos perdería lo que el cliente se lleva.
     */
    it("el mismo producto en dos presentaciones son dos renglones", () => {
      carrito().add(AGUA);
      carrito().add(AGUA, { presentationId: CAJA.id });

      expect(carrito().lines).toHaveLength(2);
    });

    it("un servicio entra sin presentación", () => {
      carrito().add(MASAJE);

      const linea = carrito().lines[0];
      expect(linea?.type).toBe("service");
      expect(linea && "presentationId" in linea).toBe(false);
    });

    /**
     * Una cotización no es un renglón: se vuelca con F4-QUOTE-04, que agrega
     * SUS líneas. Inventar un renglón acá dejaría al ticket sin saber qué
     * imprimir.
     */
    it("una cotización NO se agrega como línea", () => {
      carrito().add(COTIZACION);

      expect(carrito().lines).toHaveLength(0);
    });

    it("un producto sin presentación vendible no entra", () => {
      carrito().add({ ...AGUA, presentations: [] });

      expect(carrito().lines).toHaveLength(0);
    });
  });

  describe("cantidades", () => {
    it("acepta el texto tal cual, incluido el estado a medio teclear", () => {
      carrito().add(AGUA);
      const key = carrito().lines[0]?.key as string;

      // `Number("12.")` es `12`: guardar un número borraría el punto recién
      // escrito en el mismo render.
      carrito().setQuantity(key, "12.");

      expect(carrito().lines[0]?.quantity).toBe("12.");
    });

    it("suma sin arrastrar el error de la coma flotante", () => {
      carrito().add(AGUA, { quantity: "0.1" });
      carrito().add(AGUA, { quantity: "0.2" });

      expect(0.1 + 0.2).not.toBe(0.3);
      expect(carrito().lines[0]?.quantity).toBe("0.3");
    });
  });

  describe("cambiar la presentación", () => {
    it("mueve la línea a la otra presentación", () => {
      carrito().add(AGUA);
      const key = carrito().lines[0]?.key as string;

      carrito().setPresentation(key, CAJA.id);

      expect(carrito().lines).toHaveLength(1);
      expect((carrito().lines[0] as CartProductLine).presentationId).toBe(CAJA.id);
    });

    /**
     * Dos renglones de "Caja ×12" en el mismo ticket son un error de captura
     * que el cajero tendría que corregir a mano.
     */
    it("si ya hay un renglón de esa presentación, los FUNDE", () => {
      carrito().add(AGUA, { presentationId: CAJA.id, quantity: "2" });
      carrito().add(AGUA, { presentationId: PIEZA.id, quantity: "3" });
      const dePieza = carrito().lines.find(
        (l) => (l as CartProductLine).presentationId === PIEZA.id,
      )?.key as string;

      carrito().setPresentation(dePieza, CAJA.id);

      expect(carrito().lines).toHaveLength(1);
      expect(carrito().lines[0]?.quantity).toBe("5");
    });

    it("ignora una presentación que no es de ese producto", () => {
      carrito().add(AGUA);
      const key = carrito().lines[0]?.key as string;

      carrito().setPresentation(key, "pres-de-otro-producto");

      expect((carrito().lines[0] as CartProductLine).presentationId).toBe(PIEZA.id);
    });
  });

  describe("quitar y limpiar", () => {
    it("quita solo el renglón pedido", () => {
      carrito().add(AGUA);
      carrito().add(MASAJE);
      const key = carrito().lines[0]?.key as string;

      carrito().remove(key);

      expect(carrito().lines).toHaveLength(1);
      expect(carrito().lines[0]?.type).toBe("service");
    });

    it("limpiar borra las líneas Y el vínculo con la cotización", () => {
      carrito().add(AGUA);
      carrito().setQuoteId("quote-1");

      carrito().clear();

      expect(carrito().lines).toHaveLength(0);
      expect(carrito().quoteId).toBeNull();
    });
  });

  /**
   * F9-RESTO-40 — una cotización que se cobra «tal cual» deja el carrito como
   * llegó. El candado vive en el store y no solo en la pantalla: un escaneo
   * que seguía en la fila cuando se cargó la cotización tampoco entra.
   */
  describe("la cotización que se cobra tal cual (F9-RESTO-40)", () => {
    it("por omisión el carrito no está atado a una cotización tal cual", () => {
      expect(carrito()).toMatchObject({ chargeAsIs: false, quoteFolio: null });
    });

    it("con la marca no se agrega, no se quita, ni cambian la cantidad o la presentación", () => {
      carrito().add(AGUA, { quantity: "2" });
      const key = carrito().lines[0]?.key as string;
      carrito().setQuote({ id: "quote-9", folio: "COT-000009", chargeAsIs: true });
      const antes = carrito().lines;

      carrito().add(MASAJE);
      carrito().add(AGUA);
      carrito().remove(key);
      carrito().setQuantity(key, "5");
      carrito().setPresentation(key, CAJA.id);

      expect(carrito().lines).toEqual(antes);
      expect(carrito()).toMatchObject({
        quoteId: "quote-9",
        quoteFolio: "COT-000009",
        chargeAsIs: true,
      });
    });

    it("sin la marca, el carrito de una cotización se edita como siempre", () => {
      carrito().add(AGUA);
      const key = carrito().lines[0]?.key as string;
      carrito().setQuote({ id: "quote-1", folio: "COT-000001", chargeAsIs: false });

      carrito().setQuantity(key, "4");
      carrito().add(MASAJE);

      expect(carrito().lines.map((l) => l.quantity)).toEqual(["4", "1"]);
    });

    it("vaciar suelta la cotización: sin vínculo, sin folio y sin marca", () => {
      carrito().add(AGUA);
      carrito().setQuote({ id: "quote-9", folio: "COT-000009", chargeAsIs: true });

      carrito().clear();

      expect(carrito()).toMatchObject({
        lines: [],
        quoteId: null,
        quoteFolio: null,
        chargeAsIs: false,
      });
      carrito().add(AGUA);
      expect(carrito().lines).toHaveLength(1);
    });
  });

  describe("totales derivados", () => {
    it("el precio de una línea sale de SU presentación", () => {
      carrito().add(AGUA, { presentationId: CAJA.id });

      expect(precioDeLinea(carrito().lines[0] as CartProductLine)).toBe("140.00");
    });

    it("el importe de la línea es precio × cantidad", () => {
      carrito().add(AGUA, { quantity: "3" });

      expect(totalDeLinea(carrito().lines[0] as CartProductLine)).toBe(37.5);
    });

    it("el subtotal suma productos y servicios", () => {
      carrito().add(AGUA, { quantity: "2" }); // 25.00
      carrito().add(MASAJE); // 400.00

      expect(subtotalDelCarrito(carrito().lines)).toBe(425);
    });

    /**
     * El total tiene que coincidir con la suma de lo que el cliente lee
     * renglón por renglón. Redondear al final daría un centavo de diferencia
     * contra el papel, y esa discusión en el mostrador no la gana nadie.
     */
    it("el subtotal suma importes YA redondeados al centavo", () => {
      const conPrecioRaro = { ...PIEZA, price: "3.33" };
      carrito().add({ ...AGUA, presentations: [conPrecioRaro] }, { quantity: "1.5" });
      carrito().add(
        { ...AGUA, id: "otro", presentations: [{ ...conPrecioRaro, id: "p2" }] },
        { quantity: "1.5" },
      );

      // Cada renglón imprime 5.00 (4.995 redondeado). El total es 10.00.
      expect(subtotalDelCarrito(carrito().lines)).toBe(10);
    });

    it("una presentación sin precio no vuelve el total ilegible", () => {
      carrito().add({ ...AGUA, presentations: [{ ...PIEZA, price: null }] });

      expect(subtotalDelCarrito(carrito().lines)).toBe(0);
    });
  });

  describe("el aviso de faltante", () => {
    it("marca cuando se pide más de lo que hay, en unidad BASE", () => {
      // 5 cajas ×12 son 60 piezas y solo hay 50.
      carrito().add({ ...AGUA, matchedPresentationId: CAJA.id }, { quantity: "5" });

      expect(excedeElStock(carrito().lines[0] as CartProductLine)).toBe(true);
    });

    it("no marca cuando alcanza justo", () => {
      // 4 cajas son 48 de 50.
      carrito().add({ ...AGUA, matchedPresentationId: CAJA.id }, { quantity: "4" });

      expect(excedeElStock(carrito().lines[0] as CartProductLine)).toBe(false);
    });

    /**
     * F4-POSVIS: con «Mostrar existencias» apagado el API manda `available`
     * en null. Sin dato no hay aviso: decir «hay menos de N» ya sería
     * enseñar la existencia por la puerta de atrás.
     */
    it("sin el dato de existencia (available null) nunca marca", () => {
      carrito().add(
        { ...AGUA, available: null, expired: null, matchedPresentationId: CAJA.id },
        { quantity: "999" },
      );

      expect(excedeElStock(carrito().lines[0] as CartProductLine)).toBe(false);
    });

    it("un servicio nunca falta: no sale del anaquel", () => {
      carrito().add(MASAJE, { quantity: "99" });

      expect(excedeElStock(carrito().lines[0] as CartServiceLine)).toBe(false);
    });
  });

  describe("el cuerpo del cobro", () => {
    /**
     * ⚠ La regla que hace imposible manipular lo que se cobra desde el
     * navegador: **ids y cantidades, nunca precios.** El API relee el catálogo.
     */
    it("manda ids y cantidades, NUNCA precios", () => {
      carrito().add(AGUA, { quantity: "2" });
      carrito().add(MASAJE);

      const lineas = aLineasDeVenta(carrito().lines);

      expect(lineas).toEqual([
        { productId: "prod-agua", presentationId: PIEZA.id, quantity: 2 },
        { serviceId: "svc-masaje", quantity: 1 },
      ]);
      for (const linea of lineas) {
        expect(JSON.stringify(linea)).not.toContain("price");
      }
    });

    it("una cantidad a medio teclear se convierte a número, no a NaN", () => {
      carrito().add(AGUA);
      const key = carrito().lines[0]?.key as string;
      carrito().setQuantity(key, "12.");

      // Un NaN se serializa a `null` en JSON y el API contestaría un 422 sobre
      // un campo faltante que nadie podría explicar mirando la pantalla.
      expect(aLineasDeVenta(carrito().lines)[0]?.quantity).toBe(12);
    });
  });
});

/**
 * F4-TAX-16 — el impuesto del carrito con la MISMA función que el servidor
 * (`splitLineTax`). Los casos son los del e2e del API: en incluido 116 al 16%
 * es 16 y el total no cambia; en excluido 80 y 20 con GST 5 y PST 7 suman 12
 * en dos componentes; sin impuesto, cero.
 */
describe("el impuesto del carrito (F4-TAX-16)", () => {
  const IVA: LookupItemTax = {
    groupCode: "VAT16",
    components: [{ code: "VAT", name: "IVA 16%", rate: "16" }],
  };
  const GST_PST: LookupItemTax = {
    groupCode: "GST_PST",
    components: [
      { code: "GST", name: "GST 5%", rate: "5" },
      { code: "PST", name: "PST 7%", rate: "7" },
    ],
  };
  const IVA0: LookupItemTax = {
    groupCode: "VAT0",
    components: [{ code: "VAT", name: "IVA 0%", rate: "0" }],
  };
  const servicio = (price: string, tax: LookupItemTax | null): CartLine => ({
    key: `svc-${price}-${tax?.groupCode ?? "none"}`,
    type: "service",
    serviceId: "s1",
    code: "SRV",
    name: "Servicio",
    price,
    quantity: "1",
    tax,
  });

  it("incluido: 116 al 16% desglosa 16 y el total sigue siendo 116", () => {
    const lineas = [servicio("116", IVA)];
    const impuestos = impuestosDelCarrito(lineas, "included");
    expect(impuestos.total).toBe(16);
    expect(impuestos.base).toBe(100);
    expect(impuestos.byComponent).toEqual([
      { code: "VAT", name: "IVA 16%", rate: "16", amount: 16 },
    ]);
    expect(totalDelCarrito(lineas, "included")).toBe(116);
  });

  it("excluido: dos líneas con GST y PST suman por componente y el total lleva el impuesto", () => {
    const lineas = [servicio("80", GST_PST), servicio("20", GST_PST)];
    const impuestos = impuestosDelCarrito(lineas, "excluded");
    expect(impuestos.byComponent.map((c) => [c.code, c.amount])).toEqual([
      ["GST", 5],
      ["PST", 7],
    ]);
    expect(impuestos.total).toBe(12);
    expect(totalDelCarrito(lineas, "excluded")).toBe(112);
  });

  /**
   * Carlos (2026-11-01), VTA-000033: 0% y 16% comparten el componente `VAT`.
   * Juntar por código mostraba «IVA 0% incluido $17.24» en el cobro; el
   * servidor ya separa por tasa, y el carrito tiene que decir lo mismo que el
   * papel.
   */
  it("IVA 0% y 16% en el mismo carrito: un renglón por tasa, como el ticket", () => {
    const lineas = [servicio("150", IVA0), servicio("125", IVA)];
    const impuestos = impuestosDelCarrito(lineas, "included");
    expect(impuestos.byComponent).toEqual([
      { code: "VAT", name: "IVA 0%", rate: "0", amount: 0 },
      { code: "VAT", name: "IVA 16%", rate: "16", amount: 17.24 },
    ]);
    expect(impuestos.total).toBe(17.24);
  });

  /**
   * Carlos (2026-11-01), VTA-000109: el IVA del 16% sale de la suma de esa
   * tasa (110 − 110/1.16 = $15.17), no de redondear cada renglón ($15.18). El
   * cobro tiene que decir lo mismo que el papel.
   */
  it("VTA-000109: $110 al 16% llevan $15.17 de IVA, como el ticket", () => {
    const lineas = [
      servicio("46", IVA0),
      servicio("70", IVA),
      servicio("72", IVA0),
      servicio("40", IVA),
    ];
    const impuestos = impuestosDelCarrito(lineas, "included");
    expect(impuestos.total).toBe(15.17);
    expect(impuestos.base).toBe(212.83);
    expect(impuestos.byComponent).toEqual([
      { code: "VAT", name: "IVA 0%", rate: "0", amount: 0 },
      { code: "VAT", name: "IVA 16%", rate: "16", amount: 15.17 },
    ]);
    expect(totalDelCarrito(lineas, "included")).toBe(228);
  });

  it("sin impuesto (null o exento) no suma nada en ningún modo", () => {
    for (const mode of ["included", "excluded"] as const) {
      const lineas = [
        servicio("50", null),
        servicio("50", { groupCode: "EXEMPT", components: [] }),
      ];
      expect(impuestosDelCarrito(lineas, mode).total).toBe(0);
      expect(totalDelCarrito(lineas, mode)).toBe(100);
    }
  });

  it("el ítem del buscador deja su impuesto en la línea al agregarse", () => {
    useCartStore.getState().clear();
    useCartStore.getState().add({
      type: "service",
      matchedBy: "service",
      id: "s9",
      code: "CONS",
      name: "Consulta",
      price: "300",
      tax: IVA,
    });
    expect(useCartStore.getState().lines[0]?.tax).toEqual(IVA);
  });
});

/**
 * Carlos (2026-10-31): cerró sesión con un negocio, entró con otro y la caja
 * le mostró el «Oatmeal Bars» del primero. El carrito vive en memoria y nadie
 * lo vaciaba al cambiar de cuenta: ahora se vacía al DEJAR una identidad, con
 * la misma regla que la caché de React Query (`watchSessionIdentity`).
 */
describe("el carrito muere con la sesión", () => {
  beforeEach(() => {
    useAuthStore.getState().clearAuth();
    useCartStore.getState().clear();
  });

  it("cerrar sesión vacía el carrito", () => {
    useAuthStore.getState().setAuth("jwt-a", buildAuthUser({ id: "user-a" }));
    useCartStore.getState().add(AGUA);
    expect(useCartStore.getState().lines).toHaveLength(1);

    useAuthStore.getState().clearAuth();

    expect(useCartStore.getState().lines).toEqual([]);
  });

  it("entrar con otra cuenta sin cerrar sesión también lo vacía", () => {
    useAuthStore.getState().setAuth("jwt-a", buildAuthUser({ id: "user-a" }));
    useCartStore.getState().add(AGUA);

    useAuthStore.getState().setAuth("jwt-b", buildAuthUser({ id: "user-b" }));

    expect(useCartStore.getState().lines).toEqual([]);
  });

  it("renovar el token o cambiar el idioma NO lo vacía: es la misma sesión", () => {
    const ana = buildAuthUser({ id: "user-a" });
    useAuthStore.getState().setAuth("jwt-a", ana);
    useCartStore.getState().add(AGUA);

    useAuthStore.getState().setToken("jwt-a-renovado");
    useAuthStore.getState().setUser({ ...ana, locale: "en" });

    expect(useCartStore.getState().lines).toHaveLength(1);
  });
});

/**
 * Carlos (2026-11-01): con un ticket de muchos productos, recargar la página
 * borraba el carrito. Ahora se guarda en el navegador, con el sello de quién
 * lo armó y en qué turno, hasta que se cobra, se vacía o el turno se cierra.
 */
describe("el carrito sobrevive a una recarga", () => {
  const CLAVE = "sellpoint.cart";
  const guardado = () =>
    (JSON.parse(localStorage.getItem(CLAVE) ?? "{}") as { state?: Record<string, unknown> }).state;
  const recargar = async () => {
    vi.resetModules();
    return (await import("./cart.store")).useCartStore;
  };

  beforeEach(() => {
    useAuthStore.getState().clearAuth();
    useCartStore.getState().clear();
    localStorage.clear();
  });

  it("recargar la página conserva los productos, sus cantidades y la cotización", async () => {
    useCartStore.getState().claim("t1:u1", "s1");
    useCartStore.getState().add(AGUA, { quantity: "3" });
    useCartStore.getState().setQuoteId("q1");

    const recargado = await recargar();

    expect(recargado.getState().lines).toEqual(useCartStore.getState().lines);
    expect(recargado.getState().lines[0]?.quantity).toBe("3");
    expect(recargado.getState().quoteId).toBe("q1");
    // Solo los datos del carrito y su sello: nada de la sesión. F10-CHANNEL-09
    // suma el canal elegido y el número de pedido, que son de ESTA venta;
    // F9-RESTO-40, el folio de la cotización y si se cobra tal cual;
    // F10-SEC2-14, la llave del cobro.
    expect(Object.keys(guardado() ?? {}).sort()).toEqual([
      "channelId",
      "channelRef",
      "chargeAsIs",
      "checkoutKey",
      "lines",
      "owner",
      "quoteFolio",
      "quoteId",
      "sessionId",
    ]);
  });

  /**
   * F10-SEC2-14 — la llave del cobro vive con el carrito: una recarga a media
   * venta sin respuesta la conserva, y muere con el carrito.
   */
  it("la llave del cobro sobrevive a una recarga y muere con el carrito", async () => {
    useCartStore.getState().claim("t1:u1", "s1");
    useCartStore.getState().add(AGUA);
    const llave = useCartStore.getState().checkoutKeyFor("huella-1");
    expect(useCartStore.getState().checkoutKeyFor("huella-1")).toBe(llave);

    const recargado = await recargar();
    expect(recargado.getState().checkoutKeyFor("huella-1")).toBe(llave);
    expect(recargado.getState().checkoutKeyFor("huella-2")).not.toBe(llave);

    recargado.getState().clear();
    expect(recargado.getState().checkoutKey).toBeNull();
    recargado.getState().checkoutKeyFor("huella-1");
    recargado.getState().claim("t1:otra-cuenta", "s1");
    expect(recargado.getState().checkoutKey).toBeNull();
  });

  it("recargar no suelta la cotización tal cual: el carrito sigue atado (F9-RESTO-40)", async () => {
    useCartStore.getState().claim("t1:u1", "s1");
    useCartStore.getState().add(AGUA);
    useCartStore.getState().setQuote({ id: "q9", folio: "COT-000009", chargeAsIs: true });

    const recargado = await recargar();

    expect(recargado.getState()).toMatchObject({
      quoteId: "q9",
      quoteFolio: "COT-000009",
      chargeAsIs: true,
    });
  });

  it("el carrito de otra cuenta o de otro turno se descarta con su marca (F9-RESTO-40)", () => {
    useCartStore.getState().claim("t1:u1", "s1");
    useCartStore.getState().add(AGUA);
    useCartStore.getState().setQuote({ id: "q9", folio: "COT-000009", chargeAsIs: true });

    useCartStore.getState().claim("t1:u1", "s2");

    expect(useCartStore.getState()).toMatchObject({
      lines: [],
      quoteId: null,
      quoteFolio: null,
      chargeAsIs: false,
    });
  });

  it("un carrito guardado antes de la marca se lee sin ella (F9-RESTO-40)", async () => {
    localStorage.setItem(
      CLAVE,
      JSON.stringify({
        state: { lines: [], quoteId: "q1", channelId: null, channelRef: "", owner: "t1:u1" },
        version: 1,
      }),
    );

    const recargado = await recargar();

    expect(recargado.getState()).toMatchObject({
      quoteId: "q1",
      quoteFolio: null,
      chargeAsIs: false,
    });
  });

  it("recargar conserva el canal elegido y el número de pedido (F10-CHANNEL-09)", async () => {
    useCartStore.getState().claim("t1:u1", "s1");
    useCartStore.getState().add(AGUA);
    useCartStore.getState().setChannel("c-uber");
    useCartStore.getState().setChannelRef("4F2A");

    const recargado = await recargar();

    expect(recargado.getState()).toMatchObject({ channelId: "c-uber", channelRef: "4F2A" });
  });

  it("elegir otro canal borra el número de pedido; vaciar el carrito borra los dos (F10-CHANNEL-09)", () => {
    useCartStore.getState().setChannel("c-uber");
    useCartStore.getState().setChannelRef("4F2A");
    useCartStore.getState().setChannel("c-uber");
    expect(useCartStore.getState().channelRef).toBe("4F2A");

    useCartStore.getState().setChannel("c-mostrador");
    expect(useCartStore.getState()).toMatchObject({ channelId: "c-mostrador", channelRef: "" });

    useCartStore.getState().setChannelRef("X");
    useCartStore.getState().clear();
    expect(useCartStore.getState()).toMatchObject({ channelId: null, channelRef: "" });
  });

  it("otra cuenta no ve el carrito: un dueño distinto lo descarta, el mismo lo conserva", () => {
    useCartStore.getState().claim("t1:u1", "s1");
    useCartStore.getState().add(AGUA);

    useCartStore.getState().claim("t1:u1", "s1");
    expect(useCartStore.getState().lines).toHaveLength(1);

    useCartStore.getState().claim("t1:u2", "s9");
    expect(useCartStore.getState().lines).toEqual([]);
    expect(guardado()?.owner).toBe("t1:u2");
  });

  it("en la venta, el carrito de OTRO turno se descarta; uno armado sin turno se adopta", () => {
    // La cotización se arma sin turno y conserva lo que haya.
    useCartStore.getState().claim("t1:u1");
    useCartStore.getState().add(AGUA);

    useCartStore.getState().claim("t1:u1", "s1");
    expect(useCartStore.getState().lines).toHaveLength(1);
    expect(guardado()?.sessionId).toBe("s1");

    // Volver a la cotización no lo toca.
    useCartStore.getState().claim("t1:u1");
    expect(useCartStore.getState().lines).toHaveLength(1);

    // Un turno nuevo empieza con el carrito vacío.
    useCartStore.getState().claim("t1:u1", "s2");
    expect(useCartStore.getState().lines).toEqual([]);
  });

  it("una cotización armada después de cerrar el turno se conserva al abrir el siguiente", () => {
    useCartStore.getState().claim("t1:u1", "s1");
    useCartStore.getState().add(AGUA);
    // Cerrar el turno vacía el carrito.
    useCartStore.getState().clear();

    // Sin turno, en la cotización.
    useCartStore.getState().claim("t1:u1");
    useCartStore.getState().add(AGUA);

    // El turno nuevo la adopta.
    useCartStore.getState().claim("t1:u1", "s2");
    expect(useCartStore.getState().lines).toHaveLength(1);
  });

  it("vaciar el carrito lo deja vacío también después de recargar", async () => {
    useCartStore.getState().claim("t1:u1", "s1");
    useCartStore.getState().add(AGUA);
    useCartStore.getState().clear();

    expect((await recargar()).getState().lines).toEqual([]);
  });

  it("dejar la identidad borra también lo guardado", () => {
    useAuthStore.getState().setAuth("jwt-a", buildAuthUser({ id: "user-a" }));
    useCartStore.getState().add(AGUA);
    expect(guardado()?.lines).toHaveLength(1);

    useAuthStore.getState().clearAuth();

    expect(guardado()?.lines).toEqual([]);
  });

  it("si el navegador no deja guardar, el carrito sigue funcionando en memoria", () => {
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("cuota llena", "QuotaExceededError");
    });
    try {
      useCartStore.getState().add(AGUA);
      expect(useCartStore.getState().lines).toHaveLength(1);
    } finally {
      setItem.mockRestore();
    }
  });
});
