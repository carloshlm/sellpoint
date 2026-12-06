import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { createI18n } from "@/i18n";
import * as posApi from "@/lib/pos/api";
import * as modelsApi from "@/lib/product-models/api";
import { useAuthStore } from "@/stores/auth.store";
import { buildTenisModel, tenisVariant, variantsUser } from "@/test/product-model-fixture";
import { VariantPicker } from "./variant-picker";

/**
 * F10-VARIANT-12 — el selector de la caja: las tallas y colores de un modelo
 * con lo que la caja puede vender de cada uno.
 *
 * Lo que la caja manda (`GET /pos/lookup/models/:id`) ya aplica sus reglas:
 * la variante que NO llega es la que no se vendería (agotada sin «Vender sin
 * existencias»), y se pinta agotada y deshabilitada. Con «Vender sin
 * existencias», la agotada llega con 0: se ve agotada, pero se puede elegir.
 */
vi.mock("@/lib/pos/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/pos/api")>()),
  lookupModelVariants: vi.fn(),
}));

vi.mock("@/lib/product-models/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/product-models/api")>()),
  getProductModel: vi.fn(),
}));

const modelVariantsMock = vi.mocked(posApi.lookupModelVariants);
const getModelMock = vi.mocked(modelsApi.getProductModel);

function posVariant(
  values: [string, string] | [string],
  extra: Partial<posApi.LookupProductItem> = {},
): posApi.LookupProductItem {
  const [talla, color] = values;
  const variant = tenisVariant(talla, color ?? "");
  return {
    type: "product",
    matchedBy: "model",
    id: color === undefined ? `var-${talla}` : variant.id,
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

function renderPicker(props: { warehouseId?: string } = {}) {
  const onPick = vi.fn();
  const onClose = vi.fn();
  useAuthStore.setState({ accessToken: "jwt", user: variantsUser(["pos:sell", "products:read"]) });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <I18nextProvider i18n={createI18n()}>
        <VariantPicker
          model={{ id: "model-tenis", code: "TENRUN", name: "Tenis Runner" }}
          onPick={onPick}
          onClose={onClose}
          {...props}
        />
      </I18nextProvider>
    </QueryClientProvider>,
  );
  return { onPick, onClose };
}

beforeEach(() => {
  modelVariantsMock.mockReset();
  getModelMock.mockReset();
  getModelMock.mockResolvedValue(buildTenisModel());
});

afterEach(() => {
  useAuthStore.setState({ accessToken: null, user: null });
});

describe("el selector de variantes de la caja (F10-VARIANT-12)", () => {
  it("agrupa por talla, con el color, la existencia y el precio de cada variante", async () => {
    modelVariantsMock.mockResolvedValue({
      warehouseId: "w1",
      items: [
        posVariant(["26", "Negro"]),
        posVariant(["26", "Blanco"], { available: "1" }),
        posVariant(["27", "Negro"]),
        posVariant(["27", "Blanco"]),
        posVariant(["28", "Negro"]),
        posVariant(["28", "Blanco"]),
      ],
    });
    renderPicker();

    const talla26 = await screen.findByRole("group", { name: "Talla 26" });
    const blanco = within(talla26).getByRole("button", { name: "26 · Blanco: 1 pieza disponible" });
    expect(blanco).toHaveTextContent("Blanco");
    expect(blanco).toHaveTextContent("$899.00");
    expect(screen.getAllByRole("group")).toHaveLength(3);
  });

  it("la variante que la caja no vende se ve agotada y no se puede elegir", async () => {
    modelVariantsMock.mockResolvedValue({
      warehouseId: "w1",
      items: [posVariant(["26", "Negro"]), posVariant(["27", "Negro"])],
    });
    const { onPick } = renderPicker();

    const agotada = await screen.findByRole("button", { name: "28 · Blanco: Agotada" });
    expect(agotada).toBeDisabled();
    await userEvent.click(agotada);
    expect(onPick).not.toHaveBeenCalled();
  });

  it("con «Vender sin existencias» la agotada llega con 0: se ve agotada pero se puede elegir", async () => {
    const enCero = posVariant(["28", "Blanco"], { available: "0" });
    modelVariantsMock.mockResolvedValue({ warehouseId: "w1", items: [enCero] });
    const { onPick } = renderPicker();

    const agotada = await screen.findByRole("button", { name: "28 · Blanco: Agotada" });
    expect(agotada).toBeEnabled();
    await userEvent.click(agotada);
    expect(onPick).toHaveBeenCalledWith(enCero);
  });

  it("con «Mostrar existencias» apagado no dice cuántas hay, y la variante se elige igual", async () => {
    const oculta = posVariant(["27", "Negro"], { available: null, expired: null });
    modelVariantsMock.mockResolvedValue({ warehouseId: "w1", items: [oculta] });
    const { onPick } = renderPicker();

    const boton = await screen.findByRole("button", { name: "27 · Negro" });
    expect(screen.queryByText(/disponible/)).not.toBeInTheDocument();
    await userEvent.click(boton);
    expect(onPick).toHaveBeenCalledWith(oculta);
  });

  it("un modelo de un solo eje muestra un botón por valor", async () => {
    getModelMock.mockResolvedValue(
      buildTenisModel({
        axes: [{ name: "Talla", values: ["CH", "M"] }],
        variants: [
          { ...tenisVariant("CH", ""), id: "var-CH", values: ["CH"] },
          { ...tenisVariant("M", ""), id: "var-M", values: ["M"] },
        ],
      }),
    );
    const chica = posVariant(["CH"]);
    modelVariantsMock.mockResolvedValue({ warehouseId: "w1", items: [chica] });
    const { onPick } = renderPicker();

    await userEvent.click(await screen.findByRole("button", { name: "CH: 4 piezas disponibles" }));
    expect(onPick).toHaveBeenCalledWith(chica);
    expect(screen.getByRole("button", { name: "M: Agotada" })).toBeDisabled();
    expect(screen.queryByRole("group")).not.toBeInTheDocument();
  });

  it("una combinación sin variante vigente no es un botón", async () => {
    const modelo = buildTenisModel();
    getModelMock.mockResolvedValue({
      ...modelo,
      variants: modelo.variants.map((variant) =>
        variant.id === "var-28-blanco" ? { ...variant, archived: true } : variant,
      ),
    });
    modelVariantsMock.mockResolvedValue({
      warehouseId: "w1",
      items: [posVariant(["26", "Negro"])],
    });
    renderPicker();

    await screen.findByRole("button", { name: /^26 · Negro/ });
    expect(screen.queryByRole("button", { name: /^28 · Blanco/ })).not.toBeInTheDocument();
  });

  it("pide las variantes contra el almacén que se le da (cotizar sin turno)", async () => {
    modelVariantsMock.mockResolvedValue({ warehouseId: "w9", items: [] });
    renderPicker({ warehouseId: "w9" });

    await screen.findByRole("button", { name: "26 · Negro: Agotada" });
    expect(modelVariantsMock).toHaveBeenCalledWith("model-tenis", "w9");
  });

  it("si no se pudo cargar, lo dice", async () => {
    modelVariantsMock.mockRejectedValue(new Error("boom"));
    renderPicker();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "No pudimos cargar las variantes de este modelo.",
    );
  });
});
