import { fullName } from "@sellpoint/shared";
import { useTranslation } from "react-i18next";
import { SessionList } from "@/components/profile/session-list";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { apiErrorMessage } from "@/lib/api-error-message";
import type { UserDetail } from "@/lib/rbac/api";
import { useCloseUserSessions, useUserSessions } from "@/lib/rbac/hooks";

/**
 * F10-SESS — dónde tiene abierta su cuenta alguien del negocio, y cerrársela. Las
 * del soporte de SellPointy solo se cierran: no se dice dónde están (F10-SIGNINS-02).
 */
export function UserSessionsDialog({ user, onClose }: { user: UserDetail; onClose: () => void }) {
  const { t } = useTranslation();
  const { data, isPending, error } = useUserSessions(user.id, { enabled: !user.isSupport });
  // Lo pudieron marcar con esta lista ya abierta: entonces lo avisa el API.
  const isSupport = user.isSupport || error?.code === "users.support_sessions_hidden";
  const loadError = isSupport ? null : error;
  const close = useCloseUserSessions(user.id);
  const name = fullName(user);

  return (
    <Dialog open title={t("users.sessions.title", { name })} onClose={onClose}>
      <div className="flex flex-col gap-4">
        {close.error && (
          <p role="alert" className="text-destructive text-sm">
            {apiErrorMessage(t, close.error, "auth.sessions.closeError")}
          </p>
        )}
        <p className="text-sm">{t(`users.sessions.${isSupport ? "support" : "body"}`)}</p>
        {isSupport && close.isSuccess && (
          <p role="status" className="text-muted-foreground text-sm">
            {t("users.sessions.supportClosed")}
          </p>
        )}
        {!isSupport && isPending && (
          <p role="status" className="text-muted-foreground text-sm">
            {t("users.sessions.loading")}
          </p>
        )}
        {loadError && (
          <p role="alert" className="text-destructive text-sm">
            {apiErrorMessage(t, loadError, "users.sessions.error")}
          </p>
        )}
        {!isSupport && data?.length === 0 && (
          <p role="status" className="text-muted-foreground text-sm">
            {t("users.sessions.empty", { name })}
          </p>
        )}
        {!isSupport && data && data.length > 0 && (
          <SessionList
            sessions={data}
            busy={close.isPending}
            onClose={(session) => close.mutate(session.familyId)}
          />
        )}
        <div className="flex flex-wrap gap-2">
          {(isSupport ? !close.isSuccess : data && data.length > 0) && (
            <Button
              type="button"
              variant="destructive"
              disabled={close.isPending}
              onClick={() => {
                if (window.confirm(t("users.sessions.confirmCloseAll", { name }))) {
                  close.mutate(null);
                }
              }}
            >
              {t("users.sessions.closeAll")}
            </Button>
          )}
          <Button type="button" variant="outline" onClick={onClose}>
            {t("users.sessions.done")}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
