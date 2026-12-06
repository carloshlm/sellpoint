import { dato, GRIS, type Translate } from "../../common/pdf/pdf-blocks";

/** El expediente que firma el papel. */
export interface PdfRecord {
  folio: string;
  /** `YYYY-MM-DD`, día del negocio. */
  consultationDate: string;
  patientName: string;
  age: number | null;
  sex: string | null;
  doctorName: string;
}

/**
 * F9-CLINIC-DOC-05 — lo que solo tienen los papeles del consultorio: el
 * bloque del paciente y la firma del médico. Lo que comparten con los demás
 * papeles de hoja carta (el encabezado del negocio, la fecha, `renderizar`)
 * vive en `common/pdf/pdf-blocks.ts` desde el 2026-12-06.
 */
export function bloquePaciente(record: PdfRecord, t: Translate) {
  const edadYSexo = [
    record.age === null ? null : `${record.age} ${t("medical_clinic.pdf.years")}`,
    record.sex === null ? null : t(`medical_clinic.pdf.sex_${record.sex}`),
  ]
    .filter((v): v is string => v !== null)
    .join(" · ");
  return {
    columns: [
      {
        width: "*",
        stack: [
          ...dato(t("medical_clinic.pdf.patient"), record.patientName),
          ...dato(t("medical_clinic.pdf.age_sex"), edadYSexo === "" ? null : edadYSexo),
          ...dato(t("medical_clinic.pdf.record"), record.folio),
        ],
        fontSize: 9,
      },
      {
        width: "*",
        stack: [
          ...dato(t("medical_clinic.pdf.doctor"), record.doctorName),
          ...dato(t("medical_clinic.pdf.consultation_date"), record.consultationDate),
        ],
        fontSize: 9,
      },
    ],
  };
}

export function firmaMedico(doctorName: string, t: Translate) {
  return {
    margin: [0, 48, 0, 0],
    columns: [
      { width: "*", text: "" },
      {
        width: 220,
        stack: [
          { text: "______________________________", alignment: "center" },
          { text: doctorName, alignment: "center", fontSize: 9 },
          {
            text: t("medical_clinic.pdf.signature"),
            alignment: "center",
            fontSize: 8,
            color: GRIS,
          },
        ],
      },
    ],
  };
}
