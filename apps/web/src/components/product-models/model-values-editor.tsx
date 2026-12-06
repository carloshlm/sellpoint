import { X } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { TextField } from "@/components/form/text-field";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { SuccessNotice } from "@/components/ui/success-notice";
import type { ApiError } from "@/lib/api";
import type { ProductModelAxisPosition, ProductModelDetail } from "@/lib/product-models/api";
import { useAddProductModelValue, useRemoveProductModelValue } from "@/lib/product-models/hooks";

/** Lo que trae el 409 `products.model_value_in_stock`: las variantes que todavía tienen existencia. */
interface InStockVariant {
  id: string;
  sku: string;
  quantity: string;
}

/** Lo que pasó con la última escritura, para decirlo arriba de los ejes. */
type Outcome =
  | { kind: "done"; message: string }
  | { kind: "error"; message: string; variants: InStockVariant[] };

/**
 * F10-VARIANT-10 — agregar o quitar una talla, un color o una medida desde
 * la ficha del modelo (F10-VARIANT-04).
 *
 * - Agregar crea las variantes que faltan; un valor que ya existió vuelve con
 *   las MISMAS variantes (se reactivan, no se duplican).
 * - Quitar archiva sus variantes y no pide confirmación: archivar se revierte
 *   agregando el valor otra vez (regla 1 de `ConfirmDialog`).
 * - Una variante con existencia no se archiva: el 409 nombra los SKU y aquí se
 *   listan con su cantidad, que es lo que hace falta para ir a sacarla.
 *
 * Quien solo puede leer ve los valores, sin botones ni campo.
 */
export function ModelValuesEditor({
  model,
  canManage,
}: {
  model: ProductModelDetail;
  canManage: boolean;
}) {
  const { t } = useTranslation();
  const addValue = useAddProductModelValue(model.id);
  const removeValue = useRemoveProductModelValue(model.id);
  const busy = addValue.isPending || removeValue.isPending;
  const [drafts, setDrafts] = useState<Record<number, string>>({});
  const [outcome, setOutcome] = useState<Outcome | null>(null);

  const onError = (error: ApiError) => {
    const variants = (error as ApiError & { variants?: InStockVariant[] }).variants;
    setOutcome({
      kind: "error",
      message: error.message,
      variants: Array.isArray(variants) ? variants : [],
    });
  };

  const add = (axis: ProductModelAxisPosition, axisName: string) => {
    const value = (drafts[axis] ?? "").trim();
    if (value === "") {
      return;
    }
    setOutcome(null);
    addValue.mutate(
      { axis, value },
      {
        onSuccess: () => {
          setDrafts((current) => ({ ...current, [axis]: "" }));
          setOutcome({
            kind: "done",
            message: t("products.models.values.added", { value, axis: axisName }),
          });
        },
        onError,
      },
    );
  };

  const remove = (axis: ProductModelAxisPosition, axisName: string, value: string) => {
    setOutcome(null);
    removeValue.mutate(
      { axis, value },
      {
        onSuccess: () =>
          setOutcome({
            kind: "done",
            message: t("products.models.values.removed", { value, axis: axisName }),
          }),
        onError,
      },
    );
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>{t("products.models.values.title")}</h2>
        </CardTitle>
        {canManage && <CardDescription>{t("products.models.values.hint")}</CardDescription>}
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {outcome?.kind === "error" && (
          <div
            role="alert"
            data-testid="model-values-error"
            className="rounded-md bg-destructive/10 px-3 py-2 text-destructive text-sm"
          >
            <p>{outcome.message}</p>
            {outcome.variants.length > 0 && (
              <ul className="mt-1 list-disc pl-5">
                {outcome.variants.map((variant) => (
                  <li key={variant.id}>{`${variant.sku}: ${variant.quantity}`}</li>
                ))}
              </ul>
            )}
          </div>
        )}
        {outcome?.kind === "done" && (
          <SuccessNotice testId="model-values-done">{outcome.message}</SuccessNotice>
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          {model.axes.map((axis, index) => {
            const position = (index + 1) as ProductModelAxisPosition;
            return (
              <section
                key={axis.name}
                aria-labelledby={`model-axis-${position}`}
                className="flex flex-col gap-3 rounded-md border border-border p-3"
              >
                <h3 id={`model-axis-${position}`} className="font-medium text-sm">
                  {axis.name}
                </h3>
                <ul className="flex flex-wrap gap-2">
                  {axis.values.map((value) => (
                    <li
                      key={value}
                      className="inline-flex items-center gap-1 rounded-md border border-border bg-card py-0.5 pr-1 pl-2 text-sm"
                    >
                      <span className={canManage ? undefined : "pr-1"}>{value}</span>
                      {canManage && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          aria-label={t("products.models.values.remove", { value })}
                          disabled={busy}
                          onClick={() => remove(position, axis.name, value)}
                        >
                          <X aria-hidden="true" />
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
                {canManage && (
                  <form
                    className="flex flex-wrap items-end gap-2"
                    onSubmit={(event) => {
                      event.preventDefault();
                      add(position, axis.name);
                    }}
                  >
                    <TextField
                      className="min-w-0 flex-1"
                      label={t("products.models.values.newValue", { axis: axis.name })}
                      value={drafts[position] ?? ""}
                      maxLength={20}
                      disabled={busy}
                      onChange={(event) =>
                        setDrafts((current) => ({ ...current, [position]: event.target.value }))
                      }
                    />
                    <Button type="submit" variant="outline" disabled={busy}>
                      {t("products.models.values.add", { axis: axis.name })}
                    </Button>
                  </form>
                )}
              </section>
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
}
