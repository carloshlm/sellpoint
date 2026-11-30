import { useId } from "react";
import { useTranslation } from "react-i18next";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { useExpenseCategoryRoles } from "@/lib/expenses/categories-hooks";

/**
 * F10-CASHCAT bloque 2 — «Quién lo ve en la caja», dentro del formulario de
 * una categoría con «Desde la caja» (Carlos, 2026-11-30: «En cada motivo
 * eliges qué roles lo ven»). «Todos los roles» es lo de siempre; con «Solo
 * estos roles», una casilla por rol del negocio. Los roles se piden solo
 * cuando hacen falta las casillas.
 *
 * La lista que sube va en el orden del API (por nombre): lo que viaja no
 * depende del orden de los clics. Que falte un rol lo dice aquí; impedir el
 * guardado es del formulario, que sabe si la lista está vacía.
 */
export function CashboxRolesFieldset({
  allRoles,
  onAllRolesChange,
  selected,
  onSelectedChange,
  disabled,
}: {
  allRoles: boolean;
  onAllRolesChange: (allRoles: boolean) => void;
  selected: readonly string[];
  onSelectedChange: (roleIds: string[]) => void;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  const baseId = useId();
  const { data: roles, isError } = useExpenseCategoryRoles(!allRoles);

  const toggle = (roleId: string, checked: boolean) => {
    const next = new Set(selected);
    if (checked) next.add(roleId);
    else next.delete(roleId);
    onSelectedChange((roles ?? []).filter((role) => next.has(role.id)).map((role) => role.id));
  };

  return (
    <fieldset className="m-0 ml-6 flex flex-col gap-2 border-0 p-0">
      <legend className="mb-2 font-medium text-sm">{t("expenses.categories.whoSees.title")}</legend>
      {(["all", "some"] as const).map((option) => (
        <label key={option} className="flex items-start gap-3 text-sm">
          <input
            type="radio"
            name={`${baseId}-who-sees`}
            value={option}
            className="mt-1"
            checked={(option === "all") === allRoles}
            disabled={disabled}
            onChange={() => onAllRolesChange(option === "all")}
          />
          <span>{t(`expenses.categories.whoSees.${option}`)}</span>
        </label>
      ))}
      {!allRoles && (
        <div className="ml-6 flex flex-col gap-2">
          {isError ? (
            <p role="alert" className="text-destructive text-xs">
              {t("expenses.categories.whoSees.loadFailed")}
            </p>
          ) : roles === undefined ? (
            <p role="status" className="text-muted-foreground text-xs">
              {t("common.form.loading")}
            </p>
          ) : (
            <div className="flex flex-col gap-2">
              {roles.map((role) => {
                const inputId = `${baseId}-role-${role.id}`;
                return (
                  <div key={role.id} className="flex items-center gap-2">
                    <Checkbox
                      id={inputId}
                      checked={selected.includes(role.id)}
                      disabled={disabled}
                      onCheckedChange={(checked) => toggle(role.id, checked === true)}
                    />
                    <Label htmlFor={inputId}>{role.name}</Label>
                  </div>
                );
              })}
            </div>
          )}
          <p className="text-muted-foreground text-xs">{t("expenses.categories.whoSees.hint")}</p>
          {roles !== undefined && selected.length === 0 && (
            <p className="text-destructive text-xs">{t("expenses.categories.whoSees.required")}</p>
          )}
        </div>
      )}
    </fieldset>
  );
}
