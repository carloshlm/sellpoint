import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";

/** Una regla de acceso: la casilla, qué significa y, si aplica, qué pasa al guardar. */
export function AccessRule({
  id,
  label,
  hint,
  warning,
  checked,
  disabled = false,
  onChange,
}: {
  id: string;
  label: string;
  hint: string;
  warning?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-2">
        <Checkbox
          id={id}
          aria-describedby={`${id}-hint`}
          checked={checked}
          disabled={disabled}
          onCheckedChange={(next) => onChange(next === true)}
        />
        <Label htmlFor={id} className={disabled ? "text-muted-foreground" : undefined}>
          {label}
        </Label>
      </div>
      <p id={`${id}-hint`} className="text-xs text-muted-foreground">
        {hint}
      </p>
      {warning && (
        <p role="status" className="text-xs">
          {warning}
        </p>
      )}
    </div>
  );
}
