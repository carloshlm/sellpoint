import { fullName } from "@sellpoint/shared";
import { flexRender } from "@tanstack/react-table";
import {
  getCoreRowModel,
  getFilteredRowModel,
  getPaginationRowModel,
  type LegacyColumnDef,
  useLegacyTable,
} from "@tanstack/react-table/legacy";
import * as React from "react";
import { useTranslation } from "react-i18next";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { UserDetail } from "@/lib/rbac/api";
import { PasskeyBadge } from "./passkey-badge";
import { UserRowActions } from "./user-row-actions";

const PAGE_SIZE = 10;

const STATUS_VARIANT: Record<UserDetail["status"], "warning" | "success" | "destructive"> = {
  invited: "warning",
  active: "success",
  suspended: "destructive",
};

function StatusBadge({ status }: { status: UserDetail["status"] }) {
  const { t } = useTranslation();
  return <Badge variant={STATUS_VARIANT[status]}>{t(`users.table.status.${status}`)}</Badge>;
}

/**
 * D6 del design: react-table HEADLESS sobre la lista completa que ya trajo
 * `GET /users` — sin requests nuevas al buscar o paginar, `getFilteredRowModel`
 * + `getPaginationRowModel` resuelven todo en cliente.
 *
 * `canManage` viaja como PROP (D1): decide si se reserva la columna
 * "Acciones", que ahora es el menú `⋮` (`UserRowActions`, F1-WEB-USERS-04,
 * WU5, Batch 3) — absorbe el botón plano "Editar" del batch 2 junto con
 * suspender/reactivar/reenviar invitación/restablecer contraseña.
 * Presentacional puro: sin queries ni store, testeable con solo props.
 */
function UsersTable({
  users,
  canManage,
  showDeviceRule = false,
  actorId,
  onEdit,
  onSuspend,
  onReactivate,
  onResendInvitation,
  onResetPassword,
  onPasskeys,
  onSessions,
}: {
  users: UserDetail[];
  canManage: boolean;
  /** F10-PASSKEY-05: sin el módulo la regla no se aplica, así que no se anuncia. */
  showDeviceRule?: boolean;
  /** id del actor autenticado — `UserRowActions` lo usa para bloquear la auto-suspensión. */
  actorId: string;
  onEdit: (user: UserDetail) => void;
  onSuspend: (user: UserDetail) => void;
  onReactivate: (user: UserDetail) => void;
  onResendInvitation: (user: UserDetail) => void;
  onResetPassword: (user: UserDetail) => void;
  onPasskeys: (user: UserDetail) => void;
  onSessions: (user: UserDetail) => void;
}) {
  const { t } = useTranslation();
  const [globalFilter, setGlobalFilter] = React.useState("");

  const columns = React.useMemo<LegacyColumnDef<UserDetail>[]>(() => {
    const base: LegacyColumnDef<UserDetail>[] = [
      {
        id: "name",
        header: t("users.table.columns.name"),
        accessorFn: fullName,
        cell: ({ row }) => fullName(row.original),
      },
      {
        id: "email",
        header: t("users.table.columns.email"),
        accessorKey: "email",
      },
      {
        id: "roles",
        header: t("users.table.columns.roles"),
        accessorFn: (user) => user.roles.map((role) => role.name).join(", "),
      },
      {
        id: "status",
        header: t("users.table.columns.status"),
        accessorKey: "status",
        cell: ({ row }) => (
          <div className="flex flex-wrap gap-1">
            <StatusBadge status={row.original.status} />
            <PasskeyBadge user={row.original} />
            {showDeviceRule && row.original.trustedDeviceRequired && (
              <Badge>{t("users.table.trustedDevicesOnly")}</Badge>
            )}
          </div>
        ),
      },
    ];

    if (canManage) {
      base.push({
        id: "actions",
        header: t("users.table.columns.actions"),
        cell: ({ row }) => (
          <UserRowActions
            user={row.original}
            actorId={actorId}
            onEdit={onEdit}
            onSuspend={onSuspend}
            onReactivate={onReactivate}
            onResendInvitation={onResendInvitation}
            onResetPassword={onResetPassword}
            onPasskeys={onPasskeys}
            onSessions={onSessions}
          />
        ),
      });
    }

    return base;
  }, [
    actorId,
    canManage,
    showDeviceRule,
    onEdit,
    onSuspend,
    onReactivate,
    onResendInvitation,
    onResetPassword,
    onPasskeys,
    onSessions,
    t,
  ]);

  const table = useLegacyTable({
    data: users,
    columns,
    state: { globalFilter },
    onGlobalFilterChange: setGlobalFilter,
    globalFilterFn: (row, _columnId, filterValue) => {
      const search = String(filterValue).trim().toLowerCase();
      if (!search) return true;
      const user = row.original as UserDetail;
      return (
        fullName(user).toLowerCase().includes(search) || user.email.toLowerCase().includes(search)
      );
    },
    getCoreRowModel: getCoreRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
    initialState: { pagination: { pageIndex: 0, pageSize: PAGE_SIZE } },
  });

  const rows = table.getRowModel().rows;

  return (
    <div className="flex flex-col gap-4">
      <div className="max-w-sm">
        <Input
          aria-label={t("users.table.searchLabel")}
          id="users-search"
          name="q"
          placeholder={t("users.table.searchPlaceholder")}
          value={globalFilter}
          onChange={(event) => setGlobalFilter(event.target.value)}
        />
      </div>

      <div className="rounded-lg border border-border">
        <Table>
          <TableHeader>
            {table.getHeaderGroups().map((headerGroup) => (
              <TableRow key={headerGroup.id}>
                {headerGroup.headers.map((header) => (
                  <TableHead key={header.id}>
                    {header.isPlaceholder
                      ? null
                      : flexRender(header.column.columnDef.header, header.getContext())}
                  </TableHead>
                ))}
              </TableRow>
            ))}
          </TableHeader>
          <TableBody>
            {rows.length === 0 ? (
              <TableRow>
                <TableCell
                  colSpan={columns.length}
                  className="py-8 text-center text-muted-foreground"
                >
                  {t("users.table.empty")}
                </TableCell>
              </TableRow>
            ) : (
              rows.map((row) => (
                <TableRow key={row.id}>
                  {row.getVisibleCells().map((cell) => (
                    <TableCell key={cell.id}>
                      {flexRender(cell.column.columnDef.cell, cell.getContext())}
                    </TableCell>
                  ))}
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>

      {table.getPageCount() > 1 && (
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm text-muted-foreground">
            {t("users.table.pagination.pageOf", {
              page: table.getState().pagination.pageIndex + 1,
              total: table.getPageCount(),
            })}
          </span>
          <div className="flex gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => table.previousPage()}
              disabled={!table.getCanPreviousPage()}
            >
              {t("users.table.pagination.previous")}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => table.nextPage()}
              disabled={!table.getCanNextPage()}
            >
              {t("users.table.pagination.next")}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

export { UsersTable };
