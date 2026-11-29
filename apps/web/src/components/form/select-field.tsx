import type * as React from "react";
import { useId } from "react";

import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

interface SelectOption {
  value: string;
  label: string;
  /**
   * F3-HOME-02: una opción que existe pero no se puede elegir en ESTE
   * contexto. Se muestra en vez de esconderse para que el usuario entienda
   * que la lista está acotada, no incompleta.
   */
  disabled?: boolean;
}

/** F10-CASHREASON-08: un grupo de opciones con su título (`<optgroup>`). */
interface SelectOptionGroup {
  label: string;
  options: readonly SelectOption[];
}

interface SelectFieldProps extends Omit<React.ComponentProps<"select">, "children"> {
  label: string;
  options: readonly SelectOption[];
  /** Grupos con título, después de las opciones sueltas. */
  groups?: readonly SelectOptionGroup[];
  /** Mensaje de error YA traducido. Presente → select inválido + role=alert. */
  error?: string;
  /** Ayuda contextual bajo el campo. */
  hint?: string;
}

/**
 * Gemelo de `TextField` para selección: label asociado por htmlFor, error
 * anunciado (role=alert + aria-describedby) y foco visible vía tokens --ring.
 * SOLO clases semánticas: el theming por tenant lo repinta sin tocarlo.
 */
function SelectField({
  label,
  options,
  groups = [],
  error,
  hint,
  className,
  ...selectProps
}: SelectFieldProps) {
  const id = useId();
  const errorId = `${id}-error`;
  const hintId = `${id}-hint`;

  const describedBy =
    [error ? errorId : null, hint ? hintId : null].filter(Boolean).join(" ") || undefined;

  return (
    <div className={cn("flex flex-col gap-2", className)}>
      <Label htmlFor={id}>{label}</Label>
      <select
        id={id}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
        className="h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive"
        {...selectProps}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value} disabled={option.disabled}>
            {option.label}
          </option>
        ))}
        {groups.map((group) => (
          <optgroup key={group.label} label={group.label}>
            {group.options.map((option) => (
              <option key={option.value} value={option.value} disabled={option.disabled}>
                {option.label}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
      {hint && !error && (
        <p id={hintId} className="text-xs text-muted-foreground">
          {hint}
        </p>
      )}
      {error && (
        <p id={errorId} role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

export { SelectField };
