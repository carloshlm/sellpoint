import { normalizeCode, unitName } from "@sellpoint/shared";
import { Lock } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { Money } from "@/components/common/money";
import { MoneyInput } from "@/components/form/money-input";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ROW_ACTIONS_CELL, RowAction, RowActionsHead } from "@/components/ui/row-action";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { resolveUiLocale } from "@/lib/accept-language";
import type { ApiError } from "@/lib/api";
import { moneyInitialValue, moneyInputError } from "@/lib/money";
import type { Presentation } from "@/lib/products/api";
import {
  useCreatePresentation,
  useDeletePresentation,
  useUpdatePresentation,
} from "@/lib/products/hooks";

interface PresentationsTabProps {
  productId: string;
  baseUnit: string;
  presentations: readonly Presentation[];
  canManage: boolean;
}

/**
 * F2-PRESENT-02/03/04 — tabla inline, sin wizards ni drag-and-drop
 * (ARQUITECTURA § 3.5: "el Admin no debería necesitar entrenamiento").
 *
 * El toggle de "solo enteros" nace del estado que devuelve el SERVER, que lo
 * deriva de la categoría de la unidad base. La UI no lo calcula: si lo hiciera,
 * dos lugares tendrían que ponerse de acuerdo sobre la misma regla.
 */
function PresentationsTab({
  productId,
  baseUnit,
  presentations,
  canManage,
}: PresentationsTabProps) {
  const { t, i18n } = useTranslation();
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  // Edición EXPLÍCITA, no campos que guardan al salir del foco: acá hay
  // precios, y un typo que se guarda solo sin confirmar es una venta mal
  // cobrada.
  const [editingId, setEditingId] = useState<string | null>(null);
  const [pendingRemoval, setPendingRemoval] = useState<Presentation | null>(null);
  const updatePresentation = useUpdatePresentation(productId);
  const deletePresentation = useDeletePresentation(productId);

  // El nombre en PLURAL y en minúscula: las dos frases que lo usan hablan de
  // cantidades y lo insertan en medio de la oración ("Equivale en gramos"). La
  // minúscula la decide la frase, no la unidad — por eso `unitName` devuelve el
  // nombre capitalizado y se baja acá.
  const baseUnitLabel = unitName(baseUnit, resolveUiLocale(i18n), { plural: true }).toLowerCase();

  const onError = (apiError: ApiError) => setError(apiError.message);

  return (
    <div className="flex flex-col gap-3">
      {/* F10-BULK-13 (Carlos, 2026-11-25): una presentación es un EMPAQUE
          («Bolsa 10 Kg»), nunca una porción de venta: lo a granel se vende
          escribiendo la cantidad. Es UN solo párrafo con la unidad de la
          equivalencia —antes era otra ayuda aparte que decía lo mismo—. La
          frase dice «cuánto trae en {{unit}}» y no «cuántos {{unit}} trae»:
          así se lee bien con piezas, onzas y libras, que son femeninas. */}
      <p className="text-xs text-muted-foreground">
        {t("products.presentations.packageHint", { unit: baseUnitLabel })}
      </p>

      {error && (
        <p
          role="alert"
          data-testid="presentations-error"
          className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive"
        >
          {error}
        </p>
      )}

      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{t("products.presentations.name")}</TableHead>
            <TableHead>{t("products.presentations.factor", { unit: baseUnitLabel })}</TableHead>
            <TableHead>{t("products.presentations.purchasable")}</TableHead>
            <TableHead>{t("products.presentations.sellable")}</TableHead>
            <TableHead>{t("products.presentations.default")}</TableHead>
            <TableHead>{t("products.presentations.wholeOnly")}</TableHead>
            <TableHead>{t("products.presentations.barcode")}</TableHead>
            <TableHead>{t("products.presentations.code")}</TableHead>
            <TableHead>{t("products.presentations.price")}</TableHead>
            {canManage && <RowActionsHead />}
          </TableRow>
        </TableHeader>
        <TableBody>
          {presentations.map((presentation) =>
            editingId === presentation.id ? (
              <EditPresentationRow
                key={presentation.id}
                productId={productId}
                presentation={presentation}
                // Un guardado que sale bien (o cancelar) quita el aviso del
                // intento anterior: ya no describe nada (Carlos, 2026-11-24).
                onDone={() => {
                  setError(null);
                  setEditingId(null);
                }}
                onError={onError}
              />
            ) : (
              <TableRow
                key={presentation.id}
                data-testid={`presentation-${presentation.id}`}
                className={presentation.isActive ? undefined : "opacity-50"}
              >
                <TableCell className="font-medium">{presentation.name}</TableCell>
                <TableCell>{presentation.factor}</TableCell>
                {/* Compra y venta se cambian acá mismo, como "solo enteros":
                    eran un ✓ muerto que obligaba a no-poder-hacer-nada. */}
                <TableCell>
                  <Checkbox
                    aria-label={t("products.presentations.purchasableFor", {
                      name: presentation.name,
                    })}
                    checked={presentation.isPurchasable}
                    disabled={!canManage}
                    onCheckedChange={(checked) => {
                      setError(null);
                      updatePresentation.mutate(
                        {
                          presentationId: presentation.id,
                          input: { isPurchasable: checked === true },
                        },
                        { onError },
                      );
                    }}
                  />
                </TableCell>
                <TableCell>
                  <Checkbox
                    aria-label={t("products.presentations.sellableFor", {
                      name: presentation.name,
                    })}
                    checked={presentation.isSellable}
                    disabled={!canManage}
                    onCheckedChange={(checked) => {
                      setError(null);
                      updatePresentation.mutate(
                        {
                          presentationId: presentation.id,
                          input: { isSellable: checked === true },
                        },
                        { onError },
                      );
                    }}
                  />
                </TableCell>
                <TableCell>
                  <input
                    type="radio"
                    name="default-presentation"
                    aria-label={t("products.presentations.setDefault", {
                      name: presentation.name,
                    })}
                    checked={presentation.isDefaultSale}
                    disabled={!canManage}
                    onChange={() => {
                      setError(null);
                      updatePresentation.mutate(
                        { presentationId: presentation.id, input: { isDefaultSale: true } },
                        { onError },
                      );
                    }}
                  />
                </TableCell>
                <TableCell>
                  <Checkbox
                    aria-label={t("products.presentations.wholeOnlyFor", {
                      name: presentation.name,
                    })}
                    // Estado derivado del SERVER: `false` significa que admite
                    // decimales, así que "solo enteros" es su negación.
                    checked={!presentation.allowFractionalInput}
                    disabled={!canManage}
                    onCheckedChange={(checked) => {
                      setError(null);
                      updatePresentation.mutate(
                        {
                          presentationId: presentation.id,
                          input: { allowFractionalInput: checked !== true },
                        },
                        { onError },
                      );
                    }}
                  />
                </TableCell>
                <TableCell>{presentation.barcode ?? "—"}</TableCell>
                <TableCell>{presentation.code ?? "—"}</TableCell>
                <TableCell>
                  <Money value={presentation.price} />
                </TableCell>
                {canManage && (
                  <TableCell className={ROW_ACTIONS_CELL}>
                    {/* EDITAR queda disponible incluso en la predeterminada: es
                        lo que permite convertir la presentación base «×1» en
                        una de lote (renombrarla y cambiarle la equivalencia),
                        que es un caso real de negocios que solo venden por
                        caja. Bloquearlo no daría seguridad, quitaría capacidad. */}
                    <RowAction intent="edit" onClick={() => setEditingId(presentation.id)} />
                    {/* Desactivar y eliminar la PREDETERMINADA los rechaza el
                        API con 409 —el producto quedaría sin presentación de
                        venta preseleccionada—. Se muestran deshabilitados con
                        el motivo: antes se veían iguales que en cualquier fila
                        y el límite se descubría a los golpes. */}
                    <RowAction
                      intent={presentation.isActive ? "deactivate" : "reactivate"}
                      disabled={presentation.isDefaultSale}
                      title={
                        presentation.isDefaultSale
                          ? t("products.presentations.defaultLocked")
                          : undefined
                      }
                      onClick={() => {
                        setError(null);
                        updatePresentation.mutate(
                          {
                            presentationId: presentation.id,
                            input: { isActive: !presentation.isActive },
                          },
                          { onError },
                        );
                      }}
                    />
                    <RowAction
                      intent="delete"
                      disabled={presentation.isDefaultSale}
                      title={
                        presentation.isDefaultSale
                          ? t("products.presentations.defaultLocked")
                          : undefined
                      }
                      onClick={() => {
                        setError(null);
                        setPendingRemoval(presentation);
                      }}
                    />
                  </TableCell>
                )}
              </TableRow>
            ),
          )}
        </TableBody>
      </Table>

      {/* La confirmación va SOLO acá: "Desactivar" se revierte de un clic, pero
          borrar se lleva el código de barras, el precio y no hay «deshacer». Y
          los dos botones están pegados en la misma fila. Pedir confirmación
          para todo entrenaría al usuario a aceptar sin leer. */}
      {pendingRemoval && (
        <ConfirmDialog
          data-testid="remove-presentation-dialog"
          title={t("products.presentations.removeDialog.title")}
          body={t("products.presentations.removeDialog.body", { name: pendingRemoval.name })}
          confirmLabel={t("products.presentations.removeDialog.confirm")}
          cancelLabel={t("common.form.cancel")}
          busy={deletePresentation.isPending}
          onCancel={() => setPendingRemoval(null)}
          onConfirm={() => {
            setError(null);
            deletePresentation.mutate(pendingRemoval.id, {
              onSuccess: () => setPendingRemoval(null),
              onError: (apiError) => {
                // El diálogo se cierra igual: el motivo del rechazo (es la
                // predeterminada, es la última) se muestra arriba y no se
                // arregla insistiendo con el mismo botón.
                setPendingRemoval(null);
                onError(apiError);
              },
            });
          }}
        />
      )}

      {canManage &&
        (adding ? (
          <NewPresentationRow
            productId={productId}
            onDone={() => {
              setError(null);
              setAdding(false);
            }}
            onError={onError}
          />
        ) : (
          <div>
            <Button variant="outline" size="sm" onClick={() => setAdding(true)}>
              {t("products.presentations.add")}
            </Button>
          </div>
        ))}
    </div>
  );
}

/**
 * La fila en modo edición. Se cambian los datos que describen la presentación
 * —nombre, equivalencia, código de barras, código interno, precio—; los interruptores (compra,
 * venta, predeterminada, solo enteros) NO están acá porque se operan de un
 * clic en la fila normal y meterlos duplicaría el mismo control en dos lugares.
 */
function EditPresentationRow({
  productId,
  presentation,
  onDone,
  onError,
}: {
  productId: string;
  presentation: Presentation;
  onDone: () => void;
  onError: (error: ApiError) => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(presentation.name);
  const [factor, setFactor] = useState(presentation.factor);
  const [barcode, setBarcode] = useState(presentation.barcode ?? "");
  // El mismo candado que en la ficha: editar una presentación no es motivo
  // para dejar su código de barras expuesto a la pistola (Carlos, 2026-09-17).
  const [codigoDesbloqueado, setCodigoDesbloqueado] = useState(false);
  const [code, setCode] = useState(presentation.code ?? "");
  const [price, setPrice] = useState(moneyInitialValue(presentation.price));
  const updatePresentation = useUpdatePresentation(productId);

  const factorValue = Number(factor);
  const priceError = moneyInputError(price);
  const canSubmit = name.trim().length > 0 && factorValue > 0 && !priceError;

  function save() {
    updatePresentation.mutate(
      {
        presentationId: presentation.id,
        input: {
          name: name.trim(),
          factor: factorValue,
          // Vaciar el campo BORRA el código de barras (`null`), no lo deja como
          // estaba: si no, no habría forma de quitarlo.
          barcode: barcode.trim() || null,
          // F10-PRESCODE: igual que el código de barras, vacío lo borra.
          code: code.trim() || null,
          price: price === "" ? null : Number(price),
        },
      },
      { onSuccess: onDone, onError },
    );
  }

  return (
    <TableRow data-testid={`presentation-${presentation.id}-editing`}>
      <TableCell>
        <Input
          name="name"
          aria-label={t("products.presentations.name")}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </TableCell>
      <TableCell>
        <Input
          name="factor"
          aria-label={t("products.presentations.factorShort")}
          type="number"
          step="any"
          value={factor}
          onChange={(event) => setFactor(event.target.value)}
        />
      </TableCell>
      {/* Los interruptores siguen siendo los de la fila normal: no se editan
          acá para no tener el mismo control dos veces. */}
      <TableCell colSpan={4} />
      <TableCell>
        <div className="flex items-center gap-1">
          <Input
            name="barcode"
            aria-label={t("products.presentations.barcode")}
            value={barcode}
            // `readOnly` y no `disabled`: el valor sigue viajando al guardar.
            readOnly={!codigoDesbloqueado}
            onChange={(event) => setBarcode(event.target.value)}
          />
          {!codigoDesbloqueado && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setCodigoDesbloqueado(true)}
            >
              <Lock className="size-3.5" aria-hidden="true" />
              {t("products.form.barcodeUnlock")}
            </Button>
          )}
        </div>
      </TableCell>
      <TableCell>
        <Input
          name="code"
          aria-label={t("products.presentations.code")}
          value={code}
          // Lo que se escribe es lo que se guarda: el API lo normaliza igual
          // que el sku del producto (mayúsculas, sin espacios de más).
          onChange={(event) => setCode(normalizeCode(event.target.value))}
        />
      </TableCell>
      <TableCell>
        <MoneyInput
          aria-label={t("products.presentations.price")}
          aria-invalid={priceError ? true : undefined}
          value={price}
          onChange={setPrice}
        />
      </TableCell>
      <TableCell className={ROW_ACTIONS_CELL}>
        <Button size="sm" disabled={!canSubmit || updatePresentation.isPending} onClick={save}>
          {t("common.form.save")}
        </Button>
        <Button variant="ghost" size="sm" onClick={onDone}>
          {t("common.form.cancel")}
        </Button>
      </TableCell>
    </TableRow>
  );
}

function NewPresentationRow({
  productId,
  onDone,
  onError,
}: {
  productId: string;
  onDone: () => void;
  onError: (error: ApiError) => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState("");
  const [factor, setFactor] = useState("");
  const [barcode, setBarcode] = useState("");
  const [code, setCode] = useState("");
  const [price, setPrice] = useState("");
  const createPresentation = useCreatePresentation(productId);

  const factorValue = Number(factor);
  // El precio de una presentación va a la MISMA columna `DECIMAL(14,2)` que el
  // del producto: misma regla, misma barrera antes de mandar.
  const priceError = moneyInputError(price);
  const canSubmit = name.trim().length > 0 && factorValue > 0 && !priceError;

  return (
    <form
      className="flex flex-wrap items-end gap-2 rounded-md border border-border p-3"
      onSubmit={(event) => {
        event.preventDefault();
        // Cada escaneo termina en Enter, y «Código de barras» va antes que
        // «Precio»: ese Enter guardaba la presentación sin precio —solo para
        // compras— sin que nadie lo decidiera (tutorial «Vende por peso y por
        // caja», 2026-12-16). Sin precio, el Enter de ese campo lleva al precio.
        // Se decide aquí y no en un `onKeyDown`: en Android el lector llega
        // como tecla 229 y solo el envío del formulario se entera (ver el
        // escáner de la carga rápida). El clic en «Agregar» sí guarda sin
        // precio, como antes.
        if (price === "" && document.activeElement?.id === "new-presentation-barcode") {
          document.getElementById("new-presentation-price")?.focus();
          return;
        }
        createPresentation.mutate(
          {
            name,
            factor: factorValue,
            ...(barcode ? { barcode } : {}),
            ...(code.trim() ? { code: code.trim() } : {}),
            ...(price ? { price: Number(price) } : {}),
          },
          { onSuccess: onDone, onError },
        );
      }}
    >
      <div className="flex flex-col gap-1 text-xs">
        <Label htmlFor="new-presentation-name">{t("products.presentations.name")}</Label>
        <Input
          id="new-presentation-name"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </div>
      <div className="flex flex-col gap-1 text-xs">
        <Label htmlFor="new-presentation-factor">{t("products.presentations.factorShort")}</Label>
        <Input
          id="new-presentation-factor"
          type="number"
          step="any"
          value={factor}
          onChange={(event) => setFactor(event.target.value)}
        />
      </div>
      <div className="flex flex-col gap-1 text-xs">
        <Label htmlFor="new-presentation-barcode">{t("products.presentations.barcode")}</Label>
        <Input
          id="new-presentation-barcode"
          value={barcode}
          onChange={(event) => setBarcode(event.target.value)}
        />
      </div>
      <div className="flex flex-col gap-1 text-xs">
        <Label htmlFor="new-presentation-code">{t("products.presentations.code")}</Label>
        <Input
          id="new-presentation-code"
          value={code}
          onChange={(event) => setCode(normalizeCode(event.target.value))}
        />
      </div>
      <div className="flex flex-col gap-1 text-xs">
        <Label htmlFor="new-presentation-price">{t("products.presentations.price")}</Label>
        <MoneyInput
          id="new-presentation-price"
          aria-invalid={priceError ? true : undefined}
          value={price}
          onChange={setPrice}
        />
        {priceError && (
          <p role="alert" className="text-destructive">
            {t(priceError)}
          </p>
        )}
      </div>
      <Button type="submit" size="sm" disabled={!canSubmit || createPresentation.isPending}>
        {t("common.form.add")}
      </Button>
      <Button type="button" size="sm" variant="outline" onClick={onDone}>
        {t("common.form.cancel")}
      </Button>
      {/* F10-NOPRICE: sin precio, el API la guarda solo para compras —la caja
          la cobraría en $0.00—, y se dice ANTES de guardar. En su propio
          renglón: dentro de la columna del precio, desalineaba los botones. */}
      {price === "" && (
        <p className="basis-full text-xs text-muted-foreground">
          {t("products.presentations.noPriceHint")}
        </p>
      )}
    </form>
  );
}

export { PresentationsTab };
