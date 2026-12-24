import { fullName } from "@sellpoint/shared";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { PasskeyRescueDialog } from "@/components/admin/passkey-rescue-dialog";
import { SupportBadge } from "@/components/admin/support-badge";
import { SupportUserDialog } from "@/components/admin/support-user-dialog";
import { ViewAsDialog } from "@/components/admin/view-as-dialog";
import { PasskeyBadge } from "@/components/system/passkey-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ROW_ACTIONS_CELL, RowActionsHead } from "@/components/ui/row-action";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { TableSkeleton } from "@/components/ui/table-skeleton";
import {
  useReactivateTenantUser,
  useSetTenantUserSupport,
  useSuspendTenantUser,
  useTenantUsers,
} from "@/lib/admin/hooks";
import type { ApiError } from "@/lib/api";
import type { UserDetail } from "@/lib/rbac/api";

const TONO: Record<string, "default" | "success" | "warning"> = {
  active: "success",
  invited: "warning",
  suspended: "default",
};

/**
 * F9-ADMIN-08 — los usuarios del negocio, con suspender, reactivar, «Ver
 * como», quitar passkeys y marcar al de soporte desde el backoffice. Una tabla
 * propia y compacta: la de `/system/users` trae invitaciones, alcance de almacenes y edición, que acá no aplican.
 */
export function TenantUsersTab({ tenantId }: { tenantId: string }) {
  const { t } = useTranslation();
  const { data, isPending } = useTenantUsers(tenantId);
  const suspend = useSuspendTenantUser(tenantId);
  const reactivate = useReactivateTenantUser(tenantId);
  const setSupport = useSetTenantUserSupport(tenantId);
  const [error, setError] = useState<string | null>(null);
  const [viewing, setViewing] = useState<UserDetail | null>(null);
  const [rescuing, setRescuing] = useState<UserDetail | null>(null);
  const [marking, setMarking] = useState<UserDetail | null>(null);
  const onError = (apiError: ApiError) => setError(apiError.message);
  const k = (sufijo: string) => t(`common.billing.admin.tenants.users.${sufijo}`);

  if (isPending) {
    return <TableSkeleton columns={5} />;
  }
  const rows = data ?? [];

  return (
    <div className="flex flex-col gap-3" data-testid="tenant-users">
      {error && (
        <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-destructive text-sm">
          {error}
        </p>
      )}
      {rows.length === 0 ? (
        <p className="text-muted-foreground text-sm">{k("empty")}</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="px-2">{t("users.table.columns.name")}</TableHead>
              <TableHead className="px-2">{t("users.table.columns.email")}</TableHead>
              <TableHead className="px-2">{t("users.table.columns.roles")}</TableHead>
              <TableHead className="px-2">{t("users.table.columns.status")}</TableHead>
              <RowActionsHead className="px-2" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((user) => (
              <TableRow key={user.id} data-testid={`tenant-user-${user.id}`}>
                <TableCell className="px-2 font-medium">{fullName(user)}</TableCell>
                <TableCell className="px-2">{user.email}</TableCell>
                <TableCell className="px-2">{user.roles.map((r) => r.name).join(", ")}</TableCell>
                <TableCell className="px-2">
                  <div className="flex flex-wrap gap-1">
                    <Badge variant={TONO[user.status] ?? "default"}>
                      {t(`users.table.status.${user.status}`)}
                    </Badge>
                    <PasskeyBadge user={user} />
                    {user.isSupport && <SupportBadge />}
                  </div>
                </TableCell>
                <TableCell className={`px-2 ${ROW_ACTIONS_CELL}`}>
                  {user.status === "active" && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="mr-2"
                      onClick={() => setViewing(user)}
                    >
                      {k("viewAs.action")}
                    </Button>
                  )}
                  {user.passkeyCount > 0 && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="mr-2"
                      onClick={() => setRescuing(user)}
                    >
                      {k("passkeys.action")}
                    </Button>
                  )}
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="mr-2"
                    disabled={setSupport.isPending}
                    onClick={() => {
                      setError(null);
                      if (user.isSupport) {
                        setSupport.mutate({ userId: user.id, isSupport: false }, { onError });
                      } else {
                        setMarking(user);
                      }
                    }}
                  >
                    {k(user.isSupport ? "support.unmark" : "support.mark")}
                  </Button>
                  {user.status === "suspended" ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={reactivate.isPending}
                      onClick={() => {
                        setError(null);
                        reactivate.mutate(user.id, { onError });
                      }}
                    >
                      {k("reactivate")}
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={suspend.isPending}
                      onClick={() => {
                        setError(null);
                        suspend.mutate(user.id, { onError });
                      }}
                    >
                      {k("suspend")}
                    </Button>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {viewing && (
        <ViewAsDialog tenantId={tenantId} user={viewing} onClose={() => setViewing(null)} />
      )}
      {marking && (
        <SupportUserDialog tenantId={tenantId} user={marking} onClose={() => setMarking(null)} />
      )}
      {rescuing && (
        <PasskeyRescueDialog
          tenantId={tenantId}
          user={rescuing}
          onClose={() => setRescuing(null)}
        />
      )}
    </div>
  );
}
