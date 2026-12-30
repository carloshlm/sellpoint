import { parseMoneyInput } from "@sellpoint/shared";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Money } from "@/components/common/money";
import { MoneyField } from "@/components/form/money-field";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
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
import { moneyInputError } from "@/lib/money";
import type { ProductModelDetail, ProductModelPricesInput } from "@/lib/product-models/api";
import { useUpdateProductModelPrices } from "@/lib/product-models/hooks";
import { useAuthStore } from "@/stores/auth.store";

/**
 * F10-VARIANT-10 — el precio y el costo del modelo en bloque (F10-VARIANT-06):
 * se escriben una vez y se aplican a todas sus variantes o solo a las que se
 * eligen en la tabla (las tallas grandes, que cuestan más).
 *
 * Solo viaja lo que se escribió: un costo vacío no borra el costo de nadie.
 * La frase de arriba del botón dice a cuántas va a llegar ANTES de guardar,
 * porque «todas» en un modelo son decenas de productos.
 */
export function ModelPricesForm({ model }: { model: ProductModelDetail }) {
  const { t } = useTranslation();
  const costTaxMode = useAuthStore((state) => state.user?.tenant?.costTaxMode ?? "excluded");
  const priceTaxMode = useAuthStore((state) => state.user?.tenant?.taxMode ?? "included");
  const update = useUpdateProductModelPrices(model.id);
  const [price, setPrice] = useState("");
  const [cost, setCost] = useState("");
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<number | null>(null);

  const priceErrorKey = moneyInputError(price);
  const costErrorKey = moneyInputError(cost);
  const all = chosen.size === model.variants.length && model.variants.length > 0;

  const toggle = (variantId: string, on: boolean) => {
    setDone(null);
    setChosen((current) => {
      const next = new Set(current);
      if (on) next.add(variantId);
      else next.delete(variantId);
      return next;
    });
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>{t("products.models.prices.title")}</h2>
        </CardTitle>
        <CardDescription>{t("products.models.prices.hint")}</CardDescription>
      </CardHeader>
      <CardContent>
        <form
          noValidate
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            setError(null);
            setDone(null);
            const precio = parseMoneyInput(price);
            const costo = parseMoneyInput(cost);
            if (precio === null && costo === null) {
              setError(t("products.models.prices.nothing"));
              return;
            }
            // En el orden de la matriz, no en el de los clics.
            const variantIds = model.variants.filter((v) => chosen.has(v.id)).map((v) => v.id);
            const input: ProductModelPricesInput = {
              ...(precio !== null ? { price: precio } : {}),
              ...(costo !== null ? { cost: costo } : {}),
              ...(variantIds.length > 0 ? { variantIds } : {}),
            };
            update.mutate(input, {
              onSuccess: () => {
                setDone(variantIds.length > 0 ? variantIds.length : model.variants.length);
                setPrice("");
                setCost("");
                setChosen(new Set());
              },
              onError: (apiError) => setError(apiError.message),
            });
          }}
        >
          {error !== null && (
            <p
              role="alert"
              className="rounded-md bg-destructive/10 px-3 py-2 text-destructive text-sm"
            >
              {error}
            </p>
          )}
          {done !== null && (
            <SuccessNotice testId="model-prices-done">
              {t("products.models.prices.done", { count: done })}
            </SuccessNotice>
          )}

          <div className="grid gap-4 sm:grid-cols-2">
            <MoneyField
              label={t("products.form.cost", { context: costTaxMode })}
              value={cost}
              onChange={setCost}
              error={costErrorKey ? t(costErrorKey) : undefined}
            />
            <MoneyField
              label={t("products.form.price", { context: priceTaxMode })}
              value={price}
              onChange={setPrice}
              error={priceErrorKey ? t(priceErrorKey) : undefined}
            />
          </div>

          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-10">
                  <Checkbox
                    aria-label={t("products.models.prices.chooseAll")}
                    checked={all ? true : chosen.size > 0 ? "indeterminate" : false}
                    onCheckedChange={(checked) => {
                      setDone(null);
                      setChosen(
                        checked === true ? new Set(model.variants.map((v) => v.id)) : new Set(),
                      );
                    }}
                  />
                </TableHead>
                <TableHead>{t("products.form.name")}</TableHead>
                <TableHead>{t("products.form.sku")}</TableHead>
                <TableHead className="text-right">{t("products.form.cost")}</TableHead>
                <TableHead className="text-right">{t("products.form.price")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {model.variants.map((variant) => (
                <TableRow key={variant.id}>
                  <TableCell>
                    <Checkbox
                      aria-label={t("products.models.prices.choose", { name: variant.name })}
                      checked={chosen.has(variant.id)}
                      onCheckedChange={(checked) => toggle(variant.id, checked === true)}
                    />
                  </TableCell>
                  <TableCell className={ITEM_NAME_CELL}>
                    <Link
                      to="/catalog/products"
                      search={{ open: variant.id }}
                      className="underline-offset-4 hover:underline"
                    >
                      {variant.name}
                    </Link>
                    {variant.archived && (
                      <Badge variant="default" className="ml-2">
                        {t("products.inactiveBadge")}
                      </Badge>
                    )}
                  </TableCell>
                  <TableCell className="font-mono text-xs">{variant.sku}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    <Money value={variant.cost} />
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    <Money value={variant.price} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>

          <p className="text-sm" data-testid="model-prices-scope">
            {chosen.size > 0
              ? t("products.models.prices.scopeChosen", { count: chosen.size })
              : t("products.models.prices.scopeAll", { count: model.variants.length })}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              type="submit"
              disabled={update.isPending || priceErrorKey !== null || costErrorKey !== null}
            >
              {update.isPending ? t("common.form.submitting") : t("common.form.save")}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
