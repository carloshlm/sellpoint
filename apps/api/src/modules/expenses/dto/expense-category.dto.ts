import { EXPENSE_CATEGORY_KINDS } from "@sellpoint/shared";
import { z } from "zod";

/**
 * F9-EXP-03 — los cuerpos de las categorías de gasto. Hay 18 de fábrica; el
 * negocio agrega las suyas. El `code` es la identidad estable (snake_case,
 * como las sembradas); si no viene, se deriva del nombre.
 *
 * F10-CASHREASON-01 — la clase (`kind`) va SOLO al crear: el esquema de la
 * edición es `.strict()` y no la conoce, así que un PATCH con `kind` es 400.
 * La marca «Desde la caja» (`cashboxEnabled`) va en los dos, en las tres
 * clases (F10-CASHCAT-01). El motivo fijo de una sembrada (`cash_reason`) no
 * va en ninguno: solo lo ponen la siembra y el backfill.
 *
 * F10-CASHCAT-02 — quién la ve en la caja: `cashboxAllRoles` (sin ella al
 * crear, `true`: todos los roles) y `cashboxRoleIds`, los roles cuando no son
 * todos. Aquí solo la forma (uuid, sin repetidos, máximo 50); las reglas que
 * dependen del estado RESULTANTE (al menos un rol, ninguno con «todos», roles
 * del negocio) las aplica el service, porque en una edición dependen de lo
 * que ya está guardado.
 *
 * F10-CASHCAT-03 — «Afecta la utilidad» (`affectsProfit`) va en los dos. Aquí
 * solo la forma; con `true`, el service rechaza una de gasto (siempre cuenta)
 * y un traslado sembrado (nunca cuenta). `false` siempre se acepta.
 */
const codigo = z
  .string()
  .trim()
  .min(1)
  .max(48)
  .regex(/^[a-z0-9]+(_[a-z0-9]+)*$/, "expenses.invalid_category_code");
const nombre = z.string().trim().min(1).max(120);
/** Los roles que ven la categoría en la caja: el conjunto COMPLETO (reemplaza). */
const rolesDeCaja = z
  .array(z.uuid())
  .max(50)
  .refine((ids) => new Set(ids).size === ids.length, { message: "expenses.invalid_body" });

/** «Servicios Profesionales» → `servicios_profesionales`: sin acentos, snake_case, tope 48. */
export function categoryCodeFromName(name: string): string {
  const plano = name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48)
    .replace(/_+$/g, "");
  return plano === "" ? "category" : plano;
}

export const createExpenseCategorySchema = z
  .object({
    code: codigo.optional(),
    name: nombre,
    sortOrder: z.number().int().min(0).max(100_000).optional(),
    /** Sin ella, de gasto: lo de siempre. */
    kind: z.enum(EXPENSE_CATEGORY_KINDS).optional(),
    /** Sin ella, sin marcar una de gasto y marcada una de entrada o de retiro (el service). */
    cashboxEnabled: z.boolean().optional(),
    /** Sin ella, `true`: la ven en la caja todos los roles, como siempre. */
    cashboxAllRoles: z.boolean().optional(),
    cashboxRoleIds: rolesDeCaja.optional(),
    /** Sin ella, `false`: no cuenta en la utilidad neta. */
    affectsProfit: z.boolean().optional(),
  })
  .strict();

export const updateExpenseCategorySchema = z
  .object({
    name: nombre.optional(),
    sortOrder: z.number().int().min(0).max(100_000).optional(),
    isActive: z.boolean().optional(),
    cashboxEnabled: z.boolean().optional(),
    cashboxAllRoles: z.boolean().optional(),
    cashboxRoleIds: rolesDeCaja.optional(),
    affectsProfit: z.boolean().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, { message: "expenses.empty_update" });

export const listExpenseCategoriesQuerySchema = z.object({
  query: z.string().trim().min(1).max(120).optional(),
  // Texto y no `coerce.boolean`: "false" coaccionado sería `true`.
  isActive: z
    .enum(["true", "false"])
    .transform((v) => v === "true")
    .optional(),
  // Sin `kind`, las de gasto: así el formulario y los filtros de Gastos
  // siguen viendo lo de siempre, y una de entrada no se les cuela.
  kind: z.enum(EXPENSE_CATEGORY_KINDS).default("expense"),
  page: z.coerce.number().int().positive().default(1),
  pageSize: z.coerce.number().int().positive().max(100).default(50),
});

export type CreateExpenseCategoryDto = z.infer<typeof createExpenseCategorySchema>;
export type UpdateExpenseCategoryDto = z.infer<typeof updateExpenseCategorySchema>;
export type ListExpenseCategoriesQuery = z.infer<typeof listExpenseCategoriesQuerySchema>;
