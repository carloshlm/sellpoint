import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { createI18n } from "@/i18n";
import * as billingApi from "@/lib/billing/api";
import { createQueryClient } from "@/lib/query-client";
import { routeTree } from "@/routeTree.gen";
import { type AuthUser, useAuthStore } from "@/stores/auth.store";
import { buildAuthUser } from "@/test/auth-fixture";
import { expectRowActionsColumn } from "@/test/row-actions";
import { buildTenantBlock } from "@/test/tenant-fixture";

vi.mock("@/lib/billing/api", async (importOriginal) => ({
  ...(await importOriginal<typeof billingApi>()),
  getAdminTenants: vi.fn(),
  recordPayment: vi.fn(),
  getPlans: vi.fn().mockResolvedValue([]),
  getAdminTenantDetail: vi.fn(),
  voidPayment: vi.fn(),
  getPaymentQuote: vi.fn(),
}));
const mockedTenants = vi.mocked(billingApi.getAdminTenants);
const mockedRecord = vi.mocked(billingApi.recordPayment);
const mockedDetail = vi.mocked(billingApi.getAdminTenantDetail);
const mockedVoid = vi.mocked(billingApi.voidPayment);
const mockedQuote = vi.mocked(billingApi.getPaymentQuote);

/**
 * La cotización del API (Carlos, 2026-11-14): «Debe pagar» y «Cubre del … al
 * …» salen de ella. El doble responde con los precios de lista de la tabla.
 */
const LISTA: Record<string, { monthly: string; yearly: string }> = {
  basic: { monthly: "199.00", yearly: "1990.00" },
  plus: { monthly: "499.00", yearly: "4990.00" },
};
function cotizacionDeLista() {
  mockedQuote.mockImplementation(async (_tenantId, query) => {
    const precio = LISTA[query.planCode ?? "plus"]?.[query.billingCycle] ?? "0.00";
    return {
      periodStart: "2026-11-14",
      periodEnd: query.billingCycle === "yearly" ? "2027-11-14" : "2026-12-14",
      gross: precio,
      discount: "0.00",
      net: precio,
      currency: "MXN",
    };
  });
}

/**
 * F7-WEB-10 — el backoffice: la tabla cross-tenant y LA operación semanal
 * (registrar un pago). El flag del front solo pinta la pantalla; la verdad
 * vive en el guard del server.
 */
const demoUser = (isPlatformAdmin: boolean, permissions: string[] = ["tenants:manage"]): AuthUser =>
  buildAuthUser({
    email: "admin@example.com",
    firstName: "Carlos",
    lastName: "H",
    permissions,
    isPlatformAdmin,
    tenant: buildTenantBlock({ name: "SellPointy HQ" }),
  });

async function renderAdmin(isPlatformAdmin: boolean, permissions?: string[]) {
  useAuthStore.getState().setAuth("jwt", demoUser(isPlatformAdmin, permissions));
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/admin/billing"] }),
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
});

describe("Backoffice /admin/billing (F7-WEB-10)", () => {
  beforeEach(() => {
    mockedTenants.mockResolvedValue({
      tenants: [
        {
          tenantId: "t1",
          tenantName: "Acme",
          country: "MX",
          planCode: "plus",
          planName: "Plus",
          status: "trialing",
          billingCycle: null,
          dueAt: null,
          lastPaymentAt: null,
          businessType: null,
          isInternal: false,
          suspendedAt: null,
          modules: [],
          currency: "MXN",
          timezone: "America/Mexico_City",
          charges: [
            { planCode: "basic", monthly: "199.00", yearly: "1990.00", currency: "MXN" },
            { planCode: "plus", monthly: "499.00", yearly: "4990.00", currency: "MXN" },
          ],
        },
      ],
      mrrByCurrency: { MXN: "499.00" },
    });
    mockedRecord.mockResolvedValue({});
    mockedVoid.mockResolvedValue({});
    cotizacionDeLista();
    mockedDetail.mockResolvedValue({
      subscription: {
        status: "active",
        billingCycle: "monthly",
        dueAt: "2026-09-28T06:00:00.000Z",
        trialEndsAt: null,
        customPrice: null,
        plan: { code: "plus", name: "Plus" },
      },
      payments: [
        {
          id: "p1",
          paidAt: "2026-08-28T18:00:00.000Z",
          amount: "499.00",
          currency: "MXN",
          method: "transfer",
          billingCycle: "monthly",
          planCode: "plus",
          status: "recorded",
          periodStart: "2026-08-28T06:00:00.000Z",
          periodEnd: "2026-09-28T06:00:00.000Z",
          grossAmount: "499.00",
          discountAmount: "0",
          notes: null,
          createdAt: "2026-08-28T18:05:00.000Z",
          voidedAt: null,
          voidReason: null,
        },
      ],
      activeDiscount: null,
      timezone: "America/Mexico_City",
      modules: [],
    });
  });

  it("el admin de plataforma ve la tabla con el MRR y registra un pago", async () => {
    await renderAdmin(true);

    expect(await screen.findByText("Acme")).toBeInTheDocument();
    expect(screen.getByText(/MRR MXN: \$499\.00/)).toBeInTheDocument();

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Registrar pago" }));
    await user.click(screen.getByRole("button", { name: "Registrar" }));

    await waitFor(() => {
      expect(mockedRecord).toHaveBeenCalledWith(
        "t1",
        expect.objectContaining({ billingCycle: "monthly", method: "transfer" }),
      );
    });

    // El DÍA del negocio, no un instante: convertirlo en el navegador lo
    // corría de día cuando el negocio estaba en otra zona (2026-09-04).
    const enviado = mockedRecord.mock.calls[0]?.[1] as { paidAt: string };
    expect(enviado.paidAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(enviado.paidAt).toBe(
      new Intl.DateTimeFormat("en-CA", {
        timeZone: "America/Mexico_City",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(new Date()),
    );
  });

  /**
   * El seguro del cobro (Carlos, 2026-08-29): el server rechaza un monto que
   * no cubre el plan, y la casilla es la forma de decir "lo acepto igual".
   */
  /**
   * La regla del cuadre (Carlos, 2026-08-29): recibido + descuento = precio.
   * Y como uno DETERMINA al otro, teclear los dos sería pedirle al dueño que
   * haga la resta a mano: escribir uno completa el otro.
   */
  // Carlos (2026-11-01): toda columna de acciones lleva su título.
  it("la última columna se titula «Acciones» y sus botones van en una línea", async () => {
    await renderAdmin(true);
    await screen.findByText("Acme");

    expectRowActionsColumn(screen.getByRole("button", { name: "Registrar pago" }));
  });

  it("propone el cargo del negocio al abrir el modal", async () => {
    await renderAdmin(true);
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "Registrar pago" }));

    expect(await screen.findByTestId("expected-charge")).toHaveTextContent("499.00 MXN");
    await waitFor(() => expect(screen.getByLabelText(/Monto recibido/)).toHaveValue("499.00"));
    expect(screen.getByLabelText("Descuento")).toHaveValue("0");
  });

  it("al capturar el monto recibido, el descuento se calcula solo", async () => {
    await renderAdmin(true);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Registrar pago" }));
    await screen.findByTestId("expected-charge");

    await user.clear(screen.getByLabelText(/Monto recibido/));
    await user.type(screen.getByLabelText(/Monto recibido/), "300");

    expect(screen.getByLabelText("Descuento")).toHaveValue("199.00");

    await user.click(screen.getByRole("button", { name: "Registrar" }));
    await waitFor(() => {
      expect(mockedRecord).toHaveBeenCalledWith(
        "t1",
        expect.objectContaining({ amountReceived: "300", discountAmount: "199.00" }),
      );
    });
  });

  it("y al revés: capturar el descuento completa el monto recibido", async () => {
    await renderAdmin(true);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Registrar pago" }));
    await screen.findByTestId("expected-charge");

    await user.clear(screen.getByLabelText("Descuento"));
    await user.type(screen.getByLabelText("Descuento"), "199");

    expect(screen.getByLabelText(/Monto recibido/)).toHaveValue("300.00");
  });

  /**
   * Capturar de más no deja un descuento NEGATIVO: se queda en cero y el
   * server rechaza el desajuste, que es lo que tiene que pasar con un monto
   * que no cuadra.
   */
  it("un monto mayor que el cargo deja el descuento en cero, no en negativo", async () => {
    await renderAdmin(true);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Registrar pago" }));
    await screen.findByTestId("expected-charge");

    await user.clear(screen.getByLabelText(/Monto recibido/));
    await user.type(screen.getByLabelText(/Monto recibido/), "600");

    expect(screen.getByLabelText("Descuento")).toHaveValue("0.00");
  });

  /**
   * Carlos (2026-08-29): «tampoco se ve el historial de pagos por cada
   * cliente». Un backoffice de cobros sin historial obliga a confiar en la
   * memoria para responder "¿este ya me pagó agosto?".
   */
  it("el nombre del negocio abre su expediente con el historial de pagos", async () => {
    await renderAdmin(true);
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "Acme" }));

    expect(await screen.findByTestId("tenant-detail")).toBeInTheDocument();
    expect(mockedDetail).toHaveBeenCalledWith("t1");
    // En una tabla, abrir la ficha se llama «Ver» — igual que en productos y pagos
    // (Carlos, 2026-09-02). El botón de la lista sigue en el DOM detrás del diálogo.
    expect(screen.getByRole("button", { name: "Ver" })).toBeInTheDocument();
    expect(screen.getByText("$499.00")).toBeInTheDocument();
    // El período que cubrió el pago: la respuesta a "¿hasta cuándo pagó?".
    expect(screen.getByText(/28\/8\/2026 — 27\/9\/2026/)).toBeInTheDocument();
  });

  it("desde el expediente se anula un pago, con su razón", async () => {
    await renderAdmin(true);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Acme" }));
    await screen.findByTestId("tenant-detail");

    await user.click(screen.getByRole("button", { name: "Anular" }));
    await user.type(screen.getByLabelText(/Por qué se anula/), "transferencia rebotada");
    await user.click(screen.getByRole("button", { name: "Anular el pago" }));

    await waitFor(() => {
      expect(mockedVoid).toHaveBeenCalledWith("t1", "p1", "transferencia rebotada");
    });
  });

  // Carlos (2026-11-01): una sola columna de acciones con su título; «Ver» y
  // «Anular» van juntos en ella, en una línea.
  it("en el historial del expediente, «Ver» y «Anular» comparten la columna «Acciones»", async () => {
    await renderAdmin(true);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Acme" }));
    const expediente = await screen.findByTestId("tenant-detail");

    const anular = within(expediente).getByRole("button", { name: "Anular" });
    expectRowActionsColumn(anular);
    const fila = anular.closest("tr") as HTMLElement;
    expect(
      within(fila)
        .getByRole("button", { name: /^Ver pago del/ })
        .closest("td"),
    ).toBe(anular.closest("td"));
  });

  /**
   * Carlos (2026-08-29): «cuando un usuario no tiene un plan asignado no
   * funciona el autocompletado de Monto Recibido y Descuento».
   *
   * La causa: el precio se leía del plan VIGENTE, y estos negocios no tienen
   * ninguno. Ahora la fila trae el precio de cada plan vendible y el
   * formulario arranca proponiendo el primero — con su cuenta ya cuadrada.
   */
  it("un negocio SIN plan propone el primero vendible y autocompleta igual", async () => {
    mockedTenants.mockResolvedValue({
      tenants: [
        {
          tenantId: "t2",
          tenantName: "Negocio Cinco",
          country: "MX",
          planCode: "free",
          planName: "Free",
          status: "none",
          billingCycle: null,
          dueAt: null,
          lastPaymentAt: null,
          businessType: null,
          isInternal: false,
          suspendedAt: null,
          modules: [],
          currency: "MXN",
          timezone: "America/Mexico_City",
          charges: [
            { planCode: "basic", monthly: "199.00", yearly: "1990.00", currency: "MXN" },
            { planCode: "plus", monthly: "499.00", yearly: "4990.00", currency: "MXN" },
          ],
        },
      ],
      mrrByCurrency: {},
    });
    await renderAdmin(true);
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "Registrar pago" }));

    // Arranca con el primer plan vendible y su precio, no en blanco.
    expect(await screen.findByTestId("expected-charge")).toHaveTextContent("199.00 MXN");
    await waitFor(() => expect(screen.getByLabelText(/Monto recibido/)).toHaveValue("199.00"));

    // Y el autocálculo funciona, que era justo lo que no pasaba.
    await user.clear(screen.getByLabelText(/Monto recibido/));
    await user.type(screen.getByLabelText(/Monto recibido/), "100");
    expect(screen.getByLabelText("Descuento")).toHaveValue("99.00");

    await user.click(screen.getByRole("button", { name: "Registrar" }));
    await waitFor(() => {
      expect(mockedRecord).toHaveBeenCalledWith(
        "t2",
        expect.objectContaining({
          // El plan viaja SIEMPRE: sin suscripción previa el server lo exige.
          planCode: "basic",
          amountReceived: "100",
          discountAmount: "99.00",
        }),
      );
    });
  });

  it("cambiar de plan rehace la cuenta con el precio de ESE plan", async () => {
    await renderAdmin(true);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Registrar pago" }));

    // El negocio está en plus (499); al mover a basic, el cargo baja a 199.
    await waitFor(() => expect(screen.getByLabelText(/Monto recibido/)).toHaveValue("499.00"));
    await user.selectOptions(screen.getByLabelText(/Plan/), "basic");

    await waitFor(() =>
      expect(screen.getByTestId("expected-charge")).toHaveTextContent("199.00 MXN"),
    );
    await waitFor(() => expect(screen.getByLabelText(/Monto recibido/)).toHaveValue("199.00"));
    expect(screen.getByLabelText("Descuento")).toHaveValue("0");
  });

  /**
   * Carlos (2026-11-14): «Debe pagar: 499.00» y el API «precio 650.00». La
   * pantalla ya no arma el precio por su cuenta: lo pide al API, que es quien
   * lo va a exigir.
   */
  it("«Debe pagar» sale de la cotización del API, no de la tabla", async () => {
    mockedQuote.mockResolvedValue({
      periodStart: "2026-11-14",
      periodEnd: "2026-12-14",
      gross: "650.00",
      discount: "0.00",
      net: "650.00",
      currency: "MXN",
    });
    await renderAdmin(true);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Registrar pago" }));

    expect(await screen.findByTestId("expected-charge")).toHaveTextContent("650.00 MXN");
    await waitFor(() => expect(screen.getByLabelText(/Monto recibido/)).toHaveValue("650.00"));
    expect(mockedQuote).toHaveBeenCalledWith(
      "t1",
      expect.objectContaining({ billingCycle: "monthly", planCode: "plus" }),
    );
  });

  /**
   * Carlos (2026-11-14): «quiero que su pago abarque hasta cierta fecha por un
   * acuerdo». «Cubre hasta» trae la fecha automática; cambiarla es un acuerdo:
   * precio acordado y motivo.
   */
  describe("«Cubre hasta» y el acuerdo", () => {
    async function abrirPago() {
      // Los pagos de las pruebas de arriba se quedan en el doble: sin esto,
      // «no se mandó» y «lo que se mandó» leerían un llamado ajeno.
      mockedRecord.mockClear();
      await renderAdmin(true);
      const user = userEvent.setup();
      await user.click(await screen.findByRole("button", { name: "Registrar pago" }));
      await waitFor(() => expect(screen.getByLabelText("Cubre hasta")).toHaveValue("2026-12-14"));
      return user;
    }

    it("con la fecha automática no hay acuerdo: ni precio acordado ni fecha en el envío", async () => {
      const user = await abrirPago();

      expect(screen.queryByLabelText("Precio acordado")).not.toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Registrar" }));

      await waitFor(() => expect(mockedRecord).toHaveBeenCalledTimes(1));
      const enviado = mockedRecord.mock.calls[0]?.[1];
      expect(enviado).not.toHaveProperty("periodEnd");
      expect(enviado).not.toHaveProperty("agreedPrice");
    });

    it("cambiar la fecha pide el precio acordado y el motivo, y los manda", async () => {
      const user = await abrirPago();

      await user.clear(screen.getByLabelText("Cubre hasta"));
      await user.type(screen.getByLabelText("Cubre hasta"), "2026-12-31");
      const acordado = await screen.findByLabelText("Precio acordado");
      expect(acordado).toHaveValue("499.00");
      expect(screen.getByText(/precio acordado\./)).toBeInTheDocument();

      await user.clear(acordado);
      await user.type(acordado, "750");
      expect(screen.getByLabelText(/Monto recibido/)).toHaveValue("750");
      expect(screen.getByLabelText("Descuento")).toHaveValue("0");

      const motivo = screen.getByLabelText(/Motivo del acuerdo/);
      expect(motivo).toBeRequired();
      await user.type(motivo, "Paga hasta fin de año");
      await user.click(screen.getByRole("button", { name: "Registrar" }));

      await waitFor(() =>
        expect(mockedRecord).toHaveBeenCalledWith(
          "t1",
          expect.objectContaining({
            periodEnd: "2026-12-31",
            agreedPrice: "750",
            amountReceived: "750",
            notes: "Paga hasta fin de año",
          }),
        ),
      );
    });

    it("sin motivo, el acuerdo no se manda", async () => {
      const user = await abrirPago();

      await user.clear(screen.getByLabelText("Cubre hasta"));
      await user.type(screen.getByLabelText("Cubre hasta"), "2026-12-31");
      await screen.findByLabelText("Precio acordado");
      await user.click(screen.getByRole("button", { name: "Registrar" }));

      expect(mockedRecord).not.toHaveBeenCalled();
    });

    it("cambiar la fecha del pago no borra el acuerdo ni su precio", async () => {
      const user = await abrirPago();

      await user.clear(screen.getByLabelText("Cubre hasta"));
      await user.type(screen.getByLabelText("Cubre hasta"), "2026-12-31");
      const acordado = await screen.findByLabelText("Precio acordado");
      await user.clear(acordado);
      await user.type(acordado, "750");
      const llamadas = mockedQuote.mock.calls.length;

      const fecha = screen.getByLabelText("Fecha de pago");
      await user.clear(fecha);
      await user.type(fecha, "2026-11-01");
      await waitFor(() => expect(mockedQuote.mock.calls.length).toBeGreaterThan(llamadas));

      expect(screen.getByLabelText("Cubre hasta")).toHaveValue("2026-12-31");
      expect(screen.getByLabelText("Precio acordado")).toHaveValue("750");
      expect(screen.getByLabelText(/Monto recibido/)).toHaveValue("750");
    });

    it("un error de la cotización se ve en el diálogo", async () => {
      mockedQuote.mockRejectedValue({
        statusCode: 422,
        message: "La suscripción está cancelada. Reactívala antes de registrar un pago.",
      });
      await renderAdmin(true);
      const user = userEvent.setup();
      await user.click(await screen.findByRole("button", { name: "Registrar pago" }));

      expect(await screen.findByRole("alert")).toHaveTextContent(/suscripción está cancelada/);
      expect(screen.queryByLabelText("Cubre hasta")).not.toBeInTheDocument();
    });

    it("«Usar la fecha automática» deshace el acuerdo", async () => {
      const user = await abrirPago();

      await user.clear(screen.getByLabelText("Cubre hasta"));
      await user.type(screen.getByLabelText("Cubre hasta"), "2026-12-31");
      await screen.findByLabelText("Precio acordado");
      await user.click(screen.getByRole("button", { name: /Usar la fecha automática/ }));

      expect(screen.getByLabelText("Cubre hasta")).toHaveValue("2026-12-14");
      expect(screen.queryByLabelText("Precio acordado")).not.toBeInTheDocument();
      expect(screen.getByLabelText(/Monto recibido/)).toHaveValue("499.00");
    });
  });

  /**
   * Carlos (2026-08-29) pidió país y moneda en la tabla, y un filtro por
   * moneda: con clientes en tres mercados, una tabla que los mezcla obliga a
   * leer fila por fila para saber en qué se le cobra a cada uno.
   */
  it("la tabla muestra país y moneda, y el filtro deja solo esa moneda", async () => {
    mockedTenants.mockResolvedValue({
      tenants: [
        {
          tenantId: "t1",
          tenantName: "Acme",
          country: "MX",
          currency: "MXN",
          planCode: "plus",
          planName: "Plus",
          status: "active",
          billingCycle: "monthly",
          dueAt: null,
          lastPaymentAt: null,
          businessType: null,
          isInternal: false,
          suspendedAt: null,
          modules: [],
          timezone: "America/Mexico_City",
          charges: [{ planCode: "plus", monthly: "499.00", yearly: "4990.00", currency: "MXN" }],
        },
        {
          tenantId: "t9",
          tenantName: "Maple Inc",
          country: "CA",
          currency: "CAD",
          planCode: "pro",
          planName: "Pro",
          status: "active",
          billingCycle: "monthly",
          dueAt: null,
          lastPaymentAt: null,
          businessType: null,
          isInternal: false,
          suspendedAt: null,
          modules: [],
          timezone: "America/Toronto",
          charges: [{ planCode: "pro", monthly: "39.00", yearly: "390.00", currency: "CAD" }],
        },
      ],
      mrrByCurrency: { MXN: "499.00", CAD: "39.00" },
    });
    await renderAdmin(true);
    const user = userEvent.setup();

    // Dentro de la FILA: "CAD" también existe como opción del filtro, y
    // buscarlo suelto encontraría dos elementos distintos.
    const fila = (await screen.findByText("Maple Inc")).closest("tr");
    expect(fila).toHaveTextContent("CA");
    expect(fila).toHaveTextContent("CAD");

    await user.selectOptions(screen.getByLabelText("Moneda"), "CAD");

    expect(screen.getByText("Maple Inc")).toBeInTheDocument();
    expect(screen.queryByText("Acme")).not.toBeInTheDocument();
    // El MRR sigue al filtro: mostrar el de una moneda que ya no se ve sería
    // un número sin tabla que lo explique.
    expect(screen.getByText(/MRR CAD/)).toBeInTheDocument();
    expect(screen.queryByText(/MRR MXN/)).not.toBeInTheDocument();
  });

  /**
   * Carlos (2026-08-29): «cuando anulas algún pago no se recarga el listado
   * de abajo». Anular corrige la historia — y el historial es justo la
   * pantalla que tiene que reflejar esa corrección al instante.
   */
  it("anular un pago recarga el historial y la tabla", async () => {
    await renderAdmin(true);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Acme" }));
    await screen.findByTestId("tenant-detail");
    const consultasPrevias = mockedDetail.mock.calls.length;

    await user.click(screen.getByRole("button", { name: "Anular" }));
    await user.type(screen.getByLabelText(/Por qué se anula/), "transferencia rebotada");
    await user.click(screen.getByRole("button", { name: "Anular el pago" }));

    await waitFor(() => {
      expect(mockedVoid).toHaveBeenCalled();
    });
    // El expediente se vuelve a pedir: sin esto, el pago sigue viéndose vivo.
    await waitFor(() => {
      expect(mockedDetail.mock.calls.length).toBeGreaterThan(consultasPrevias);
    });
  });

  /** El negocio anterior a la Fase 7: sin suscripción, pero cobrable. */
  it("un negocio con status `none` se muestra como «Sin suscripción»", async () => {
    mockedTenants.mockResolvedValue({
      tenants: [
        {
          tenantId: "t2",
          tenantName: "Negocio viejo",
          country: null,
          planCode: "free",
          planName: "Free",
          status: "none",
          billingCycle: null,
          dueAt: null,
          lastPaymentAt: null,
          businessType: null,
          isInternal: false,
          suspendedAt: null,
          modules: [],
          currency: "MXN",
          timezone: "America/Mexico_City",
          // Sin suscripción, pero con precios: es a quien hay que cobrarle.
          charges: [
            { planCode: "basic", monthly: "199.00", yearly: "1990.00", currency: "MXN" },
            { planCode: "plus", monthly: "499.00", yearly: "4990.00", currency: "MXN" },
          ],
        },
      ],
      mrrByCurrency: {},
    });
    await renderAdmin(true);

    expect(await screen.findByText("Negocio viejo")).toBeInTheDocument();
    expect(screen.getByText("Sin suscripción")).toBeInTheDocument();
    // Y sigue teniendo su botón de cobro: es a quien hay que cobrarle.
    expect(screen.getByRole("button", { name: "Registrar pago" })).toBeInTheDocument();
  });

  it("sin el flag, la ruta redirige al dashboard — la pantalla ni se pinta", async () => {
    const router = await renderAdmin(false);

    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/dashboard");
    });
    expect(screen.queryByTestId("admin-billing")).not.toBeInTheDocument();
  });
});

/**
 * Carlos (2026-09-02): el historial de pagos con el estilo de las demás
 * tablas; un pago anulado se ve TENUE (no tachado), un pago real lleva fondo
 * verde de «pago exitoso» y el descuento va en una caja amarilla.
 */
describe("el historial de pagos se lee de un vistazo", () => {
  it("anulado tachado, real en verde, descuento en amarillo", async () => {
    mockedDetail.mockResolvedValue({
      subscription: {
        status: "active",
        billingCycle: "monthly",
        dueAt: "2026-09-28T06:00:00.000Z",
        trialEndsAt: null,
        customPrice: null,
        plan: { code: "plus", name: "Plus" },
      },
      payments: [
        {
          id: "p1",
          paidAt: "2026-08-28T18:00:00.000Z",
          amount: "399.00",
          currency: "MXN",
          method: "transfer",
          billingCycle: "monthly",
          planCode: "plus",
          status: "recorded",
          periodStart: "2026-08-28T06:00:00.000Z",
          periodEnd: "2026-09-28T06:00:00.000Z",
          grossAmount: "499.00",
          discountAmount: "100.00",
          notes: null,
          createdAt: "2026-08-28T18:05:00.000Z",
          voidedAt: null,
          voidReason: null,
        },
        {
          id: "p2",
          paidAt: "2026-08-10T18:00:00.000Z",
          amount: "499.00",
          currency: "MXN",
          method: "transfer",
          billingCycle: "monthly",
          planCode: "plus",
          status: "voided",
          periodStart: "2026-08-10T06:00:00.000Z",
          periodEnd: "2026-09-10T06:00:00.000Z",
          grossAmount: "499.00",
          discountAmount: "0",
          notes: null,
          createdAt: "2026-08-28T18:05:00.000Z",
          voidedAt: null,
          voidReason: null,
        },
      ],
      activeDiscount: null,
      timezone: "America/Mexico_City",
      modules: [],
    });
    await renderAdmin(true);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Acme" }));
    await screen.findByTestId("tenant-detail");

    const real = screen.getByText("$399.00").closest("tr") as HTMLElement;
    const anulado = screen.getByText("Anulado").closest("tr") as HTMLElement;
    expect(real).toHaveClass("bg-success-soft");
    // Anulado: TACHADO y en gris (Carlos, 2026-09-02, segunda vuelta) — pero
    // sin apagar la fila entera: su «Ver» sigue vivo y se ve igual que en las
    // demás filas, porque en todas tiene acción.
    expect(anulado.className).not.toMatch(/opacity-/);
    expect(within(anulado).getByText("Transferencia")).toHaveClass("line-through");
    const verReal = within(real).getByRole("button", { name: /^Ver pago del/ });
    const verAnulado = within(anulado).getByRole("button", { name: /^Ver pago del/ });
    expect(verAnulado.className).toBe(verReal.className);
    // Sin apagarlo: el `disabled:opacity-50` del botón base no cuenta, es su estado deshabilitado.
    expect(verAnulado.className).not.toMatch(/(^|\s)(line-through|opacity-)/);
    expect(screen.getByText("$100.00")).toHaveClass("bg-warning-soft");
  });

  /**
   * Carlos (2026-09-02): «No me interesa que salgan todos los detalles de
   * todos los pagos». Las notas ya no se listan bajo la tabla: cada fila
   * tiene «Ver», y abajo aparece el detalle de ESE pago — todo el registro
   * más el motivo de la anulación cuando la hubo. El panel recibe el foco
   * para que la vista baje sola hasta él.
   */
  it("«Ver» abre abajo el detalle de ese pago, con su motivo de anulación", async () => {
    mockedDetail.mockResolvedValue({
      subscription: {
        status: "active",
        billingCycle: "monthly",
        dueAt: "2026-09-28T06:00:00.000Z",
        trialEndsAt: null,
        customPrice: null,
        plan: { code: "plus", name: "Plus" },
      },
      payments: [
        {
          id: "p1",
          paidAt: "2026-08-28T18:00:00.000Z",
          amount: "399.00",
          currency: "MXN",
          method: "transfer",
          billingCycle: "monthly",
          planCode: "plus",
          status: "recorded",
          periodStart: "2026-08-28T06:00:00.000Z",
          periodEnd: "2026-09-28T06:00:00.000Z",
          grossAmount: "499.00",
          discountAmount: "100.00",
          notes: "transfirió 399 por acuerdo con ventas",
          createdAt: "2026-08-28T18:05:00.000Z",
          voidedAt: null,
          voidReason: null,
        },
        {
          id: "p2",
          paidAt: "2026-08-10T18:00:00.000Z",
          amount: "499.00",
          currency: "MXN",
          method: "transfer",
          billingCycle: "monthly",
          planCode: "plus",
          status: "voided",
          periodStart: "2026-08-10T06:00:00.000Z",
          periodEnd: "2026-09-10T06:00:00.000Z",
          grossAmount: "499.00",
          discountAmount: "0",
          notes: null,
          createdAt: "2026-08-10T18:05:00.000Z",
          voidedAt: "2026-08-12T15:00:00.000Z",
          voidReason: "transferencia rebotada",
        },
      ],
      activeDiscount: null,
      timezone: "America/Mexico_City",
      modules: [],
    });
    await renderAdmin(true);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Acme" }));
    await screen.findByTestId("tenant-detail");

    // Sin elegir un pago, ni las notas ni el motivo están a la vista.
    expect(screen.queryByText(/transfirió 399/)).not.toBeInTheDocument();
    expect(screen.queryByText("transferencia rebotada")).not.toBeInTheDocument();
    expect(screen.queryByTestId("payment-detail")).not.toBeInTheDocument();

    const [verReal, verAnulado] = screen.getAllByRole("button", { name: /^Ver pago del/ }) as [
      HTMLElement,
      HTMLElement,
    ];
    await user.click(verAnulado);
    const detalle = screen.getByTestId("payment-detail");
    expect(detalle).toHaveFocus();
    expect(within(detalle).getByText("transferencia rebotada")).toBeInTheDocument();
    // Cuándo se anuló, en el calendario del negocio.
    expect(within(detalle).getByText(/12\/8\/2026/)).toBeInTheDocument();
    expect(within(detalle).queryByText(/transfirió 399/)).not.toBeInTheDocument();

    // Elegir otro pago cambia el detalle: solo ESE pago, nunca los dos.
    await user.click(verReal);
    const otro = screen.getByTestId("payment-detail");
    expect(within(otro).getByText(/transfirió 399/)).toBeInTheDocument();
    expect(within(otro).queryByText("transferencia rebotada")).not.toBeInTheDocument();
    // El cargo del plan y el descuento, además del monto recibido.
    expect(within(otro).getByText("$499.00")).toBeInTheDocument();
    expect(within(otro).getByText("$100.00")).toBeInTheDocument();
  });
});

/**
 * Carlos (2026-09-02): el backoffice va a crecer. En el menú es un grupo
 * propio, «Backoffice», al nivel de Catálogo, Movimientos, Punto de venta y
 * Sistema, y «Cobros» es su primer elemento — también el título de la página.
 */
describe("el menú tiene su grupo Backoffice", () => {
  it("el grupo «Backoffice» contiene «Cobros», y la página se titula así", async () => {
    await renderAdmin(true);

    const grupo = await screen.findByRole("group", { name: "Backoffice" });
    expect(within(grupo).getByRole("link", { name: "Cobros" })).toHaveAttribute(
      "href",
      "/admin/billing",
    );
    // Un listado como los demás (Carlos, 2026-10-22): el título es el de la
    // PÁGINA y la tabla no vive dentro de una tarjeta.
    const titulo = await screen.findByRole("heading", { level: 1, name: "Cobros" });
    expect(titulo.closest("[data-slot=card]")).toBeNull();
    expect(screen.getByRole("table").closest("[data-slot=card]")).toBeNull();
    expect(screen.queryByText("Backoffice de cobros")).not.toBeInTheDocument();
  });

  /**
   * Carlos (2026-09-04): quien administra la plataforma entra a ver
   * negocios, no a vender. El grupo va ANTES de «Catálogo» y «Negocios» es
   * su primer enlace; «Cobros» va debajo.
   *
   * F11-SITE-LEAD-08/09: «Prospectos del sitio» y «Números del sitio» se
   * suman al final del mismo grupo — el sitio público es backoffice también.
   */
  it("va antes de «Catálogos», con «Negocios» arriba y «Cobros» abajo", async () => {
    await renderAdmin(true, ["tenants:manage", "products:read"]);

    const backoffice = await screen.findByRole("group", { name: "Backoffice" });
    const catalogo = screen.getByRole("group", { name: "Catálogos" });
    expect(
      backoffice.compareDocumentPosition(catalogo) & Node.DOCUMENT_POSITION_FOLLOWING,
      "el grupo Backoffice debe ir antes que Catálogos",
    ).toBeTruthy();
    expect(
      within(backoffice)
        .getAllByRole("link")
        .map((link) => link.getAttribute("aria-label")),
    ).toEqual(["Negocios", "Cobros", "Prospectos del sitio", "Números del sitio"]);
  });
});

/**
 * F10-RESTO-CUENTAS — «Registrar pago» es un formulario de varios campos: un
 * clic fuera o un Escape no lo cierran, solo la X (Carlos, 2026-12-01).
 */
describe("«Registrar pago» solo se cierra con la X (F10-RESTO-CUENTAS)", () => {
  it("ni el clic fuera ni Escape lo cierran; la X sí", async () => {
    await renderAdmin(true);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Registrar pago" }));
    await screen.findByTestId("expected-charge");

    await user.click(screen.getByTestId("dialog-backdrop"));
    await user.keyboard("{Escape}");
    const abierto = screen.getByRole("dialog");
    expect(abierto).toBeInTheDocument();

    await user.click(within(abierto).getByRole("button", { name: "Cerrar" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});
