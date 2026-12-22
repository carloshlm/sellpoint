import { useTranslation } from "react-i18next";
import { Badge } from "@/components/ui/badge";
import type { Passkey } from "@/lib/auth/passkeys";

/** Una passkey en una lista: la ve su dueño en «Mi perfil» y su administrador en «Usuarios». */
export function PasskeyDetails({ passkey }: { passkey: Passkey }) {
  const { t, i18n } = useTranslation();
  const date = (iso: string) =>
    new Intl.DateTimeFormat(i18n.language, { dateStyle: "medium", timeStyle: "short" }).format(
      new Date(iso),
    );

  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className="flex flex-wrap items-center gap-2">
        <span className="break-words font-medium text-sm">{passkey.name}</span>
        <Badge>{t(passkey.synced ? "auth.passkeys.synced" : "auth.passkeys.deviceOnly")}</Badge>
      </div>
      <span className="text-muted-foreground text-xs">
        {t("auth.passkeys.addedAt", { date: date(passkey.createdAt) })}
        {" · "}
        {passkey.lastUsedAt
          ? t("auth.passkeys.lastUsedAt", { date: date(passkey.lastUsedAt) })
          : t("auth.passkeys.neverUsed")}
      </span>
    </div>
  );
}
