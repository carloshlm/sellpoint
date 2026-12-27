import { LOT_EXPIRY_MAX_DATE, normalizeLotCode } from "@sellpoint/shared";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { DateField } from "@/components/form/date-field";
import { Input } from "@/components/ui/input";
import { businessLotExpiryToday } from "@/lib/inventory/format-date";
import { useProductLots } from "@/lib/inventory/kardex-hooks";
import { useAuthStore } from "@/stores/auth.store";

/**
 * Lote y caducidad de una fila — SOLO si el producto se controla por lote.
 * Extraído de `purchase-lines-table.tsx` (F9-PO-13) para que la compra y la
 * recepción capturen el lote con las MISMAS reglas, sin copiarlas.
 *
 * Un producto sin control no las ofrece: un lote que la entrada RECHAZA no
 * es transporte, es carga que se descubre tarde (el API lo rebota con
 * `purchases.lot_not_tracked`).
 *
 * Mismas dos reglas que Entradas (`document-detail.tsx`): el código se
 * normaliza al teclear (`STM01` y `stm01` serían dos lotes en la base) y la
 * caducidad SIGUE al lote del REGISTRO (con o sin existencias) — si ya existe,
 * su fecha se pone siempre; si no, se limpia, porque es del lote y no de la
 * línea. El ref evita pisar la fecha que el usuario corrija a mano.
 *
 * El calendario de la caducidad va de hoy a 2099 (Carlos, 2026-11-02): una
 * compra o una recepción no traen mercancía caducada, y un año fuera de rango
 * es un error de captura. Lo que se teclee igual lo revisa el API.
 */
export function LotCells({
  productId,
  controlaLote,
  lotCode,
  expiresAt,
  editable,
  onLotCode,
  onExpiresAt,
  lotLabel,
  expiresLabel,
  lotError,
  expiresError,
}: {
  productId: string;
  controlaLote: boolean;
  lotCode: string;
  expiresAt: string;
  editable: boolean;
  onLotCode: (valor: string) => void;
  onExpiresAt: (valor: string) => void;
  lotLabel: string;
  expiresLabel: string;
  /** Errores YA traducidos bajo cada campo (la recepción exige lote y caducidad al confirmar). */
  lotError?: string;
  expiresError?: string;
}) {
  const { t } = useTranslation();
  // El calendario arranca en el día del NEGOCIO, no en el de UTC.
  const timeZone = useAuthStore((s) => s.user?.tenant?.timezone);
  const codigo = lotCode.trim();
  const { data: lotes } = useProductLots(controlaLote && codigo !== "" ? productId : undefined);
  const ultimoLoteProcesado = useRef(codigo);
  useEffect(() => {
    if (codigo === "" || lotes === undefined || ultimoLoteProcesado.current === codigo) return;
    ultimoLoteProcesado.current = codigo;
    const conocido = lotes.find((lot) => lot.lotCode === codigo);
    onExpiresAt(conocido?.expiresAt != null ? conocido.expiresAt.slice(0, 10) : "");
  }, [codigo, lotes, onExpiresAt]);

  if (!controlaLote) {
    return (
      <>
        <td className="px-1.5 py-2 text-muted-foreground">—</td>
        <td className="px-1.5 py-2 text-muted-foreground">—</td>
      </>
    );
  }
  return (
    <>
      <td className="px-1.5 py-2">
        <Input
          aria-label={lotLabel ?? t("inventory.document.lotCode")}
          name="lotCode"
          className="w-28 uppercase max-2xl:w-26 max-2xl:px-2"
          value={lotCode}
          disabled={!editable}
          aria-invalid={lotError ? true : undefined}
          onChange={(event) => onLotCode(normalizeLotCode(event.target.value))}
        />
        {lotError && (
          <span role="alert" className="mt-1 block text-destructive text-xs">
            {lotError}
          </span>
        )}
      </td>
      <td className="px-1.5 py-2">
        <DateField
          label={expiresLabel}
          className="[&>label]:sr-only max-2xl:[&_input]:px-2"
          value={expiresAt}
          min={businessLotExpiryToday(timeZone)}
          max={LOT_EXPIRY_MAX_DATE}
          disabled={!editable}
          error={expiresError}
          onChange={(event) => onExpiresAt(event.target.value)}
        />
      </td>
    </>
  );
}
