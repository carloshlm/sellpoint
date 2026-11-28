import {
  bulkTableNames,
  RESTAURANT_BULK_START_MAX,
  RESTAURANT_SEATS_MAX,
  RESTAURANT_TABLE_NAME_MAX,
  RESTAURANT_TABLE_PREFIX_MAX,
  RESTAURANT_TABLES_MAX,
  type RestaurantTable,
} from "@sellpoint/shared";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { NumberField } from "@/components/form/number-field";
import { TextField } from "@/components/form/text-field";
import { WarehouseSelect } from "@/components/inventory/warehouse-select";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { ROW_ACTIONS_CELL, RowAction, RowActionsHead } from "@/components/ui/row-action";
import { SuccessNotice } from "@/components/ui/success-notice";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { ApiError } from "@/lib/api";
import { apiErrorMessage } from "@/lib/api-error-message";
import { usePermissions } from "@/lib/auth/permissions";
import { usePlan } from "@/lib/billing/use-plan";
import type { RestaurantTablesBulkResult } from "@/lib/restaurant/api";
import {
  useBulkCreateRestaurantTables,
  useCreateRestaurantTable,
  useRemoveRestaurantTable,
  useRestaurantTables,
  useUpdateRestaurantTable,
} from "@/lib/restaurant/hooks";
import { useScrollIntoView } from "@/lib/use-scroll-into-view";

/** Un entero escrito a mano, o `null` si el texto no lo es. */
const entero = (texto: string): number | null => (/^\d+$/.test(texto) ? Number(texto) : null);
const enRango = (valor: number | null, min: number, max: number): valor is number =>
  valor !== null && valor >= min && valor <= max;

type Formulario = "create" | "bulk" | null;

/**
 * F9-RESTO-21 — «Configurar mesas»: las mesas de cada sucursal, con su alta,
 * su alta en serie («Mesa 1» a «Mesa 12» de un golpe), su edición y su baja.
 *
 * Listado en tabla (skill sellpoint-tables) y formularios en tarjeta (skill
 * sellpoint-forms, molde: Categorías de gasto). Desactivar o borrar una mesa
 * ocupada rebota con 409 y su mensaje se muestra tal cual, porque dice qué
 * hacer. Borrar una mesa que ya tuvo cuentas la DESACTIVA (lo decide el API):
 * el aviso cuenta cuál de las dos pasó.
 */
export function TablesSetupScreen() {
  const { t } = useTranslation();
  const k = (sufijo: string, opciones?: Record<string, unknown>) =>
    t(`restaurant.setup.${sufijo}`, opciones);
  const { has } = usePermissions();
  const { canWrite } = usePlan();
  const canManage = has("restaurant:manage") && canWrite;

  const [warehouseId, setWarehouseId] = useState<string | null>(null);
  const tablesQuery = useRestaurantTables(
    { warehouseId: warehouseId ?? undefined },
    { enabled: warehouseId !== null },
  );
  const updateTable = useUpdateRestaurantTable();
  const removeTable = useRemoveRestaurantTable();
  const [form, setForm] = useState<Formulario>(null);
  const [editing, setEditing] = useState<RestaurantTable | null>(null);
  const [removing, setRemoving] = useState<RestaurantTable | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const rows = tablesQuery.data ?? [];
  const lleno = rows.length >= RESTAURANT_TABLES_MAX;
  const falla = (apiError: ApiError) =>
    setError(apiErrorMessage(t, apiError, "common.errors.server"));
  const limpiarAvisos = () => {
    setError(null);
    setNotice(null);
  };
  const cerrarForm = () => {
    setForm(null);
    setEditing(null);
  };
  const abrir = (siguiente: Formulario) => {
    limpiarAvisos();
    setEditing(null);
    setForm(siguiente);
  };

  return (
    <div className="flex flex-col gap-4">
      <h1 className="font-semibold text-xl">{k("title")}</h1>
      <p className="text-muted-foreground text-sm">{k("intro")}</p>

      <div className="flex flex-col gap-2 sm:max-w-xs">
        <Label htmlFor="restaurant-setup-warehouse">{k("warehouse")}</Label>
        <WarehouseSelect
          id="restaurant-setup-warehouse"
          scoped
          value={warehouseId}
          onChange={(id) => {
            cerrarForm();
            limpiarAvisos();
            setWarehouseId(id);
          }}
        />
      </div>

      {canManage && warehouseId !== null && form === null && editing === null && (
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" disabled={lleno} onClick={() => abrir("create")}>
            {k("add")}
          </Button>
          <Button type="button" variant="outline" disabled={lleno} onClick={() => abrir("bulk")}>
            {k("bulkAdd")}
          </Button>
          {lleno && (
            <span className="text-muted-foreground text-xs">
              {k("limit", { max: RESTAURANT_TABLES_MAX })}
            </span>
          )}
        </div>
      )}

      {error && (
        <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-destructive text-sm">
          {error}
        </p>
      )}
      {notice && <SuccessNotice testId="restaurant-setup-notice">{notice}</SuccessNotice>}

      {warehouseId !== null && (form === "create" || editing !== null) && (
        <Card>
          <CardHeader>
            <CardTitle>{k(editing ? "form.editTitle" : "form.createTitle")}</CardTitle>
          </CardHeader>
          <CardContent>
            <TableForm
              key={editing?.id ?? "create"}
              table={editing ?? undefined}
              warehouseId={warehouseId}
              onDone={(saved) => {
                cerrarForm();
                setNotice(k("form.saved", { name: saved.name }));
              }}
              onCancel={cerrarForm}
              onError={falla}
            />
          </CardContent>
        </Card>
      )}

      {warehouseId !== null && form === "bulk" && (
        <Card>
          <CardHeader>
            <CardTitle>{k("bulk.title")}</CardTitle>
          </CardHeader>
          <CardContent>
            <BulkForm
              warehouseId={warehouseId}
              onDone={(result) => {
                cerrarForm();
                const creadas = k("bulk.done", { count: result.created.length });
                setNotice(
                  result.skipped.length === 0
                    ? creadas
                    : `${creadas} ${k("bulk.skipped", { names: result.skipped.join(", ") })}`,
                );
              }}
              onCancel={cerrarForm}
              onError={falla}
            />
          </CardContent>
        </Card>
      )}

      {warehouseId !== null &&
        (tablesQuery.isError ? (
          <p role="alert" className="text-destructive text-sm">
            {apiErrorMessage(t, tablesQuery.error, "restaurant.setup.loadFailed")}
          </p>
        ) : tablesQuery.isPending ? (
          <p role="status" className="text-muted-foreground text-sm">
            {t("common.form.loading")}
          </p>
        ) : rows.length === 0 ? (
          <p className="text-muted-foreground text-sm">{k("empty")}</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="px-2">{k("columns.name")}</TableHead>
                <TableHead className="px-2 text-right">{k("columns.seats")}</TableHead>
                <TableHead className="px-2">{k("columns.status")}</TableHead>
                {canManage && <RowActionsHead className="px-2" />}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((table) => (
                <TableRow key={table.id} data-testid={`restaurant-table-${table.id}`}>
                  <TableCell className="px-2 font-medium">{table.name}</TableCell>
                  <TableCell className="px-2 text-right tabular-nums">{table.seats}</TableCell>
                  <TableCell className="px-2">
                    <div className="flex flex-wrap gap-1">
                      <Badge variant={table.isActive ? "success" : "default"}>
                        {k(table.isActive ? "status.active" : "status.inactive")}
                      </Badge>
                      {table.state !== "free" && (
                        <Badge variant="warning">{k(`status.${table.state}`)}</Badge>
                      )}
                    </div>
                  </TableCell>
                  {canManage && (
                    <TableCell className={`px-2 ${ROW_ACTIONS_CELL}`}>
                      <RowAction
                        intent="edit"
                        onClick={() => {
                          limpiarAvisos();
                          setForm(null);
                          setEditing(table);
                        }}
                      />
                      <RowAction
                        intent={table.isActive ? "deactivate" : "reactivate"}
                        disabled={updateTable.isPending}
                        onClick={() => {
                          limpiarAvisos();
                          updateTable.mutate(
                            { id: table.id, input: { isActive: !table.isActive } },
                            { onError: falla },
                          );
                        }}
                      />
                      <RowAction
                        intent="delete"
                        onClick={() => {
                          limpiarAvisos();
                          setRemoving(table);
                        }}
                      />
                    </TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ))}

      {removing && (
        <ConfirmDialog
          title={k("delete.title", { name: removing.name })}
          body={k("delete.body")}
          confirmLabel={k("delete.confirm")}
          cancelLabel={t("common.form.cancel")}
          busy={removeTable.isPending}
          onCancel={() => setRemoving(null)}
          onConfirm={() => {
            const objetivo = removing;
            removeTable.mutate(objetivo.id, {
              onSuccess: (removal) =>
                setNotice(
                  k(removal.outcome === "deleted" ? "delete.done" : "delete.deactivated", {
                    name: objetivo.name,
                  }),
                ),
              onError: falla,
              onSettled: () => setRemoving(null),
            });
          }}
        />
      )}
    </div>
  );
}

/** Alta y edición de UNA mesa en el mismo formulario: el nombre y cuántos caben. */
function TableForm({
  table,
  warehouseId,
  onDone,
  onCancel,
  onError,
}: {
  table?: RestaurantTable;
  warehouseId: string;
  onDone: (saved: RestaurantTable) => void;
  onCancel: () => void;
  onError: (error: ApiError) => void;
}) {
  const { t } = useTranslation();
  const k = (sufijo: string, opciones?: Record<string, unknown>) =>
    t(`restaurant.setup.form.${sufijo}`, opciones);
  const formRef = useScrollIntoView<HTMLFormElement>({ focusFirstField: true, block: "start" });
  const createTable = useCreateRestaurantTable();
  const updateTable = useUpdateRestaurantTable();
  const busy = createTable.isPending || updateTable.isPending;
  const [name, setName] = useState(table?.name ?? "");
  const [seats, setSeats] = useState(String(table?.seats ?? 4));
  const [nameError, setNameError] = useState<string | undefined>(undefined);
  const [seatsError, setSeatsError] = useState<string | undefined>(undefined);

  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const limpio = name.trim();
    const comensales = entero(seats);
    const sinNombre = limpio === "";
    const fueraDeRango = !enRango(comensales, 1, RESTAURANT_SEATS_MAX);
    setNameError(sinNombre ? k("nameRequired") : undefined);
    setSeatsError(fueraDeRango ? k("seatsInvalid", { max: RESTAURANT_SEATS_MAX }) : undefined);
    if (sinNombre || fueraDeRango || comensales === null) return;

    const handlers = { onSuccess: onDone, onError };
    if (table) {
      const input = {
        ...(limpio !== table.name && { name: limpio }),
        ...(comensales !== table.seats && { seats: comensales }),
      };
      if (Object.keys(input).length === 0) {
        onCancel();
        return;
      }
      updateTable.mutate({ id: table.id, input }, handlers);
      return;
    }
    createTable.mutate({ warehouseId, name: limpio, seats: comensales }, handlers);
  };

  return (
    <form
      ref={formRef}
      aria-label={k(table ? "editTitle" : "createTitle")}
      onSubmit={submit}
      noValidate
      className="flex flex-col gap-4"
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField
          label={k("name")}
          hint={k("nameHint")}
          value={name}
          maxLength={RESTAURANT_TABLE_NAME_MAX}
          error={nameError}
          disabled={busy}
          onChange={(event) => {
            setName(event.target.value);
            setNameError(undefined);
          }}
          required
        />
        <NumberField
          label={k("seats")}
          hint={k("seatsHint", { max: RESTAURANT_SEATS_MAX })}
          value={seats}
          error={seatsError}
          disabled={busy}
          onChange={(valor) => {
            setSeats(valor);
            setSeatsError(undefined);
          }}
        />
      </div>
      <div className="flex gap-2">
        <Button type="submit" disabled={busy}>
          {busy ? t("common.form.submitting") : t("common.form.save")}
        </Button>
        <Button type="button" variant="outline" onClick={onCancel} disabled={busy}>
          {t("common.form.cancel")}
        </Button>
      </div>
    </form>
  );
}

/**
 * El alta en serie: cuántas, el nombre antes del número, desde qué número y
 * cuántos caben en cada una. Abajo se lee qué nombres saldrán, con la MISMA
 * función que usa el API (`bulkTableNames`); los que ya existen se saltan.
 */
function BulkForm({
  warehouseId,
  onDone,
  onCancel,
  onError,
}: {
  warehouseId: string;
  onDone: (result: RestaurantTablesBulkResult) => void;
  onCancel: () => void;
  onError: (error: ApiError) => void;
}) {
  const { t } = useTranslation();
  const k = (sufijo: string, opciones?: Record<string, unknown>) =>
    t(`restaurant.setup.bulk.${sufijo}`, opciones);
  const formRef = useScrollIntoView<HTMLFormElement>({ focusFirstField: true, block: "start" });
  const bulkCreate = useBulkCreateRestaurantTables();
  const [count, setCount] = useState("");
  const [prefix, setPrefix] = useState(() => k("defaultPrefix"));
  const [startAt, setStartAt] = useState("1");
  const [seats, setSeats] = useState("4");
  const [errores, setErrores] = useState<Partial<Record<"count" | "startAt" | "seats", string>>>(
    {},
  );

  const cuantas = entero(count);
  const desde = entero(startAt);
  const nombres =
    enRango(cuantas, 1, RESTAURANT_TABLES_MAX) && enRango(desde, 0, RESTAURANT_BULK_START_MAX)
      ? bulkTableNames({ prefix, startAt: desde, count: cuantas })
      : [];

  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const comensales = entero(seats);
    const siguientes = {
      ...(!enRango(cuantas, 1, RESTAURANT_TABLES_MAX) && {
        count: k("numberInvalid", { min: 1, max: RESTAURANT_TABLES_MAX }),
      }),
      ...(!enRango(desde, 0, RESTAURANT_BULK_START_MAX) && {
        startAt: k("numberInvalid", { min: 0, max: RESTAURANT_BULK_START_MAX }),
      }),
      ...(!enRango(comensales, 1, RESTAURANT_SEATS_MAX) && {
        seats: k("numberInvalid", { min: 1, max: RESTAURANT_SEATS_MAX }),
      }),
    };
    setErrores(siguientes);
    if (Object.keys(siguientes).length > 0) return;
    bulkCreate.mutate(
      {
        warehouseId,
        count: cuantas as number,
        prefix: prefix.trim(),
        startAt: desde as number,
        seats: comensales as number,
      },
      { onSuccess: onDone, onError },
    );
  };

  const sinError = (campo: "count" | "startAt" | "seats") =>
    setErrores((previos) => ({ ...previos, [campo]: undefined }));

  return (
    <form
      ref={formRef}
      aria-label={k("title")}
      onSubmit={submit}
      noValidate
      className="flex flex-col gap-4"
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <NumberField
          label={k("count")}
          hint={k("countHint", { max: RESTAURANT_TABLES_MAX })}
          value={count}
          error={errores.count}
          disabled={bulkCreate.isPending}
          onChange={(valor) => {
            setCount(valor);
            sinError("count");
          }}
        />
        <TextField
          label={k("prefix")}
          hint={k("prefixHint")}
          value={prefix}
          maxLength={RESTAURANT_TABLE_PREFIX_MAX}
          disabled={bulkCreate.isPending}
          onChange={(event) => setPrefix(event.target.value)}
        />
        <NumberField
          label={k("startAt")}
          value={startAt}
          error={errores.startAt}
          disabled={bulkCreate.isPending}
          onChange={(valor) => {
            setStartAt(valor);
            sinError("startAt");
          }}
        />
        <NumberField
          label={k("seats")}
          value={seats}
          error={errores.seats}
          disabled={bulkCreate.isPending}
          onChange={(valor) => {
            setSeats(valor);
            sinError("seats");
          }}
        />
      </div>
      {nombres.length > 0 && (
        <p data-testid="restaurant-bulk-preview" className="text-muted-foreground text-sm">
          {k("preview", { count: nombres.length, first: nombres[0], last: nombres.at(-1) })}{" "}
          {k("previewSkip")}
        </p>
      )}
      <div className="flex gap-2">
        <Button type="submit" disabled={bulkCreate.isPending}>
          {bulkCreate.isPending ? t("common.form.submitting") : k("submit")}
        </Button>
        <Button type="button" variant="outline" onClick={onCancel} disabled={bulkCreate.isPending}>
          {t("common.form.cancel")}
        </Button>
      </div>
    </form>
  );
}
