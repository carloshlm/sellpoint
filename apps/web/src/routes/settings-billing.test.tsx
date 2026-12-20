import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { createI18n } from "@/i18n";
import * as billingApi from "@/lib/billing/api";
import { createQueryClient } from "@/lib/query-client";
import { routeTree } from "@/routeTree.gen";
import { type AuthUser, useAuthStore } from "@/stores/auth.store";
import { buildAuthUser } from "@/test/auth-fixture";
import { expectRowActionsColumn } from "@/test/row-actions";
import { SUBSCRIPTION_PLUS } from "@/test/subscription-fixture";

vi.mock("@/lib/billing/api", async (importOriginal) => ({
  ...(await importOriginal<typeof billingApi>()),
  getMyBilling: vi.fn(),
  getPlans: vi.fn().mockResolvedValue([]),
  requestPlan: vi.fn(),
}));
const mockedMyBilling = vi.mocked(billingApi.getMyBilling);
const mockedRequestPlan = vi.mocked(billingApi.requestPlan);

/** F7-WEB-09 — "Mi plan": estado del ciclo + historial, solo tenants:manage. */
const demoUser = (
  permissions: string[],
  subscription: Partial<AuthUser["subscription"]> = {},
): AuthUser =>
  buildAuthUser({
    permissions,
    subscription: { ...SUBSCRIPTION_PLUS, status: "active", planName: "Plus", ...subscription },
  });

/** El router del render actual, para poder navegar DENTRO de un test. */
let routerActual: { navigate: (opts: unknown) => Promise<void> } | null = null;

async function renderBilling(
  permissions: string[],
  subscription: Partial<AuthUser["subscription"]> = {},
  ruta = "/settings/billing",
) {
  useAuthStore.getState().setAuth("jwt", demoUser(permissions, subscription));
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [ruta] }),
  });
  await router.load();
  routerActual = router as unknown as typeof routerActual;
  render(
    <I18nextProvider i18n={createI18n()}>
      <QueryClientProvider client={createQueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </I18nextProvider>,
  );
}

afterEach(() => {
  useAuthStore.getState().clearAuth();
});

/** Una respuesta de `GET /billing/me` sin pagos: lo mínimo para pintar la pantalla. */
const billingVacio = () => ({
  subscription: {
    status: "active" as const,
    billingCycle: "monthly" as const,
    dueAt: "2026-09-06T06:00:00.000Z",
    trialEndsAt: null,
    customPrice: null,
    plan: { code: "plus", name: "Plus" },
  },
  payments: [],
  activeDiscount: null,
  timezone: "America/Mexico_City",
  modules: [],
});

describe("Mi plan /settings/billing (F7-WEB-09)", () => {
  it("muestra el plan, el vencimiento y el historial de pagos propio", async () => {
    mockedMyBilling.mockResolvedValue({
      subscription: {
        status: "active",
        billingCycle: "monthly",
        dueAt: "2026-09-06T06:00:00.000Z",
        trialEndsAt: null,
        customPrice: null,
        plan: { code: "plus", name: "Plus" },
      },
      payments: [
        {
          id: "pay-1",
          paidAt: "2026-08-05T18:00:00.000Z",
          amount: "499.00",
          currency: "MXN",
          method: "transfer",
          billingCycle: "monthly",
          planCode: "plus",
          status: "recorded",
          periodStart: "2026-08-05T18:00:00.000Z",
          periodEnd: "2026-09-06T06:00:00.000Z",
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

    await renderBilling(["tenants:manage"]);

    expect(await screen.findByTestId("my-plan")).toBeInTheDocument();
    expect(screen.getByText(/Plus/)).toBeInTheDocument();
    expect(await screen.findByText(/Transferencia/)).toBeInTheDocument();
    expect(screen.getByText(/\$499\.00/)).toBeInTheDocument();
  });

  // Carlos (2026-11-01): toda columna de acciones lleva su título.
  it("el historial de pagos titula «Acciones» la columna de «Ver»", async () => {
    mockedMyBilling.mockResolvedValue({
      subscription: {
        status: "active",
        billingCycle: "monthly",
        dueAt: "2026-09-06T06:00:00.000Z",
        trialEndsAt: null,
        customPrice: null,
        plan: { code: "plus", name: "Plus" },
      },
      payments: [
        {
          id: "pay-1",
          paidAt: "2026-08-05T18:00:00.000Z",
          amount: "499.00",
          currency: "MXN",
          method: "transfer",
          billingCycle: "monthly",
          planCode: "plus",
          status: "recorded",
          periodStart: "2026-08-05T18:00:00.000Z",
          periodEnd: "2026-09-06T06:00:00.000Z",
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
    await renderBilling(["tenants:manage"]);

    expectRowActionsColumn(await screen.findByRole("button", { name: /^Ver pago del/ }));
  });

  /**
   * F10-MANFIX-05c — el pago traía `planCode` en minúscula («plus») tal cual
   * lo guarda la base; la tabla y el detalle muestran el NOMBRE del plan
   * (`planName`, que ahora manda el API), no el código.
   */
  it("el pago muestra el NOMBRE del plan, no el código en minúscula", async () => {
    mockedMyBilling.mockResolvedValue({
      subscription: {
        status: "active",
        billingCycle: "monthly",
        dueAt: "2026-09-06T06:00:00.000Z",
        trialEndsAt: null,
        customPrice: null,
        plan: { code: "plus", name: "Plus" },
      },
      payments: [
        {
          id: "pay-1",
          paidAt: "2026-08-05T18:00:00.000Z",
          amount: "499.00",
          currency: "MXN",
          method: "transfer",
          billingCycle: "monthly",
          planCode: "plus",
          planName: "Plus",
          status: "recorded",
          periodStart: "2026-08-05T18:00:00.000Z",
          periodEnd: "2026-09-06T06:00:00.000Z",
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

    await renderBilling(["tenants:manage"]);
    const user = userEvent.setup();

    const tabla = await screen.findByRole("table");
    expect(within(tabla).getByText("Plus")).toBeInTheDocument();
    expect(within(tabla).queryByText("plus")).not.toBeInTheDocument();

    await user.click(within(tabla).getByRole("button", { name: /^Ver/ }));
    const detalle = await screen.findByTestId("payment-detail");
    expect(within(detalle).getByText("Plus")).toBeInTheDocument();
  });

  /**
   * F9-PLANMOD-06 — la tarjeta «Módulos» dice de dónde viene cada uno: los
   * que el plan contratado incluye y los pactados a la medida. Sin módulos
   * no se pinta.
   */
  it("Módulos: un Plus con Recepción pactada distingue lo incluido de lo pactado", async () => {
    mockedMyBilling.mockResolvedValue(billingVacio());
    await renderBilling(["tenants:manage"], { modules: ["reception", "purchases", "expenses"] });

    const tarjeta = await screen.findByTestId("my-modules");
    expect(within(tarjeta).getByTestId("my-module-purchases")).toHaveTextContent(
      "ComprasIncluido en tu plan Plus",
    );
    expect(within(tarjeta).getByTestId("my-module-expenses")).toHaveTextContent("Gastos");
    expect(within(tarjeta).getByTestId("my-module-reception")).toHaveTextContent(
      "RecepciónActivado a la medida",
    );
  });

  it("Módulos: un Basic con Compras pactada la muestra a la medida y Gastos incluido", async () => {
    mockedMyBilling.mockResolvedValue(billingVacio());
    await renderBilling(["tenants:manage"], {
      planCode: "basic",
      planName: "Basic",
      modules: ["purchases", "expenses"],
    });

    const tarjeta = await screen.findByTestId("my-modules");
    expect(within(tarjeta).getByTestId("my-module-purchases")).toHaveTextContent(
      "Activado a la medida",
    );
    expect(within(tarjeta).getByTestId("my-module-expenses")).toHaveTextContent(
      "Incluido en tu plan Basic",
    );
  });

  it("Módulos: sin módulos la tarjeta no existe", async () => {
    mockedMyBilling.mockResolvedValue(billingVacio());
    await renderBilling(["tenants:manage"], { modules: [] });

    expect(await screen.findByTestId("my-plan")).toBeInTheDocument();
    expect(screen.queryByTestId("my-modules")).not.toBeInTheDocument();
  });

  /**
   * Carlos (2026-08-29): «cuando un cliente ve sus pagos, ¿puedes poner el
   * período que cubre cada pago? También el monto recibido y el descuento».
   *
   * Es la pregunta que trae al cliente a esta pantalla: no "cuánto pagué"
   * sino "hasta cuándo tengo pagado". Y con la regla del cuadre, el monto
   * mostrado ES el recibido — por eso no hace falta una columna aparte.
   */
  it("cada pago muestra el período que cubrió y su descuento", async () => {
    mockedMyBilling.mockResolvedValue({
      subscription: {
        status: "active",
        billingCycle: "monthly",
        dueAt: "2026-09-06T06:00:00.000Z",
        trialEndsAt: null,
        customPrice: null,
        plan: { code: "plus", name: "Plus" },
      },
      payments: [
        {
          id: "pay-1",
          paidAt: "2026-08-05T18:00:00.000Z",
          amount: "300.00",
          currency: "MXN",
          method: "transfer",
          billingCycle: "monthly",
          planCode: "plus",
          status: "recorded",
          periodStart: "2026-08-05T18:00:00.000Z",
          periodEnd: "2026-09-06T06:00:00.000Z",
          grossAmount: "499.00",
          discountAmount: "199.00",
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

    await renderBilling(["tenants:manage"]);

    // Misma tabla que el backoffice (Carlos, 2026-09-02): el pago real en
    // verde, el descuento en su caja amarilla, y el período con el fin como
    // límite ABIERTO: cubrió hasta el 5-sep.
    const fila = (await screen.findByText("$300.00")).closest("tr") as HTMLElement;
    expect(fila).toHaveClass("bg-success-soft");
    expect(within(fila).getByText(/5\/8\/2026 — 5\/9\/2026/)).toBeInTheDocument();
    expect(screen.getByText("$199.00")).toHaveClass("bg-warning-soft");
  });

  /**
   * Carlos (2026-09-02): del lado del cliente, el mismo estilo que en el
   * backoffice — anulados tenues — y un «Ver» que abre abajo el detalle del
   * pago, con el motivo de la anulación si la hubo.
   */
  it("anulado tachado, y «Ver» abre abajo el detalle de ese pago", async () => {
    mockedMyBilling.mockResolvedValue({
      subscription: {
        status: "active",
        billingCycle: "monthly",
        dueAt: "2026-09-06T06:00:00.000Z",
        trialEndsAt: null,
        customPrice: null,
        plan: { code: "plus", name: "Plus" },
      },
      payments: [
        {
          id: "pay-1",
          paidAt: "2026-08-05T18:00:00.000Z",
          amount: "499.00",
          currency: "MXN",
          method: "transfer",
          billingCycle: "monthly",
          planCode: "plus",
          status: "recorded",
          periodStart: "2026-08-05T18:00:00.000Z",
          periodEnd: "2026-09-06T06:00:00.000Z",
          grossAmount: "499.00",
          discountAmount: "0",
          notes: null,
          createdAt: "2026-08-05T18:05:00.000Z",
          voidedAt: null,
          voidReason: null,
        },
        {
          id: "pay-0",
          paidAt: "2026-07-05T18:00:00.000Z",
          amount: "499.00",
          currency: "MXN",
          method: "cash",
          billingCycle: "monthly",
          planCode: "plus",
          status: "voided",
          periodStart: "2026-07-05T18:00:00.000Z",
          periodEnd: "2026-08-06T06:00:00.000Z",
          grossAmount: "499.00",
          discountAmount: "0",
          notes: null,
          createdAt: "2026-07-05T18:05:00.000Z",
          voidedAt: "2026-07-07T15:00:00.000Z",
          voidReason: "transferencia rebotada",
        },
      ],
      activeDiscount: null,
      timezone: "America/Mexico_City",
      modules: [],
    });

    await renderBilling(["tenants:manage"]);
    const user = userEvent.setup();

    const anulado = (await screen.findByText("Efectivo")).closest("tr") as HTMLElement;
    // Tachado y en gris, con el «Ver» igual de vivo que en la fila real.
    expect(anulado.className).not.toMatch(/opacity-/);
    expect(screen.getByText("Efectivo")).toHaveClass("line-through");
    const real = screen.getByText("Transferencia").closest("tr") as HTMLElement;
    expect(within(anulado).getByRole("button", { name: /^Ver pago del/ }).className).toBe(
      within(real).getByRole("button", { name: /^Ver pago del/ }).className,
    );
    expect(screen.queryByTestId("payment-detail")).not.toBeInTheDocument();

    await user.click(within(anulado).getByRole("button", { name: /^Ver pago del/ }));
    const detalle = screen.getByTestId("payment-detail");
    expect(detalle).toHaveFocus();
    expect(within(detalle).getByText("transferencia rebotada")).toBeInTheDocument();
    expect(within(detalle).getByText(/7\/7\/2026/)).toBeInTheDocument();
  });

  /**
   * Carlos vio "Próximo pago: 26/8/2026" sobre una fecha que YA venció
   * (2026-08-29). Llamarle "próximo" a algo que pasó le miente al cliente
   * sobre su propia situación justo en la pantalla del cobro.
   */
  it("con el pago vencido dice que venció, no «próximo pago»", async () => {
    mockedMyBilling.mockResolvedValue({
      subscription: {
        status: "active",
        billingCycle: "monthly",
        dueAt: "2026-08-27T06:00:00.000Z",
        trialEndsAt: null,
        customPrice: null,
        plan: { code: "plus", name: "Plus" },
      },
      payments: [],
      activeDiscount: null,
      timezone: "America/Mexico_City",
      modules: [],
    });

    await renderBilling(["tenants:manage"], { overdue: true, status: "active" });

    expect(await screen.findByText(/Venció el 26\/8\/2026/)).toBeInTheDocument();
    expect(screen.queryByText(/Próximo pago/)).not.toBeInTheDocument();
  });

  /**
   * Cuenta interna (2026-12-20): no vence. Su fila puede traer una fecha de
   * pago guardada, pero «Mi plan» no la muestra ni dice «próximo pago».
   */
  it("una cuenta interna dice «Cuenta interna, sin vencimiento» y no muestra fecha de pago", async () => {
    mockedMyBilling.mockResolvedValue({ ...billingVacio(), internal: true });

    await renderBilling(["tenants:manage"], { status: "active", daysLeft: null });

    expect(await screen.findByText(/Cuenta interna, sin vencimiento/)).toBeInTheDocument();
    expect(screen.queryByText(/Próximo pago/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Activ/)).not.toBeInTheDocument();
  });

  /**
   * F7-CONTACT (Carlos, 2026-09-05): al final de «Mi plan», «Escríbenos para
   * activar tu plan». Menos de 10 caracteres no se manda; al enviar, el
   * agradecimiento queda en pantalla y el campo se vacía.
   */
  it("«Escríbenos para activar tu plan» manda el mensaje y agradece", async () => {
    mockedMyBilling.mockResolvedValue({
      subscription: {
        status: "active",
        billingCycle: "monthly",
        dueAt: "2026-09-06T06:00:00.000Z",
        trialEndsAt: null,
        customPrice: null,
        plan: { code: "plus", name: "Plus" },
      },
      payments: [],
      activeDiscount: null,
    } as unknown as billingApi.MyBilling);
    mockedRequestPlan.mockResolvedValue({ sent: true });
    await renderBilling(["tenants:manage"]);
    const user = userEvent.setup();

    const tarjeta = await screen.findByTestId("plan-contact");
    expect(within(tarjeta).getByText("Escríbenos para activar tu plan")).toBeInTheDocument();
    const boton = within(tarjeta).getByRole("button", { name: "Enviar" });
    expect(boton).toBeDisabled();
    const campo = within(tarjeta).getByLabelText("Tu mensaje");
    await user.type(campo, "corto");
    expect(boton).toBeDisabled();
    await user.type(campo, " pero ya no tanto");
    expect(boton).toBeEnabled();
    await user.click(boton);

    await waitFor(() => expect(mockedRequestPlan).toHaveBeenCalledWith("corto pero ya no tanto"));
    expect(
      await within(tarjeta).findByText(/Gracias por escribirnos! Pronto nos comunicaremos/),
    ).toBeInTheDocument();
    expect(campo).toHaveValue("");
  });

  it("sin tenants:manage la pantalla NO existe", async () => {
    mockedMyBilling.mockResolvedValue({
      subscription: {
        status: "active",
        billingCycle: null,
        dueAt: null,
        trialEndsAt: null,
        customPrice: null,
        plan: { code: "plus", name: "Plus" },
      },
      payments: [],
      activeDiscount: null,
      timezone: "America/Mexico_City",
      modules: [],
    });
    await renderBilling(["products:read"]);

    expect(screen.queryByTestId("my-plan")).not.toBeInTheDocument();
  });
});

/**
 * F7-CONTACT-02 (Carlos, 2026-09-07) — desde los planes, «escríbenos» tiene que
 * dejar a la persona escribiendo, no buscando dónde. Y si vino por un plan
 * concreto, el mensaje llega ESCRITO: el clic ya dijo cuál le interesa, pedirle
 * que lo repita a mano es cobrarle dos veces la misma información.
 */
describe("del plan al mensaje (F7-CONTACT-02)", () => {
  beforeEach(() => {
    mockedMyBilling.mockResolvedValue({
      subscription: SUBSCRIPTION_PLUS,
      payments: [],
      activeDiscount: null,
    } as unknown as billingApi.MyBilling);
    mockedRequestPlan.mockResolvedValue({ sent: true });
  });

  it("llegar con un plan en la URL deja el mensaje escrito y el cursor puesto", async () => {
    await renderBilling(["tenants:manage"], {}, "/settings/billing?interes=pro");

    const campo = await screen.findByLabelText("Tu mensaje");
    expect(campo).toHaveValue("Me interesa el plan Pro. ¿Me ayudan a activarlo?");
    // El foco: quien hizo clic en «Me interesa» ya está escribiendo.
    await waitFor(() => expect(campo).toHaveFocus());
    // Y con el mensaje puesto, Enviar ya está habilitado: un solo clic más.
    expect(screen.getByRole("button", { name: "Enviar" })).toBeEnabled();
  });

  it("sin plan en la URL, el formulario queda vacío y sin robar el foco", async () => {
    await renderBilling(["tenants:manage"]);

    const campo = await screen.findByLabelText("Tu mensaje");
    expect(campo).toHaveValue("");
    expect(campo).not.toHaveFocus();
  });

  it("YA estando en la pantalla, elegir un plan reescribe el mensaje (no solo al entrar)", async () => {
    // El caso que los tests de arriba NO cubrían y el navegador sí: quien ya
    // está en «Mi plan» abre el modal, elige un plan y vuelve. El componente no
    // se vuelve a montar —solo cambia el search param—, así que un estado
    // inicial calculado una vez dejaba el mensaje vacío.
    await renderBilling(["tenants:manage"]);
    const campo = await screen.findByLabelText("Tu mensaje");
    expect(campo).toHaveValue("");

    await act(async () => {
      await routerActual?.navigate({ to: "/settings/billing", search: { interes: "premium" } });
    });

    await waitFor(() =>
      expect(campo).toHaveValue("Me interesa el plan Premium. ¿Me ayudan a activarlo?"),
    );
  });

  it("un plan que no existe no escribe nada raro: se ignora", async () => {
    await renderBilling(["tenants:manage"], {}, "/settings/billing?interes=inventado");

    const campo = await screen.findByLabelText("Tu mensaje");
    expect(campo).toHaveValue("");
  });
});
