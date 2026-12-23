import { useTranslation } from "react-i18next";
import { TextField } from "@/components/form/text-field";
import { TEXT_LIMITS } from "@/components/form/text-limits";

/** F10-PASSKEY — lo que comparten «Mi perfil» y el alta al entrar. */
export function PasskeyNameField({
  value,
  onChange,
  className,
}: {
  value: string;
  className?: string;
  onChange: (value: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <TextField
      label={t("auth.passkeys.nameLabel")}
      hint={t("auth.passkeys.nameHint")}
      className={className}
      autoComplete="off"
      maxLength={TEXT_LIMITS.passkeyName}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}

/** En una caja compartida, la passkey guardada en la máquina la usa quien sepa su PIN. */
export function SharedComputerNote() {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-1 rounded-md bg-muted/60 px-3 py-2 text-sm">
      <strong>{t("auth.passkeys.addDialog.sharedTitle")}</strong>
      <p className="text-muted-foreground">{t("auth.passkeys.addDialog.sharedBody")}</p>
    </div>
  );
}
