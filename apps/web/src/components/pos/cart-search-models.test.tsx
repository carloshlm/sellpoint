import { POS_MODEL_RESULTS } from "@sellpoint/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { createI18n } from "@/i18n";
import * as posApi from "@/lib/pos/api";
import * as modelsApi from "@/lib/product-models/api";
import { type AuthUser, useAuthStore } from "@/stores/auth.store";
import { useCartStore } from "@/stores/cart.store";
import { buildTenisModel, tenisVariant, variantsUser } from "@/test/product-model-fixture";
import { CartSearch } from "./cart-search";

/**
 * F10-VARIANT-12 — en caja, buscar el modelo y elegir la talla.
 *
 * Con el módulo encendido, escribir «Runner» trae el modelo «Tenis Runner»
 * además de los productos de siempre. Elegirlo abre la tabla de sus tallas y
 * colores con la existencia de cada variante, y la que se elige entra al
 * carrito como cualquier producto. Escanear la etiqueta de una variante la
 * sigue agregando directo, sin pasar por el modelo.
 *
 * Sin el módulo, la búsqueda es la de siempre: ni modelos, ni llamadas a
 * `/product-models` (sin el módulo, el API contesta 402).
 */
let proximoCodigo = "";

vi.mock("@/components/pos/barcode-scanner", () => ({
  BarcodeScanner: ({ onScan }: { onScan: (texto: string) => void }) => (
    <button type="button" onClick={() => onScan(proximoCodigo)}>
      simular-escaneo
    </button>
  ),
}));

vi.mock("@/lib/pos/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/pos/api")>()),
  lookup: vi.fn(),
  lookupModelVariants: vi.fn(),
}));

vi.mock("@/lib/product-models/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/product-models/api")>()),
  listProductModels: vi.fn(),
  getProductModel: vi.fn(),
}));

const lookupMock = vi.mocked(posApi.lookup);
const modelVariantsMock = vi.mocked(posApi.lookupModelVariants);
const listModelsMock = vi.mocked(modelsApi.listProductModels);
const getModelMock = vi.mocked(modelsApi.getProductModel);

const CAJA = ["pos:sell", "products:read"];

/** Una variante del tenis como la manda la caja: un producto listo para el carrito. */
function posVariant(
  talla: string,
  color: string,
  extra: Partial<posApi.LookupProductItem> = {},
): posApi.LookupProductItem {
  const variant = tenisVariant(talla, color);
  return {
    type: "product",
    matchedBy: "model",
    id: variant.id,
    sku: variant.sku,
    name: variant.name,
    baseUnit: "unit",
    isComposite: false,
    available: "4",
    expired: "0",
    presentations: [
      {
        id: `pres-${variant.id}`,
        name: "Pieza",
        factor: "1",
        price: "899.00",
        barcode: null,
        isDefaultSale: true,
        allowFractionalInput: false,
      },
    ],
    matchedPresentationId: null,
    ...extra,
  };
}

const TENIS_EN_BUSQUEDA: modelsApi.ProductModelSummary = {
  id: "model-tenis",
  code: "TENRUN",
  name: "Tenis Runner",
  axisNames: ["Talla", "Color"],
  variantCount: 6,
  archived: false,
};

/** Las variantes que la caja vende: todas menos el 28 Blanco, que está agotado. */
function variantesEnCaja(): posApi.ModelVariantsLookup {
  return {
    warehouseId: "w1",
    items: [
      posVariant("26", "Negro"),
      posVariant("26", "Blanco"),
      posVariant("27", "Negro", { available: "3" }),
      posVariant("27", "Blanco"),
      posVariant("28", "Negro"),
    ],
  };
}

function renderBuscador(user: AuthUser | null) {
  useAuthStore.setState({ accessToken: user === null ? null : "jwt", user });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <I18nextProvider i18n={createI18n()}>
        <CartSearch />
      </I18nextProvider>
    </QueryClientProvider>,
  );
  return screen.getByRole("textbox", { name: "Buscar" });
}

/** Como escribe el lector: un dígito por evento sobre lo que ya hay, y el Enter. */
const teclearConLector = (codigo: string) => {
  const campo = screen.getByRole("textbox", { name: "Buscar" }) as HTMLInputElement;
  let valor = campo.value;
  for (const caracter of codigo) {
    valor += caracter;
    fireEvent.change(campo, { target: { value: valor } });
  }
  fireEvent.keyDown(campo, { key: "Enter" });
};

beforeEach(() => {
  lookupMock.mockReset();
  modelVariantsMock.mockReset();
  listModelsMock.mockReset();
  getModelMock.mockReset();
  useCartStore.setState({ lines: [], pendingScans: 0 });
  lookupMock.mockResolvedValue({ warehouseId: "w1", exact: false, items: [] });
  listModelsMock.mockResolvedValue({ total: 1, page: 1, pageSize: 5, items: [TENIS_EN_BUSQUEDA] });
  getModelMock.mockResolvedValue(buildTenisModel());
  modelVariantsMock.mockResolvedValue(variantesEnCaja());
});

afterEach(() => {
  useAuthStore.setState({ accessToken: null, user: null });
});

describe("en caja, buscar el modelo y elegir la talla (F10-VARIANT-12)", () => {
  it("buscar «Runner» y elegir 27 · Negro agrega ese producto", async () => {
    const campo = renderBuscador(variantsUser(CAJA));

    await userEvent.type(campo, "Runner");
    await userEvent.click(
      await screen.findByRole("button", { name: "Tenis Runner (TENRUN): elegir Talla × Color" }),
    );
    const selector = await screen.findByRole("dialog", { name: "Tenis Runner" });
    await userEvent.click(await within(selector).findByRole("button", { name: /^27 · Negro/ }));

    await waitFor(() => expect(useCartStore.getState().lines).toHaveLength(1));
    const [linea] = useCartStore.getState().lines;
    expect(linea).toMatchObject({ productId: "var-27-negro", name: "Tenis Runner · 27 · Negro" });
    // El selector se cierra y el campo queda listo para el siguiente artículo.
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(campo).toHaveValue("");
    expect(listModelsMock).toHaveBeenCalledWith(expect.objectContaining({ query: "Runner" }));
    expect(modelVariantsMock).toHaveBeenCalledWith("model-tenis", undefined);
  });

  it("con el renglón del modelo a la vista, la búsqueda pide dejar fuera sus variantes (F10-VARIANT-14)", async () => {
    const campo = renderBuscador(variantsUser(CAJA));

    await userEvent.type(campo, "Runner");

    expect(
      await screen.findByRole("button", { name: /^Tenis Runner \(TENRUN\)/ }),
    ).toBeInTheDocument();
    expect(lookupMock).toHaveBeenLastCalledWith("Runner", undefined, { groupModels: true });
    // El API esconde las variantes de los mismos modelos que caben arriba.
    expect(listModelsMock).toHaveBeenCalledWith(
      expect.objectContaining({ query: "Runner", pageSize: POS_MODEL_RESULTS }),
    );
  });

  it("una variante agotada se ve como agotada y no se puede elegir", async () => {
    const campo = renderBuscador(variantsUser(CAJA));

    await userEvent.type(campo, "Runner");
    await userEvent.click(await screen.findByRole("button", { name: /^Tenis Runner \(TENRUN\)/ }));
    const selector = await screen.findByRole("dialog", { name: "Tenis Runner" });

    const agotada = await within(selector).findByRole("button", { name: "28 · Blanco: Agotada" });
    expect(agotada).toBeDisabled();
    expect(agotada).toHaveTextContent("Agotada");
    expect(within(selector).getByRole("button", { name: /^27 · Negro/ })).toHaveTextContent(
      "3 piezas disponibles",
    );
  });

  it("si los productos no encuentran nada pero hay un modelo, no dice «no encontramos nada»", async () => {
    const campo = renderBuscador(variantsUser(CAJA));

    await userEvent.type(campo, "Runner");

    expect(
      await screen.findByRole("button", { name: /^Tenis Runner \(TENRUN\)/ }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/No encontramos nada/)).not.toBeInTheDocument();
  });

  it("escanear el código de una variante la agrega directo, sin abrir el modelo", async () => {
    const etiqueta = posVariant("27", "Negro", { matchedBy: "barcode" });
    lookupMock.mockResolvedValue({ warehouseId: "w1", exact: true, items: [etiqueta] });
    renderBuscador(variantsUser(CAJA));

    teclearConLector("7501234567893");

    await waitFor(() => expect(useCartStore.getState().lines).toHaveLength(1));
    expect(useCartStore.getState().lines[0]).toMatchObject({ productId: "var-27-negro" });
    expect(lookupMock).toHaveBeenCalledTimes(1);
    expect(lookupMock).toHaveBeenCalledWith("7501234567893", undefined);
    // El lector no espera la búsqueda de modelos ni abre el selector.
    expect(listModelsMock).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("escanear con la cámara la etiqueta de una variante también la agrega directo", async () => {
    const etiqueta = posVariant("26", "Blanco", { matchedBy: "barcode" });
    lookupMock.mockResolvedValue({ warehouseId: "w1", exact: true, items: [etiqueta] });
    renderBuscador(variantsUser(CAJA));

    proximoCodigo = "7501234567800";
    await userEvent.click(screen.getByRole("button", { name: "simular-escaneo" }));

    await waitFor(() => expect(useCartStore.getState().lines).toHaveLength(1));
    expect(useCartStore.getState().lines[0]).toMatchObject({ productId: "var-26-blanco" });
    expect(listModelsMock).not.toHaveBeenCalled();
  });
});

describe("sin el módulo, la búsqueda de la caja sigue igual (F10-VARIANT-12)", () => {
  const VARIANTE_SUELTA = posVariant("27", "Negro", { matchedBy: "text" });

  it.each([
    ["el plan no incluye los modelos", variantsUser(CAJA, { inPlan: false })],
    ["«Usar modelos con tallas y colores» está apagado", variantsUser(CAJA, { switchedOn: false })],
    ["el rol no puede leer el catálogo", variantsUser(["pos:sell"])],
  ])("cuando %s, solo salen los productos y nadie pregunta por modelos", async (_caso, user) => {
    lookupMock.mockResolvedValue({ warehouseId: "w1", exact: false, items: [VARIANTE_SUELTA] });
    const campo = renderBuscador(user);

    await userEvent.type(campo, "Runner");

    expect(
      await screen.findByRole("button", { name: /Tenis Runner · 27 · Negro/ }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /TENRUN\)/ })).not.toBeInTheDocument();
    // Sin el renglón del modelo, sus variantes siguen en la lista: nada se esconde.
    expect(lookupMock).toHaveBeenLastCalledWith("Runner", undefined, { groupModels: false });
    expect(listModelsMock).not.toHaveBeenCalled();
    expect(getModelMock).not.toHaveBeenCalled();
    expect(modelVariantsMock).not.toHaveBeenCalled();
  });

  it("sin el módulo, lo que no se encuentra sigue diciendo «no encontramos nada»", async () => {
    const campo = renderBuscador(variantsUser(CAJA, { inPlan: false }));

    await userEvent.type(campo, "Runner");

    expect(await screen.findByText(/No encontramos nada/)).toBeInTheDocument();
  });
});
