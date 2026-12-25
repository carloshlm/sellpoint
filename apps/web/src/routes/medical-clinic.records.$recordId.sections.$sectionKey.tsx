import { createFileRoute, Navigate, useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { OnboardingGate } from "@/components/auth/onboarding-gate";
import { PermissionGate } from "@/components/auth/permission-gate";
import { ProtectedRoute } from "@/components/auth/protected-route";
import { AppLayout } from "@/components/layout/app-layout";
import { KEEP_OPEN_SECTIONS, SECTION_FORMS } from "@/components/medical-clinic/sections/registry";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { formatCalendarDate } from "@/lib/inventory/format-date";
import { useRecord, useSaveSection } from "@/lib/medical-clinic/hooks";
import { insideRecordPlace } from "@/lib/medical-clinic/record-screen";
import { useOpenScreen } from "@/lib/nav/open-screen";

export const Route = createFileRoute("/medical-clinic/records/$recordId/sections/$sectionKey")({
  component: SectionPage,
});

function SectionPage() {
  const { recordId, sectionKey } = Route.useParams();
  return (
    <ProtectedRoute>
      <OnboardingGate>
        <AppLayout>
          <PermissionGate need="medical_clinic:attend">
            <SectionScreen recordId={recordId} sectionKey={sectionKey} />
          </PermissionGate>
        </AppLayout>
      </OnboardingGate>
    </ProtectedRoute>
  );
}

/**
 * F9-CLINIC-WEB-13 — la ruta genérica de sección: el formulario sale del
 * registro por clave; una clave sin formulario (o inventada) vuelve al
 * tablero sin hacer ruido. Es una RUTA y no un modal a propósito: Atrás es
 * Cancelar y el tablero se refresca solo al volver.
 */
function SectionScreen({ recordId, sectionKey }: { recordId: string; sectionKey: string }) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const record = useRecord(recordId);
  useOpenScreen(
    record.data
      ? {
          name: t(`medicalClinic.sections.${sectionKey}.title`),
          ...insideRecordPlace(record.data),
        }
      : null,
  );
  const guardar = useSaveSection(recordId);
  const Form = SECTION_FORMS[sectionKey];

  if (!Form) {
    return <Navigate to="/medical-clinic/records/$recordId" params={{ recordId }} replace />;
  }
  if (record.isPending) {
    return <p role="status">{t("common.form.loading")}</p>;
  }
  if (record.isError || !record.data) {
    return <p role="alert">{t("medicalClinic.record.loadFailed")}</p>;
  }
  const expediente = record.data;
  const readOnly = !expediente.editable;
  const seccion = expediente.sections.find((s) => s.key === sectionKey);
  const volver = () =>
    void navigate({ to: "/medical-clinic/records/$recordId", params: { recordId }, replace: true });
  // F9-CLINIC-DOC-06: las cartas se quedan tras guardar para imprimirse.
  // `saved` se deriva de la mutación (y de su clave) para no arrastrar
  // estado de una sección a otra.
  const quedarse = KEEP_OPEN_SECTIONS.has(sectionKey);
  const saved = quedarse && guardar.isSuccess && guardar.variables?.key === sectionKey;

  return (
    <div className="flex flex-col gap-4">
      <Card>
        <CardHeader>
          <CardTitle>
            <h1>{t(`medicalClinic.sections.${sectionKey}.title`)}</h1>
          </CardTitle>
          <CardDescription>
            {expediente.patient.name} · <span className="font-mono">{expediente.folio}</span>
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {seccion?.carriedFrom ? (
            <p className="rounded-md border border-warning bg-warning-soft p-3 text-sm">
              {t("medicalClinic.record.carriedFrom", {
                date: formatCalendarDate(seccion.carriedFrom.consultationDate, i18n.language),
              })}
            </p>
          ) : null}
          {readOnly ? (
            <p className="rounded-md border bg-muted p-3 text-sm">
              {t(
                expediente.lockReason === "expired"
                  ? "medicalClinic.forms.readOnlyExpired"
                  : "medicalClinic.forms.readOnly",
              )}
            </p>
          ) : null}
          <Form
            key={sectionKey}
            recordId={recordId}
            folio={expediente.folio}
            initialData={seccion?.data && typeof seccion.data === "object" ? seccion.data : {}}
            patientAge={expediente.patient.age}
            consultationDate={expediente.consultationDate}
            orders={expediente.orders}
            sections={expediente.sections}
            readOnly={readOnly}
            busy={guardar.isPending}
            saved={saved}
            error={
              guardar.isError
                ? (guardar.error.statusCode >= 400 &&
                    guardar.error.statusCode < 500 &&
                    guardar.error.message) ||
                  t("medicalClinic.forms.saveFailed")
                : null
            }
            onSubmit={(data) =>
              guardar.mutate(
                { key: sectionKey, data },
                quedarse ? undefined : { onSuccess: volver },
              )
            }
            onCancel={volver}
          />
        </CardContent>
      </Card>
    </div>
  );
}
