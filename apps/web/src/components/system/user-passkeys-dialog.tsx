import { fullName } from "@sellpoint/shared";
import { useTranslation } from "react-i18next";
import { PasskeyDetails } from "@/components/profile/passkey-details";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { passkeyErrorMessage } from "@/lib/auth/passkeys";
import type { UserDetail } from "@/lib/rbac/api";
import { useResetUserPasskeys, useUserPasskeys } from "@/lib/rbac/hooks";

/**
 * F10-PASSKEY — las passkeys de alguien del negocio, y el rescate: quitárselas
 * todas cuando perdió su equipo. El diálogo es la confirmación: dice qué pasa y
 * enseña cuáles son antes del botón, menos las del soporte de SellPointy (F10-SIGNINS-02).
 */
export function UserPasskeysDialog({
  user,
  onClose,
  onReset,
}: {
  user: UserDetail;
  onClose: () => void;
  onReset: () => void;
}) {
  const { t } = useTranslation();
  const { data, isPending, error } = useUserPasskeys(user.id, { enabled: !user.isSupport });
  // Lo pudieron marcar con esta lista ya abierta: entonces lo avisa el API.
  const isSupport = user.isSupport || error?.code === "users.support_passkeys_hidden";
  const reset = useResetUserPasskeys();

  return (
    <Dialog open title={t("users.passkeys.title", { name: fullName(user) })} onClose={onClose}>
      <div className="flex flex-col gap-4">
        {reset.error && (
          <p
            role="alert"
            className="rounded-md bg-destructive/10 px-3 py-2 text-destructive text-sm"
          >
            {passkeyErrorMessage(t, reset.error)}
          </p>
        )}
        <p className="text-sm">
          {t(user.passkeyRequired ? "users.passkeys.bodyRequired" : "users.passkeys.body")}
        </p>
        {isSupport && (
          <p className="text-muted-foreground text-sm">{t("users.passkeys.support")}</p>
        )}
        {!isSupport && isPending && (
          <p role="status" className="text-muted-foreground text-sm">
            {t("users.passkeys.loading")}
          </p>
        )}
        {!isSupport && error && (
          <p role="alert" className="text-destructive text-sm">
            {t("users.passkeys.error")}
          </p>
        )}
        {!isSupport && data && (
          <ul className="flex flex-col gap-3" data-testid="user-passkeys">
            {data.passkeys.map((passkey) => (
              <li key={passkey.id} className="rounded-md border border-border p-3">
                <PasskeyDetails passkey={passkey} />
              </li>
            ))}
          </ul>
        )}
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="destructive"
            disabled={reset.isPending}
            onClick={() => reset.mutate(user.id, { onSuccess: onReset })}
          >
            {reset.isPending ? t("common.form.submitting") : t("users.passkeys.confirm")}
          </Button>
          <Button type="button" variant="outline" onClick={onClose}>
            {t("common.form.cancel")}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
