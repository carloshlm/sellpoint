import type { TrailLevel } from "@/lib/nav/trail";
import type { MedicalRecord } from "./api";

type Place = { under: string; between: TrailLevel[] };

/**
 * De dónde cuelga una historia clínica: del resumen de su paciente (Carlos,
 * 2026-09-04). Si el cliente se borró no hay resumen al que subir, y cuelga de
 * la lista de historias.
 */
export function recordPlace({ patient }: Pick<MedicalRecord, "patient">): Place {
  return patient.customerId === null
    ? { under: "/medical-clinic/records", between: [] }
    : {
        under: "/medical-clinic/attend",
        between: [{ label: patient.name, to: `/medical-clinic/patients/${patient.customerId}` }],
      };
}

/** De dónde cuelga lo que se abre DENTRO de ella: una sección o una orden. */
export function insideRecordPlace(record: Pick<MedicalRecord, "id" | "folio" | "patient">): Place {
  const { under, between } = recordPlace(record);
  return {
    under,
    between: [...between, { label: record.folio, to: `/medical-clinic/records/${record.id}` }],
  };
}
