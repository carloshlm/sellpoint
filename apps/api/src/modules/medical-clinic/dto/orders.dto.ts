import { hasValidQuantityScale, medicalOrderKindSchema, SALE_LINES_MAX } from "@sellpoint/shared";
import { z } from "zod";

/**
 * F9-CLINIC-14 — el cuerpo de una orden médica. Cada línea es de UN tipo y el
 * tipo tiene que coincidir con el de la orden (la base lo vuelve imposible de
 * otro modo; acá se rebota antes de intentarlo).
 *
 * La cantidad (F10-SEC2-28) lleva la misma regla y el mismo mensaje que la de
 * la venta (`pos/dto/create-sale.dto.ts`): mayor que cero, hasta cuatro
 * decimales y hasta `QUANTITY_MAX`. La orden se vuelve una cotización que
 * cobra la caja, y un quinto decimal se guardaba redondeado en silencio.
 */
const cantidad = z.coerce
  .number()
  .positive({ message: "pos.quantity_positive" })
  .refine(hasValidQuantityScale, { message: "pos.invalid_quantity" });
/**
 * F10-SEC2 lote 6 (r1-2) — un estudio de laboratorio o de gabinete se pide en
 * unidades ENTERAS, como un servicio en la caja (`pos/service-quantity.ts`).
 * La caja cobra tal cual la fracción que viene cotizada, así que 0.0001 de un
 * estudio de $1,000 salía en centavos, sin código ni tope. Como es positiva y
 * entera, la mínima es 1; el máximo es el mismo de `cantidad`. El medicamento
 * conserva sus decimales: ahí la presentación decide si se parte.
 */
const cantidadDeEstudio = cantidad.refine(Number.isInteger, {
  message: "medical_clinic.study_whole_units",
});
const texto = (max: number) => z.string().trim().max(max);

const lineaReceta = z
  .object({
    productId: z.string().uuid(),
    presentationId: z.string().uuid().optional(),
    quantity: cantidad,
    dosage: texto(500).optional(),
  })
  .strict();
const lineaLaboratorio = z
  .object({ labStudyId: z.string().uuid(), quantity: cantidadDeEstudio.default(1) })
  .strict();
const lineaDiagnostico = z
  .object({ diagnosticStudyId: z.string().uuid(), quantity: cantidadDeEstudio.default(1) })
  .strict();

export const createOrderSchema = z
  .object({
    kind: medicalOrderKindSchema,
    indications: texto(2000).optional(),
    diagnosis: texto(500).optional(),
    lines: z
      .array(z.union([lineaReceta, lineaLaboratorio, lineaDiagnostico]))
      .min(1, { message: "medical_clinic.order_needs_lines" })
      // F10-SEC2: su cotización la cobra la caja, que acepta hasta 500.
      .max(SALE_LINES_MAX),
  })
  .strict()
  .refine(
    (o) =>
      o.lines.every((l) =>
        o.kind === "prescription"
          ? "productId" in l
          : o.kind === "lab_order"
            ? "labStudyId" in l
            : "diagnosticStudyId" in l,
      ),
    { message: "medical_clinic.invalid_body" },
  );

export type CreateOrderDto = z.infer<typeof createOrderSchema>;
export type PrescriptionLineDto = z.infer<typeof lineaReceta>;
