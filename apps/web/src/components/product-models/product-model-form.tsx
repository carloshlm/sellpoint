import {
  normalizeCode,
  PRODUCT_MODEL_CODE_MAX,
  PRODUCT_MODEL_MAX_AXES,
  PRODUCT_MODEL_MAX_VARIANTS,
  PRODUCT_MODEL_NAME_MAX,
  parseMoneyInput,
  productModelSchema,
  VARIANT_AXIS_NAME_MAX,
  VARIANT_VALUE_MAX,
  type VariantCombination,
  variantIdentity,
} from "@sellpoint/shared";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { PricingFieldset } from "@/components/form/pricing-fieldset";
import { TextField } from "@/components/form/text-field";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  ITEM_NAME_CELL,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { ApiError } from "@/lib/api";
import { fieldErrorsOf } from "@/lib/field-errors";
import { moneyInputError } from "@/lib/money";
import type { ProductModelDetail } from "@/lib/product-models/api";
import { useCreateProductModel } from "@/lib/product-models/hooks";
import { useAuthStore } from "@/stores/auth.store";
import { AxisValuesInput } from "./axis-values-input";

interface AxisDraft {
  name: string;
  values: string[];
}

/** Lo que el formulario sabe decir de los ejes y la matriz, ya traducido. */
interface ModelIssues {
  name?: string;
  code?: string;
  axisName: Map<number, string>;
  axisValues: Map<number, string[]>;
  /** Las etiquetas marcadas de cada eje (un valor repetido). */
  invalidValues: Map<number, Set<number>>;
  /** Lo que es de la matriz entera: demasiadas variantes, un SKU que no cabe o que se repite. */
  matrix?: string;
  /** Hay algo que corregir YA: Guardar se deshabilita y el aviso dice por qué. */
  blocking: boolean;
}

/** Las variantes que saldrían: el producto cartesiano, con el primer eje por fuera. */
function combinationsOf(model: {
  code: string;
  name: string;
  axes: { values: string[] }[];
}): VariantCombination[] {
  let combos: string[][] = [[]];
  for (const axis of model.axes) {
    combos = combos.flatMap((combo) => axis.values.map((value) => [...combo, value]));
  }
  return combos.map((values) => ({ values, ...variantIdentity(model, values) }));
}

/**
 * F10-VARIANT-09 — «Agregar modelo»: un modelo con todas sus tallas, colores
 * o medidas de una vez (skill sellpoint-forms).
 *
 * Las reglas son las de shared (`productModelSchema`), las MISMAS que revisa
 * el API: dos ejes con el mismo nombre, un valor repetido, más de 200
 * variantes o un SKU que no cabría se dicen MIENTRAS se escribe. Lo que solo
 * falta (el nombre, el código, un eje sin valores) se dice al presionar
 * Guardar: marcarlo en rojo antes de que alguien empiece a escribir sería
 * regañar por adelantado.
 *
 * La vista previa cuenta las variantes y muestra el nombre y el SKU de cada
 * una ANTES de guardar: 10 tallas × 8 colores ya son 80 productos. El alta es
 * todo o nada; si un SKU ya lo usa otro producto, el 409 dice cuál y su
 * renglón se marca.
 */
export function ProductModelForm({
  onDone,
  onCancel,
}: {
  onDone: (model: ProductModelDetail) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const costTaxMode = useAuthStore((state) => state.user?.tenant?.costTaxMode ?? "excluded");
  const priceTaxMode = useAuthStore((state) => state.user?.tenant?.taxMode ?? "included");
  const create = useCreateProductModel();

  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  // «Talla» y «Color» son la sugerencia (S3): se escriben de entrada y se
  // cambian por «Medida» o «Largo», o se quita el segundo eje.
  const [axes, setAxes] = useState<AxisDraft[]>(() => [
    { name: t("products.models.form.axisSuggestion1"), values: [] },
    { name: t("products.models.form.axisSuggestion2"), values: [] },
  ]);
  const [taxGroupId, setTaxGroupId] = useState<string | null>(null);
  const [cost, setCost] = useState("");
  const [price, setPrice] = useState("");
  const [attempted, setAttempted] = useState(false);
  const [apiError, setApiError] = useState<string | null>(null);
  const [codeTaken, setCodeTaken] = useState<string | null>(null);
  const [takenSkus, setTakenSkus] = useState<ReadonlySet<string>>(new Set());

  const axisLabel = (index: number) => axes[index]?.name.trim() ?? "";

  const parsed = productModelSchema.safeParse({ code, name, axes });
  const total = axes.reduce((product, axis) => product * axis.values.length, 1);
  const issues = describeIssues();
  const combinations = parsed.success ? combinationsOf(parsed.data) : [];

  const priceErrorKey = moneyInputError(price);
  const costErrorKey = moneyInputError(cost);

  /** Traduce los problemas del esquema a lo que se pinta en cada campo. */
  function describeIssues(): ModelIssues {
    const found: ModelIssues = {
      axisName: new Map(),
      axisValues: new Map(),
      invalidValues: new Map(),
      blocking: false,
    };
    const addValueIssue = (axis: number, message: string) =>
      found.axisValues.set(axis, [...(found.axisValues.get(axis) ?? []), message]);

    for (const issue of parsed.success ? [] : parsed.error.issues) {
      const [campo, eje, parte, posicion] = issue.path;
      if (campo === "name" && attempted) {
        found.name = t("products.models.form.nameRequired");
      } else if (campo === "code" && attempted) {
        found.code = t("products.models.form.codeRequired");
      } else if (campo === "axes" && typeof eje === "number" && parte === "name") {
        if (issue.message === "products.model_axis_repeated") {
          found.axisName.set(eje, t("products.model_axis_repeated"));
          found.blocking = true;
        } else if (attempted) {
          found.axisName.set(eje, t("products.models.form.axisNameRequired"));
        }
      } else if (campo === "axes" && typeof eje === "number" && parte === "values") {
        if (typeof posicion !== "number") {
          if (attempted) addValueIssue(eje, t("products.models.form.valuesRequired"));
          continue;
        }
        const valor = axes[eje]?.values[posicion] ?? "";
        found.blocking = true;
        found.invalidValues.set(eje, new Set([...(found.invalidValues.get(eje) ?? []), posicion]));
        addValueIssue(
          eje,
          issue.message === "products.model_value_repeated"
            ? t("products.models.form.valueRepeated", { value: valor, axis: axisLabel(eje) })
            : t("products.models.form.valueTooLong", { value: valor, max: VARIANT_VALUE_MAX }),
        );
      } else if (campo === "axes" && eje === undefined) {
        found.blocking = true;
        found.matrix =
          issue.message === "products.model_too_many_variants"
            ? t("products.models.preview.tooMany", {
                count: total,
                max: PRODUCT_MODEL_MAX_VARIANTS,
              })
            : t(issue.message);
      }
    }
    return found;
  }

  const updateAxis = (index: number, change: Partial<AxisDraft>) => {
    setAxes((current) =>
      current.map((axis, other) => (other === index ? { ...axis, ...change } : axis)),
    );
    // Lo que el API dijo de los SKU ya no vale para valores distintos.
    setTakenSkus(new Set());
  };

  function handleError(error: ApiError) {
    if (error.code === "products.model_code_taken") {
      setCodeTaken(error.message);
      return;
    }
    const skus = (error as ApiError & { skus?: unknown }).skus;
    if (Array.isArray(skus)) {
      setTakenSkus(new Set(skus.filter((sku): sku is string => typeof sku === "string")));
    }
    const porCampo = [...fieldErrorsOf(error).values()];
    setApiError(porCampo.length > 0 ? porCampo.join(" ") : error.message);
  }

  return (
    <form
      noValidate
      className="flex flex-col gap-6"
      onSubmit={(event) => {
        event.preventDefault();
        setAttempted(true);
        setApiError(null);
        if (!parsed.success || priceErrorKey !== null || costErrorKey !== null) {
          return;
        }
        const costo = parseMoneyInput(cost);
        const precio = parseMoneyInput(price);
        create.mutate(
          {
            code: parsed.data.code,
            name: parsed.data.name,
            axes: parsed.data.axes,
            ...(costo !== null ? { cost: costo } : {}),
            ...(precio !== null ? { price: precio } : {}),
            // Null = el impuesto predeterminado del negocio, como en un producto.
            taxGroupId,
          },
          { onSuccess: onDone, onError: handleError },
        );
      }}
    >
      {apiError !== null && (
        <p
          role="alert"
          data-testid="product-model-form-error"
          className="rounded-md bg-destructive/10 px-3 py-2 text-destructive text-sm"
        >
          {apiError}
        </p>
      )}

      <p className="text-muted-foreground text-sm">{t("products.models.form.intro")}</p>

      <div className="grid gap-4 sm:grid-cols-2">
        <TextField
          label={t("products.models.form.name")}
          hint={t("products.models.form.nameHint")}
          value={name}
          maxLength={PRODUCT_MODEL_NAME_MAX}
          error={issues.name}
          onChange={(event) => setName(event.target.value)}
        />
        <TextField
          label={t("products.models.form.code")}
          hint={t("products.models.form.codeHint")}
          value={code}
          maxLength={PRODUCT_MODEL_CODE_MAX}
          error={issues.code ?? codeTaken ?? undefined}
          onChange={(event) => {
            setCode(normalizeCode(event.target.value));
            setCodeTaken(null);
            setTakenSkus(new Set());
          }}
        />
      </div>

      <fieldset className="flex flex-col gap-3">
        <legend className="font-medium text-sm">{t("products.models.form.axes")}</legend>
        <p className="text-muted-foreground text-xs">{t("products.models.form.axesHint")}</p>
        <div className="grid gap-4 sm:grid-cols-2">
          {axes.map((axis, index) => {
            const nombre = axisLabel(index);
            return (
              <div
                // El eje es su posición: no tiene otra identidad.
                // biome-ignore lint/suspicious/noArrayIndexKey: ver arriba
                key={index}
                className="flex flex-col gap-3 rounded-md border border-border p-3"
              >
                <TextField
                  label={t("products.models.form.axisName", { n: index + 1 })}
                  value={axis.name}
                  maxLength={VARIANT_AXIS_NAME_MAX}
                  error={issues.axisName.get(index)}
                  onChange={(event) => updateAxis(index, { name: event.target.value })}
                />
                <AxisValuesInput
                  label={
                    nombre !== ""
                      ? t("products.models.form.values", { axis: nombre })
                      : t("products.models.form.valuesOfAxis", { n: index + 1 })
                  }
                  hint={t("products.models.form.valuesHint")}
                  values={axis.values}
                  onChange={(values) => updateAxis(index, { values })}
                  addLabel={
                    nombre !== ""
                      ? t("products.models.form.addValueTo", { axis: nombre })
                      : t("products.models.form.addValueToAxis", { n: index + 1 })
                  }
                  removeLabel={(value) => t("products.models.form.removeValue", { value })}
                  invalid={issues.invalidValues.get(index)}
                  error={issues.axisValues.get(index)?.join(" ")}
                />
                {index > 0 && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="w-fit"
                    onClick={() => {
                      setAxes((current) => current.filter((_, other) => other !== index));
                      setTakenSkus(new Set());
                    }}
                  >
                    {t("products.models.form.removeAxis")}
                  </Button>
                )}
              </div>
            );
          })}
        </div>
        {axes.length < PRODUCT_MODEL_MAX_AXES && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="w-fit"
            onClick={() =>
              setAxes((current) => [
                ...current,
                { name: t("products.models.form.axisSuggestion2"), values: [] },
              ])
            }
          >
            {t("products.models.form.addAxis")}
          </Button>
        )}
      </fieldset>

      <fieldset className="flex flex-col gap-3">
        <legend className="font-medium text-sm">{t("products.models.form.shared")}</legend>
        <p className="text-muted-foreground text-xs">{t("products.models.form.sharedHint")}</p>
        <PricingFieldset
          taxGroupId={taxGroupId}
          onTaxGroupChange={setTaxGroupId}
          cost={cost}
          onCostChange={setCost}
          costLabel={t("products.form.cost", { context: costTaxMode })}
          costHint={t(
            costTaxMode === "included"
              ? "products.form.costHintIncluded"
              : "products.form.costHintExcluded",
          )}
          costError={costErrorKey ? t(costErrorKey) : undefined}
          price={price}
          onPriceChange={setPrice}
          priceLabel={t("products.form.price", { context: priceTaxMode })}
          priceHint={t(
            priceTaxMode === "included"
              ? "products.form.priceHintIncluded"
              : "products.form.priceHintExcluded",
          )}
          priceError={priceErrorKey ? t(priceErrorKey) : undefined}
        />
      </fieldset>

      <section className="flex flex-col gap-3" aria-labelledby="product-model-preview-title">
        <h2 id="product-model-preview-title" className="font-semibold text-lg">
          {t("products.models.preview.title")}
        </h2>
        {issues.matrix !== undefined ? (
          <p
            role="alert"
            className="rounded-md bg-destructive/10 px-3 py-2 text-destructive text-sm"
          >
            {issues.matrix}
          </p>
        ) : combinations.length === 0 ? (
          <p className="text-muted-foreground text-sm">{t("products.models.preview.empty")}</p>
        ) : (
          <>
            <p className="text-sm" role="status">
              {t("products.models.preview.count", { count: combinations.length })}
            </p>
            <Table aria-label={t("products.models.preview.tableLabel")}>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("products.form.name")}</TableHead>
                  <TableHead>{t("products.form.sku")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {combinations.map((combination) => (
                  <TableRow key={combination.sku}>
                    <TableCell className={ITEM_NAME_CELL}>{combination.name}</TableCell>
                    <TableCell className="font-mono text-xs">
                      {combination.sku}
                      {takenSkus.has(combination.sku) && (
                        <Badge variant="destructive" className="ml-2 font-sans">
                          {t("products.models.preview.taken")}
                        </Badge>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </>
        )}
      </section>

      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          disabled={
            create.isPending || issues.blocking || priceErrorKey !== null || costErrorKey !== null
          }
        >
          {create.isPending ? t("common.form.submitting") : t("common.form.save")}
        </Button>
        <Button type="button" variant="outline" onClick={onCancel} disabled={create.isPending}>
          {t("common.form.cancel")}
        </Button>
      </div>
    </form>
  );
}
