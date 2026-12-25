import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { createI18n } from "@/i18n";
import * as clinicApi from "@/lib/medical-clinic/api";
import { createQueryClient } from "@/lib/query-client";
import { routeTree } from "@/routeTree.gen";
import { useAuthStore } from "@/stores/auth.store";
import { clinicUser, expediente } from "@/test/medical-clinic-fixture";
import { findTrail } from "@/test/trail";

/**
 * F9-CLINIC-WEB-11/12/16 — el tablero: encabezado con el paciente, cinco
 * grupos, 26 tarjetas (22 secciones + las 4 de órdenes), estados derivados,
 * resumen solo en las completadas y el cierre con confirmación.
 */
vi.mock("@/lib/medical-clinic/api", () => ({
  getRecord: vi.fn(),
  closeRecord: vi.fn(),
  saveSection: vi.fn(),
  createRecord: vi.fn(),
}));
const mocked = vi.mocked(clinicApi);

async function renderRecord(record = expediente()) {
  mocked.getRecord.mockResolvedValue(record);
  useAuthStore
    .getState()
    .setAuth("jwt-demo", clinicUser(["medical_clinic:read", "medical_clinic:attend"]));
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/medical-clinic/records/r1"] }),
  });
  await router.load();
  render(
    <I18nextProvider i18n={createI18n()}>
      <QueryClientProvider client={createQueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </I18nextProvider>,
  );
  return router;
}

afterEach(() => {
  useAuthStore.getState().clearAuth();
  vi.clearAllMocks();
});

describe("Historia clínica — tablero", () => {
  it("el encabezado trae nombre, folio, edad, médico; sin sexo ofrece completar Datos Generales; 1 de 19", async () => {
    await renderRecord(expediente({}, { chief_complaint: { complaint: "Dolor" } }));
    // Carlos, 2026-09-04: la pantalla se llama «Historia clínica»; el paciente
    // es el subtítulo, y su resumen es el nivel de arriba.
    expect(
      await screen.findByRole("heading", { level: 1, name: "Historia clínica" }),
    ).toBeInTheDocument();
    expect(screen.getByTestId("record-header")).toHaveTextContent("Rosa Luna Ríos");
    expect(await findTrail("HCL-000010")).toEqual({
      parents: [
        ["Atender paciente", "/medical-clinic/attend"],
        ["Rosa Luna Ríos", "/medical-clinic/patients/c1"],
      ],
      current: "HCL-000010",
    });
    const header = screen.getByTestId("record-header");
    expect(header).toHaveTextContent("HCL-000010");
    expect(header).toHaveTextContent("36 años");
    expect(header).toHaveTextContent("Ana Pérez");
    expect(within(header).getByRole("link", { name: "Completa Datos Generales" })).toHaveAttribute(
      "href",
      "/medical-clinic/records/r1/sections/general_data",
    );
    expect(within(header).getByRole("progressbar")).toHaveAttribute("aria-valuenow", "1");
    expect(header).toHaveTextContent("1 de 19 secciones capturadas");
  });

  it("cinco grupos en orden, 26 tarjetas, links solo en las funcionales y en órdenes; Documentos cuenta", async () => {
    await renderRecord();
    await screen.findByRole("heading", { level: 1, name: "Historia clínica" });
    const grupos = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
    expect(grupos).toEqual([
      "Interrogatorio",
      "Exploración",
      "Evaluación y plan",
      "Órdenes médicas",
      "Documentos y seguimiento",
    ]);
    expect(screen.getAllByTestId(/^record-card-/)).toHaveLength(26);
    const links = within(screen.getByTestId("record-groups")).getAllByRole("link");
    // 22 secciones funcionales + 3 órdenes + el listado de órdenes: ya no hay «Próximamente».
    expect(links).toHaveLength(26);
    expect(screen.queryByText("Próximamente")).not.toBeInTheDocument();
    // F9-CLINIC-DOC-01: Documentos no dice «Pendiente», cuenta lo que hay.
    const documentos = screen.getByTestId("record-group-documents");
    expect(documentos).toHaveTextContent("Sin documentos");
    expect(documentos).not.toHaveTextContent(/\d+ de \d+/);
  });

  it("estados: la sección con datos dice Completado y su resumen; el grupo dice En progreso y 1 de 10", async () => {
    await renderRecord(expediente({}, { general_data: { sex: "F", occupation: "Docente" } }));
    const generales = await screen.findByTestId("record-card-general_data");
    expect(generales).toHaveTextContent("Completado");
    expect(generales).toHaveTextContent("Femenino · Docente");
    const motivo = screen.getByTestId("record-card-chief_complaint");
    expect(motivo).toHaveTextContent("Pendiente");
    expect(motivo).not.toHaveTextContent("·");
    const interrogatorio = screen.getByTestId("record-group-interrogation");
    expect(interrogatorio).toHaveTextContent("En progreso");
    expect(interrogatorio).toHaveTextContent("1 de 10");
  });

  /**
   * F9-CLINIC-HC-05 — los antecedentes son del paciente: la tarjeta heredada
   * dice de qué consulta viene para que el médico confirme o actualice.
   */
  it("una sección heredada dice de qué consulta viene; una capturada aquí, no", async () => {
    const record = expediente(
      {},
      { general_data: { sex: "F" }, chief_complaint: { complaint: "Tos" } },
    );
    const generales = record.sections.find((s) => s.key === "general_data");
    if (generales) {
      generales.carriedFrom = {
        recordId: "r0",
        folio: "HCL-000009",
        consultationDate: "2026-08-01",
      };
    }
    await renderRecord(record);
    const tarjeta = await screen.findByTestId("record-card-general_data");
    expect(tarjeta).toHaveTextContent("De la consulta del 01/08/2026 · confirma o actualiza");
    expect(screen.getByTestId("record-card-chief_complaint")).not.toHaveTextContent(
      "De la consulta del",
    );
  });

  /** F9-CLINIC-HC-13 — la seguridad sube al encabezado; el sexo decide qué se pide, el dato qué se muestra. */
  it("alergias con ítems salen en rojo en el encabezado; negadas, en gris", async () => {
    await renderRecord(
      expediente(
        {},
        {
          allergies: {
            items: [
              { kind: "drug", substance: "Penicilina", severity: "severe" },
              { kind: "food", substance: "Mariscos" },
            ],
          },
        },
      ),
    );
    const badge = await screen.findByTestId("record-allergies");
    expect(badge).toHaveTextContent("Alergias: Penicilina (Grave) · Mariscos");
    expect(badge.querySelector("[data-slot=badge]")).toHaveClass("text-destructive");
  });

  it("alergias negadas se dicen en gris; sin sección no hay badge", async () => {
    await renderRecord(expediente({}, { allergies: { negated: true } }));
    const badge = await screen.findByTestId("record-allergies");
    expect(badge).toHaveTextContent("Alergias negadas");
    expect(badge.querySelector("[data-slot=badge]")).not.toHaveClass("text-destructive");
  });

  it("paciente M sin AGO: la tarjeta no se dibuja y el total baja a 18; con AGO capturado, se sigue viendo", async () => {
    const hombre = expediente({ patient: { ...expediente().patient, sex: "M" } });
    await renderRecord(hombre);
    await screen.findByTestId("record-card-general_data");
    expect(screen.queryByTestId("record-card-gyneco_obstetric_history")).not.toBeInTheDocument();
    expect(screen.getByTestId("record-header")).toHaveTextContent("0 de 18 secciones capturadas");
  });

  it("paciente M CON AGO capturado la sigue viendo: esconder no es borrar", async () => {
    const hombre = expediente(
      { patient: { ...expediente().patient, sex: "M" } },
      { gyneco_obstetric_history: { menarcheAge: 12 } },
    );
    await renderRecord(hombre);
    expect(await screen.findByTestId("record-card-gyneco_obstetric_history")).toBeInTheDocument();
    expect(screen.getByTestId("record-header")).toHaveTextContent("1 de 19 secciones capturadas");
  });

  it("«Cerrar consulta» pide confirmación y solo entonces llama al API; cerrada, ya no se ofrece", async () => {
    const cerrada = expediente({ status: "closed", closedAt: "2026-09-03T19:00:00.000Z" });
    mocked.closeRecord.mockImplementation(async () => {
      mocked.getRecord.mockResolvedValue(cerrada);
      return cerrada;
    });
    await renderRecord();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Cerrar consulta" }));
    expect(mocked.closeRecord).not.toHaveBeenCalled();
    const dialogo = screen.getByRole("alertdialog", { name: /Cerrar la consulta HCL-000010/ });
    await user.click(within(dialogo).getByRole("button", { name: "Cerrar consulta" }));
    await waitFor(() => expect(mocked.closeRecord).toHaveBeenCalledWith("r1"));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Cerrar consulta" })).not.toBeInTheDocument(),
    );
    expect(
      screen.getByText("Esta consulta está cerrada: se puede leer, no capturar."),
    ).toBeInTheDocument();
  });
});

/**
 * F9-CLINIC-WEB-24 — una consulta de otro día se lee, no se captura, y desde
 * ella se abre la siguiente.
 */
describe("Historia clínica — consulta vencida", () => {
  const vencida = () =>
    expediente({ status: "open", editable: false, lockReason: "expired" as const });

  it("el encabezado la marca Vencida y el tablero lo dice con el aviso", async () => {
    await renderRecord(vencida());
    await screen.findByRole("heading", { level: 1, name: "Historia clínica" });
    expect(screen.getByTestId("record-header")).toHaveTextContent("Vencida");
    expect(
      screen.getByText("Esta consulta es de otro día: se puede leer, no capturar."),
    ).toBeInTheDocument();
    // Se puede leer: las tarjetas funcionales siguen siendo enlaces.
    expect(screen.getByTestId("record-card-general_data").tagName).toBe("A");
  });

  it("«Nueva consulta» abre el folio siguiente del mismo paciente y navega a él", async () => {
    mocked.createRecord.mockResolvedValue(expediente({ id: "r2", folio: "HCL-000011" }));
    const router = await renderRecord(vencida());
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Nueva consulta" }));
    await waitFor(() => expect(mocked.createRecord).toHaveBeenCalledWith({ customerId: "c1" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/medical-clinic/records/r2"));
  });

  it("sigue permitiendo cerrarla: vencida no es cerrada", async () => {
    await renderRecord(vencida());
    expect(await screen.findByRole("button", { name: "Cerrar consulta" })).toBeInTheDocument();
  });

  it("sin paciente (lo borraron de Recepción) no ofrece la consulta nueva", async () => {
    const sinCliente = vencida();
    sinCliente.patient = { ...sinCliente.patient, customerId: null };
    await renderRecord(sinCliente);
    expect(
      await screen.findByText("Esta consulta es de otro día: se puede leer, no capturar."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Nueva consulta" })).not.toBeInTheDocument();
  });
});
