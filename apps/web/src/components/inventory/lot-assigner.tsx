import { LOT_EXPIRY_MAX_DATE, LOT_EXPIRY_MIN_DATE, normalizeLotCode } from "@sellpoint/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { Button } from "@/components/ui/button";
import type { ApiError } from "@/lib/api";
import { businessLotExpiryToday } from "@/lib/inventory/format-date";
import type { StockLotRow } from "@/lib/inventory/kardex-api";
import { assignLots } from "@/lib/inventory/kardex-api";
import {
  KARDEX_QUERY_KEY,
  PRODUCT_LOTS_QUERY_KEY,
  STOCK_QUERY_KEY,
} from "@/lib/inventory/kardex-hooks";
import { useAuthStore } from "@/stores/auth.store";

/** El mismo tope que el API: una asignación lleva a lo más 20 lotes. */
const MAX_LOTS = 20;

/**
 * Las cantidades se suman en diezmilésimas, la escala que acepta el API: con
 * decimales de coma flotante, 9 − 5.1 da 3.9000000000000004 y el renglón nuevo
 * propondría una cantidad que el API rechaza por tener demasiados decimales.
 */
const SCALE = 10_000;
const toUnits = (value: number) => Math.round(value * SCALE);
const fromUnits = (units: number) => units / SCALE;

interface Renglon {
  key: number;
  lotCode: string;
  expiresAt: string;
  /** Lo que está escrito, tal cual: vacío mientras la persona borra. */
  quantity: string;
}

/**
 * Le pone lote a lo que una sucursal tiene «Sin lote»: las piezas que entraron
 * antes de prender el control por lote (Carlos, 2026-12-19). Se reparten en uno
 * o varios lotes, cada uno con su código, su caducidad y su cantidad.
 *
 * Sigue las reglas de «Editar lote», porque el resultado es el mismo: un lote
 * con código y caducidad. Un código que ya existe suma a ese lote y trae su
 * fecha; una fecha pasada se acepta, pero se pregunta, porque esas piezas
 * quedan caducadas y la venta ya no las toma.
 *
 * El total de la sucursal no cambia: solo se etiquetan piezas que ya están en
 * el anaquel. Por eso no se puede asignar más de lo que hay sin lote.
 */
export function LotAssigner({
  productId,
  warehouseId,
  unlotted,
  knownLots,
  onClose,
}: {
  productId: string;
  warehouseId: string;
  /** Lo que la sucursal tiene sin lote, en unidad base. */
  unlotted: number;
  /** Los lotes que ya existen, para traer su caducidad al escribir su código. */
  knownLots: StockLotRow[];
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const timeZone = useAuthStore((s) => s.user?.tenant.timezone);
  const id = useId();
  const [siguiente, setSiguiente] = useState(1);
  const [renglones, setRenglones] = useState<Renglon[]>([
    { key: 0, lotCode: "", expiresAt: "", quantity: String(unlotted) },
  ]);
  const [confirmando, setConfirmando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /**
   * F10-SEC2 lote 6 (r3-9) — lo que «Sin lote» decía cuando la persona abrió
   * el formulario, y lo que el API compara con su saldo bloqueado. Es una
   * FOTO y no la prop viva a propósito: si la respuesta de una asignación se
   * pierde por mala señal, React Query vuelve a pedir el stock al reconectar,
   * y con la prop viva el reintento mandaría el saldo ya repartido y pasaría
   * otra vez. Solo cambia cuando el API dice, con un 409, cuánto hay ahora.
   */
  const [esperado, setEsperado] = useState(unlotted);

  const disponible = toUnits(unlotted);
  const asignado = renglones.reduce((suma, r) => suma + toUnits(Number(r.quantity) || 0), 0);
  const seExcede = asignado > disponible;
  const codigos = renglones.map((r) => r.lotCode).filter((c) => c !== "");
  const hayRepetido = new Set(codigos).size !== codigos.length;
  const completos = renglones.every(
    (r) => r.lotCode !== "" && r.expiresAt !== "" && Number(r.quantity) > 0,
  );
  // Contra el día del NEGOCIO, el mismo con el que la venta decide qué venció.
  const hoy = businessLotExpiryToday(timeZone);
  const caducados = renglones.filter((r) => r.expiresAt !== "" && r.expiresAt < hoy);

  const cambiar = (key: number, cambio: Partial<Renglon>) =>
    setRenglones((actuales) => actuales.map((r) => (r.key === key ? { ...r, ...cambio } : r)));

  /**
   * Cambian el stock por lote, el kardex (la asignación es un movimiento) y la
   * lista de lotes del producto, si nació uno nuevo.
   */
  const releer = () => {
    void queryClient.invalidateQueries({ queryKey: STOCK_QUERY_KEY });
    void queryClient.invalidateQueries({ queryKey: KARDEX_QUERY_KEY });
    void queryClient.invalidateQueries({ queryKey: PRODUCT_LOTS_QUERY_KEY });
  };

  const guardar = useMutation({
    mutationFn: () =>
      assignLots(productId, {
        warehouseId,
        expectedUnlotted: esperado,
        lots: renglones.map((r) => ({
          lotCode: r.lotCode,
          expiresAt: r.expiresAt,
          quantity: Number(r.quantity),
        })),
      }),
    onSuccess: () => {
      releer();
      onClose();
    },
    onError: (apiError: ApiError & { unlotted?: string }) => {
      setConfirmando(false);
      // «Sin lote» cambió mientras se asignaba: el siguiente intento se compara
      // con lo que hay ahora, que es lo que la persona va a revisar, y el
      // stock se vuelve a pedir para que la tabla lo muestre.
      if (apiError.code === "inventory.lot_assign_unlotted_changed") {
        if (typeof apiError.unlotted === "string") {
          setEsperado(Number(apiError.unlotted));
        }
        releer();
      }
      // El API ya explica el rechazo (lote con otra fecha, más de lo que hay
      // sin lote): se muestra tal cual.
      setError(apiError.message || t("inventory.kardex.saveFailed"));
    },
  });

  return (
    <div className="flex flex-col gap-3 rounded-md border border-input p-3">
      <p className="text-muted-foreground text-sm">{t("inventory.kardex.assignLotHint")}</p>

      {renglones.map((renglon) => (
        <div
          key={renglon.key}
          data-testid="assign-lot-row"
          className="flex flex-wrap items-end gap-3"
        >
          <div className="flex flex-col gap-1">
            <label htmlFor={`${id}-${renglon.key}-code`} className="font-medium text-sm">
              {t("inventory.kardex.lotCode")}
            </label>
            <input
              id={`${id}-${renglon.key}-code`}
              name="lotCode"
              type="text"
              value={renglon.lotCode}
              onChange={(event) => {
                // Normalizado al teclear, como en «Editar lote».
                const lotCode = normalizeLotCode(event.target.value);
                const existente = knownLots.find((lot) => lot.lotCode === lotCode);
                cambiar(renglon.key, {
                  lotCode,
                  // Un lote que ya existe tiene UNA caducidad: se trae para no
                  // chocar con ella. Sigue editable; si no coincide, el API
                  // explica el choque.
                  ...(existente?.expiresAt ? { expiresAt: existente.expiresAt.slice(0, 10) } : {}),
                });
              }}
              className="rounded-md border border-input bg-background px-3 py-2 text-sm"
            />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor={`${id}-${renglon.key}-expires`} className="font-medium text-sm">
              {t("inventory.kardex.expiresAt")}
            </label>
            <input
              id={`${id}-${renglon.key}-expires`}
              name="expiresAt"
              type="date"
              min={LOT_EXPIRY_MIN_DATE}
              max={LOT_EXPIRY_MAX_DATE}
              value={renglon.expiresAt}
              onChange={(event) => cambiar(renglon.key, { expiresAt: event.target.value })}
              className="rounded-md border border-input bg-background px-3 py-2 text-sm"
            />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor={`${id}-${renglon.key}-quantity`} className="font-medium text-sm">
              {t("inventory.kardex.quantity")}
            </label>
            <input
              id={`${id}-${renglon.key}-quantity`}
              name="quantity"
              type="number"
              inputMode="decimal"
              min={0}
              step="any"
              value={renglon.quantity}
              onChange={(event) => cambiar(renglon.key, { quantity: event.target.value })}
              className="w-28 rounded-md border border-input bg-background px-3 py-2 text-sm"
            />
          </div>
          {renglones.length > 1 && (
            <Button
              type="button"
              variant="ghost"
              onClick={() =>
                setRenglones((actuales) => actuales.filter((r) => r.key !== renglon.key))
              }
            >
              {t("inventory.kardex.removeLotRow")}
            </Button>
          )}
        </div>
      ))}

      {renglones.length < MAX_LOTS && (
        <div>
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              // Propone lo que falta por asignar; si ya no falta nada, vacío.
              const falta = disponible - asignado;
              setRenglones((actuales) => [
                ...actuales,
                {
                  key: siguiente,
                  lotCode: "",
                  expiresAt: "",
                  quantity: falta > 0 ? String(fromUnits(falta)) : "",
                },
              ]);
              setSiguiente(siguiente + 1);
            }}
          >
            {t("inventory.kardex.addLotRow")}
          </Button>
        </div>
      )}

      {seExcede && (
        <p className="text-destructive text-sm">
          {t("inventory.kardex.assignExceeds", { available: unlotted })}
        </p>
      )}
      {hayRepetido && (
        <p className="text-destructive text-sm">{t("inventory.kardex.assignDuplicateCode")}</p>
      )}

      {error !== null && (
        <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-destructive text-sm">
          {error}
        </p>
      )}

      <div className="flex gap-2">
        <Button
          type="button"
          disabled={guardar.isPending || !completos || seExcede || hayRepetido}
          onClick={() => {
            setError(null);
            if (caducados.length > 0) {
              setConfirmando(true);
              return;
            }
            guardar.mutate();
          }}
        >
          {t("inventory.kardex.save")}
        </Button>
        <Button variant="outline" type="button" onClick={onClose}>
          {t("common.form.cancel")}
        </Button>
      </div>

      {confirmando && (
        <ConfirmDialog
          title={t("inventory.kardex.assignExpiredTitle")}
          body={t("inventory.kardex.assignExpired", {
            lotCodes: caducados.map((r) => r.lotCode).join(", "),
          })}
          confirmLabel={t("inventory.kardex.assignExpiredConfirm")}
          cancelLabel={t("common.form.cancel")}
          busy={guardar.isPending}
          onCancel={() => setConfirmando(false)}
          onConfirm={() => guardar.mutate()}
        />
      )}
    </div>
  );
}
