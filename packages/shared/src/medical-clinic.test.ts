import { describe, expect, it } from "vitest";
import {
  allergiesSchema,
  anthropometrySchema,
  CARRIED_FORWARD_SECTION_KEYS,
  CHILDHOOD_DISEASES,
  currentMedicationsSchema,
  diagnosesSchema,
  diagnosticImpressionSchema,
  FAMILY_CONDITIONS,
  familyHistorySchema,
  followUpSchema,
  generalDataSchema,
  gynecoObstetricHistorySchema,
  HOUSING_SERVICES,
  INFECTIOUS_DISEASES,
  interconsultationsSchema,
  LETTER_SECTION_KEYS,
  MAX_DIAGNOSES,
  MAX_SECTION_ROWS,
  MEDICAL_ORDER_KINDS,
  MEDICAL_RECORD_SECTION_GROUPS,
  MEDICAL_RECORD_SECTION_SCHEMAS,
  MEDICAL_RECORD_SECTIONS,
  MEDICAL_RECORD_STATUSES,
  managementPlanSchema,
  medicalNotesSchema,
  medicalRecordLock,
  medicalRecordSectionKeySchema,
  nonPathologicalHistorySchema,
  pathologicalHistorySchema,
  physicalExamSchema,
  RELATIVES,
  referralsSchema,
  resolveSectionSchema,
  studyResultsSchema,
  systemsReviewSchema,
  treatmentSchema,
  vitalSignsSchema,
} from "./medical-clinic";

/**
 * F9-CLINIC-01 — el catálogo de secciones de la historia clínica es CÓDIGO
 * compartido: el API valida con él al escribir y el web pinta con él. Una
 * sección sin schema no es funcional, y una funcional sin schema no existe.
 */
describe("catálogo de secciones de la historia clínica (F9-CLINIC-01)", () => {
  /**
   * F9-CLINIC-HC-01 — 26 claves, no 32 (Carlos, 2026-09-08). Exploración baja
   * de 7 a 4 y Evaluación y plan de 8 a 5: lo que se fusionó no se perdió,
   * se dejó de repartir en viajes de ida y vuelta. F9-CLINIC-DOC-01
   * (2026-09-09): Documentos baja de 7 a 3 y el catálogo queda en 22.
   */
  it("son 22 claves únicas, en el orden de Carlos, repartidas en los cuatro grupos", () => {
    const claves = MEDICAL_RECORD_SECTIONS.map((s) => s.key);
    expect(claves).toHaveLength(22);
    expect(new Set(claves).size).toBe(22);
    expect(claves.slice(0, 3)).toEqual(["general_data", "chief_complaint", "current_illness"]);
    expect(claves.at(-1)).toBe("interconsultations");
    expect(MEDICAL_RECORD_SECTION_GROUPS).toEqual([
      "interrogation",
      "examination",
      "assessment_plan",
      "documents",
    ]);
    for (const grupo of MEDICAL_RECORD_SECTION_GROUPS) {
      const ordenes = MEDICAL_RECORD_SECTIONS.filter((s) => s.group === grupo).map((s) => s.order);
      expect(ordenes).toEqual([...ordenes].sort((a, b) => a - b));
    }
    expect(MEDICAL_RECORD_SECTIONS.filter((s) => s.group === "interrogation")).toHaveLength(10);
    expect(MEDICAL_RECORD_SECTIONS.filter((s) => s.group === "examination")).toHaveLength(4);
    expect(MEDICAL_RECORD_SECTIONS.filter((s) => s.group === "assessment_plan")).toHaveLength(5);
    expect(MEDICAL_RECORD_SECTIONS.filter((s) => s.group === "documents")).toHaveLength(3);
  });

  /**
   * F9-CLINIC-DOC-01 — Recetas y Estudios duplicaban las Órdenes médicas,
   * Citas de Seguimiento duplicaba `follow_up.nextAppointmentDate` y
   * Archivos Adjuntos se pospuso por almacenamiento (Carlos, 2026-09-09).
   */
  it("las cuatro tarjetas de Documentos retiradas ya no existen, y quedan tres", () => {
    const claves: string[] = MEDICAL_RECORD_SECTIONS.map((s) => s.key);
    for (const muerta of [
      "prescriptions_doc",
      "studies_doc",
      "attachments",
      "follow_up_appointments",
    ]) {
      expect(claves).not.toContain(muerta);
      expect(medicalRecordSectionKeySchema.safeParse(muerta).success).toBe(false);
    }
    expect(
      MEDICAL_RECORD_SECTIONS.filter((s) => s.group === "documents").map((s) => s.key),
    ).toEqual(["medical_notes", "referrals", "interconsultations"]);
  });

  it("las siete claves fusionadas ya no existen, y los diagnósticos son UNA sola", () => {
    const claves: string[] = MEDICAL_RECORD_SECTIONS.map((s) => s.key);
    for (const muerta of [
      "systems_exam",
      "lab_studies",
      "imaging_studies",
      "primary_diagnosis",
      "secondary_diagnoses",
      "differential_diagnosis",
      "recommendations",
    ]) {
      expect(claves).not.toContain(muerta);
    }
    expect(claves).toContain("diagnoses");
    expect(medicalRecordSectionKeySchema.safeParse("primary_diagnosis").success).toBe(false);
  });

  /**
   * Somatometría PRIMERO: es lo que la asistente ya midió cuando el paciente
   * entra al consultorio (Carlos, 2026-09-08).
   */
  it("Exploración empieza por Somatometría y sigue con Signos Vitales", () => {
    const examen = MEDICAL_RECORD_SECTIONS.filter((s) => s.group === "examination").map(
      (s) => s.key,
    );
    expect(examen).toEqual(["anthropometry", "vital_signs", "physical_exam", "study_results"]);
  });

  it("Evaluación y plan: impresión, diagnósticos, tratamiento, plan y seguimiento", () => {
    const plan = MEDICAL_RECORD_SECTIONS.filter((s) => s.group === "assessment_plan").map(
      (s) => s.key,
    );
    expect(plan).toEqual([
      "diagnostic_impression",
      "diagnoses",
      "treatment",
      "management_plan",
      "follow_up",
    ]);
  });

  /**
   * Los antecedentes son del PACIENTE, no de la consulta: la consulta nueva
   * los hereda. Signos vitales y diagnósticos NO: esos son del día.
   */
  it("siete secciones se heredan de la consulta anterior, y solo esas", () => {
    expect(CARRIED_FORWARD_SECTION_KEYS).toEqual([
      "general_data",
      "family_history",
      "pathological_history",
      "non_pathological_history",
      "gyneco_obstetric_history",
      "allergies",
      "current_medications",
    ]);
    for (const seccion of MEDICAL_RECORD_SECTIONS) {
      expect(seccion.carriedForward).toBe(
        (CARRIED_FORWARD_SECTION_KEYS as readonly string[]).includes(seccion.key),
      );
    }
  });

  it("solo los antecedentes gineco-obstétricos se piden por sexo", () => {
    const conSexo = MEDICAL_RECORD_SECTIONS.filter((s) => s.sexes !== undefined);
    expect(conSexo.map((s) => s.key)).toEqual(["gyneco_obstetric_history"]);
    expect(conSexo[0]?.sexes).toEqual(["F", "X"]);
  });

  it("las funcionales del catálogo, en orden, y schema ⇔ funcional", () => {
    const funcionales = MEDICAL_RECORD_SECTIONS.filter((s) => s.functional).map((s) => s.key);
    expect(funcionales).toEqual([
      "general_data",
      "chief_complaint",
      "current_illness",
      "family_history",
      "pathological_history",
      "non_pathological_history",
      "gyneco_obstetric_history",
      "allergies",
      "current_medications",
      "systems_review",
      "anthropometry",
      "vital_signs",
      "physical_exam",
      "study_results",
      "diagnostic_impression",
      "diagnoses",
      "treatment",
      "management_plan",
      "follow_up",
      "medical_notes",
      "referrals",
      "interconsultations",
    ]);
    // F9-CLINIC-DOC-04: con las cartas, TODO el catálogo tiene formulario.
    expect(MEDICAL_RECORD_SECTIONS.every((s) => s.functional)).toBe(true);
    for (const seccion of MEDICAL_RECORD_SECTIONS) {
      expect(MEDICAL_RECORD_SECTION_SCHEMAS[seccion.key] !== undefined).toBe(seccion.functional);
      // Schema o fábrica: las dos formas resuelven a un schema utilizable.
      expect(
        resolveSectionSchema(seccion.key, { consultationDate: "2026-09-08" }) !== undefined,
      ).toBe(seccion.functional);
    }
  });

  it("el schema de claves acepta las del catálogo y rechaza el resto", () => {
    expect(medicalRecordSectionKeySchema.parse("allergies")).toBe("allergies");
    expect(() => medicalRecordSectionKeySchema.parse("no_existe")).toThrow();
  });

  it("Datos Generales: sexo F|M|X, todo opcional, teléfono de emergencia E.164", () => {
    expect(generalDataSchema.parse({})).toEqual({});
    expect(generalDataSchema.parse({ sex: "F", occupation: "Docente" })).toEqual({
      sex: "F",
      occupation: "Docente",
    });
    expect(generalDataSchema.safeParse({ sex: "Q" }).success).toBe(false);
    expect(generalDataSchema.safeParse({ emergencyContactPhone: "5512345678" }).success).toBe(
      false,
    );
    expect(generalDataSchema.safeParse({ emergencyContactPhone: "+525512345678" }).success).toBe(
      true,
    );
    // Sin claves inventadas: el JSON de la sección es la forma del schema.
    expect(generalDataSchema.safeParse({ foo: 1 }).success).toBe(false);
    // F9-CLINIC-HC-13: lo que la NOM 6.1.1 pide en la ficha de identificación.
    expect(generalDataSchema.parse({ ethnicGroup: "Náhuatl", religion: "Católica" })).toEqual({
      ethnicGroup: "Náhuatl",
      religion: "Católica",
    });
  });

  /**
   * F9-CLINIC-DOC-02 — la nota es hora + tipo + texto, del día del
   * expediente; `{ items: [] }` no es una nota, es una tarjeta «Completada»
   * vacía, y por eso rebota.
   */
  it("Notas Médicas: hora de 24 horas, tipo del catálogo, texto obligatorio; la lista vacía rebota", () => {
    const nota = { time: "09:15", kind: "evolution", text: "Mejoría clínica" };
    expect(medicalNotesSchema.parse({ items: [nota] })).toEqual({ items: [nota] });
    expect(medicalNotesSchema.parse({})).toEqual({});
    expect(medicalNotesSchema.safeParse({ items: [{ ...nota, time: "23:59" }] }).success).toBe(
      true,
    );
    expect(medicalNotesSchema.safeParse({ items: [{ ...nota, time: "24:00" }] }).success).toBe(
      false,
    );
    expect(medicalNotesSchema.safeParse({ items: [{ ...nota, time: "9:15" }] }).success).toBe(
      false,
    );
    expect(medicalNotesSchema.safeParse({ items: [{ ...nota, text: "  " }] }).success).toBe(false);
    expect(medicalNotesSchema.safeParse({ items: [{ ...nota, kind: "soap" }] }).success).toBe(
      false,
    );
    expect(medicalNotesSchema.safeParse({ items: [] }).success).toBe(false);
    expect(medicalNotesSchema.safeParse({ items: Array(21).fill(nota) }).success).toBe(false);
    expect(medicalNotesSchema.safeParse({ items: [{ ...nota, author: "Dra." }] }).success).toBe(
      false,
    );
    expect(medicalNotesSchema.safeParse({ foo: 1 }).success).toBe(false);
  });

  /**
   * F9-CLINIC-DOC-03/04 — la referencia exige unidad receptora (NOM 6.4: se
   * transfiere la atención); la interconsulta no (a veces solo se pide la
   * especialidad). El resto es la misma carta.
   */
  it("las cartas: la referencia exige unidad; la interconsulta no; la prioridad nace ordinaria", () => {
    const carta = { service: "Cardiología", reason: "Soplo sistólico" };
    expect(referralsSchema.safeParse({ items: [carta] }).success).toBe(false);
    expect(referralsSchema.parse({ items: [{ ...carta, facility: "Hospital General" }] })).toEqual({
      items: [{ ...carta, facility: "Hospital General", priority: "routine" }],
    });
    expect(interconsultationsSchema.parse({ items: [carta] })).toEqual({
      items: [{ ...carta, priority: "routine" }],
    });
    expect(
      interconsultationsSchema.safeParse({ items: [{ ...carta, priority: "asap" }] }).success,
    ).toBe(false);
    expect(
      interconsultationsSchema.safeParse({ items: [{ ...carta, icd10Code: "j02.9" }] }).success,
    ).toBe(false);
    expect(
      interconsultationsSchema.safeParse({ items: [{ ...carta, icd10Code: "J02.9" }] }).success,
    ).toBe(true);
    expect(
      interconsultationsSchema.safeParse({ items: [{ service: "Cardiología" }] }).success,
    ).toBe(false);
    expect(interconsultationsSchema.safeParse({ items: [{ ...carta, reply: "x" }] }).success).toBe(
      false,
    );
    expect(interconsultationsSchema.safeParse({ items: [] }).success).toBe(false);
    expect(interconsultationsSchema.safeParse({ items: Array(9).fill(carta) }).success).toBe(false);
    expect(referralsSchema.parse({})).toEqual({});
    expect(LETTER_SECTION_KEYS).toEqual(["referrals", "interconsultations"]);
  });

  it("las órdenes son tres tipos", () => {
    expect(MEDICAL_ORDER_KINDS).toEqual(["prescription", "lab_order", "diagnostic_order"]);
  });
});

/**
 * F9-CLINIC-25 — el candado del expediente. Una sola función pura decide si
 * una historia clínica se puede seguir capturando: el API la usa para
 * responder 409 y el web solo pinta lo que el API le dice.
 */
describe("medicalRecordLock (F9-CLINIC-25)", () => {
  const HOY = "2026-09-04";

  it("los estados del expediente son abierta y cerrada", () => {
    expect(MEDICAL_RECORD_STATUSES).toEqual(["open", "closed"]);
  });

  it("una consulta abierta del día se puede capturar", () => {
    expect(medicalRecordLock({ status: "open", consultationDate: HOY }, HOY)).toBeNull();
  });

  it("una consulta abierta de otro día está vencida", () => {
    expect(medicalRecordLock({ status: "open", consultationDate: "2026-09-03" }, HOY)).toBe(
      "expired",
    );
    // Meses y años distintos: la comparación es de calendario, no de números sueltos.
    expect(medicalRecordLock({ status: "open", consultationDate: "2025-12-31" }, HOY)).toBe(
      "expired",
    );
  });

  it("cerrada gana sobre vencida: el motivo que se muestra es el cierre", () => {
    expect(medicalRecordLock({ status: "closed", consultationDate: HOY }, HOY)).toBe("closed");
    expect(medicalRecordLock({ status: "closed", consultationDate: "2026-09-01" }, HOY)).toBe(
      "closed",
    );
  });

  it("una fecha futura no se castiga: un reloj mal puesto no bloquea al médico", () => {
    expect(medicalRecordLock({ status: "open", consultationDate: "2026-09-05" }, HOY)).toBeNull();
  });
});

/**
 * F9-CLINIC-HC-06..12 — los schemas del interrogatorio. Lo negado se guarda
 * explícito y solo; lo capturado exige su dato principal por fila; `{}`
 * sigue valiendo porque guardar nada es Pendiente.
 */
describe("interrogatorio: antecedentes y aparatos y sistemas", () => {
  it("AHF: negados o enfermedades con al menos un parentesco; «otra» pide el nombre", () => {
    expect(familyHistorySchema.parse({ negated: true })).toEqual({ negated: true });
    expect(familyHistorySchema.safeParse({ negated: true, conditions: [] }).success).toBe(false);
    expect(
      familyHistorySchema.parse({
        conditions: [{ condition: "diabetes", relatives: ["mother", "father"] }],
      }),
    ).toEqual({ conditions: [{ condition: "diabetes", relatives: ["mother", "father"] }] });
    expect(
      familyHistorySchema.safeParse({ conditions: [{ condition: "diabetes", relatives: [] }] })
        .success,
    ).toBe(false);
    expect(
      familyHistorySchema.safeParse({ conditions: [{ condition: "other", relatives: ["father"] }] })
        .success,
    ).toBe(false);
    expect(
      familyHistorySchema.safeParse({
        conditions: [{ condition: "other", relatives: ["father"], otherLabel: "Lupus" }],
      }).success,
    ).toBe(true);
    expect(familyHistorySchema.parse({})).toEqual({});
  });

  it("APP: año futuro rechaza; transfusión sin haberla tenido no lleva detalles; una cirugía sin nombre rechaza", () => {
    expect(pathologicalHistorySchema.parse({ negated: true })).toEqual({ negated: true });
    expect(
      pathologicalHistorySchema.parse({
        childhood: ["chickenpox"],
        chronic: [{ condition: "diabetes", sinceYear: 2019, treatment: "Metformina" }],
        surgeries: [{ procedure: "Apendicectomía", year: 2015 }],
        transfusions: { had: false },
      }),
    ).toMatchObject({ surgeries: [{ procedure: "Apendicectomía", year: 2015 }] });
    expect(
      pathologicalHistorySchema.safeParse({ surgeries: [{ procedure: "x", year: 2999 }] }).success,
    ).toBe(false);
    expect(
      pathologicalHistorySchema.safeParse({ surgeries: [{ procedure: "x", year: 999 }] }).success,
    ).toBe(false);
    expect(
      pathologicalHistorySchema.safeParse({ transfusions: { had: false, reaction: "Fiebre" } })
        .success,
    ).toBe(false);
    expect(pathologicalHistorySchema.safeParse({ surgeries: [{ procedure: "" }] }).success).toBe(
      false,
    );
    expect(pathologicalHistorySchema.safeParse({ chronic: [{ condition: "other" }] }).success).toBe(
      false,
    );
  });

  it("APNP: quien nunca fumó no lleva cigarros ni años; residentes 0 rechaza; tipo sanguíneo del catálogo", () => {
    expect(
      nonPathologicalHistorySchema.parse({
        smoking: { status: "current", cigarettesPerDay: 20, years: 10 },
        bloodType: "O+",
        housing: { type: "own", services: ["water", "electricity"], residents: 4 },
      }),
    ).toMatchObject({ bloodType: "O+" });
    expect(
      nonPathologicalHistorySchema.safeParse({ smoking: { status: "never", cigarettesPerDay: 5 } })
        .success,
    ).toBe(false);
    expect(nonPathologicalHistorySchema.safeParse({ housing: { residents: 0 } }).success).toBe(
      false,
    );
    expect(nonPathologicalHistorySchema.safeParse({ bloodType: "Z+" }).success).toBe(false);
    expect(nonPathologicalHistorySchema.parse({})).toEqual({});
  });

  it("AGO: FUM futura rechaza; menarca a los 7 rechaza; G/P/A/C enteros", () => {
    expect(
      gynecoObstetricHistorySchema.parse({
        menarcheAge: 12,
        gestations: 2,
        births: 1,
        abortions: 0,
        cesareans: 1,
        contraception: "iud",
        papSmear: { date: "2026-01-15", result: "normal" },
        pregnant: false,
      }),
    ).toMatchObject({ gestations: 2, cesareans: 1 });
    expect(gynecoObstetricHistorySchema.safeParse({ lastPeriodDate: "2999-01-01" }).success).toBe(
      false,
    );
    expect(gynecoObstetricHistorySchema.safeParse({ menarcheAge: 7 }).success).toBe(false);
    expect(gynecoObstetricHistorySchema.safeParse({ births: 1.5 }).success).toBe(false);
  });

  it("alergias: negadas o una lista con sustancia; sin sustancia rechaza; lista vacía rechaza", () => {
    expect(allergiesSchema.parse({ negated: true })).toEqual({ negated: true });
    expect(
      allergiesSchema.parse({
        items: [
          { kind: "drug", substance: "Penicilina", reaction: "Urticaria", severity: "severe" },
        ],
      }),
    ).toMatchObject({ items: [{ substance: "Penicilina" }] });
    expect(allergiesSchema.safeParse({ items: [] }).success).toBe(false);
    expect(allergiesSchema.safeParse({ items: [{ kind: "food", substance: " " }] }).success).toBe(
      false,
    );
  });

  it("medicamentos actuales: ninguno o una lista con nombre; `none` no convive con la lista", () => {
    expect(currentMedicationsSchema.parse({ none: true })).toEqual({ none: true });
    expect(
      currentMedicationsSchema.parse({ items: [{ name: "Metformina", dose: "850 mg" }] }),
    ).toEqual({ items: [{ name: "Metformina", dose: "850 mg" }] });
    expect(currentMedicationsSchema.safeParse({ none: true, items: [{ name: "x" }] }).success).toBe(
      false,
    );
    expect(currentMedicationsSchema.safeParse({ items: [{ name: "" }] }).success).toBe(false);
  });

  it("aparatos y sistemas: por sistema, negado explícito o hallazgos con texto; un sistema inventado rechaza", () => {
    expect(systemsReviewSchema.parse({ negated: true })).toEqual({ negated: true });
    expect(
      systemsReviewSchema.parse({
        systems: { respiratory: { normal: true }, digestive: { findings: "Dolor epigástrico" } },
      }),
    ).toEqual({
      systems: { respiratory: { normal: true }, digestive: { findings: "Dolor epigástrico" } },
    });
    expect(
      systemsReviewSchema.safeParse({ systems: { digestive: { findings: "" } } }).success,
    ).toBe(false);
    expect(systemsReviewSchema.safeParse({ systems: { liver: { normal: true } } }).success).toBe(
      false,
    );
    expect(
      systemsReviewSchema.safeParse({ systems: { digestive: { normal: false } } }).success,
    ).toBe(false);
  });
});

/** F9-CLINIC-HC-14..17 — los schemas de la exploración: números, no strings; lo derivado no viaja. */
describe("exploración: somatometría, signos vitales, exploración física y resultados", () => {
  it("somatometría: peso y talla con un decimal; peso 0 rechaza; dos decimales rechazan; el IMC no cabe", () => {
    expect(anthropometrySchema.parse({ weightKg: 68.5, heightCm: 165 })).toEqual({
      weightKg: 68.5,
      heightCm: 165,
    });
    expect(anthropometrySchema.safeParse({ weightKg: 0 }).success).toBe(false);
    expect(anthropometrySchema.safeParse({ heightCm: 165.55 }).success).toBe(false);
    expect(anthropometrySchema.safeParse({ weightKg: "68" }).success).toBe(false);
    expect(anthropometrySchema.safeParse({ weightKg: 68, bmi: 25 }).success).toBe(false);
  });

  it("signos vitales: enteros en rango; la diastólica va por debajo de la sistólica; temperatura con un decimal", () => {
    expect(
      vitalSignsSchema.parse({
        systolic: 120,
        diastolic: 80,
        heartRate: 72,
        temperatureC: 36.6,
        oxygenSaturation: 98,
        painScale: 3,
      }),
    ).toMatchObject({ systolic: 120, diastolic: 80 });
    expect(vitalSignsSchema.safeParse({ systolic: 80, diastolic: 120 }).success).toBe(false);
    expect(vitalSignsSchema.safeParse({ temperatureC: 36.55 }).success).toBe(false);
    expect(vitalSignsSchema.safeParse({ heartRate: 72.5 }).success).toBe(false);
    expect(vitalSignsSchema.safeParse({ painScale: 11 }).success).toBe(false);
    expect(vitalSignsSchema.parse({ diastolic: 80 })).toEqual({ diastolic: 80 });
  });

  it("exploración física: habitus libre; por región normal explícito o hallazgos; región inventada rechaza", () => {
    expect(
      physicalExamSchema.parse({
        habitus: "Íntegro, cooperador",
        regions: { abdomen: { findings: "Dolor en FID" }, skin: { normal: true } },
      }),
    ).toEqual({
      habitus: "Íntegro, cooperador",
      regions: { abdomen: { findings: "Dolor en FID" }, skin: { normal: true } },
    });
    expect(physicalExamSchema.safeParse({ regions: { liver: { normal: true } } }).success).toBe(
      false,
    );
    expect(physicalExamSchema.safeParse({ regions: { abdomen: { findings: "" } } }).success).toBe(
      false,
    );
  });

  it("resultados: cada fila con nombre y resultado; fecha futura rechaza; studyId vacío rechaza", () => {
    expect(
      studyResultsSchema.parse({
        items: [
          {
            kind: "lab",
            name: "Biometría hemática",
            date: "2026-09-01",
            result: "Hb 13.5",
            interpretation: "normal",
          },
        ],
      }),
    ).toMatchObject({ items: [{ name: "Biometría hemática" }] });
    expect(
      studyResultsSchema.safeParse({ items: [{ kind: "lab", name: "BH", result: "" }] }).success,
    ).toBe(false);
    expect(
      studyResultsSchema.safeParse({
        items: [{ kind: "lab", name: "BH", result: "x", date: "2999-01-01" }],
      }).success,
    ).toBe(false);
    expect(
      studyResultsSchema.safeParse({
        items: [{ kind: "lab", name: "BH", result: "x", studyId: "" }],
      }).success,
    ).toBe(false);
    expect(studyResultsSchema.safeParse({ items: [] }).success).toBe(false);
  });
});

/** F9-CLINIC-HC-18..21 — evaluación y plan. */
describe("evaluación y plan: diagnósticos, tratamiento, plan y seguimiento", () => {
  it("diagnósticos: a lo más un principal; CIE-10 con forma; minúscula rechaza; sin decimal acepta", () => {
    expect(
      diagnosesSchema.parse({
        items: [
          {
            role: "primary",
            description: "Faringitis aguda",
            icd10Code: "J02.9",
            certainty: "confirmed",
          },
          { role: "differential", description: "Mononucleosis" },
        ],
      }),
    ).toMatchObject({ items: [{ icd10Code: "J02.9" }, { role: "differential" }] });
    expect(
      diagnosesSchema.safeParse({
        items: [
          { role: "primary", description: "A" },
          { role: "primary", description: "B" },
        ],
      }).success,
    ).toBe(false);
    expect(
      diagnosesSchema.safeParse({
        items: [{ role: "primary", description: "A", icd10Code: "j06.9" }],
      }).success,
    ).toBe(false);
    expect(
      diagnosesSchema.safeParse({
        items: [{ role: "primary", description: "A", icd10Code: "J06" }],
      }).success,
    ).toBe(true);
    expect(
      diagnosesSchema.safeParse({ items: [{ role: "secondary", description: "" }] }).success,
    ).toBe(false);
    expect(diagnosticImpressionSchema.parse({ impression: "Probable IVRS" })).toEqual({
      impression: "Probable IVRS",
    });
  });

  it("tratamiento y plan: texto y pronóstico del catálogo", () => {
    expect(treatmentSchema.parse({ nonPharmacological: "Reposo" })).toEqual({
      nonPharmacological: "Reposo",
    });
    expect(
      managementPlanSchema.parse({ prognosis: "reserved", plan: "Control en 2 semanas" }),
    ).toEqual({
      prognosis: "reserved",
      plan: "Control en 2 semanas",
    });
    expect(managementPlanSchema.safeParse({ prognosis: "Bueno" }).success).toBe(false);
  });

  it("seguimiento: la próxima cita no es anterior a la consulta, y NO se compara con hoy", () => {
    const schema = followUpSchema({ consultationDate: "2026-09-08" });
    expect(schema.parse({ nextAppointmentDate: "2026-09-22", alarmSigns: "Fiebre > 39" })).toEqual({
      nextAppointmentDate: "2026-09-22",
      alarmSigns: "Fiebre > 39",
    });
    expect(schema.parse({ nextAppointmentDate: "2026-09-08" })).toEqual({
      nextAppointmentDate: "2026-09-08",
    });
    expect(schema.safeParse({ nextAppointmentDate: "2026-09-07" }).success).toBe(false);
    // Una consulta de hace un año acepta una cita de hace once meses: es del expediente, no de hoy.
    expect(
      followUpSchema({ consultationDate: "2025-01-10" }).safeParse({
        nextAppointmentDate: "2025-02-10",
      }).success,
    ).toBe(true);
  });
});

/**
 * F10-SEC2-30 (r1-3) — cada guardado de una sección deja su antes y su después
 * en la bitácora, que nadie puede borrar. Sin un máximo, una lista de 250
 * resultados escribía casi 1 MB por petición.
 */
describe("las listas de las secciones tienen un máximo (F10-SEC2-30)", () => {
  const veces = <T>(n: number, fila: T): T[] => Array.from({ length: n }, () => fila);

  it.each([
    [
      "enfermedades crónicas",
      pathologicalHistorySchema,
      "chronic",
      { condition: "asthma" },
      MAX_SECTION_ROWS,
    ],
    [
      "cirugías",
      pathologicalHistorySchema,
      "surgeries",
      { procedure: "Cesárea" },
      MAX_SECTION_ROWS,
    ],
    [
      "traumatismos",
      pathologicalHistorySchema,
      "traumas",
      { description: "Esguince" },
      MAX_SECTION_ROWS,
    ],
    [
      "hospitalizaciones",
      pathologicalHistorySchema,
      "hospitalizations",
      { reason: "Neumonía" },
      MAX_SECTION_ROWS,
    ],
    [
      "alergias",
      allergiesSchema,
      "items",
      { kind: "drug", substance: "Penicilina" },
      MAX_SECTION_ROWS,
    ],
    ["medicamentos", currentMedicationsSchema, "items", { name: "Losartán" }, MAX_SECTION_ROWS],
    [
      "resultados de estudios",
      studyResultsSchema,
      "items",
      { kind: "lab", name: "Glucosa", result: "90 mg/dl" },
      MAX_SECTION_ROWS,
    ],
    [
      "diagnósticos",
      diagnosesSchema,
      "items",
      { role: "secondary", description: "Gastritis" },
      MAX_DIAGNOSES,
    ],
  ])("%s: acepta el máximo y rechaza uno más", (_nombre, schema, campo, fila, max) => {
    expect(schema.safeParse({ [campo]: veces(max, fila) }).success).toBe(true);
    expect(schema.safeParse({ [campo]: veces(max + 1, fila) }).success).toBe(false);
  });

  it("antecedentes familiares: a lo más una fila por enfermedad del catálogo", () => {
    const fila = { condition: "diabetes", relatives: ["mother"] };
    const conditions = (n: number) => ({ conditions: veces(n, fila) });
    expect(familyHistorySchema.safeParse(conditions(FAMILY_CONDITIONS.length)).success).toBe(true);
    expect(familyHistorySchema.safeParse(conditions(FAMILY_CONDITIONS.length + 1)).success).toBe(
      false,
    );
  });

  it.each([
    [
      "parentescos",
      familyHistorySchema,
      RELATIVES,
      (relatives: string[]) => ({ conditions: [{ condition: "diabetes", relatives }] }),
    ],
    [
      "enfermedades de la infancia",
      pathologicalHistorySchema,
      CHILDHOOD_DISEASES,
      (childhood: string[]) => ({ childhood }),
    ],
    [
      "enfermedades infecciosas",
      pathologicalHistorySchema,
      INFECTIOUS_DISEASES,
      (infectious: string[]) => ({ infectious }),
    ],
    [
      "servicios de la vivienda",
      nonPathologicalHistorySchema,
      HOUSING_SERVICES,
      (services: string[]) => ({ housing: { services } }),
    ],
  ])("%s: acepta todas las opciones y rechaza una repetida", (_nombre, schema, opciones, arma) => {
    expect(schema.safeParse(arma([...opciones])).success).toBe(true);
    const primera = opciones[0] as string;
    expect(schema.safeParse(arma([primera, primera])).success).toBe(false);
  });
});
