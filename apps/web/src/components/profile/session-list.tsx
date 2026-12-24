import { useTranslation } from "react-i18next";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { ActiveSession } from "@/lib/auth/api";
import { countryName } from "@/lib/country-name";

/** «Chrome · Windows»: con lo que se sepa, que en una sesión vieja puede ser nada. */
export function sessionName(
  t: (key: string) => string,
  { browser, os }: Pick<ActiveSession, "browser" | "os">,
): string {
  return [browser, os].filter(Boolean).join(" · ") || t("auth.sessions.unknownBrowser");
}

/**
 * F10-SESS — dónde está abierta una cuenta. La usan su dueño en «Mi perfil» y su
 * administrador en «Usuarios». El `familyId` es interno: nunca se muestra.
 */
export function SessionList({
  sessions,
  busy,
  onClose,
}: {
  sessions: ActiveSession[];
  busy: boolean;
  onClose: (session: ActiveSession) => void;
}) {
  const { t, i18n } = useTranslation();
  const date = (iso: string) =>
    new Intl.DateTimeFormat(i18n.language, { dateStyle: "medium", timeStyle: "short" }).format(
      new Date(iso),
    );

  return (
    <ul className="flex flex-col gap-3" data-testid="active-sessions">
      {sessions.map((session) => (
        <li
          key={session.familyId}
          className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border p-3"
        >
          <div className="flex min-w-0 flex-col gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="break-words font-medium text-sm">{sessionName(t, session)}</span>
              {session.current && <Badge>{t("auth.sessions.current")}</Badge>}
            </div>
            {session.deviceName && (
              <span className="break-words text-sm">
                {t("auth.sessions.device", { name: session.deviceName })}
              </span>
            )}
            <span className="text-muted-foreground text-xs">
              {[
                t("auth.sessions.lastUsedAt", { date: date(session.lastUsedAt) }),
                t("auth.sessions.startedAt", { date: date(session.createdAt) }),
                session.country &&
                  t("auth.sessions.location", {
                    country: countryName(session.country, i18n.language),
                  }),
                session.ip && t("auth.sessions.ip", { ip: session.ip }),
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
          </div>
          {!session.current && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              aria-label={t("auth.sessions.closeOne", { name: sessionName(t, session) })}
              onClick={() => {
                const question = t("auth.sessions.confirmClose", { name: sessionName(t, session) });
                if (window.confirm(question)) onClose(session);
              }}
            >
              {t("auth.sessions.close")}
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}
