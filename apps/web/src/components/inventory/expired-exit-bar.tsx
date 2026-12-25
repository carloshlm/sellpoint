import { formatMoney, MAX_EXPIRED_EXIT_LOTS } from "@sellpoint/shared";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { useScopedCurrency } from "@/lib/admin/scope";
import { useAuthStore } from "@/stores/auth.store";

interface ExpiredExitBarProps {
  /** Cuántos renglones van elegidos. */
  lotCount: number;
  /** La sucursal que el botón nombra; `null` si el negocio solo tiene una. */
  warehouseName: string | null;
  /**
   * Lo que valen al costo, o `null` sin `reports:read`. `totalCents` en `null`
   * es «ninguno tiene costo», que no es lo mismo que $0.00.
   */
  value: { totalCents: number | null; uncostedProducts: number } | null;
  busy: boolean;
  error: string | null;
  onSubmit: () => void;
}

/**
 * F10-EXPIRED — lo elegido y su botón, pegados abajo mientras se recorre la
 * lista: con una docena de renglones en un celular, un botón al final (o al
 * principio) de la tabla quedaría fuera de la vista al ir marcando.
 *
 * Se ve también sin nada elegido, con el botón en espera: es lo que explica
 * para qué son las casillas.
 */
export function ExpiredExitBar({
  lotCount,
  warehouseName,
  value,
  busy,
  error,
  onSubmit,
}: ExpiredExitBarProps) {
  const { t } = useTranslation();
  const currency = useScopedCurrency();
  const locale = useAuthStore((s) => s.user?.locale ?? "es");
  const tooMany = lotCount > MAX_EXPIRED_EXIT_LOTS;

  return (
    <div
      data-testid="expired-exit-bar"
      data-slot="bottom-bar"
      className="sticky bottom-0 z-10 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-lg border bg-card px-4 py-3 text-card-foreground text-sm shadow-lg"
    >
      <div className="flex min-w-0 flex-col gap-0.5">
        {lotCount === 0 ? (
          <p className="text-muted-foreground">{t("inventory.expiring.selectHint")}</p>
        ) : (
          <p className="flex flex-wrap gap-x-3">
            <span className="font-semibold">
              {t("inventory.expiring.selected", { count: lotCount })}
            </span>
            {value !== null && value.totalCents !== null && (
              // Dividir entre 100 solo para ESCRIBIR: la suma ya fue en enteros.
              <span className="tabular-nums">
                {t("inventory.expiring.selectedValue", {
                  amount: formatMoney(value.totalCents / 100, currency, locale),
                })}
              </span>
            )}
            {value !== null && value.uncostedProducts > 0 && (
              <span className="text-muted-foreground">
                {t("inventory.expiring.valueUncosted", { count: value.uncostedProducts })}
              </span>
            )}
          </p>
        )}
        {tooMany && (
          <p className="text-destructive">
            {t("inventory.expiring.tooMany", { max: MAX_EXPIRED_EXIT_LOTS })}
          </p>
        )}
        {error !== null && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
      </div>
      <Button
        type="button"
        disabled={lotCount === 0 || tooMany || busy}
        onClick={onSubmit}
        className="max-w-full"
      >
        <span className="truncate">
          {warehouseName === null
            ? t("inventory.expiring.discard")
            : t("inventory.expiring.discardIn", { warehouse: warehouseName })}
        </span>
      </Button>
    </div>
  );
}
