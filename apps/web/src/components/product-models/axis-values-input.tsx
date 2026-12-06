import { Plus, X } from "lucide-react";
import { useState } from "react";
import { TextField } from "@/components/form/text-field";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

interface AxisValuesInputProps {
  label: string;
  hint: string;
  /** Los valores del eje, en el orden en que se escribieron. */
  values: string[];
  onChange: (values: string[]) => void;
  /** El nombre accesible del botón que agrega lo escrito («Agregar a «Talla»»). */
  addLabel: string;
  /** El nombre accesible del botón que quita una etiqueta («Quitar 26»). */
  removeLabel: (value: string) => string;
  /** Las posiciones de las etiquetas marcadas (un valor repetido). */
  invalid?: ReadonlySet<number>;
  /** Mensajes YA traducidos del eje: lo que falta o lo que se repite. */
  error?: string;
  disabled?: boolean;
}

/** Recorta y colapsa el espacio, como la regla del valor en shared. */
const limpio = (valor: string) => valor.trim().replace(/\s+/g, " ");

/**
 * F10-VARIANT-09 — los valores de un eje como ETIQUETAS: se escribe uno y se
 * presiona Enter, o se pegan varios separados por coma («26, 27, 28»), y cada
 * uno queda como una etiqueta que se quita con su ×.
 *
 * Un valor repetido NO se rechaza al escribirlo: entra y se marca, con el
 * mensaje que dice cuál y dónde. Rechazarlo en silencio dejaría a quien pegó
 * una lista sin saber qué se perdió.
 *
 * Al salir del campo, lo escrito sin Enter también entra: una talla tecleada
 * y olvidada no puede desaparecer al guardar.
 */
export function AxisValuesInput({
  label,
  hint,
  values,
  onChange,
  addLabel,
  removeLabel,
  invalid,
  error,
  disabled = false,
}: AxisValuesInputProps) {
  const [borrador, setBorrador] = useState("");

  const agregar = (nuevos: string[]) => {
    const validos = nuevos.map(limpio).filter((valor) => valor !== "");
    if (validos.length > 0) {
      onChange([...values, ...validos]);
    }
  };

  const confirmarBorrador = () => {
    agregar([borrador]);
    setBorrador("");
  };

  return (
    <div className="flex flex-col gap-2">
      <TextField
        label={label}
        hint={hint}
        error={error}
        value={borrador}
        disabled={disabled}
        onChange={(event) => {
          const texto = event.target.value;
          if (!texto.includes(",")) {
            setBorrador(texto);
            return;
          }
          // Lo que va antes de la última coma ya son valores completos; lo de
          // después sigue escribiéndose.
          const partes = texto.split(",");
          agregar(partes.slice(0, -1));
          setBorrador(partes.at(-1) ?? "");
        }}
        onKeyDown={(event) => {
          if (event.key !== "Enter") {
            return;
          }
          // Sin esto, el Enter enviaría el formulario con el valor a medias.
          event.preventDefault();
          confirmarBorrador();
        }}
        onBlur={confirmarBorrador}
        trailing={
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={addLabel}
            disabled={disabled}
            onClick={confirmarBorrador}
          >
            <Plus aria-hidden="true" />
          </Button>
        }
      />
      {values.length > 0 && (
        <ul className="flex flex-wrap gap-2">
          {values.map((valor, index) => {
            const marcado = invalid?.has(index) ?? false;
            return (
              <li
                // La posición es parte de la clave: un valor repetido es,
                // justamente, dos etiquetas con el mismo texto.
                // biome-ignore lint/suspicious/noArrayIndexKey: ver arriba
                key={`${index}-${valor}`}
                data-invalid={marcado ? "true" : undefined}
                className={cn(
                  "inline-flex items-center gap-1 rounded-md border py-0.5 pr-1 pl-2 text-sm",
                  marcado
                    ? "border-destructive bg-destructive/10 text-destructive"
                    : "border-border bg-card",
                )}
              >
                <span>{valor}</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={removeLabel(valor)}
                  disabled={disabled}
                  onClick={() => onChange(values.filter((_, otro) => otro !== index))}
                >
                  <X aria-hidden="true" />
                </Button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
