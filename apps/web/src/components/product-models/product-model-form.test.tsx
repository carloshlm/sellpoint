import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { createI18n } from "@/i18n";
import type { ApiError } from "@/lib/api";
import * as modelsApi from "@/lib/product-models/api";
import { createQueryClient } from "@/lib/query-client";
import { routeTree } from "@/routeTree.gen";
import { type AuthUser, useAuthStore } from "@/stores/auth.store";
import { buildTenisModel, buildTenisStock, variantsUser } from "@/test/product-model-fixture";

/**
 * F10-VARIANT-09 — «Agregar modelo»: el nombre, el código, hasta dos ejes con
 * sus valores como etiquetas y lo que comparten las variantes. La vista
 * previa cuenta las variantes y muestra su nombre y su SKU ANTES de guardar,
 * porque 10 tallas × 8 colores ya son 80 productos.
 */
vi.mock("@/lib/product-models/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/product-models/api")>()),
  createProductModel: vi.fn(),
  getProductModel: vi.fn(),
  getProductModelStock: vi.fn(),
  listProductModels: vi.fn(),
}));
vi.mock("@/lib/warehouses/api", () => ({ listWarehouses: vi.fn().mockResolvedValue([]) }));
vi.mock("@/lib/tenant/tax-api", () => ({
  getTaxSettings: vi.fn().mockResolvedValue({
    mode: "included",
    country: "MX",
    region: null,
    needsRegion: false,
    hasSales: false,
    groups: [
      {
        id: "tg-vat",
        code: "VAT16",
        name: "IVA 16%",
        isDefault: true,
        isActive: true,
        sortOrder: 0,
        usageCount: 0,
        rates: [{ code: "VAT", name: "IVA 16%", rate: "16" }],
      },
    ],
  }),
  updateTaxSettings: vi.fn(),
  deleteTaxGroup: vi.fn(),
}));

const mocked = vi.mocked(modelsApi);
const MANAGE = ["products:read", "products:manage", "warehouses:read"];

function renderNew(user: AuthUser = variantsUser(MANAGE)) {
  useAuthStore.getState().setAuth("jwt", user);
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/catalog/product-models/new"] }),
  });
  render(
    <I18nextProvider i18n={createI18n()}>
      <QueryClientProvider client={createQueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </I18nextProvider>,
  );
  return { router, user: userEvent.setup() };
}

/** Llena el tenis: 3 tallas por Enter y 2 colores pegados con coma. */
async function fillTenis(user: ReturnType<typeof userEvent.setup>) {
  await user.type(await screen.findByLabelText("Nombre del modelo"), "Tenis Runner");
  await user.type(screen.getByLabelText("Código del modelo"), "tenrun");
  await user.type(screen.getByLabelText("Valores de «Talla»"), "26{Enter}27{Enter}28{Enter}");
  await user.click(screen.getByLabelText("Valores de «Color»"));
  await user.paste("Negro, Blanco,");
}

const previewRows = () =>
  within(screen.getByRole("table", { name: "Vista previa de las variantes" }))
    .getAllByRole("row")
    .slice(1);

describe("Agregar un modelo (F10-VARIANT-09)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.getState().clearAuth();
    mocked.getProductModel.mockResolvedValue(buildTenisModel());
    mocked.getProductModelStock.mockResolvedValue(buildTenisStock());
  });

  it("el formulario vive en una tarjeta con su título, y sugiere «Talla» y «Color» como ejes", async () => {
    renderNew();

    const titulo = await screen.findByRole("heading", { level: 1, name: "Agregar modelo" });
    const tarjeta = titulo.closest('[data-slot="card"]');
    expect(tarjeta).not.toBeNull();
    expect(tarjeta).toContainElement(screen.getByLabelText("Nombre del modelo"));
    expect(screen.getByLabelText("Nombre del eje 1")).toHaveValue("Talla");
    expect(screen.getByLabelText("Nombre del eje 2")).toHaveValue("Color");
  });

  it("3 tallas × 2 colores muestran 6 renglones con su nombre y su SKU", async () => {
    const { user } = renderNew();

    await fillTenis(user);

    expect(screen.getByText("Se van a crear 6 variantes")).toBeInTheDocument();
    const renglones = previewRows();
    expect(renglones).toHaveLength(6);
    expect(renglones[0]).toHaveTextContent("Tenis Runner · 26 · Negro");
    expect(renglones[0]).toHaveTextContent("TENRUN-26-NEGRO");
    expect(renglones[5]).toHaveTextContent("Tenis Runner · 28 · Blanco");
    expect(renglones[5]).toHaveTextContent("TENRUN-28-BLANCO");
  });

  it("un valor repetido se marca y no deja guardar", async () => {
    const { user } = renderNew();
    await fillTenis(user);

    await user.type(screen.getByLabelText("Valores de «Color»"), "negro{Enter}");

    expect(screen.getByText("«negro» se repite en «Color»: quítalo.")).toBeInTheDocument();
    const etiqueta = screen.getByRole("button", { name: "Quitar negro" }).closest("li");
    expect(etiqueta).toHaveAttribute("data-invalid", "true");
    expect(screen.getByRole("button", { name: "Guardar" })).toBeDisabled();

    await user.click(screen.getByRole("button", { name: "Quitar negro" }));
    expect(screen.queryByText("«negro» se repite en «Color»: quítalo.")).toBeNull();
    expect(screen.getByRole("button", { name: "Guardar" })).toBeEnabled();
  });

  it("guarda el modelo con lo que comparten las variantes y abre su ficha", async () => {
    mocked.createProductModel.mockResolvedValue(buildTenisModel());
    const { user, router } = renderNew();
    await fillTenis(user);
    await user.type(screen.getByLabelText("Costo (sin impuesto)"), "450");
    await user.type(screen.getByLabelText("Precio de venta (con impuesto incluido)"), "899");

    await user.click(screen.getByRole("button", { name: "Guardar" }));

    await waitFor(() =>
      expect(mocked.createProductModel).toHaveBeenCalledWith({
        code: "TENRUN",
        name: "Tenis Runner",
        axes: [
          { name: "Talla", values: ["26", "27", "28"] },
          { name: "Color", values: ["Negro", "Blanco"] },
        ],
        cost: 450,
        price: 899,
        taxGroupId: null,
      }),
    );
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/catalog/product-models/model-tenis"),
    );
  });

  it("el 409 de un SKU que ya existe dice cuál, y marca su renglón", async () => {
    const conflicto: ApiError & { skus: string[] } = {
      statusCode: 409,
      error: "Conflict",
      code: "products.model_variant_sku_taken",
      message:
        "Ya tienes productos con el código interno de estas variantes: TENRUN-27-BLANCO. Cambia el código del modelo o esos valores.",
      skus: ["TENRUN-27-BLANCO"],
    };
    mocked.createProductModel.mockRejectedValue(conflicto);
    const { user } = renderNew();
    await fillTenis(user);

    await user.click(screen.getByRole("button", { name: "Guardar" }));

    expect(await screen.findByTestId("product-model-form-error")).toHaveTextContent(
      "TENRUN-27-BLANCO",
    );
    const ocupado = previewRows().find((row) => row.textContent?.includes("TENRUN-27-BLANCO"));
    expect(ocupado).toHaveTextContent("Ya existe");
    const libre = previewRows().find((row) => row.textContent?.includes("TENRUN-26-NEGRO"));
    expect(libre).not.toHaveTextContent("Ya existe");
  });

  it("más de 200 variantes se cuentan y no dejan guardar", async () => {
    const { user } = renderNew();
    await user.type(await screen.findByLabelText("Nombre del modelo"), "Calcetín");
    await user.type(screen.getByLabelText("Código del modelo"), "CAL");
    await user.click(screen.getByLabelText("Valores de «Talla»"));
    await user.paste(`${Array.from({ length: 21 }, (_, i) => String(i + 1)).join(",")},`);
    await user.click(screen.getByLabelText("Valores de «Color»"));
    await user.paste(`${Array.from({ length: 10 }, (_, i) => `C${i + 1}`).join(",")},`);

    expect(
      screen.getByText(
        "Serían 210 variantes y un modelo lleva hasta 200. Quita algunos valores de sus ejes.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("table", { name: "Vista previa de las variantes" })).toBeNull();
    expect(screen.getByRole("button", { name: "Guardar" })).toBeDisabled();
  });

  it("con un solo eje y el nombre que elija la tienda: la ferretería y sus medidas", async () => {
    mocked.createProductModel.mockResolvedValue(buildTenisModel());
    const { user } = renderNew();
    await user.type(await screen.findByLabelText("Nombre del modelo"), "Tornillo");
    await user.type(screen.getByLabelText("Código del modelo"), "TOR");
    await user.click(screen.getByRole("button", { name: "Quitar este eje" }));
    const eje = screen.getByLabelText("Nombre del eje 1");
    await user.clear(eje);
    await user.type(eje, "Medida");
    await user.type(screen.getByLabelText("Valores de «Medida»"), "1/4{Enter}3/8{Enter}");

    expect(screen.getByText("Se van a crear 2 variantes")).toBeInTheDocument();
    expect(previewRows()[1]).toHaveTextContent("Tornillo · 3/8");
    expect(previewRows()[1]).toHaveTextContent("TOR-3/8");
    expect(screen.getByRole("button", { name: "Agregar un segundo eje" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Guardar" }));
    await waitFor(() =>
      expect(mocked.createProductModel).toHaveBeenCalledWith(
        expect.objectContaining({ axes: [{ name: "Medida", values: ["1/4", "3/8"] }] }),
      ),
    );
  });

  it("sin datos, Guardar dice qué falta en vez de mandar", async () => {
    const { user } = renderNew();

    await user.click(await screen.findByRole("button", { name: "Guardar" }));

    expect(screen.getByText("Escribe el nombre del modelo.")).toBeInTheDocument();
    expect(screen.getByText("Escribe el código del modelo.")).toBeInTheDocument();
    expect(screen.getAllByText("Agrega al menos un valor.")).toHaveLength(2);
    expect(mocked.createProductModel).not.toHaveBeenCalled();
  });

  it("sin el módulo, la pantalla no se abre ni pide nada", async () => {
    renderNew(variantsUser(MANAGE, { inPlan: false }));

    expect(
      await screen.findByText("El plan de tu negocio no incluye los modelos con tallas y colores."),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText("Nombre del modelo")).toBeNull();
  });

  it("con el módulo apagado en Mi perfil, dice dónde se enciende", async () => {
    renderNew(variantsUser(MANAGE, { switchedOn: false }));

    expect(await screen.findByTestId("variants-gate")).toHaveTextContent(
      "Usar modelos con tallas y colores",
    );
    expect(screen.queryByLabelText("Nombre del modelo")).toBeNull();
  });
});
