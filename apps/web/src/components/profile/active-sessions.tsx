import { useState } from "react";
import { useTranslation } from "react-i18next";
import { SessionList, sessionName } from "@/components/profile/session-list";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { SuccessNotice } from "@/components/ui/success-notice";
import { apiErrorMessage } from "@/lib/api-error-message";
import { useActiveSessions, useCloseOtherSessions, useCloseSession } from "@/lib/auth/hooks";

/**
 * F10-SESS — dónde tiene abierta su cuenta quien está mirando. La actual no
 * lleva botón: se cierra con «Cerrar sesión», que además lo saca de aquí.
 */
export function ActiveSessions() {
  const { t } = useTranslation();
  const { data, isPending, isError } = useActiveSessions();
  const closeOne = useCloseSession();
  const closeOthers = useCloseOtherSessions();
  const [notice, setNotice] = useState<string | null>(null);

  const error = closeOne.error ?? closeOthers.error;
  const busy = closeOne.isPending || closeOthers.isPending;
  const start = () => {
    setNotice(null);
    closeOne.reset();
    closeOthers.reset();
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("auth.sessions.title")}</CardTitle>
        <CardDescription>{t("auth.sessions.subtitle")}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {notice && <SuccessNotice testId="sessions-notice">{notice}</SuccessNotice>}
        {error && (
          <p role="alert" className="text-destructive text-sm">
            {apiErrorMessage(t, error, "auth.sessions.closeError")}
          </p>
        )}
        {isPending && (
          <p role="status" className="text-muted-foreground text-sm">
            {t("auth.sessions.loading")}
          </p>
        )}
        {isError && (
          <p role="alert" className="text-destructive text-sm">
            {t("auth.sessions.error")}
          </p>
        )}
        {data && (
          <SessionList
            sessions={data}
            busy={busy}
            onClose={(session) => {
              start();
              closeOne.mutate(session.familyId, {
                onSuccess: () =>
                  setNotice(t("auth.sessions.closed", { name: sessionName(t, session) })),
              });
            }}
          />
        )}
        {data?.some((session) => !session.current) && (
          <Button
            type="button"
            variant="outline"
            className="self-start"
            disabled={busy}
            onClick={() => {
              if (!window.confirm(t("auth.sessions.confirmCloseOthers"))) return;
              start();
              closeOthers.mutate(undefined, {
                onSuccess: () => setNotice(t("auth.sessions.othersClosed")),
              });
            }}
          >
            {t("auth.sessions.closeOthers")}
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
