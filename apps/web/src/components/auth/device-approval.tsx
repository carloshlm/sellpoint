import { useTranslation } from "react-i18next";
import { AuthCard } from "@/components/auth/auth-card";
import { Button } from "@/components/ui/button";

/**
 * F10-PASSKEY-05 — la contraseña está bien, pero este equipo no está autorizado.
 * La contraseña no se guarda para reintentar: en una caja compartida quedaría en
 * la memoria de la pestaña. Cuando lo autoricen, la persona vuelve a entrar.
 */
export function DeviceApproval({
  email,
  code,
  onBack,
}: {
  email: string;
  code: string;
  onBack: () => void;
}) {
  const { t } = useTranslation();

  return (
    <AuthCard
      title={t("auth.deviceApproval.title")}
      description={t("auth.deviceApproval.body", { email })}
      footer={<p>{t("auth.deviceApproval.onSite")}</p>}
    >
      <div role="status" className="flex flex-col items-center gap-1 rounded-md bg-muted/60 p-4">
        <span className="text-muted-foreground text-sm">{t("auth.deviceApproval.codeLabel")}</span>
        <strong
          data-testid="device-code"
          className="font-mono font-semibold text-4xl tabular-nums tracking-widest"
        >
          {code}
        </strong>
      </div>
      <p className="text-sm">{t("auth.deviceApproval.steps")}</p>
      <Button type="button" size="lg" onClick={onBack}>
        {t("auth.deviceApproval.retry")}
      </Button>
    </AuthCard>
  );
}
