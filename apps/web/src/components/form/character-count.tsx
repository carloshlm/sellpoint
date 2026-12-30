import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";

/** Los que cuentan: el API recorta los espacios de las orillas antes de medir. */
export const countedLength = (text: string): number => text.trim().length;

/**
 * «78 de 120 caracteres», en rojo al pasarse. Avisa en lugar de cortar: con
 * `maxLength`, un nombre pegado se trunca solo y se guarda mal sin que nadie
 * lo note.
 */
export function CharacterCount({ text, max, id }: { text: string; max: number; id?: string }) {
  const { t } = useTranslation();
  const length = countedLength(text);
  return (
    <p
      id={id}
      className={cn("text-xs", length > max ? "text-destructive" : "text-muted-foreground")}
    >
      {t("common.form.characterCount", { length, max })}
    </p>
  );
}
