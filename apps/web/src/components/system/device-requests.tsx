import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { DeviceRequest } from "@/lib/devices/api";
import { browserLabel } from "./devices-table";

/**
 * F10-PASSKEY-05 — quien intentó entrar desde un equipo sin autorizar y espera.
 * El código es lo que distingue su equipo del de alguien más que también sepa la
 * contraseña: por eso va primero y grande.
 */
export function DeviceRequests({
  requests,
  onApprove,
  onReject,
}: {
  requests: DeviceRequest[];
  onApprove: (request: DeviceRequest) => void;
  onReject: (request: DeviceRequest) => void;
}) {
  const { t, i18n } = useTranslation();
  const date = (iso: string) =>
    new Intl.DateTimeFormat(i18n.language, { dateStyle: "medium", timeStyle: "short" }).format(
      new Date(iso),
    );

  return (
    <Card data-testid="device-requests">
      <CardHeader>
        <CardTitle>{t("users.devices.requests.title")}</CardTitle>
        <CardDescription>{t("users.devices.requests.hint")}</CardDescription>
      </CardHeader>
      <CardContent>
        <ul className="flex flex-col gap-3">
          {requests.map((request) => (
            <li
              key={request.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border p-3"
            >
              <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1">
                <strong className="font-mono text-2xl tabular-nums tracking-widest">
                  {request.code}
                </strong>
                <div className="flex min-w-0 flex-col">
                  <span className="break-words font-medium text-sm">{request.requestedBy}</span>
                  <span className="text-muted-foreground text-xs">
                    {browserLabel(request)} · {date(request.requestedAt)}
                  </span>
                </div>
              </div>
              <div className="flex gap-2">
                <Button type="button" size="sm" onClick={() => onApprove(request)}>
                  {t("users.devices.requests.approve")}
                </Button>
                <Button type="button" size="sm" variant="outline" onClick={() => onReject(request)}>
                  {t("users.devices.requests.reject")}
                </Button>
              </div>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
