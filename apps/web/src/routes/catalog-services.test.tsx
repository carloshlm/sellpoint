import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import type { AuthUser } from "@/stores/auth.store";
import { useAuthStore } from "@/stores/auth.store";
import { buildAuthUser } from "@/test/auth-fixture";
import { expectRowActionsColumn } from "@/test/row-actions";
import { buildTenantBlock } from "@/test/tenant-fixture";
import { buildWarehouse } from "@/test/warehouse-fixture";
import { createI18n } from "../i18n";
import * as catalogsApi from "../lib/catalogs/api";
import { createQueryClient } from "../lib/query-client";
import * as servicesApi from "../lib/services/api";
import * as importApi from "../lib/services/import-api";
import * as warehousesApi from "../lib/warehouses/api";
import { routeTree } from "../routeTree.gen";

/**
 * F3-SVC-04 — el catálogo de Servicios (CU-CAT-08).
 *
 * Un servicio se vende pero NO mueve inventario: acá no hay almacén, ni
 * presentación, ni lote. Es el CRUD más simple del sistema a propósito.
 */
vi.mock("../lib/services/import-api", () => ({
  downloadServiceImportTemplate: vi.fn(),
  readServiceImportFile: vi.fn().mockResolvedValue("QkFTRTY0"),
  runServiceImport: vi.fn(),
}));
vi.mock("../lib/services/api", () => ({
  listServices: vi.fn(),
  createService: vi.fn(),
  updateService: vi.fn(),
  removeService: vi.fn(),
}));

vi.mock("../lib/warehouses/api", () => ({
  listWarehouses: vi.fn(),
  createWarehouse: vi.fn(),
  updateWarehouse: vi.fn(),
}));
vi.mock("../lib/catalogs/api", async (importOriginal) => ({
  ...(await importOriginal<typeof catalogsApi>()),
  listCatalogs: vi.fn(),
  listFields: vi.fn(),
}));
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
      {
        id: "tg-ex",
        code: "EXEMPT",
        name: "Exento",
        isDefault: false,
        isActive: true,
        sortOrder: 1,
        usageCount: 0,
        rates: [],
      },
    ],
  }),
  updateTaxSettings: vi.fn(),
  deleteTaxGroup: vi.fn(),
}));

const mockedApi = vi.mocked(servicesApi);
const mockedCatalogs = vi.mocked(catalogsApi);
const mockedWarehouses = vi.mocked(warehousesApi.listWarehouses);

const ALMACENES: warehousesApi.Warehouse[] = [
  buildWarehouse(),
  buildWarehouse({ id: "w2", code: "ALM-002", name: "Bodega Norte" }),
];

const demoUser = (
  permissions: string[],
  costTaxMode: "included" | "excluded" = "excluded",
): AuthUser => buildAuthUser({ permissions, tenant: buildTenantBlock({ costTaxMode }) });

const servicio = (over: Partial<servicesApi.Service> = {}): servicesApi.Service => ({
  id: "s1",
  code: "CORTE",
  name: "Corte de cabello",
  description: null,
  cost: "40",
  price: "150",
  taxGroupId: null,
  isActive: true,
  warehouseIds: ["w1", "w2"],
  attributes: {},
  ...over,
});

async function renderServices(
  permissions = ["services:read", "services:manage"],
  costTaxMode: "included" | "excluded" = "excluded",
) {
  useAuthStore.getState().setAuth("jwt", demoUser(permissions, costTaxMode));
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/catalog/services"] }),
  });
  await router.load();
  render(
    <I18nextProvider i18n={createI18n()}>
      <QueryClientProvider client={createQueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </I18nextProvider>,
  );
}

describe("Catálogo de servicios (F3-SVC-04)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.getState().clearAuth();
    mockedApi.listServices.mockResolvedValue({
      rows: [servicio()],
      total: 1,
      page: 1,
      pageSize: 20,
    });
    mockedWarehouses.mockResolvedValue(ALMACENES);
  });

  it("lista los servicios con su código, nombre y precio", async () => {
    await renderServices();

    expect(await screen.findByText("Corte de cabello")).toBeInTheDocument();
    const fila = screen.getByText("Corte de cabello").closest("tr") as HTMLElement;
    expect(within(fila).getByText("CORTE")).toBeInTheDocument();
    // Formateado en la moneda del negocio (Carlos, 2026-09-07): si el campo de
    // captura dice «150.00», el listado no puede decir «150».
    expect(within(fila).getByText("$150.00")).toBeInTheDocument();
  });

  // Carlos, 2026-12-08: «Usar las mismas siluetas en los listados».
  it("mientras llegan los servicios pinta la silueta de la tabla, con sus mismas columnas", async () => {
    let responder!: (valor: Awaited<ReturnType<typeof servicesApi.listServices>>) => void;
    mockedApi.listServices.mockReturnValue(
      new Promise((resolve) => {
        responder = resolve;
      }),
    );
    await renderServices();

    const aviso = await screen.findByRole("status");
    expect(aviso).toHaveAttribute("aria-busy", "true");
    expect(aviso).toHaveTextContent("Cargando…");
    const encabezado = aviso.querySelector('[data-slot="table-skeleton-head"]');
    expect(encabezado).not.toBeNull();
    const columnas = encabezado?.querySelectorAll('[data-slot="skeleton"]').length;

    responder({ rows: [servicio()], total: 1, page: 1, pageSize: 20 });

    const tabla = (await screen.findByText("Corte de cabello")).closest("table") as HTMLElement;
    expect(within(tabla).getAllByRole("columnheader")).toHaveLength(columnas ?? -1);
    expect(screen.queryByTestId("table-skeleton")).not.toBeInTheDocument();
  });

  // Carlos (2026-11-01): en el celular Editar / Desactivar / Eliminar se
  // apilaban y la columna no tenía título.
  it("la última columna se titula «Acciones» y sus botones van en una línea", async () => {
    await renderServices();

    const fila = (await screen.findByText("Corte de cabello")).closest("tr") as HTMLElement;
    expectRowActionsColumn(within(fila).getByRole("button", { name: "Editar" }));
    expect(within(fila).getByRole("button", { name: "Desactivar" })).toBeInTheDocument();
    expect(within(fila).getByRole("button", { name: "Eliminar" })).toBeInTheDocument();
  });

  it("los botones del encabezado bajan de línea si no caben en el celular", async () => {
    await renderServices();

    const nuevo = await screen.findByRole("button", { name: "Nuevo servicio" });
    expect(nuevo.parentElement).toHaveClass("flex-wrap");
    expect(nuevo.parentElement?.parentElement).toHaveClass("flex-wrap");
  });

  it("crear un servicio manda código, nombre y precio", async () => {
    const user = userEvent.setup();
    mockedApi.createService.mockResolvedValue(servicio());
    await renderServices();
    await screen.findByText("Corte de cabello");

    await user.click(screen.getByRole("button", { name: "Nuevo servicio" }));
    await user.type(screen.getByLabelText("Código"), "TINTE");
    await user.type(screen.getByLabelText("Nombre"), "Tinte");
    await user.type(screen.getByLabelText("Precio de venta (con impuesto incluido)"), "300");
    await user.click(screen.getByRole("button", { name: "Guardar" }));

    await waitFor(() => {
      // React Query pasa su contexto como segundo argumento cuando el
      // `mutationFn` es la función del api directamente.
      expect(mockedApi.createService).toHaveBeenCalledWith(
        // F3-SVC-08: el alta nace con TODOS marcados — el negocio chico no
        // gestiona nada, y desmarcar es restringir.
        expect.objectContaining({
          code: "TINTE",
          name: "Tinte",
          price: 300,
          warehouseIds: ["w1", "w2"],
        }),
        expect.anything(),
      );
    });
  });

  /**
   * Carlos, 2026-09-07: el campo pasó de `type="number"` a texto con teclado
   * decimal. Sin el number que frenaba las letras, el formulario tiene que
   * marcar lo que no es un importe —antes una coma llegaba al API como NaN y
   * volvía un 422 sin decir qué campo— y dejar el importe a dos decimales.
   */
  it("un importe con coma o con tres decimales se marca y bloquea Guardar; al corregirlo queda a dos decimales", async () => {
    const user = userEvent.setup();
    await renderServices();
    await screen.findByText("Corte de cabello");

    await user.click(screen.getByRole("button", { name: "Nuevo servicio" }));
    await user.type(screen.getByLabelText("Código"), "TINTE");
    await user.type(screen.getByLabelText("Nombre"), "Tinte");
    const precio = screen.getByLabelText("Precio de venta (con impuesto incluido)");

    await user.type(precio, "5,99");
    expect(screen.getByText(/punto decimal/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Guardar" })).toBeDisabled();

    await user.clear(precio);
    await user.type(precio, "5.999");
    expect(screen.getByText(/2 decimales/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Guardar" })).toBeDisabled();

    await user.clear(precio);
    await user.type(precio, "6");
    await user.tab();
    expect(precio).toHaveValue("6.00");
    expect(screen.getByRole("button", { name: "Guardar" })).toBeEnabled();
    expect(mockedApi.createService).not.toHaveBeenCalled();
  });

  it("la etiqueta del costo dice la base del negocio (F9-COSTMODE-10)", async () => {
    const user = userEvent.setup();
    await renderServices(undefined, "included");
    await screen.findByText("Corte de cabello");
    await user.click(screen.getByRole("button", { name: "Nuevo servicio" }));
    expect(screen.getByLabelText("Costo (con impuesto incluido)")).toBeInTheDocument();
    expect(screen.getByText(/con el impuesto adentro/)).toBeInTheDocument();
  });

  it("desactivar manda isActive:false y no borra nada", async () => {
    const user = userEvent.setup();
    mockedApi.updateService.mockResolvedValue(servicio({ isActive: false }));
    await renderServices();
    await screen.findByText("Corte de cabello");

    await user.click(screen.getByRole("button", { name: "Desactivar" }));

    await waitFor(() => {
      expect(mockedApi.updateService).toHaveBeenCalledWith("s1", { isActive: false });
    });
    expect(mockedApi.removeService).not.toHaveBeenCalled();
  });

  /** Borrar SÍ pide confirmación: es lo único de esta pantalla sin vuelta atrás. */
  it("eliminar pide confirmación antes de mandar el DELETE", async () => {
    const user = userEvent.setup();
    mockedApi.removeService.mockResolvedValue(undefined);
    await renderServices();
    await screen.findByText("Corte de cabello");

    await user.click(screen.getByRole("button", { name: "Eliminar" }));
    expect(mockedApi.removeService).not.toHaveBeenCalled();

    await user.click(await screen.findByRole("button", { name: "Eliminar servicio" }));

    await waitFor(() =>
      expect(mockedApi.removeService).toHaveBeenCalledWith("s1", expect.anything()),
    );
    // El éxito se VE (Carlos, 2026-09-12): verde y con el foco.
    const aviso = await screen.findByTestId("service-deleted");
    expect(aviso).toHaveTextContent("Se eliminó el servicio «Corte de cabello».");
    expect(aviso).toHaveFocus();
  });

  it("el 409 de código repetido se muestra sin romper la tabla", async () => {
    const user = userEvent.setup();
    mockedApi.createService.mockRejectedValue(
      Object.assign(new Error("Ya tienes un servicio con ese código."), { statusCode: 409 }),
    );
    await renderServices();
    await screen.findByText("Corte de cabello");

    await user.click(screen.getByRole("button", { name: "Nuevo servicio" }));
    await user.type(screen.getByLabelText("Código"), "CORTE");
    await user.type(screen.getByLabelText("Nombre"), "Otro corte");
    await user.click(screen.getByRole("button", { name: "Guardar" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Ya tienes un servicio con ese código.",
    );
    expect(screen.getByText("Corte de cabello")).toBeInTheDocument();
  });

  /**
   * F3-SVC-08 — el checklist de almacenes.
   *
   * Semántica EXPLÍCITA (decisión de Carlos): sin almacenes marcados el
   * servicio NO se vende en ningún lado. Por eso el alta nace con todos
   * marcados: el caso común no gestiona nada y desmarcar es restringir.
   */
  describe("los almacenes donde se ofrece (F3-SVC-08)", () => {
    /**
     * La respuesta visible al clic (Carlos, 2026-08-25): el form vive arriba
     * de la tabla y quien edita desde una fila lejana no lo ve aparecer. El
     * foco en el primer campo ES la prueba de que el usuario quedó ahí.
     */
    it("editar deja el foco en el PRIMER campo del formulario", async () => {
      const user = userEvent.setup();
      await renderServices();
      await screen.findByText("Corte de cabello");

      await user.click(screen.getByRole("button", { name: "Editar" }));

      expect(await screen.findByLabelText(/Código/)).toHaveFocus();
    });

    it("editar precarga los almacenes del servicio", async () => {
      const user = userEvent.setup();
      mockedApi.listServices.mockResolvedValue({
        rows: [servicio({ warehouseIds: ["w2"] })],
        total: 1,
        page: 1,
        pageSize: 20,
      });
      await renderServices();
      await screen.findByText("Corte de cabello");

      await user.click(screen.getByRole("button", { name: "Editar" }));

      expect(await screen.findByTestId("service-warehouse-w2")).toBeChecked();
      expect(screen.getByTestId("service-warehouse-w1")).not.toBeChecked();
    });

    it("desmarcar restringe: el PATCH manda solo los que quedaron", async () => {
      const user = userEvent.setup();
      mockedApi.updateService.mockResolvedValue(servicio());
      await renderServices();
      await screen.findByText("Corte de cabello");

      await user.click(screen.getByRole("button", { name: "Editar" }));
      await user.click(await screen.findByTestId("service-warehouse-w2"));
      await user.click(screen.getByRole("button", { name: "Guardar" }));

      await waitFor(() =>
        expect(mockedApi.updateService).toHaveBeenCalledWith(
          "s1",
          // Sin `expect.anything()`: `updateService` va por un wrapper
          // (`({id, input}) => updateService(id, input)`), así que React Query
          // NO le pasa su contexto — al revés que `createService`.
          expect.objectContaining({ warehouseIds: ["w1"] }),
        ),
      );
    });

    it("«Deseleccionar todos» los quita, y vuelve a ofrecer seleccionarlos", async () => {
      const user = userEvent.setup();
      await renderServices();
      await screen.findByText("Corte de cabello");
      await user.click(screen.getByRole("button", { name: "Editar" }));

      await user.click(await screen.findByRole("button", { name: "Deseleccionar todas" }));
      expect(screen.getByTestId("service-warehouse-w1")).not.toBeChecked();
      expect(screen.getByTestId("service-warehouse-w2")).not.toBeChecked();

      // El botón alterna: con cero marcados ofrece seleccionarlos.
      await user.click(screen.getByRole("button", { name: "Seleccionar todas" }));
      expect(screen.getByTestId("service-warehouse-w1")).toBeChecked();
    });

    /** Cero almacenes es un estado VÁLIDO (un servicio en preparación), pero
     * el usuario tiene que saber que no se venderá en ningún lado. */
    it("con cero marcados avisa que no se venderá, y aun así guarda", async () => {
      const user = userEvent.setup();
      mockedApi.updateService.mockResolvedValue(servicio({ warehouseIds: [] }));
      await renderServices();
      await screen.findByText("Corte de cabello");
      await user.click(screen.getByRole("button", { name: "Editar" }));

      await user.click(await screen.findByRole("button", { name: "Deseleccionar todas" }));
      expect(screen.getByTestId("service-warehouses-empty-hint")).toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: "Guardar" }));
      await waitFor(() =>
        expect(mockedApi.updateService).toHaveBeenCalledWith(
          "s1",
          expect.objectContaining({ warehouseIds: [] }),
        ),
      );
    });

    it("el listado muestra en cuántos almacenes se ofrece", async () => {
      mockedApi.listServices.mockResolvedValue({
        rows: [servicio({ warehouseIds: ["w1"] })],
        total: 1,
        page: 1,
        pageSize: 20,
      });
      await renderServices();

      const fila = (await screen.findByText("Corte de cabello")).closest("tr") as HTMLElement;
      expect(within(fila).getByText("1 de 2")).toBeInTheDocument();
    });
  });

  it("sin services:manage la pantalla es de solo lectura", async () => {
    await renderServices(["services:read"]);
    await screen.findByText("Corte de cabello");

    expect(screen.queryByRole("button", { name: "Nuevo servicio" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Eliminar" })).not.toBeInTheDocument();
  });
});

/**
 * Campos dinámicos del servicio (Carlos, 2026-08-26): el form pinta los del
 * catálogo de sistema "services" (por systemKey, nunca `find(isSystem)`) y
 * los manda en `attributes`.
 */
describe("campos dinámicos del servicio (2026-08-26)", () => {
  beforeEach(() => {
    mockedApi.createService.mockReset();
    mockedCatalogs.listCatalogs.mockResolvedValue([
      {
        id: "cat-wh",
        name: "Catálogo de Almacenes",
        systemKey: "warehouses",
        isSystem: true,
        isActive: true,
      },
      {
        id: "cat-prod",
        name: "Catálogo de Productos",
        systemKey: "products",
        isSystem: true,
        isActive: true,
      },
      {
        id: "cat-svc",
        name: "Catálogo de Servicios",
        systemKey: "services",
        isSystem: true,
        isActive: true,
      },
    ] as catalogsApi.CatalogSummary[]);
    mockedCatalogs.listFields.mockResolvedValue([
      {
        id: "f1",
        key: "duracion",
        label: "Duración (min)",
        fieldType: "number",
        lookupCatalogId: null,
        required: false,
        position: 1,
        isArchived: false,
      },
    ] as catalogsApi.CatalogField[]);
  });

  it("pinta el campo dinámico y lo manda en attributes", async () => {
    const user = userEvent.setup();
    mockedApi.listServices.mockResolvedValue({ rows: [], total: 0, page: 1, pageSize: 20 });
    mockedWarehouses.mockResolvedValue(ALMACENES);
    mockedApi.createService.mockResolvedValue(servicio());
    await renderServices();

    await user.click(await screen.findByRole("button", { name: "Nuevo servicio" }));
    await user.type(screen.getByLabelText("Código"), "TINTE");
    await user.type(screen.getByLabelText("Nombre"), "Tinte");
    await user.type(await screen.findByLabelText("Duración (min) (opcional)"), "45");
    await user.click(screen.getByRole("button", { name: "Guardar" }));

    await waitFor(() => {
      expect(mockedApi.createService.mock.calls[0]?.[0]).toMatchObject({
        code: "TINTE",
        attributes: { duracion: 45 },
      });
    });
    expect(mockedCatalogs.listFields).toHaveBeenCalledWith("cat-svc");
  });

  it("importar: dry-run con reporte y aplicar solo tras verlo (Carlos, 2026-09-01)", async () => {
    const user = userEvent.setup();
    const mockedRun = vi.mocked(importApi.runServiceImport);
    mockedRun.mockResolvedValue({
      valid: 2,
      failed: 0,
      created: 1,
      updated: 1,
      errors: [],
      applied: false,
    });
    await renderServices();

    await user.click(await screen.findByRole("button", { name: "Importar servicios" }));
    await user.upload(
      screen.getByLabelText("Elegir archivo"),
      new File([new Uint8Array([0x50, 0x4b])], "servicios.xlsx", {
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      }),
    );

    // Primero el reporte SIN escribir: dry-run obligatorio.
    await waitFor(() =>
      expect(mockedRun).toHaveBeenCalledWith({ content: "QkFTRTY0", dryRun: true }),
    );
    expect(await screen.findByTestId("service-import-report")).toHaveTextContent("1 altas");

    mockedRun.mockResolvedValue({
      valid: 2,
      failed: 0,
      created: 1,
      updated: 1,
      errors: [],
      applied: true,
    });
    await user.click(screen.getByRole("button", { name: "Importar" }));

    await waitFor(() =>
      expect(mockedRun).toHaveBeenLastCalledWith({ content: "QkFTRTY0", skipErrors: false }),
    );
    const listo = await screen.findByTestId("service-import-done");
    expect(listo).toHaveTextContent("2 servicios");
    // El éxito se VE y se OYE (Carlos, 2026-09-01): cuadro verde con el foco
    // puesto, igual que en productos y en el conteo.
    expect(listo).toHaveAttribute("role", "status");
    expect(listo).toHaveClass("bg-success-soft");
    expect(listo).toHaveFocus();
  });

  it("los errores del reporte nombran el código del servicio", async () => {
    const user = userEvent.setup();
    vi.mocked(importApi.runServiceImport).mockResolvedValue({
      valid: 0,
      failed: 1,
      created: 0,
      updated: 0,
      errors: [
        {
          row: 2,
          field: "codigo",
          message: "services.import_duplicate_code",
          translated: "Ese código se repite en el archivo.",
          itemCode: "DUP-01",
        },
      ],
      applied: false,
    });
    await renderServices();

    await user.click(await screen.findByRole("button", { name: "Importar servicios" }));
    await user.upload(
      screen.getByLabelText("Elegir archivo"),
      new File([new Uint8Array([0x50, 0x4b])], "servicios.xlsx", {
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      }),
    );

    expect(await screen.findByTestId("service-import-report")).toHaveTextContent(
      "Fila 2 (DUP-01), columna «codigo»: Ese código se repite en el archivo.",
    );
  });
});

/** F4-TAX-15 — el selector «Impuesto» del servicio: null sin tocarlo, el id al elegir «Exento». */
describe("el selector «Impuesto» del servicio (F4-TAX-15)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedApi.listServices.mockResolvedValue({
      rows: [servicio()],
      total: 1,
      page: 1,
      pageSize: 20,
    });
    mockedApi.createService.mockResolvedValue(servicio());
  });

  it("sin tocarlo manda null; con «Exento» manda su id", async () => {
    const user = userEvent.setup();
    await renderServices();
    await screen.findByText("Corte de cabello");
    await user.click(screen.getByRole("button", { name: "Nuevo servicio" }));
    const select = await screen.findByLabelText("Impuesto");
    await waitFor(() =>
      expect(Array.from(select.querySelectorAll("option")).map((o) => o.textContent)).toEqual([
        "Predeterminado del negocio (IVA 16%)",
        "IVA 16%",
        "Exento",
      ]),
    );
    await user.type(screen.getByLabelText("Código"), "TINTE");
    await user.type(screen.getByLabelText("Nombre"), "Tinte");
    await user.click(screen.getByRole("button", { name: "Guardar" }));
    await waitFor(() =>
      expect(mockedApi.createService).toHaveBeenCalledWith(
        expect.objectContaining({ code: "TINTE", taxGroupId: null }),
        expect.anything(),
      ),
    );

    mockedApi.createService.mockClear();
    await user.click(await screen.findByRole("button", { name: "Nuevo servicio" }));
    await user.selectOptions(await screen.findByLabelText("Impuesto"), "tg-ex");
    await user.type(screen.getByLabelText("Código"), "CONS");
    await user.type(screen.getByLabelText("Nombre"), "Consulta");
    await user.click(screen.getByRole("button", { name: "Guardar" }));
    await waitFor(() =>
      expect(mockedApi.createService).toHaveBeenCalledWith(
        expect.objectContaining({ code: "CONS", taxGroupId: "tg-ex" }),
        expect.anything(),
      ),
    );
  });
});
