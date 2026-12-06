import { useTranslation } from "react-i18next";
import { SelectField } from "@/components/form/select-field";
import { useProductModel, useProductModels } from "@/lib/product-models/hooks";

/** Cuántos modelos ofrece el desplegable: el tope de una página del API. */
const MODELS_IN_FILTER = 100;

/**
 * F10-VARIANT-11 — «Modelo» en el listado de Productos: elegir uno deja solo
 * sus variantes. Solo se monta con el módulo encendido; apagado, el listado
 * no lleva filtro (invariante 2).
 *
 * Ofrece los primeros 100 modelos por nombre, que es una página del API. Un
 * modelo elegido que no esté entre ellos (llegó por la URL desde su ficha)
 * se agrega con el nombre de su detalle, para que el desplegable nunca diga
 * «Todos» mientras filtra por otro.
 */
export function ProductModelFilter({
  value,
  onChange,
}: {
  value: string | null;
  onChange: (modelId: string | null) => void;
}) {
  const { t } = useTranslation();
  const { data } = useProductModels({ pageSize: MODELS_IN_FILTER });
  const listed = data?.items ?? [];
  const missing = value !== null && !listed.some((model) => model.id === value);
  const { data: selected } = useProductModel(missing ? value : undefined);

  const options = [
    { value: "", label: t("products.models.list.allModels") },
    ...listed.map((model) => ({ value: model.id, label: model.name })),
    ...(missing && value !== null ? [{ value, label: selected?.name ?? value }] : []),
  ];

  return (
    <SelectField
      className="min-w-48 text-sm"
      label={t("products.models.list.filter")}
      options={options}
      value={value ?? ""}
      onChange={(event) => onChange(event.target.value === "" ? null : event.target.value)}
    />
  );
}
