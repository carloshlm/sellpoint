import { useTranslation } from "react-i18next";
import { SupportBadge } from "@/components/admin/support-badge";
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useScopedTimezone } from "@/lib/admin/scope";
import { countryName } from "@/lib/country-name";
import { formatBusinessDate } from "@/lib/inventory/format-date";
import type { SignIn, SignInResult } from "@/lib/sign-ins/api";

/** En rojo, solo lo que hay que revisar: alguien sabe la contraseña y no entró. */
const VARIANT: Record<SignInResult, "success" | "warning" | "destructive"> = {
  entered: "success",
  wrong_password: "warning",
  passkey_failed: "destructive",
  passkey_pending: "destructive",
  passkey_setup_pending: "warning",
  device_not_authorized: "destructive",
  device_not_for_user: "destructive",
  suspended: "warning",
};

/** Un dato y, debajo y en gris, el que lo acompaña. */
function Lines({ main, detail }: { main: string | null; detail?: string | null }) {
  return (
    <div className="flex flex-col">
      <span>{main ?? "—"}</span>
      {detail && <span className="text-muted-foreground text-xs">{detail}</span>}
    </div>
  );
}

/** Lo que el resultado no dice solo: con qué confirmó, o que sí sabía la contraseña. */
function resultDetail(t: (key: string) => string, { result, secondStep }: SignIn): string | null {
  if (result === "entered") {
    return secondStep && t(`users.signIns.secondStep.${secondStep}`);
  }
  return VARIANT[result] === "destructive" ? t("users.signIns.knewPassword") : null;
}

/** F10-SIGNINS — quién entró, quién lo intentó y desde dónde. */
export function SignInsTable({ rows }: { rows: SignIn[] }) {
  const { t, i18n } = useTranslation();
  // La hora del negocio: es con la que el API corta los filtros por fecha.
  const timeZone = useScopedTimezone();

  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{t("users.signIns.columns.at")}</TableHead>
          <TableHead>{t("users.signIns.columns.user")}</TableHead>
          <TableHead>{t("users.signIns.columns.result")}</TableHead>
          <TableHead>{t("users.signIns.columns.device")}</TableHead>
          <TableHead>{t("users.signIns.columns.browser")}</TableHead>
          <TableHead>{t("users.signIns.columns.country")}</TableHead>
          <TableHead>{t("users.signIns.columns.ip")}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow key={row.id} data-testid={`sign-in-${row.id}`}>
            <TableCell className="whitespace-nowrap tabular-nums">
              {formatBusinessDate(row.at, i18n.language, timeZone, true)}
            </TableCell>
            <TableCell>
              <Lines main={row.user?.name ?? null} detail={row.user?.email} />
              {row.user?.isSupport && <SupportBadge />}
            </TableCell>
            <TableCell>
              <div className="flex flex-col items-start gap-1">
                <Badge variant={VARIANT[row.result]} className="whitespace-nowrap">
                  {t(`users.signIns.results.${row.result}`)}
                </Badge>
                <span className="text-muted-foreground text-xs">{resultDetail(t, row)}</span>
              </div>
            </TableCell>
            <TableCell>
              <Lines main={row.deviceName ?? row.os} detail={row.deviceName && row.os} />
            </TableCell>
            <TableCell>{row.browser ?? "—"}</TableCell>
            <TableCell>{countryName(row.country, i18n.language) ?? "—"}</TableCell>
            <TableCell className="tabular-nums">{row.ip ?? "—"}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
