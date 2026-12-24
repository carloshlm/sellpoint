import { useState } from "react";
import { useTranslation } from "react-i18next";
import { DateRangeFilter } from "@/components/common/date-range-filter";
import { SignInsTable } from "@/components/system/sign-ins-table";
import { Paginator } from "@/components/ui/paginator";
import { TableSkeleton } from "@/components/ui/table-skeleton";
import { apiErrorMessage } from "@/lib/api-error-message";
import type { UserDetail } from "@/lib/rbac/api";
import type { SignInFilters } from "@/lib/sign-ins/api";
import { useSignIns } from "@/lib/sign-ins/hooks";

const SELECT = "h-9 rounded-md border border-input bg-background px-2 text-sm";

/**
 * F10-SIGNINS — los inicios de sesión con sus filtros: los del negocio propio o,
 * dentro del expediente del backoffice, los del negocio que se mira.
 */
export function SignInsHistory({ users }: { users: UserDetail[] }) {
  const { t } = useTranslation();
  const [filters, setFilters] = useState<SignInFilters>({ page: 1 });
  const { data, isPending, error } = useSignIns(filters);

  /** Todo filtro vuelve a la página 1; vacío, deja de filtrar. */
  const filterBy = (changes: Record<string, string>) => {
    const { page: _page, ...current } = filters;
    const next = Object.entries({ ...current, ...changes }).filter(([, value]) => value !== "");
    setFilters({ ...Object.fromEntries(next), page: 1 });
  };

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end gap-3">
        <label htmlFor="sign-ins-user" className="flex flex-col gap-1 text-sm">
          <span className="text-muted-foreground">{t("users.signIns.filters.user")}</span>
          <select
            id="sign-ins-user"
            className={SELECT}
            value={filters.userId ?? ""}
            onChange={(event) => filterBy({ userId: event.target.value })}
          >
            <option value="">{t("users.signIns.filters.everyone")}</option>
            {users.map(({ id, firstName, lastName }) => (
              <option key={id} value={id}>
                {firstName} {lastName}
              </option>
            ))}
          </select>
        </label>
        <label htmlFor="sign-ins-result" className="flex flex-col gap-1 text-sm">
          <span className="text-muted-foreground">{t("users.signIns.filters.result")}</span>
          <select
            id="sign-ins-result"
            className={SELECT}
            value={filters.result ?? ""}
            onChange={(event) => filterBy({ result: event.target.value })}
          >
            <option value="">{t("users.signIns.filters.all")}</option>
            <option value="entered">{t("users.signIns.filters.entered")}</option>
            <option value="refused">{t("users.signIns.filters.refused")}</option>
          </select>
        </label>
        <DateRangeFilter
          id="sign-ins"
          from={filters.from ?? ""}
          to={filters.to ?? ""}
          onChange={({ from, to }) => filterBy({ from, to })}
        />
      </div>

      {isPending && <TableSkeleton columns={7} label={t("users.signIns.loading")} />}
      {error && !data && (
        <p role="alert" className="text-destructive text-sm">
          {apiErrorMessage(t, error, "users.signIns.error")}
        </p>
      )}
      {data?.rows.length === 0 && (
        <p className="text-muted-foreground text-sm">{t("users.signIns.empty")}</p>
      )}
      {data && data.rows.length > 0 && <SignInsTable rows={data.rows} />}
      {data && (
        <Paginator
          page={filters.page}
          pageSize={data.pageSize}
          total={data.total}
          onPageChange={(page) => setFilters({ ...filters, page })}
        />
      )}
    </div>
  );
}
