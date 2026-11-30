import { createFileRoute } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { OnboardingGate } from "@/components/auth/onboarding-gate";
import { PermissionGate } from "@/components/auth/permission-gate";
import { ProtectedRoute } from "@/components/auth/protected-route";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { CashboxRolesFieldset } from "@/components/expenses/cashbox-roles-fieldset";
import { TextField } from "@/components/form/text-field";
import { AppLayout } from "@/components/layout/app-layout";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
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
import { usePermissions } from "@/lib/auth/permissions";
import { usePlan } from "@/lib/billing/use-plan";
import type { ExpenseCategory, ExpenseCategoryKind } from "@/lib/expenses/categories-api";
import {
  useCreateExpenseCategory,
  useExpenseCategories,
  useRemoveExpenseCategory,
  useUpdateExpenseCategory,
} from "@/lib/expenses/categories-hooks";
import { untakenCashInSuggestions } from "@/lib/expenses/suggested-cash-in-categories";
import { useScrollIntoView } from "@/lib/use-scroll-into-view";

export const Route = createFileRoute("/expenses/categories")({
  component: ExpenseCategoriesPage,
});

/** Las tres clases, en el orden de sus pestañas: abre en las de gasto. */
const KINDS: readonly ExpenseCategoryKind[] = ["expense", "cash_in", "cash_out"];

/**
 * Los textos que cambian con la clase: la explicación de la pestaña, la lista
 * vacía y el aviso de borrar. Lo demás (columnas, estado, acciones) es igual
 * en las tres.
 */
const KIND_COPY: Record<ExpenseCategoryKind, { intro: string; empty: string; deleteBody: string }> =
  {
    expense: {
      intro: "expenses.categories.intro",
      empty: "expenses.categories.empty",
      deleteBody: "expenses.categories.delete.body",
    },
    cash_in: {
      intro: "expenses.categories.introCashIn",
      empty: "expenses.categories.emptyCashIn",
      deleteBody: "expenses.categories.delete.bodyCashIn",
    },
    cash_out: {
      intro: "expenses.categories.introCashOut",
      empty: "expenses.categories.emptyCashOut",
      deleteBody: "expenses.categories.delete.bodyCashOut",
    },
  };

/**
 * F9-EXP-03 — las categorías de gasto: las 18 de fábrica más las del negocio,
 * con formulario inline en tarjeta (molde: Servicios). Desactivar la esconde
 * del selector sin perder el historial; borrar una en uso rebota (409) y el
 * aviso lo dice.
 *
 * F10-CASHREASON-02 — un solo catálogo por clases: «De gastos» (abre aquí: es
 * lo que existía) y «De entradas de efectivo», los motivos con que el cajero
 * registra el dinero que entra al cajón sin una venta; al dar de alta una de
 * entrada se sugieren nombres. Una de gasto gana «Se puede pagar desde la
 * caja»: el dueño decide qué puede pagar el cajero con el efectivo de su turno.
 *
 * F10-CASHCAT — una tercera clase, «De retiros de efectivo» (el efectivo que
 * sale del cajón sin ser un gasto: a la caja fuerte, al banco, el dueño), y
 * «Desde la caja» en las TRES: con el módulo de Gastos, el cajero solo ve lo
 * activo y marcado (Carlos, 2026-11-29). Las de entrada y de retiro nacen
 * marcadas: el negocio arranca con los motivos de siempre a la vista.
 *
 * F10-CASHCAT bloque 2 — y en las tres, quién lo ve en la caja: todos los
 * roles (lo de siempre) o solo los elegidos (Carlos, 2026-11-30: «Retiro del
 * dueño» solo para Administrador). La columna «Quién lo ve» lo resume.
 *
 * F10-CASHCAT bloque 4 — «Afecta la utilidad» (Carlos, 2026-11-30): una de
 * entrada o de retiro con esa marca suma o resta en la utilidad neta del
 * Panel; una de gasto siempre cuenta, así que su columna dice «Sí» fijo.
 */
function ExpenseCategoriesPage() {
  return (
    <ProtectedRoute>
      <OnboardingGate>
        <AppLayout>
          <PermissionGate need="expenses:read">
            <CategoriesContent />
          </PermissionGate>
        </AppLayout>
      </OnboardingGate>
    </ProtectedRoute>
  );
}

function CategoriesContent() {
  const { t } = useTranslation();
  const { has } = usePermissions();
  const { canWrite } = usePlan();
  const canManage = has("expenses:manage") && canWrite;

  const [kind, setKind] = useState<ExpenseCategoryKind>("expense");
  const { data, isPending, isPlaceholderData } = useExpenseCategories({ kind, pageSize: 100 });
  const [editing, setEditing] = useState<ExpenseCategory | null>(null);
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState<ExpenseCategory | null>(null);
  // El nombre de la que se acaba de borrar: el éxito tiene que VERSE (Carlos, 2026-09-12).
  const [deleted, setDeleted] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const updateCategory = useUpdateExpenseCategory();
  const removeCategory = useRemoveExpenseCategory();

  // Al cambiar de clase, la consulta conserva las filas de la otra mientras
  // llega la nueva (`placeholderData`): se dice «Cargando…» en vez de pintar
  // las de gasto bajo «De entradas de efectivo».
  const cargando = isPending || isPlaceholderData;
  const rows = data?.rows ?? [];
  const cerrarForm = () => {
    setCreating(false);
    setEditing(null);
  };
  const cambiarClase = (nueva: ExpenseCategoryKind) => {
    cerrarForm();
    setError(null);
    setDeleted(null);
    setKind(nueva);
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="font-semibold text-xl">{t("expenses.categories.title")}</h1>
        {canManage && !creating && !editing && (
          <Button
            onClick={() => {
              setError(null);
              setCreating(true);
            }}
          >
            {t("expenses.categories.add")}
          </Button>
        )}
      </div>
      <div
        className="flex flex-wrap gap-2"
        role="tablist"
        aria-label={t("expenses.categories.kindLabel")}
      >
        {KINDS.map((valor) => (
          <Button
            key={valor}
            type="button"
            role="tab"
            aria-selected={kind === valor}
            size="sm"
            variant={kind === valor ? "default" : "outline"}
            onClick={() => cambiarClase(valor)}
          >
            {t(`expenses.categories.kind.${valor}`)}
          </Button>
        ))}
      </div>
      <p className="text-muted-foreground text-sm">{t(KIND_COPY[kind].intro)}</p>

      {error && (
        <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-destructive text-sm">
          {error}
        </p>
      )}
      {deleted !== null && (
        <SuccessNotice testId="category-deleted">
          {t("expenses.categories.delete.done", { name: deleted })}
        </SuccessNotice>
      )}

      {(creating || editing) && (
        <Card>
          <CardHeader>
            <CardTitle>
              {t(editing ? "expenses.categories.editTitle" : "expenses.categories.createTitle")}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <CategoryForm
              key={`${kind}-${editing?.id ?? "create"}`}
              kind={kind}
              category={editing ?? undefined}
              existing={cargando ? [] : rows}
              onDone={cerrarForm}
              onError={setError}
            />
          </CardContent>
        </Card>
      )}

      {cargando ? (
        <p role="status" className="text-muted-foreground text-sm">
          {t("common.form.loading")}
        </p>
      ) : rows.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t(KIND_COPY[kind].empty)}</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="px-2">{t("expenses.categories.columns.name")}</TableHead>
              <TableHead className="px-2">{t("expenses.categories.columns.cashbox")}</TableHead>
              <TableHead className="px-2">{t("expenses.categories.columns.whoSees")}</TableHead>
              <TableHead className="px-2">
                {t("expenses.categories.columns.affectsProfit")}
              </TableHead>
              <TableHead className="px-2">{t("expenses.categories.columns.status")}</TableHead>
              {canManage && <RowActionsHead className="px-2" />}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((category) => (
              <TableRow key={category.id} data-testid={`expense-category-${category.id}`}>
                {/* El código sigue existiendo (es la identidad estable de la
                    categoría y por él se busca), pero no se muestra: para quien
                    captura gastos «rent» no dice nada que «Renta» no diga ya
                    (Carlos, 2026-09-12). */}
                <TableCell className="px-2 font-medium">{category.name}</TableCell>
                <TableCell className="px-2" data-testid="category-cashbox">
                  <Badge variant={category.cashboxEnabled ? "success" : "default"}>
                    {t(
                      category.cashboxEnabled
                        ? "expenses.categories.cashbox.yes"
                        : "expenses.categories.cashbox.no",
                    )}
                  </Badge>
                </TableCell>
                <TableCell className="px-2" data-testid="category-cashbox-roles">
                  {whoSeesLabel(category, t)}
                </TableCell>
                <TableCell className="px-2" data-testid="category-affects-profit">
                  <Badge variant={countsTowardProfit(category) ? "success" : "default"}>
                    {t(
                      countsTowardProfit(category)
                        ? "expenses.categories.affectsProfit.yes"
                        : "expenses.categories.affectsProfit.no",
                    )}
                  </Badge>
                </TableCell>
                <TableCell className="px-2">
                  <Badge variant={category.isActive ? "success" : "default"}>
                    {t(
                      category.isActive
                        ? "expenses.categories.status.active"
                        : "expenses.categories.status.inactive",
                    )}
                  </Badge>
                </TableCell>
                {canManage && (
                  <TableCell className={`px-2 ${ROW_ACTIONS_CELL}`}>
                    <RowAction
                      intent="edit"
                      onClick={() => {
                        setError(null);
                        setCreating(false);
                        setEditing(category);
                      }}
                    />
                    <RowAction
                      intent={category.isActive ? "deactivate" : "reactivate"}
                      disabled={updateCategory.isPending}
                      onClick={() => {
                        setError(null);
                        updateCategory.mutate(
                          { id: category.id, input: { isActive: !category.isActive } },
                          { onError: (apiError: ApiError) => setError(apiError.message) },
                        );
                      }}
                    />
                    <RowAction
                      intent="delete"
                      onClick={() => {
                        setError(null);
                        setDeleted(null);
                        setDeleting(category);
                      }}
                    />
                  </TableCell>
                )}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}

      {deleting && (
        <ConfirmDialog
          title={t("expenses.categories.delete.title", { name: deleting.name })}
          body={t(KIND_COPY[deleting.kind].deleteBody)}
          confirmLabel={t("expenses.categories.delete.confirm")}
          cancelLabel={t("common.form.cancel")}
          busy={removeCategory.isPending}
          onCancel={() => setDeleting(null)}
          onConfirm={() => {
            const objetivo = deleting;
            removeCategory.mutate(objetivo.id, {
              onSuccess: () => setDeleted(objetivo.name),
              onError: (apiError: ApiError) => setError(apiError.message),
              onSettled: () => setDeleting(null),
            });
          }}
        />
      )}
    </div>
  );
}

/**
 * «Quién lo ve» en la caja: «—» si no tiene «Desde la caja» (nadie la ve
 * ahí), «Todos los roles», los nombres separados por coma o «Ningún rol» (una
 * restringida a la que le borraron su único rol: nadie la ve, nunca todos).
 */
function whoSeesLabel(category: ExpenseCategory, t: TFunction): string {
  if (!category.cashboxEnabled) return "—";
  if (category.cashboxAllRoles !== false) return t("expenses.categories.whoSees.all");
  const roles = category.cashboxRoles ?? [];
  return roles.length === 0
    ? t("expenses.categories.whoSees.none")
    : roles.map((role) => role.name).join(", ");
}

/**
 * ¿Cuenta en la utilidad neta? Una de gasto, siempre; una de entrada o de
 * retiro, solo con «Afecta la utilidad» (sin la marca, como un API anterior
 * que no la manda, no cuenta).
 */
const countsTowardProfit = (category: ExpenseCategory) =>
  category.kind === "expense" || category.affectsProfit === true;

/** ¿Las dos listas tienen los mismos roles, sin importar el orden? */
const sameRoles = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id) => b.includes(id));

/**
 * Alta y edición en el MISMO formulario: el nombre (el código se deriva al
 * crear) y la marca «Desde la caja»: en una de gasto, «Se puede pagar desde la
 * caja», que nace apagada; en una de entrada o de retiro, «Se puede usar desde
 * la caja», que nace prendida. La clase es la de la pestaña: se manda al crear
 * y nunca al editar (no cambia).
 *
 * F10-CASHCAT bloque 2 — con «Desde la caja» marcada, «Quién lo ve en la
 * caja». Solo viaja si cambió, y solo con la marca puesta: al quitarla, el
 * grupo se esconde y lo elegido queda tal cual en el servidor. «Solo estos
 * roles» sin ninguno no se guarda (el API lo rechazaría).
 *
 * F10-CASHCAT bloque 4 — en una de entrada o de retiro, «Afecta la utilidad»,
 * independiente de «Desde la caja» y apagada al crear. Un traslado sembrado
 * (`canAffectProfit: false`) la trae deshabilitada: mover dinero del negocio
 * nunca es ingreso ni egreso. Al crear viaja solo marcada (apagada es lo que
 * el API pone); al editar, solo si cambió. Una de gasto nunca la manda.
 */
function CategoryForm({
  kind,
  category,
  existing,
  onDone,
  onError,
}: {
  kind: ExpenseCategoryKind;
  category?: ExpenseCategory;
  /** Las de la pestaña: una sugerencia que ya existe no se ofrece. */
  existing: readonly ExpenseCategory[];
  onDone: () => void;
  onError: (message: string) => void;
}) {
  const { t } = useTranslation();
  const formRef = useScrollIntoView<HTMLFormElement>({ focusFirstField: true, block: "start" });
  const cashboxId = useId();
  const [name, setName] = useState(category?.name ?? "");
  const deGasto = kind === "expense";
  const [cashboxEnabled, setCashboxEnabled] = useState(category?.cashboxEnabled ?? !deGasto);
  const allRolesInicial = category?.cashboxAllRoles !== false;
  const roleIdsIniciales = category?.cashboxRoles?.map((role) => role.id) ?? [];
  const [allRoles, setAllRoles] = useState(allRolesInicial);
  const [roleIds, setRoleIds] = useState<string[]>(roleIdsIniciales);
  const faltaRol = cashboxEnabled && !allRoles && roleIds.length === 0;
  const affectsProfitId = useId();
  const affectsProfitHintId = useId();
  const initialAffectsProfit = category?.affectsProfit === true;
  const [affectsProfit, setAffectsProfit] = useState(initialAffectsProfit);
  // Una nueva de entrada o de retiro siempre se puede marcar; una guardada,
  // según el API (un API anterior no lo dice: no se marca).
  const canAffectProfit = !deGasto && (category === undefined || category.canAffectProfit === true);
  const createCategory = useCreateExpenseCategory();
  const updateCategory = useUpdateExpenseCategory();
  const busy = createCategory.isPending || updateCategory.isPending;
  // Solo al dar de alta una de entrada: al editar, el nombre ya está escrito.
  const sugerencias =
    kind === "cash_in" && category === undefined ? untakenCashInSuggestions(t, existing) : [];

  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const limpio = name.trim();
    if (limpio === "" || faltaRol) return;
    const handlers = { onSuccess: onDone, onError: (e: ApiError) => onError(e.message) };
    // «Todos los roles» borra la lista en el servidor; «Solo estos roles» la reemplaza.
    const quienLoVe = allRoles
      ? { cashboxAllRoles: true }
      : { cashboxAllRoles: false, cashboxRoleIds: roleIds };
    if (category) {
      const rolesCambiaron =
        allRoles !== allRolesInicial || (!allRoles && !sameRoles(roleIds, roleIdsIniciales));
      // Solo lo que cambió: un PATCH vacío no tiene nada que registrar.
      const cambios = {
        ...(limpio !== category.name && { name: limpio }),
        ...(cashboxEnabled !== category.cashboxEnabled && { cashboxEnabled }),
        ...(cashboxEnabled && rolesCambiaron && quienLoVe),
        ...(canAffectProfit && affectsProfit !== initialAffectsProfit && { affectsProfit }),
      };
      if (Object.keys(cambios).length === 0) {
        onDone();
        return;
      }
      updateCategory.mutate({ id: category.id, input: cambios }, handlers);
      return;
    }
    // «Todos los roles» es lo que el API pone si no se dice nada.
    // Y apagada es lo que pone sin `affectsProfit`: solo viaja marcada.
    createCategory.mutate(
      {
        name: limpio,
        kind,
        cashboxEnabled,
        ...(cashboxEnabled && !allRoles && quienLoVe),
        ...(canAffectProfit && affectsProfit && { affectsProfit: true }),
      },
      handlers,
    );
  };

  return (
    <form ref={formRef} onSubmit={submit} className="flex flex-col gap-4" noValidate>
      {sugerencias.length > 0 && (
        <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
          <legend className="mb-2 text-muted-foreground text-xs">
            {t("expenses.categories.form.suggestions")}
          </legend>
          <div className="flex flex-wrap gap-2">
            {sugerencias.map((sugerencia) => (
              <Button
                key={sugerencia}
                type="button"
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => setName(sugerencia)}
              >
                {sugerencia}
              </Button>
            ))}
          </div>
        </fieldset>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField
          label={t("expenses.categories.form.name")}
          value={name}
          onChange={(event) => setName(event.target.value)}
          hint={category ? undefined : t("expenses.categories.form.codeHint")}
          required
        />
      </div>
      <div className="flex items-start gap-2">
        <Checkbox
          id={cashboxId}
          checked={cashboxEnabled}
          disabled={busy}
          onCheckedChange={(checked) => setCashboxEnabled(checked === true)}
        />
        <div className="flex flex-col gap-1">
          <Label htmlFor={cashboxId}>
            {t(
              deGasto
                ? "expenses.categories.form.cashboxEnabled"
                : "expenses.categories.form.cashboxUsable",
            )}
          </Label>
          <p className="text-muted-foreground text-xs">
            {t(
              deGasto
                ? "expenses.categories.form.cashboxEnabledHint"
                : "expenses.categories.form.cashboxUsableHint",
            )}
          </p>
        </div>
      </div>
      {cashboxEnabled && (
        <CashboxRolesFieldset
          allRoles={allRoles}
          onAllRolesChange={setAllRoles}
          selected={roleIds}
          onSelectedChange={setRoleIds}
          disabled={busy}
        />
      )}
      {!deGasto && (
        <div className="flex items-start gap-2">
          <Checkbox
            id={affectsProfitId}
            checked={affectsProfit}
            disabled={busy || !canAffectProfit}
            aria-describedby={affectsProfitHintId}
            onCheckedChange={(checked) => setAffectsProfit(checked === true)}
          />
          <div className="flex flex-col gap-1">
            <Label htmlFor={affectsProfitId}>{t("expenses.categories.form.affectsProfit")}</Label>
            <p id={affectsProfitHintId} className="text-muted-foreground text-xs">
              {t(
                !canAffectProfit
                  ? "expenses.categories.form.affectsProfitTransfer"
                  : kind === "cash_in"
                    ? "expenses.categories.form.affectsProfitHintCashIn"
                    : "expenses.categories.form.affectsProfitHintCashOut",
              )}
            </p>
          </div>
        </div>
      )}
      <div className="flex gap-2">
        <Button type="submit" disabled={busy || name.trim() === "" || faltaRol}>
          {busy ? t("common.form.submitting") : t("common.form.save")}
        </Button>
        <Button type="button" variant="outline" onClick={onDone} disabled={busy}>
          {t("common.form.cancel")}
        </Button>
      </div>
    </form>
  );
}
