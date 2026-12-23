import { useTranslation } from "react-i18next";
import { Badge } from "@/components/ui/badge";
import { ROW_ACTIONS_CELL, RowAction, RowActionsHead } from "@/components/ui/row-action";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { TrustedDevice } from "@/lib/devices/api";

/** «Chrome · Windows»: una pista para reconocerlo, dicha por el propio navegador. */
export function browserLabel({ browser, os }: { browser: string | null; os: string | null }) {
  return [browser, os].filter(Boolean).join(" · ") || "—";
}

/** Cuándo y quién, en dos renglones. */
function When({ at, by }: { at: string | null; by: string | null }) {
  const { t, i18n } = useTranslation();
  if (!at) {
    return <span className="text-muted-foreground">{t("users.devices.neverUsed")}</span>;
  }
  return (
    <div className="flex flex-col">
      <span className="whitespace-nowrap">
        {new Intl.DateTimeFormat(i18n.language, { dateStyle: "medium", timeStyle: "short" }).format(
          new Date(at),
        )}
      </span>
      {by && <span className="text-muted-foreground text-xs">{by}</span>}
    </div>
  );
}

/** F10-PASSKEY-05 — los equipos desde los que puede entrar quien está limitado. */
export function DevicesTable({
  devices,
  onRename,
  onRemove,
}: {
  devices: TrustedDevice[];
  onRename: (device: TrustedDevice) => void;
  onRemove: (device: TrustedDevice) => void;
}) {
  const { t } = useTranslation();

  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{t("users.devices.columns.name")}</TableHead>
          <TableHead>{t("users.devices.columns.browser")}</TableHead>
          <TableHead>{t("users.devices.columns.lastUsed")}</TableHead>
          <TableHead>{t("users.devices.columns.authorized")}</TableHead>
          <RowActionsHead />
        </TableRow>
      </TableHeader>
      <TableBody>
        {devices.map((device) => (
          <TableRow key={device.id} data-testid={`device-${device.id}`}>
            <TableCell className="font-medium">
              <div className="flex flex-wrap items-center gap-2">
                {device.name}
                {device.current && <Badge variant="success">{t("users.devices.current")}</Badge>}
              </div>
            </TableCell>
            <TableCell className="whitespace-nowrap">{browserLabel(device)}</TableCell>
            <TableCell>
              <When at={device.lastUsedAt} by={device.lastUsedBy} />
            </TableCell>
            <TableCell>
              <When at={device.authorizedAt} by={device.authorizedBy} />
            </TableCell>
            <TableCell className={ROW_ACTIONS_CELL}>
              <RowAction intent="edit" onClick={() => onRename(device)}>
                {t("users.devices.rename")}
              </RowAction>
              <RowAction intent="delete" onClick={() => onRemove(device)}>
                {t("users.devices.remove")}
              </RowAction>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
