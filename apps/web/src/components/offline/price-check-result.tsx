import { type Currency, formatMoney, type Locale } from "@sellpoint/shared";
import { useId } from "react";
import { useTranslation } from "react-i18next";
import { SURFACE } from "@/components/ui/surface";
import type { PriceResult } from "@/lib/offline/price-search";
import { cn } from "@/lib/utils";

/**
 * F10-OFFLINE-03 — un producto de la consulta sin conexión. Es una ficha y no
 * un botón: aquí no hay nada que agregar.
 */
export function PriceCheckResult({
  result: { product, matchedPresentationId },
  currency,
  showPrices,
}: {
  result: PriceResult;
  currency: string;
  showPrices: boolean;
}) {
  const { t, i18n } = useTranslation();
  const nameId = useId();
  // El nombre de una variante trae su talla y su color, salvo que lo cambien.
  const missingValues = product.variantValues.filter((value) => !product.name.includes(value));
  // La que se escaneó, primero: es la que la persona tiene en la mano.
  const presentations = [...product.presentations].sort(
    (a, b) => Number(b.id === matchedPresentationId) - Number(a.id === matchedPresentationId),
  );

  return (
    <li aria-labelledby={nameId} className={cn(SURFACE, "flex flex-col gap-2 p-4")}>
      <div>
        <p id={nameId} className="break-words font-medium text-lg leading-snug">
          {product.name}
        </p>
        <p className="break-words text-muted-foreground text-sm">
          {[product.sku, ...missingValues].join(" · ")}
        </p>
      </div>

      {product.location !== null && (
        <p className="break-words">{t("offline.location", { location: product.location })}</p>
      )}

      {showPrices &&
        (presentations.length === 0 ? (
          <p className="text-muted-foreground">{t("offline.noPrice")}</p>
        ) : (
          <ul className="divide-y divide-border border-border border-t">
            {presentations.map((presentation) => (
              <li
                key={presentation.id}
                className={cn(
                  "flex items-baseline justify-between gap-3 py-2",
                  presentation.id === matchedPresentationId && "font-medium",
                )}
              >
                <span className="min-w-0 break-words">{presentation.name}</span>
                {presentation.price === null ? (
                  <span className="shrink-0 text-muted-foreground">{t("offline.noPrice")}</span>
                ) : (
                  <span className="shrink-0 text-lg tabular-nums">
                    {formatMoney(
                      Number(presentation.price),
                      currency as Currency,
                      i18n.language as Locale,
                    )}
                  </span>
                )}
              </li>
            ))}
          </ul>
        ))}
    </li>
  );
}
