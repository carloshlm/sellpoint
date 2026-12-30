import {
  captureUnitsFor,
  isScannableBarcode,
  isUnitCode,
  isValidBarcode,
  normalizeCode,
  PRODUCT_NAME_MAX,
  UNIT_CODES,
  UNITS,
  type UnitCode,
  unitName,
  VARIANT_NAME_MAX,
} from "@sellpoint/shared";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Lock } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { OnboardingGate } from "@/components/auth/onboarding-gate";
import { PermissionGate } from "@/components/auth/permission-gate";
import { ProtectedRoute } from "@/components/auth/protected-route";
import { BaseUnitCorrection } from "@/components/catalog/base-unit-correction";
import { CompositionTab } from "@/components/catalog/composition-tab";
import { DynamicForm } from "@/components/catalog/dynamic-form";
import { PresentationsTab } from "@/components/catalog/presentations-tab";
import { ProductImportDialog } from "@/components/catalog/product-import-dialog";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { Money } from "@/components/common/money";
import { countedLength } from "@/components/form/character-count";
import { PricingFieldset } from "@/components/form/pricing-fieldset";
import { SelectField } from "@/components/form/select-field";
import { TextField } from "@/components/form/text-field";
import { KardexTab } from "@/components/inventory/kardex-tab";
import { StockTab } from "@/components/inventory/stock-tab";
import { AppLayout } from "@/components/layout/app-layout";
import { ProductModelFilter } from "@/components/product-models/product-model-filter";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ROW_ACTIONS_CELL, RowAction, RowActionsHead } from "@/components/ui/row-action";
import { SuccessNotice } from "@/components/ui/success-notice";
import {
  ITEM_NAME_CELL,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { TableSkeleton } from "@/components/ui/table-skeleton";
import { resolveUiLocale } from "@/lib/accept-language";
import type { ApiError } from "@/lib/api";
import { usePermissions } from "@/lib/auth/permissions";
import { usePlan } from "@/lib/billing/use-plan";
import { useDeactivatedProducts } from "@/lib/catalog/hooks";
import { useCatalogFields, useCatalogs } from "@/lib/catalogs/hooks";
import { fieldErrorsOf } from "@/lib/field-errors";
import { languageName } from "@/lib/language-name";
import { moneyInitialValue, moneyInputError } from "@/lib/money";
import { useKeptState } from "@/lib/nav/kept-filters";
import { useOpenScreen } from "@/lib/nav/open-screen";
import { listedModelOf } from "@/lib/product-models/api";
import { useModelProducts, useVariantsEnabled } from "@/lib/product-models/hooks";
import { type BarcodeLookup, lookupBarcode, type ProductDetail } from "@/lib/products/api";
import {
  useAvailability,
  useCreateProduct,
  useDeleteProduct,
  useProduct,
  useProducts,
  useUpdateProduct,
} from "@/lib/products/hooks";
import { restoreInputValue, useScannerBurst } from "@/lib/scanner/use-scanner-burst";
import { useScrollIntoView } from "@/lib/use-scroll-into-view";
import { useAuthStore } from "@/stores/auth.store";

/** Las pestañas del detalle, como valores: la URL las tiene que validar. */
const PRODUCT_TABS = ["info", "presentations", "composition", "stock", "kardex"] as const;
type ProductTab = (typeof PRODUCT_TABS)[number];

export interface ProductsSearch {
  /** El producto abierto. Sin esto, el listado. */
  open?: string;
  /** La pestaña dentro del detalle. */
  tab?: ProductTab;
  /**
   * F10-VARIANT-11: solo las variantes de este modelo. En la URL para que la
   * ficha del modelo enlace a «sus variantes en Productos». Sin el módulo
   * encendido se ignora: el listado no cambia.
   */
  model?: string;
}

/**
 * **Qué producto estás mirando es parte de DÓNDE estás, no de cómo se ve la
 * pantalla.** Antes vivía en un `useState`, y por eso el detalle abierto y el
 * listado compartían la misma URL — `/catalog/products` en los dos casos.
 *
 * Eso rompía el menú de una forma que parecía un capricho del navegador:
 * estando en el Kardex de un producto, hacer clic en "Productos" navegaba a la
 * URL en la que YA estabas, así que el router no tenía nada que hacer y la
 * pantalla no se movía. No era que el clic se perdiera: era que no había a
 * dónde ir.
 *
 * Con el producto en la URL, el arreglo no es un parche sino una consecuencia,
 * y vienen tres cosas más de regalo: la flecha ATRÁS del navegador funciona,
 * F5 te deja donde estabas, y se puede pasar un enlace al kardex de un
 * producto concreto.
 *
 * `validateSearch` es la aduana: lo que venga en la URL es texto que escribió
 * cualquiera. Una pestaña inventada se descarta en vez de romper el render.
 */
export const Route = createFileRoute("/catalog/products")({
  validateSearch: (search: Record<string, unknown>): ProductsSearch => ({
    ...(typeof search.open === "string" && search.open !== "" ? { open: search.open } : {}),
    ...(PRODUCT_TABS.includes(search.tab as ProductTab) ? { tab: search.tab as ProductTab } : {}),
    ...(typeof search.model === "string" && search.model !== "" ? { model: search.model } : {}),
  }),
  component: ProductsPage,
});

const PAGE_SIZE = 20;

/** F2-PROD-04..06 — lista, alta/edición y las pestañas del producto. */
function ProductsPage() {
  return (
    <ProtectedRoute>
      <OnboardingGate>
        <AppLayout>
          <PermissionGate need="products:read">
            <ProductsContent />
          </PermissionGate>
        </AppLayout>
      </OnboardingGate>
    </ProtectedRoute>
  );
}

function ProductsContent() {
  const { t } = useTranslation();
  const { has } = usePermissions();
  const { canWrite } = usePlan();
  const canManage = has("products:manage") && canWrite;

  const [query, setQuery] = useKeptState("query", "");
  const [onlyComposite, setOnlyComposite] = useKeptState("onlyComposite", false);
  // S7.5 — el listado trae solo los activos; los desactivados se ven aquí.
  const [onlyDeactivated, setOnlyDeactivated] = useKeptState("onlyDeactivated", false);
  const [page, setPage] = useKeptState("page", 1);
  // El producto abierto sale de la URL, no del estado: ver el docblock de
  // `Route`. `creating` sí es estado — un formulario a medio llenar no es un
  // lugar al que se pueda volver con un enlace.
  const { open: openId, tab, model: modelInUrl } = Route.useSearch();
  const navigate = Route.useNavigate();
  // F10-VARIANT-11 — con el módulo encendido (plan + interruptor), cada
  // variante dice su modelo y el listado se filtra por modelo. Apagado, nada
  // de eso existe y el `?model=` de la URL no filtra: el listado de siempre.
  const variantsOn = useVariantsEnabled();
  const modelFilter = variantsOn ? modelInUrl : undefined;
  // Abrir una variante y volver deja el filtro donde estaba.
  const conModelo = modelFilter ? { model: modelFilter } : {};
  const [creating, setCreating] = useState(false);
  // Desactivar/Reactivar directo desde la fila (Carlos, 2026-08-25): apagar
  // un producto no debería exigir abrir la ficha.
  const toggleActive = useUpdateProduct();
  // Desactivar puede REBOTAR: un producto con existencias no se apaga (sería
  // inventario fantasma — el conteo excluye los inactivos). Sin este aviso el
  // clic no haría nada visible y el usuario creería que la app se colgó.
  const [errorAcción, setErrorAcción] = useState<string | null>(null);
  // El nombre del producto que se acaba de borrar desde su ficha: al volver
  // a la lista, el éxito tiene que VERSE (Carlos, 2026-09-12).
  const [deleted, setDeleted] = useState<string | null>(null);
  // Desactivar o reactivar saca el renglón de la lista que se está viendo: sin
  // decir a dónde se fue, parecería que se borró.
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);

  const listParams = {
    query: query.trim() || undefined,
    ...(onlyComposite ? { composite: true } : {}),
    page,
    pageSize: PAGE_SIZE,
  };
  // Las tres consultas existen siempre (un hook no vive detrás de un `if`) y
  // solo una está encendida: la de siempre, la del modelo elegido o la de los
  // desactivados (que también se filtra por modelo).
  const allProducts = useProducts(listParams, {
    enabled: !onlyDeactivated && modelFilter === undefined,
  });
  const modelProducts = useModelProducts(
    { ...listParams, modelId: modelFilter ?? "" },
    { enabled: !onlyDeactivated && modelFilter !== undefined },
  );
  const deactivatedProducts = useDeactivatedProducts(
    { ...listParams, ...(modelFilter !== undefined && { modelId: modelFilter }) },
    { enabled: onlyDeactivated },
  );
  const activeProducts = modelFilter === undefined ? allProducts : modelProducts;
  const { data, isPending } = onlyDeactivated ? deactivatedProducts : activeProducts;

  const totalPages = Math.max(1, Math.ceil((data?.total ?? 0) / PAGE_SIZE));

  if (openId) {
    return (
      <ProductDetailPanel
        productId={openId}
        canManage={canManage}
        tab={tab ?? "info"}
        onTab={(next) => navigate({ search: { ...conModelo, open: openId, tab: next } })}
        listSearch={conModelo}
        onBack={() => navigate({ search: conModelo })}
        onDeleted={setDeleted}
      />
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">{t("products.page.title")}</h1>
        {canManage && (
          // Tres botones: en un celular angosto bajan de línea entre ellos en
          // vez de salirse de la pantalla (Carlos, 2026-11-01).
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => setImporting(true)}>
              {t("products.import.open")}
            </Button>
            {/* F10-QUICKCAT-07 — entre «Importar» y «Nuevo producto» porque
                ese es su lugar en la escala: la planilla para un catálogo que
                ya existe en Excel, el formulario para un producto suelto, y
                esta para el anaquel que hay que escanear. */}
            <Button variant="outline" onClick={() => navigate({ to: "/catalog/products/quick" })}>
              {t("products.quick.open")}
            </Button>
            {/* F10-VARIANT-09 — un modelo con todas sus tallas y colores de
                una vez; solo con el módulo encendido. */}
            {variantsOn && (
              <Button
                variant="outline"
                onClick={() => navigate({ to: "/catalog/product-models/new" })}
              >
                {t("products.addModel")}
              </Button>
            )}
            <Button onClick={() => setCreating(true)}>{t("products.add")}</Button>
          </div>
        )}
      </header>

      {importing && <ProductImportDialog onClose={() => setImporting(false)} />}

      {creating && (
        <Card>
          <CardHeader>
            <CardTitle>{t("products.add")}</CardTitle>
          </CardHeader>
          <CardContent>
            <ProductForm onDone={() => setCreating(false)} />
          </CardContent>
        </Card>
      )}

      <div className="flex flex-wrap items-end gap-4">
        <div className="flex flex-col gap-1 text-sm">
          <Label htmlFor="product-search">{t("common.form.search")}</Label>
          {/* `search` y no texto: el navegador le pone la ✕ para borrar, como en
              los demás buscadores (Carlos, 2026-12-20). */}
          <Input
            id="product-search"
            type="search"
            value={query}
            placeholder={t("products.searchPlaceholder")}
            onChange={(event) => {
              setQuery(event.target.value);
              setPage(1);
            }}
          />
        </div>
        {/* Alto del campo (h-9): con la fila alineada abajo, la casilla queda a
            media altura del buscador y no pegada al borde (Carlos, 2026-12-20). */}
        <div className="flex h-9 items-center gap-2">
          <Checkbox
            id="only-composite"
            checked={onlyComposite}
            onCheckedChange={(checked) => {
              setOnlyComposite(checked === true);
              setPage(1);
            }}
          />
          <Label htmlFor="only-composite">{t("products.onlyComposite")}</Label>
        </div>
        <div className="flex h-9 items-center gap-2">
          <Checkbox
            id="only-deactivated"
            checked={onlyDeactivated}
            onCheckedChange={(checked) => {
              setOnlyDeactivated(checked === true);
              setStatusNotice(null);
              setPage(1);
            }}
          />
          <Label htmlFor="only-deactivated">{t("products.onlyDeactivated")}</Label>
        </div>
        {variantsOn && (
          <ProductModelFilter
            value={modelFilter ?? null}
            onChange={(modelId) => {
              navigate({ search: modelId === null ? {} : { model: modelId } });
              setPage(1);
            }}
          />
        )}
      </div>

      {/* El rechazo de desactivar, arriba de la tabla: la fila donde se hizo
          clic puede quedar fuera de la vista al scrollear, el aviso no. */}
      {errorAcción ? (
        <p
          data-testid="product-action-error"
          className="rounded-md bg-destructive/10 px-3 py-2 text-destructive text-sm"
        >
          {errorAcción}
        </p>
      ) : null}
      {deleted !== null && (
        <SuccessNotice testId="product-deleted">
          {t("products.removeDialog.done", { name: deleted })}
        </SuccessNotice>
      )}
      {statusNotice !== null && (
        <SuccessNotice testId="product-status-changed">{statusNotice}</SuccessNotice>
      )}

      {isPending ? (
        // SKU, nombre, [modelo], precio, [armables] y acciones: las mismas de la tabla.
        <TableSkeleton columns={4 + (variantsOn ? 1 : 0) + (onlyComposite ? 1 : 0)} />
      ) : (data?.items ?? []).length === 0 ? (
        <p className="text-sm text-muted-foreground" data-testid="products-empty">
          {t(onlyDeactivated ? "products.emptyDeactivated" : "products.empty")}
        </p>
      ) : (
        <>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("products.form.sku")}</TableHead>
                <TableHead>{t("products.form.name")}</TableHead>
                {variantsOn && <TableHead>{t("products.models.list.column")}</TableHead>}
                <TableHead>{t("products.form.price")}</TableHead>
                {/* La columna de armables solo tiene sentido con el filtro de
                    compuestos puesto: para un producto simple no significa nada. */}
                {onlyComposite && <TableHead>{t("products.availableUnits")}</TableHead>}
                <RowActionsHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {(data?.items ?? []).map((product) => (
                <TableRow key={product.id} data-testid={`product-${product.sku}`}>
                  <TableCell className="font-medium">{product.sku}</TableCell>
                  <TableCell className={ITEM_NAME_CELL}>
                    {/* El nombre abre la ficha como «Ver» (Carlos, 2026-09-02): un
                        botón que hereda fuente y color. Se subraya al pasar el
                        cursor, como en Costo contra precio (2026-12-24). */}
                    <button
                      type="button"
                      className="cursor-pointer text-left underline-offset-2 hover:underline"
                      onClick={() => navigate({ search: { ...conModelo, open: product.id } })}
                    >
                      {product.name}
                    </button>
                    {product.isComposite && (
                      // warning y no default (Carlos, 2026-08-25): "Compuesto"
                      // no es un estado apagado, es una señal de atención —
                      // vender uno descuenta componentes.
                      <Badge variant="warning" className="ml-2">
                        {t("products.compositeBadge")}
                      </Badge>
                    )}
                    {/* Un producto apagado sin señal parece un bug de stock. */}
                    {!product.isActive && (
                      <Badge variant="default" className="ml-2">
                        {t("products.inactiveBadge")}
                      </Badge>
                    )}
                  </TableCell>
                  {variantsOn && <ModelCell product={product} />}
                  <TableCell>
                    <Money value={product.price} />
                  </TableCell>
                  {onlyComposite && <AvailabilityCell productId={product.id} />}
                  <TableCell className={ROW_ACTIONS_CELL}>
                    {/* «Ver» y no «Editar» (Carlos, 2026-08-31): el enlace abre
                        la ficha, y desde ahí se edita SI se tiene permiso. A
                        quien solo puede leer, «Editar» le prometía algo que la
                        pantalla no le iba a dar. */}
                    <RowAction
                      intent="view"
                      aria-label={t("products.viewOf", { name: product.name })}
                      onClick={() => navigate({ search: { ...conModelo, open: product.id } })}
                    />
                    {canManage && (
                      <RowAction
                        intent={product.isActive ? "deactivate" : "reactivate"}
                        disabled={toggleActive.isPending}
                        onClick={() => {
                          setErrorAcción(null);
                          setStatusNotice(null);
                          toggleActive.mutate(
                            { id: product.id, input: { isActive: !product.isActive } },
                            {
                              onSuccess: () => {
                                setStatusNotice(
                                  t(
                                    product.isActive
                                      ? "products.deactivatedNotice"
                                      : "products.reactivatedNotice",
                                    { name: product.name },
                                  ),
                                );
                                // Era el único de la última página: la que
                                // sigue en su lugar es la anterior.
                                if (data?.items.length === 1) {
                                  setPage((current) => Math.max(1, current - 1));
                                }
                              },
                              onError: (apiError) => {
                                // El mensaje dice CUÁNTOS almacenes; el detalle
                                // dice cuáles y con cuánto, que es lo que el
                                // usuario necesita para poder sacarlo.
                                const almacenes = (
                                  apiError as { warehouses?: { name: string; quantity: string }[] }
                                ).warehouses;
                                setErrorAcción(
                                  almacenes?.length
                                    ? `${apiError.message} (${almacenes
                                        .map((a) => `${a.name}: ${a.quantity}`)
                                        .join(" · ")})`
                                    : apiError.message,
                                );
                              },
                            },
                          );
                        }}
                      />
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>

          <div className="flex items-center justify-between text-sm">
            <span data-testid="products-total">
              {t("products.pagination", { count: data?.total ?? 0 })}
            </span>
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={page <= 1}
                onClick={() => setPage((current) => current - 1)}
              >
                {t("products.previous")}
              </Button>
              <span>{`${page} / ${totalPages}`}</span>
              <Button
                variant="outline"
                size="sm"
                disabled={page >= totalPages}
                onClick={() => setPage((current) => current + 1)}
              >
                {t("products.next")}
              </Button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

/**
 * F10-VARIANT-11 — el modelo de una variante, enlazado a su ficha (la tabla
 * de tallas y colores). Un producto sin modelo dice «—».
 */
function ModelCell({ product }: { product: Parameters<typeof listedModelOf>[0] }) {
  const model = listedModelOf(product);
  return (
    // El mínimo, solo si hay un nombre que cuidar: un «—» no pide ese lugar.
    <TableCell className={model === null ? undefined : ITEM_NAME_CELL}>
      {model === null ? (
        <span className="text-muted-foreground">—</span>
      ) : (
        <Link
          to="/catalog/product-models/$modelId"
          params={{ modelId: model.id }}
          className="underline-offset-4 hover:underline"
        >
          {model.name}
        </Link>
      )}
    </TableCell>
  );
}

/** F2-BOM-05: unidades armables en la lista, solo para compuestos. */
function AvailabilityCell({ productId }: { productId: string }) {
  const { data } = useAvailability(productId);
  return <TableCell data-testid={`availability-${productId}`}>{data?.units ?? "…"}</TableCell>;
}

function ProductDetailPanel({
  productId,
  canManage,
  tab,
  onTab,
  listSearch,
  onBack,
  onDeleted,
}: {
  productId: string;
  canManage: boolean;
  tab: ProductTab;
  onTab: (tab: ProductTab) => void;
  /** Con qué filtro regresa a la lista: el del modelo, si lo tenía. */
  listSearch: { model?: string };
  onBack: () => void;
  /** El producto se borró desde la ficha: la lista es quien lo anuncia. */
  onDeleted: (name: string) => void;
}) {
  const { t } = useTranslation();
  const { has } = usePermissions();
  const { hasFeature } = usePlan();
  const { data: product, isPending } = useProduct(productId);
  useOpenScreen(product ? { name: product.name, search: listSearch } : null);
  // `inventory:read` y no `products:read`: ver el catálogo no implica ver
  // cuánto hay ni cómo se movió. Y el PLAN también cuenta (F9-PLANLIST-04):
  // un Basic vende sin inventario, así que stock y kardex no son suyos.
  const canReadInventory = has("inventory:read") && hasFeature("movements");
  // Al abrir, lo que entra a la vista es el PANEL con sus pestañas arriba
  // (Carlos, 2026-09-02): el formulario de «Información» se desplazaba a su
  // primer campo y las pestañas quedaban fuera. Antes del return temprano:
  // un hook detrás de un `if` cambia de cantidad entre renders.
  const panelRef = useScrollIntoView<HTMLDivElement>({
    block: "start",
    when: !isPending && product !== undefined,
  });

  if (isPending || !product) {
    return <p role="status">{t("common.form.loading")}</p>;
  }

  const tabs = [
    { id: "info" as const, label: t("products.tabs.info") },
    { id: "presentations" as const, label: t("products.tabs.presentations") },
    // La pestaña de composición aparece SOLO si el producto es compuesto:
    // para uno simple no hay nada que armar.
    ...(product.isComposite
      ? [{ id: "composition" as const, label: t("products.tabs.composition") }]
      : []),
    // Kardex y stock son de INVENTARIO, no de catálogo: quien administra
    // productos no necesariamente puede ver cuánto hay.
    ...(canReadInventory
      ? [
          { id: "stock" as const, label: t("products.tabs.stock") },
          { id: "kardex" as const, label: t("products.tabs.kardex") },
        ]
      : []),
  ];

  return (
    <div ref={panelRef} className="flex flex-col gap-6 scroll-mt-20">
      <header>
        <h1 className="break-words text-2xl font-semibold">{product.name}</h1>
        <p className="text-sm text-muted-foreground">{product.sku}</p>
      </header>

      <nav
        aria-label={t("products.tabs.label")}
        className="flex flex-wrap gap-2 border-b border-border"
      >
        {tabs.map((item) => (
          <button
            key={item.id}
            type="button"
            aria-current={tab === item.id ? "page" : undefined}
            className={
              tab === item.id
                ? "border-b-2 border-primary px-3 py-2 text-sm font-medium"
                : "px-3 py-2 text-sm text-muted-foreground"
            }
            onClick={() => onTab(item.id)}
          >
            {item.label}
          </button>
        ))}
      </nav>

      {/* La MISMA tarjeta que el alta (Carlos, 2026-08-24): el formulario es
          uno solo y tiene que verse como uno solo — pelado sobre el gris de la
          página parecía otra pantalla. Sin CardHeader: el nombre del producto
          ya preside arriba y repetirlo sería eco. */}
      {tab === "info" && (
        <Card>
          <CardContent>
            <ProductForm product={product} onDone={onBack} onDeleted={onDeleted} scroll={false} />
          </CardContent>
        </Card>
      )}
      {tab === "presentations" && (
        <PresentationsTab
          productId={product.id}
          baseUnit={product.baseUnit}
          presentations={product.presentations}
          canManage={canManage}
        />
      )}
      {tab === "composition" && (
        <CompositionTab
          productId={product.id}
          // F9-PLANLIST-03: armar el compuesto es de Pro; verlo, de todos.
          canManage={canManage && hasFeature("compositions")}
        />
      )}
      {tab === "stock" && <StockTab productId={product.id} />}
      {tab === "kardex" && (
        <KardexTab
          productId={product.id}
          tracksLots={product.tracksLots ?? false}
          isComposite={product.isComposite}
          baseUnit={product.baseUnit}
        />
      )}
    </div>
  );
}

/**
 * Los errores del API que no traen campo pero SÍ son de uno: el 409 de un
 * código repetido y el 400 de un código de barras que se cambió al editar.
 * Se pintan debajo de ese campo y no arriba del formulario, donde quien está
 * al final de la ficha no los ve (Carlos, 2026-11-14).
 */
const CAMPO_DEL_ERROR: Record<string, string> = {
  "products.invalid_barcode": "barcode",
  "products.barcode_check_digit": "barcode",
  "products.barcode_taken": "barcode",
  "products.sku_taken": "sku",
};

/** La misma regla que el API (`barcode-rules.ts`), con el mismo texto. */
function problemaDelCodigo(codigo: string): string | null {
  if (!isScannableBarcode(codigo)) {
    return "products.form.invalidBarcode";
  }
  return isValidBarcode(codigo) ? null : "products.form.barcodeCheckDigit";
}

/**
 * F10-BULK-13 — La unidad MAYOR de la familia de una unidad chica: gramo →
 * kilogramo, mililitro → litro, centímetro → metro, onza → libra, pulgada →
 * pie. `null` para las demás (kilogramo, litro, pieza, pie…): ya son la unidad
 * del precio o no tienen a cuál subir.
 *
 * Sale de `captureUnitsFor`, la misma regla que el botón de unidad: la mayor
 * es la hermana que se puede escribir y vale más que la base. Así el aviso no
 * puede nombrar una unidad que el botón no ofrece.
 */
function largerCaptureUnit(baseUnit: string): UnitCode | null {
  if (!isUnitCode(baseUnit)) {
    return null;
  }
  const factor = UNITS[baseUnit].factor;
  return (
    captureUnitsFor(baseUnit).find((unit) => unit !== baseUnit && UNITS[unit].factor > factor) ??
    null
  );
}

function ProductForm({
  product,
  onDone,
  onDeleted,
  scroll = true,
}: {
  product?: ProductDetail;
  onDone: () => void;
  /** Se avisa ANTES de `onDone`: la lista tiene que saber qué anunciar al volver. */
  onDeleted?: (name: string) => void;
  /** Dentro del panel del producto es el PANEL el que se desplaza (Carlos, 2026-09-02). */
  scroll?: boolean;
}) {
  const { t, i18n } = useTranslation();
  // La respuesta visible al clic que montó el form: entra a la vista con el
  // cursor en el primer campo (ver el docblock del hook).
  const formRef = useScrollIntoView<HTMLFormElement>({
    focusFirstField: true,
    block: "start",
    scroll,
  });
  const uiLocale = resolveUiLocale(i18n);
  const { has } = usePermissions();
  const { canWrite, hasFeature } = usePlan();
  const canManage = has("products:manage") && canWrite;
  // F9-PLANLIST-03: sin compuestos en el plan, el interruptor se ve apagado y
  // dice por qué; un compuesto heredado del trial conserva su marca.
  const puedeArmar = hasFeature("compositions");
  const { data: catalogs } = useCatalogs();
  // Por systemKey, NUNCA `find(isSystem)`: hay TRES catálogos del sistema y
  // el de Almacenes ordena primero — bindearía los campos equivocados.
  const productsCatalog = catalogs?.find((catalog) => catalog.systemKey === "products");
  const { data: fields } = useCatalogFields(productsCatalog?.id);

  const basePresentation = product?.presentations.find(
    (presentation) => presentation.isDefaultSale,
  );

  const [sku, setSku] = useState(product?.sku ?? "");
  const [name, setName] = useState(product?.name ?? "");
  const [baseUnit, setBaseUnit] = useState(product?.baseUnit ?? "unit");
  // F10-UNITFIX: con historial, la unidad no se cambia desde aquí. La ficha
  // dice por qué de entrada (`baseUnitLock`) y al dueño le ofrece corregirla
  // aparte; ser componente de otro producto la deja fija para todos.
  const candadoUnidad = product?.baseUnitLock ?? null;
  const puedeCorregirUnidad =
    canManage &&
    has("inventory:manage") &&
    (candadoUnidad === "products.base_unit_locked_by_movements" ||
      candadoUnidad === "products.base_unit_locked_by_stock");
  const [unidadCorregida, setUnidadCorregida] = useState<string | null>(null);
  const [stockMin, setStockMin] = useState(product?.stockMin ?? "0");
  const [location, setLocation] = useState(product?.location ?? "");
  const usaUbicaciones = useAuthStore((state) => state.user?.tenant?.usesLocations === true);
  // F9-COSTMODE-10: el costo se captura en la base del negocio; la etiqueta y
  // la ayuda lo dicen (context de i18next: `cost_excluded` / `cost_included`).
  const costTaxMode = useAuthStore((state) => state.user?.tenant?.costTaxMode ?? "excluded");
  const priceTaxMode = useAuthStore((state) => state.user?.tenant?.taxMode ?? "included");
  const [isComposite, setIsComposite] = useState(product?.isComposite ?? false);
  const [tracksLots, setTracksLots] = useState(product?.tracksLots ?? false);
  const [price, setPrice] = useState(moneyInitialValue(basePresentation?.price));
  const [taxGroupId, setTaxGroupId] = useState<string | null>(product?.taxGroupId ?? null);
  const [cost, setCost] = useState(moneyInitialValue(basePresentation?.cost));
  // Sale de la presentación base, igual que el precio: `barcode` no es columna
  // de `products` —la caja de 12 y la pieza suelta llevan códigos distintos—
  // pero el usuario lo ve como «el código del producto» y lo carga acá mismo,
  // en UN solo paso (Carlos, 2026-08-24).
  const [barcode, setBarcode] = useState(basePresentation?.barcode ?? "");
  const [attributes, setAttributes] = useState<Record<string, unknown>>(product?.attributes ?? {});
  const lotesBloqueados = Boolean(product?.hasLotStock) && (product?.tracksLots ?? false);
  // F10-MANFIX-06: ENCENDER el control por lote es de Plus, como el API. Lo
  // que ya lo lleva (de cuando el negocio era Plus) lo conserva y puede
  // apagarlo; lo que no se puede es encenderlo en otro producto. Se mira la
  // ficha GUARDADA, no la casilla: desmarcarla y volver a marcarla antes de
  // guardar no enciende nada.
  const lotesEnPlan = hasFeature("lots");
  const yaLlevaLote = product?.tracksLots ?? false;
  const lotesFueraDePlan = !lotesEnPlan && !yaLlevaLote;
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  /**
   * ── Un Guardar que no guarda tiene que decir por qué (Carlos, 2026-11-14) ──
   *
   * Cada vez que aparecen errores, el cursor va al PRIMER campo marcado —o al
   * aviso de arriba si el error no es de ningún campo—. Con la ficha larga,
   * quien presiona Guardar está al final y un mensaje fuera de la vista es lo
   * mismo que ninguno.
   */
  const [errorRecienMarcado, setErrorRecienMarcado] = useState(0);
  const errorRef = useRef<HTMLParagraphElement | null>(null);
  useEffect(() => {
    if (errorRecienMarcado === 0) {
      return;
    }
    const destino =
      formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]') ?? errorRef.current;
    destino?.focus();
    destino?.scrollIntoView?.({ block: "center" });
  }, [errorRecienMarcado, formRef]);
  /** Al tocar un campo, su error se va: ya lo están corrigiendo. */
  const corregir = (campo: string) =>
    setFieldErrors((actuales) => {
      if (!(campo in actuales)) {
        return actuales;
      }
      const { [campo]: _corregido, ...resto } = actuales;
      return resto;
    });
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  /**
   * ── El escáner llena el nombre (Carlos, 2026-09-17) ──────────────────
   *
   * Al escanear el código, el alta consulta el catálogo —primero el TUYO,
   * después el compartido— y escribe el nombre que encontró, dejando el foco
   * ahí para seguir editando. La insignia dice de dónde salió ese nombre: si
   * el producto ya es tuyo, si la sugerencia viene en otro idioma, o si el
   * código es nuevo y hay que escribirlo a mano.
   *
   * Solo en el ALTA: en la edición, un escaneo que pisara el nombre guardado
   * sería una pérdida silenciosa de lo que alguien ya escribió.
   */
  const esAlta = product === undefined;
  /**
   * ── El código de barras nace BLOQUEADO en la edición (Carlos, 2026-09-17) ──
   *
   * Estando en la ficha, la pistola escribe en el campo que tenga el cursor, y
   * un producto que deja de escanear en caja no avisa: se descubre cuando la
   * fila no aparece y hay alguien esperando para pagar.
   *
   * Bloquear NO es prohibir, y la diferencia importa. Un código mal capturado
   * en el alta —un dígito de menos, el código equivocado del empaque— pasa
   * seguido, y si no se pudiera corregir la única salida sería duplicar el
   * producto y perder su historia. El candado frena el accidente y deja la
   * corrección a un clic.
   *
   * El caso que sí destruye datos —el código saltando a OTRO producto— ya lo
   * frena el API con `products.barcode_taken`.
   */
  const [codigoDesbloqueado, setCodigoDesbloqueado] = useState(false);
  // Solo se bloquea un código que YA está guardado (el valor con el que se
  // cargó el producto, no lo que se teclea ahora): un producto sin código
  // nace con el campo abierto y teclear en él no lo vuelve a cerrar.
  const tieneCodigoGuardado = (basePresentation?.barcode ?? "") !== "";
  const codigoBloqueado = !esAlta && tieneCodigoGuardado && !codigoDesbloqueado;
  const [sugerencia, setSugerencia] = useState<{
    estado: BarcodeLookup["status"];
    lang: string | null;
  } | null>(null);
  const codigoRef = useRef<HTMLInputElement | null>(null);
  const nombreRef = useRef<HTMLInputElement | null>(null);
  // El último código consultado: el Enter consulta y después mueve el cursor a
  // «Nombre», y esa salida del campo no tiene por qué consultar otra vez.
  const consultadoRef = useRef<string | null>(null);

  /**
   * `escaneo` es el lector, el Enter o la ráfaga: una orden. Consulta, llena
   * los dos códigos, sugiere el nombre y deja el cursor en «Nombre».
   *
   * `salida` (Carlos, 2026-10-30): salir del campo con Tab o con un clic
   * también sugiere, porque antes el nombre del catálogo solo aparecía con
   * Enter. Pero solo con «Nombre» vacío, sin mover el cursor a donde nadie lo
   * pidió y sin pisar lo que se alcance a escribir mientras llega la
   * respuesta. El nombre se lee del DOM: el estado de React puede ir atrás.
   */
  const consultarCodigo = async (codigo: string, modo: "escaneo" | "salida" = "escaneo") => {
    const limpio = codigo.trim();
    if (!esAlta || !isScannableBarcode(limpio)) {
      return;
    }
    const hayNombre = () => (nombreRef.current?.value ?? "").trim() !== "";
    if (modo === "salida" && (hayNombre() || limpio === consultadoRef.current)) {
      return;
    }
    consultadoRef.current = limpio;
    setBarcode(limpio);
    // ── Los dos códigos se llenan JUNTOS al escanear (Carlos, 2026-09-17) ──
    //
    // «Deben ser iguales al momento de escanear, con la posibilidad de que el
    // usuario pueda editarlo si quiere.» El API ya adoptaba el código de
    // barras como interno al guardar cuando el interno iba vacío, pero eso
    // pasaba a espaldas del usuario: verlo escrito es poder corregirlo.
    //
    // Solo en el ALTA. En la edición, el código interno es el identificador
    // con el que el negocio YA nombra ese producto —está en sus planillas y en
    // sus etiquetas— y cambiar el código de barras no es motivo para pisarlo.
    //
    // Al salir del campo no se pisa un código interno que ya se escribió.
    setSku((actual) =>
      modo === "escaneo" || actual.trim() === "" ? normalizeCode(limpio) : actual,
    );
    setSugerencia(null);
    try {
      const hallazgo = await lookupBarcode(limpio);
      // Quien ya escribe el nombre manda: ni se le cambia ni se le pone una
      // insignia que diga «sugerido» sobre lo que tecleó.
      if (modo === "salida" && hayNombre()) {
        return;
      }
      const sugerido = hallazgo.tenant?.name ?? hallazgo.global?.name ?? null;
      if (sugerido !== null) {
        setName(sugerido);
      }
      setSugerencia({ estado: hallazgo.status, lang: hallazgo.global?.lang ?? null });
    } catch {
      // Un catálogo que no responde no puede frenar un alta a mano.
      setSugerencia(null);
    } finally {
      if (modo === "escaneo") {
        nombreRef.current?.focus();
      }
    }
  };

  useScannerBurst({
    looksLikeBarcode: isScannableBarcode,
    enabled: esAlta && canManage,
    // El campo del código ya tiene su propio camino por el Enter.
    ignore: (activo) => activo === codigoRef.current,
    onScan: (codigo, origen) => {
      // Lo que la ráfaga alcanzó a escribir en otro campo se devuelve: un
      // código de barras dentro de «Nombre» no es un nombre.
      if (origen !== null) {
        restoreInputValue(origen.campo, origen.valor);
      }
      void consultarCodigo(codigo);
    },
  });

  const insigniaDelCodigo = () => {
    if (sugerencia === null) {
      return null;
    }
    if (sugerencia.estado === "tenant") {
      return <Badge variant="warning">{t("products.quick.status.owned")}</Badge>;
    }
    if (sugerencia.estado === "unknown") {
      return <Badge>{t("products.quick.status.new")}</Badge>;
    }
    const idioma = sugerencia.lang;
    if (idioma && idioma !== uiLocale) {
      return (
        <Badge variant="warning">
          {t("products.quick.status.otherLanguage", {
            language: languageName(idioma, uiLocale),
          })}
        </Badge>
      );
    }
    return <Badge variant="success">{t("products.quick.status.known")}</Badge>;
  };

  const createProduct = useCreateProduct();
  const updateProduct = useUpdateProduct();
  const deleteProduct = useDeleteProduct();
  const isSubmitting = createProduct.isPending || updateProduct.isPending;

  // Anticipa la guarda del server: con stock o siendo componente de otro, la
  // unidad base no se puede mover (ARQUITECTURA § 3.5).
  const { data: availability } = useAvailability(product?.id, Boolean(product?.isComposite));
  void availability;

  // Los importes tienen dos decimales (`DECIMAL(14,2)`): se avisa MIENTRAS se
  // escribe y se bloquea el submit. El API lo rechaza igual —esta validación no
  // reemplaza a la de allá, la adelanta— pero enterarse al guardar, después de
  // llenar todo el formulario, es la peor forma de enterarse.
  // La clave la elige el helper: hay dos motivos distintos por los que un
  // importe no entra y el texto tiene que decir cuál.
  const priceErrorKey = moneyInputError(price);
  const costErrorKey = moneyInputError(cost);
  const priceError = priceErrorKey ? t(priceErrorKey) : undefined;
  const costError = costErrorKey ? t(costErrorKey) : undefined;

  /**
   * ── La unidad base es la unidad del PRECIO (Carlos, 2026-11-25) ──────
   *
   * El queso va en kilogramos, con su precio por kilo: un precio por gramo
   * solo cabe en centavos ($185 el kilo serían $0.185, y el precio guarda dos
   * decimales). Con una unidad chica Y un precio escrito, la ficha lo avisa,
   * pero NO bloquea el guardado: la unidad la decide quien da de alta.
   *
   * Solo al ELEGIR la unidad: en el alta, o al cambiar la de un producto que
   * ya existe. Un producto que ya está en gramos sigue funcionando con su
   * presentación «Kilogramo» y, con historial, su unidad ya no se puede
   * cambiar; repetirle el aviso cada vez que se abre sería pedirle algo
   * imposible.
   */
  const unidadMayor = largerCaptureUnit(baseUnit);
  const eligiendoUnidad = esAlta || baseUnit !== product?.baseUnit;
  const avisoUnidadChica =
    unidadMayor !== null && eligiendoUnidad && price.trim() !== ""
      ? t("products.form.smallUnitWarning", {
          // Minúscula en medio de la frase («por kilogramo»), capitalizada
          // donde nombra la opción del desplegable («elige Kilogramo»).
          larger: unitName(unidadMayor, uiLocale).toLowerCase(),
          largerName: unitName(unidadMayor, uiLocale),
          unit: unitName(baseUnit, uiLocale).toLowerCase(),
        })
      : null;

  /**
   * El código de barras que el API va a revisar: el del alta y, al editar,
   * solo uno que CAMBIÓ. Los códigos de antes de la regla («AJOLOCARAMELO»)
   * no frenan un cambio de precio, igual que en `assertBarcodeChange`.
   */
  const errorDelCodigo = (): string | null => {
    const codigo = barcode.trim();
    if (codigo === "" || (!esAlta && codigo === (basePresentation?.barcode ?? ""))) {
      return null;
    }
    const clave = problemaDelCodigo(codigo);
    return clave === null ? null : t(clave);
  };

  /** El tope del nombre es para uno NUEVO: los de antes más largos se conservan. */
  const cambiaElNombre = esAlta || name.trim() !== product?.name;
  /** Una variante lleva también la talla y el color: el suyo es más largo. */
  const topeDelNombre = product?.modelId ? VARIANT_NAME_MAX : PRODUCT_NAME_MAX;

  /** Lo que se puede saber sin preguntarle al API. Lo demás lo dice el API. */
  function erroresAntesDeMandar(): Record<string, string> {
    const errores: Record<string, string> = {};
    const codigo = errorDelCodigo();
    if (codigo !== null) {
      errores.barcode = codigo;
    }
    const sobran = countedLength(name) - topeDelNombre;
    if (cambiaElNombre && sobran > 0) {
      errores.name = t("products.form.nameTooLong", { count: sobran, max: topeDelNombre });
    }
    const minimo = stockMin.trim() === "" ? 0 : Number(stockMin);
    if (!Number.isFinite(minimo) || minimo < 0) {
      errores.stockMin = t("products.form.stockMinInvalid");
    }
    return errores;
  }

  /** Los campos de la ficha que pintan su propio error. */
  const camposConError = new Set([
    "barcode",
    "sku",
    "name",
    "baseUnit",
    "stockMin",
    "price",
    "cost",
    ...(usaUbicaciones ? ["location"] : []),
    ...(fields ?? []).map((field) => field.key),
  ]);

  function handleError(apiError: ApiError) {
    // Mismo helper que la pestaña de composición: el casteo del `errors` del
    // API vivía duplicado y con su propio criterio en cada formulario.
    const byField = new Map(fieldErrorsOf(apiError));
    const campoDelCodigo = apiError.code ? CAMPO_DEL_ERROR[apiError.code] : undefined;
    if (byField.size === 0 && campoDelCodigo !== undefined) {
      byField.set(campoDelCodigo, apiError.message);
    }
    if (byField.size === 0) {
      setError(apiError.message);
      setErrorRecienMarcado((n) => n + 1);
      return;
    }
    // `t()` es una red por si alguna clave llega sin traducir del backend;
    // con texto ya traducido i18next devuelve el mismo string.
    const errores = [...byField].map(([key, message]) => [key, t(message)] as const);
    setFieldErrors(Object.fromEntries(errores));
    // Un error de un dato que la ficha no muestra (el impuesto, un campo que
    // ya no existe) va arriba: perdido en el estado sería el Guardar mudo.
    const sueltos = errores.filter(([key]) => !camposConError.has(key)).map(([, m]) => m);
    if (sueltos.length > 0) {
      setError(sueltos.join(" "));
    }
    setErrorRecienMarcado((n) => n + 1);
  }

  return (
    <form
      ref={formRef}
      className="flex max-w-2xl flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        setError(null);
        const locales = erroresAntesDeMandar();
        setFieldErrors(locales);
        if (Object.keys(locales).length > 0) {
          setErrorRecienMarcado((n) => n + 1);
          return;
        }
        // La regla de los DOS códigos (Carlos, 2026-08-24): se exige al menos
        // uno. Sin interno, se adopta el de barras — es lo que hace medio
        // comercio con los códigos mundiales, y el interno es obligatorio.
        // La copia INVERSA no existe a propósito: el código de barras
        // describe lo IMPRESO en el empaque, y rellenarlo con el interno
        // inventaría códigos que ningún escáner va a leer.
        const codigoInterno = sku.trim() !== "" ? sku : barcode.trim();
        const payload = {
          sku: codigoInterno,
          name,
          baseUnit,
          stockMin: Number(stockMin) || 0,
          // Vacío es "sin ubicación", no la cadena vacía: la hoja del conteo
          // los manda al final por NULL.
          location: location.trim() === "" ? null : location.trim(),
          isComposite,
          tracksLots,
          attributes,
          ...(price !== "" ? { price: Number(price) } : {}),
          ...(cost !== "" ? { cost: Number(cost) } : {}),
          ...(barcode !== "" ? { barcode } : {}),
          // F4-TAX-15: null = el default del negocio; se manda SIEMPRE para
          // que quitar un override también viaje.
          taxGroupId,
        };

        if (product) {
          updateProduct.mutate(
            { id: product.id, input: payload },
            { onSuccess: onDone, onError: handleError },
          );
          return;
        }
        createProduct.mutate(payload, { onSuccess: onDone, onError: handleError });
      }}
    >
      {error && (
        <p
          ref={errorRef}
          // Enfocable para que el cursor llegue aquí cuando el error no es
          // de ningún campo.
          tabIndex={-1}
          role="alert"
          data-testid="product-form-error"
          className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive"
        >
          {error}
        </p>
      )}

      {/* ── El ORDEN sigue el flujo del alta (Carlos, 2026-08-24) ────────
          Primero lo que viene IMPRESO en la caja que el usuario tiene en la
          mano, después lo que decide el negocio. Y el costo antes que el
          precio, porque el precio se decide MIRANDO el costo, no al revés.
          Lo fija `catalog-products-barcode.test.tsx`: un reordenamiento
          accidental no rompe nada visible, solo deja de acompañar. */}

      {/* Va PRIMERO y es el campo estándar del catálogo: es lo que lee el
          escáner. Puede coincidir con el código interno —y está bien— cuando
          el producto trae un código mundial (EAN/UPC) que el negocio adopta
          como propio: son campos distintos que a veces valen lo mismo. */}
      <TextField
        label={t("products.form.barcode")}
        hint={codigoBloqueado ? t("products.form.barcodeLocked") : t("products.form.barcodeHint")}
        value={barcode}
        ref={codigoRef}
        error={fieldErrors.barcode}
        // `readOnly` y no `disabled`: el valor tiene que seguir viajando al
        // guardar, y quien lo necesite tiene que poder copiarlo.
        readOnly={codigoBloqueado}
        disabled={!canManage}
        onChange={(event) => {
          setBarcode(event.target.value);
          corregir("barcode");
        }}
        onKeyDown={(event) => {
          if (event.key !== "Enter") {
            return;
          }
          // Sin esto el Enter del lector ENVIARÍA el formulario y daría de
          // alta un producto sin nombre ni precio. Y el valor sale del DOM:
          // un lector escribe el código y el Enter en el mismo suspiro, así
          // que el estado de React todavía trae lo de antes.
          event.preventDefault();
          void consultarCodigo(event.currentTarget.value);
        }}
        onBlur={(event) => {
          // Al salir del campo ya se sabe si el código sirve: no hace falta
          // llegar hasta Guardar para enterarse.
          const problema = errorDelCodigo();
          if (problema !== null) {
            setFieldErrors((actuales) => ({ ...actuales, barcode: problema }));
            return;
          }
          void consultarCodigo(event.currentTarget.value, "salida");
        }}
      />
      {codigoBloqueado && canManage && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="w-fit"
          onClick={() => {
            setCodigoDesbloqueado(true);
            codigoRef.current?.focus();
          }}
        >
          {/* El candado hace visible lo que el texto explica: sin él, el campo
              se ve igual que los editables y quien teclee no entiende por qué
              no pasa nada. `--muted` y `--background` son casi el mismo color
              en este tema, así que pintar el fondo no alcanzaba. */}
          <Lock className="size-3.5" aria-hidden="true" />
          {t("products.form.barcodeUnlock")}
        </Button>
      )}
      <TextField
        label={t("products.form.sku")}
        hint={t("products.form.skuHint")}
        value={sku}
        // El placeholder MUESTRA lo que se va a usar: con el interno vacío y
        // un código de barras puesto, el interno adopta ese valor al guardar.
        // Decirlo con el valor real vale más que explicarlo en abstracto.
        placeholder={barcode.trim() !== "" && sku.trim() === "" ? barcode : undefined}
        maxLength={64}
        error={fieldErrors.sku}
        disabled={!canManage}
        onChange={(event) => {
          setSku(normalizeCode(event.target.value));
          corregir("sku");
        }}
      />
      {/* El porqué del botón muerto. Un Guardar deshabilitado sin explicación
          se lee como pantalla rota — lección repetida de este proyecto. */}
      {sku.trim() === "" && barcode.trim() === "" && (
        <p className="text-muted-foreground text-sm" role="status">
          {t("products.form.codesRequired")}
        </p>
      )}
      <TextField
        label={t("products.form.name")}
        value={name}
        ref={nombreRef}
        // Solo mientras se escribe uno nuevo: quien abre la ficha por el precio
        // no necesita contar las letras de un nombre que no va a tocar.
        countMax={cambiaElNombre ? topeDelNombre : undefined}
        error={fieldErrors.name}
        disabled={!canManage}
        onChange={(event) => {
          setName(event.target.value);
          corregir("name");
          // Editado a mano, el nombre ya no es una sugerencia de nadie.
          setSugerencia(null);
        }}
      />
      {insigniaDelCodigo() !== null && <div>{insigniaDelCodigo()}</div>}
      {/* Se elige por NOMBRE ("Kilogramo") y se guarda el CÓDIGO (`kg`): nadie
          que no sea del oficio reconoce `oz` en un desplegable, pero el código
          es lo que viaja a la DB y a la planilla de importación. */}
      <div className="flex flex-col gap-2">
        <SelectField
          label={t("products.form.baseUnit")}
          // F10-BULK-13: la regla en el momento de elegir, no en el manual.
          hint={
            candadoUnidad === null
              ? t("products.form.baseUnitHint")
              : hintDelCandado(t, candadoUnidad, puedeCorregirUnidad)
          }
          value={baseUnit}
          error={fieldErrors.baseUnit}
          disabled={!canManage || candadoUnidad !== null}
          // «Pieza (unit)»: el código entre paréntesis es el que se guarda y el
          // que viaja en la plantilla de importación — así nadie lo adivina al
          // armar su Excel (Carlos, 2026-09-01).
          options={UNIT_CODES.map((code) => ({
            value: code,
            label: `${unitName(code, uiLocale)} (${code})`,
          }))}
          onChange={(event) => {
            setBaseUnit(event.target.value);
            corregir("baseUnit");
          }}
        />
        {puedeCorregirUnidad && product && (
          <BaseUnitCorrection
            product={product}
            onCorrected={(corregido) => {
              setBaseUnit(corregido.baseUnit);
              setUnidadCorregida(corregido.baseUnit);
            }}
          />
        )}
        {unidadCorregida !== null && (
          <SuccessNotice testId="base-unit-corrected">
            {t("products.form.correctUnitDone", { unit: unitName(unidadCorregida, uiLocale) })}
          </SuccessNotice>
        )}
        {/* `status` y no `alert`: avisa sin interrumpir, porque no es un
            error y el producto se guarda igual. */}
        {avisoUnidadChica !== null && (
          <p role="status" className="text-warning text-xs">
            {avisoUnidadChica}
          </p>
        )}
      </div>

      {/* Costo y precio editan la presentación base: el usuario los ve como
          "el costo y el precio del producto" y los carga acá mismo. El bloque
          pone el impuesto ANTES (decide cómo se leen los dos importes), dice la
          regla del negocio arriba y muestra el desglose del ticket en vivo. */}
      <PricingFieldset
        taxGroupId={taxGroupId}
        onTaxGroupChange={setTaxGroupId}
        disabled={!canManage}
        cost={cost}
        onCostChange={(valor) => {
          setCost(valor);
          corregir("cost");
        }}
        costLabel={t("products.form.cost", { context: costTaxMode })}
        costHint={t(
          costTaxMode === "included"
            ? "products.form.costHintIncluded"
            : "products.form.costHintExcluded",
        )}
        costError={costError ?? fieldErrors.cost}
        price={price}
        onPriceChange={(valor) => {
          setPrice(valor);
          corregir("price");
        }}
        priceLabel={t("products.form.price", { context: priceTaxMode })}
        priceHint={t(
          priceTaxMode === "included"
            ? "products.form.priceHintIncluded"
            : "products.form.priceHintExcluded",
        )}
        priceError={priceError ?? fieldErrors.price}
      />
      <TextField
        label={t("products.form.stockMin")}
        type="number"
        step="any"
        hint={t("products.form.stockMinHint")}
        value={stockMin}
        // Sin `min`: el navegador frenaría el envío con su globo genérico y
        // el aviso de abajo, que dice qué poner, nunca aparecería.
        error={fieldErrors.stockMin}
        disabled={!canManage}
        onChange={(event) => {
          setStockMin(event.target.value);
          corregir("stockMin");
        }}
      />
      {/*
        Solo si el negocio usa ubicaciones: a quien no las lleva, un campo
        más en cada alta es ruido que hay que ignorar cada vez.
      */}
      {usaUbicaciones && (
        <TextField
          label={t("products.form.location")}
          hint={t("products.form.locationHint")}
          value={location}
          maxLength={64}
          error={fieldErrors.location}
          disabled={!canManage}
          onChange={(event) => {
            setLocation(event.target.value);
            corregir("location");
          }}
        />
      )}

      <DynamicForm
        fields={fields ?? []}
        values={attributes}
        errors={fieldErrors}
        disabled={!canManage}
        onChange={(key, value) => setAttributes((previous) => ({ ...previous, [key]: value }))}
      />

      {/* ── Los dos interruptores, al FINAL (Carlos, 2026-08-24) ─────────
          Todo lo de arriba son DATOS del producto —lo que dice la caja, lo
          que cobra el negocio—. Estos dos son decisiones de COMPORTAMIENTO:
          cambian cómo se maneja el producto en TODO el sistema. Mezclados
          entre la descripción y el proveedor eran fáciles de pasar por alto,
          justo los dos que más consecuencias tienen. Primero el de lotes,
          que es el que condiciona entradas, salidas y FEFO. */}

      <div className="flex items-start gap-2">
        <Checkbox
          id="tracks-lots"
          className="mt-0.5"
          checked={tracksLots}
          // Para APAGARLO se bloquea con saldo asignado a lotes: eso dejaría
          // las filas de `stock_lots` huérfanas. Encenderlo no depende del
          // saldo —el previo queda "sin lote" y se asigna después por
          // inventario físico—, solo del plan.
          disabled={!canManage || lotesBloqueados || lotesFueraDePlan}
          // El `title` no es decoración: es el ÚNICO lugar donde el usuario se
          // entera de por qué no puede. Un checkbox gris sin explicación se lee
          // como un bug de la pantalla.
          title={lotesBloqueados ? t("products.form.tracksLotsLocked") : undefined}
          onCheckedChange={(checked) => setTracksLots(checked === true)}
        />
        <div className="space-y-1">
          <Label htmlFor="tracks-lots">{t("products.form.tracksLots")}</Label>
          {/* Carlos (2026-09-05): un interruptor con consecuencias en todo el
              sistema no puede ser una frase suelta; el texto dice qué pasa. */}
          <p className="text-muted-foreground text-xs">{t("products.form.tracksLotsHint")}</p>
          {!lotesEnPlan && (
            <p className="text-muted-foreground text-xs">
              {t(
                yaLlevaLote
                  ? "products.form.tracksLotsKeptWithoutPlan"
                  : "products.form.tracksLotsNotInPlan",
              )}
            </p>
          )}
        </div>
      </div>

      <div className="flex items-start gap-2">
        <Checkbox
          id="is-composite"
          className="mt-0.5"
          checked={isComposite}
          disabled={!canManage || !puedeArmar}
          onCheckedChange={(checked) => setIsComposite(checked === true)}
        />
        <div className="space-y-1">
          <Label htmlFor="is-composite">{t("products.form.isComposite")}</Label>
          <p className="text-muted-foreground text-xs">{t("products.form.isCompositeHint")}</p>
          {!puedeArmar && (
            <p className="text-muted-foreground text-xs">{t("products.form.isCompositeLocked")}</p>
          )}
        </div>
      </div>

      {canManage && (
        <div className="flex gap-2">
          <Button
            type="submit"
            disabled={
              isSubmitting ||
              (!sku.trim() && !barcode.trim()) ||
              !name.trim() ||
              Boolean(priceError) ||
              Boolean(costError)
            }
          >
            {isSubmitting ? t("common.form.submitting") : t("common.form.save")}
          </Button>
          <Button type="button" variant="outline" onClick={onDone}>
            {t("common.form.cancel")}
          </Button>
          {/* Desactivar SIEMPRE existió en el contrato (isActive del PATCH)
              pero ninguna pantalla lo ofrecía — y el aviso de «tiene
              movimientos, desactívalo» mandaba a un botón que no estaba
              (Carlos, 2026-08-25). Colores por token, como RowAction. */}
          {product && (
            <Button
              type="button"
              variant="outline"
              className={
                product.isActive
                  ? "text-warning hover:text-warning"
                  : "text-success hover:text-success"
              }
              disabled={updateProduct.isPending}
              onClick={() => {
                setError(null);
                updateProduct.mutate(
                  { id: product.id, input: { isActive: !product.isActive } },
                  { onError: handleError },
                );
              }}
            >
              {t(product.isActive ? "common.actions.deactivate" : "common.actions.reactivate")}
            </Button>
          )}
          {product && (
            <Button type="button" variant="destructive" onClick={() => setConfirmingDelete(true)}>
              {t("common.actions.delete")}
            </Button>
          )}
        </div>
      )}

      {/* Borrar un producto se lleva sus presentaciones, sus códigos de barras
          y su composición. Es lo más caro que se puede hacer desde esta
          pantalla y era lo ÚNICO que no preguntaba. */}
      {confirmingDelete && product && (
        <ConfirmDialog
          data-testid="remove-product-dialog"
          title={t("products.removeDialog.title")}
          body={t("products.removeDialog.body", { name: product.name })}
          confirmLabel={t("products.removeDialog.confirm")}
          cancelLabel={t("common.form.cancel")}
          busy={deleteProduct.isPending}
          onCancel={() => setConfirmingDelete(false)}
          onConfirm={() => {
            setError(null);
            deleteProduct.mutate(product.id, {
              onSuccess: () => {
                onDeleted?.(product.name);
                onDone();
              },
              // 409 si es componente de otro: el mensaje nombra a quiénes. El
              // diálogo se cierra porque insistir con el mismo botón no lo
              // arregla — hay que deshacer la composición primero.
              onError: (apiError) => {
                setConfirmingDelete(false);
                handleError(apiError);
              },
            });
          }}
        />
      )}
    </form>
  );
}

/**
 * F10-UNITFIX — la ayuda de una unidad base fija: por qué está fija y, si el
 * candado es por historial, quién la puede corregir. Ser componente de otro
 * producto no se corrige desde aquí: la composición está en la unidad vieja.
 */
function hintDelCandado(
  t: (key: string) => string,
  candado: NonNullable<ProductDetail["baseUnitLock"]>,
  puedeCorregir: boolean,
): string {
  if (candado === "products.base_unit_locked_by_composition") {
    return t("products.form.baseUnitLock.composition");
  }
  const razon =
    candado === "products.base_unit_locked_by_movements"
      ? t("products.form.baseUnitLock.movements")
      : t("products.form.baseUnitLock.stock");
  const quien = puedeCorregir
    ? t("products.form.baseUnitLock.fix")
    : t("products.form.baseUnitLock.ownerOnly");
  return `${razon} ${quien}`;
}
