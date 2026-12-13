import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { createI18n } from "@/i18n";
import type { ApiError } from "@/lib/api";
import { createQueryClient } from "@/lib/query-client";
import * as tenantApi from "@/lib/tenant/api";
import type { AuthUser } from "@/stores/auth.store";
import { buildAuthUser } from "@/test/auth-fixture";
import { SUBSCRIPTION_PLUS } from "@/test/subscription-fixture";
import { buildTenantBlock } from "@/test/tenant-fixture";
import { VariantsSettings } from "./variants-settings";

vi.mock("@/lib/tenant/api", async (importOriginal) => ({
  ...(await importOriginal<typeof tenantApi>()),
  updateMyTenant: vi.fn(),
}));
vi.mock("@/lib/auth/session-resync", () => ({
  resyncSession: vi.fn().mockResolvedValue(undefined),
}));
const mockedUpdateTenant = vi.mocked(tenantApi.updateMyTenant);

const INTERRUPTOR = "Usar modelos con tallas y colores";
const DUENA = ["tenants:manage", "products:read", "products:manage"];

const usuario = (opts: {
  permissions?: string[];
  modules?: AuthUser["subscription"]["modules"];
  usesVariants?: boolean;
  businessType?: AuthUser["tenant"]["businessType"];
  writeAccess?: boolean;
}): AuthUser =>
  buildAuthUser({
    permissions: opts.permissions ?? DUENA,
    tenant: buildTenantBlock({
      usesVariants: opts.usesVariants ?? false,
      businessType: opts.businessType === undefined ? "clothing" : opts.businessType,
    }),
    subscription: {
      ...SUBSCRIPTION_PLUS,
      modules: opts.modules ?? ["variants"],
      writeAccess: opts.writeAccess ?? true,
    },
  });

function renderCard(user: AuthUser) {
  return render(
    <I18nextProvider i18n={createI18n()}>
      <QueryClientProvider client={createQueryClient()}>
        <VariantsSettings user={user} />
      </QueryClientProvider>
    </I18nextProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockedUpdateTenant.mockImplementation(async (input) =>
    buildTenantBlock({ usesVariants: input.usesVariants ?? false }),
  );
});

/**
 * F10-VARIANT-08 — la tarjeta «Modelos con tallas y colores» en Mi perfil,
 * «como las mesas»: el módulo viaja con el plan Plus y nace apagado. Se le
 * ofrece a un tipo con el rasgo `sellsVariants` («Ropa y calzado»,
 * «Ferretería», «Cosméticos y perfumería») o a quien ya lo tiene encendido; cambiar el tipo no apaga
 * nada.
 */
describe("La tarjeta «Modelos con tallas y colores» en Mi perfil (F10-VARIANT-08)", () => {
  it("una tienda de ropa con el módulo ve el interruptor apagado; encenderlo manda usesVariants", async () => {
    const u = userEvent.setup();
    renderCard(usuario({}));

    const tarjeta = screen.getByTestId("variants-settings");
    expect(within(tarjeta).getByText("Modelos con tallas y colores")).toBeInTheDocument();
    const interruptor = within(tarjeta).getByRole("checkbox", { name: INTERRUPTOR });
    expect(interruptor).not.toBeChecked();

    await u.click(interruptor);

    // El hook le pasa a `updateMyTenant` el contexto de React Query como segundo argumento.
    await waitFor(() =>
      expect(mockedUpdateTenant.mock.calls[0]?.[0]).toEqual({ usesVariants: true }),
    );
    expect(interruptor).toBeChecked();
  });

  it("una ferretería con el módulo también la ve", () => {
    renderCard(usuario({ businessType: "hardware" }));

    expect(screen.getByRole("checkbox", { name: INTERRUPTOR })).not.toBeChecked();
  });

  it("encendida, apagarla manda `false`", async () => {
    const u = userEvent.setup();
    renderCard(usuario({ usesVariants: true }));

    const interruptor = screen.getByRole("checkbox", { name: INTERRUPTOR });
    expect(interruptor).toBeChecked();
    await u.click(interruptor);

    await waitFor(() =>
      expect(mockedUpdateTenant.mock.calls[0]?.[0]).toEqual({ usesVariants: false }),
    );
  });

  it("si el API rechaza encenderlo, el interruptor regresa y se dice por qué", async () => {
    const u = userEvent.setup();
    const sinPlan: ApiError = {
      statusCode: 402,
      error: "Payment Required",
      code: "billing.module_not_enabled",
      message: "Tu plan no incluye este módulo.",
    };
    mockedUpdateTenant.mockRejectedValue(sinPlan);
    renderCard(usuario({}));

    const interruptor = screen.getByRole("checkbox", { name: INTERRUPTOR });
    await u.click(interruptor);

    expect(await screen.findByRole("alert")).toHaveTextContent(sinPlan.message);
    expect(interruptor).not.toBeChecked();
  });

  it("una farmacia en Plus con el módulo apagado no la ve", () => {
    const { container } = renderCard(usuario({ businessType: "pharmacy" }));

    expect(container).toBeEmptyDOMElement();
  });

  it("una farmacia que ya lo tiene encendido sigue viendo el interruptor", () => {
    renderCard(usuario({ businessType: "pharmacy", usesVariants: true }));

    expect(screen.getByRole("checkbox", { name: INTERRUPTOR })).toBeChecked();
  });

  it("un negocio sin tipo elegido no la ve mientras esté apagado", () => {
    const { container } = renderCard(usuario({ businessType: null }));

    expect(container).toBeEmptyDOMElement();
  });

  it("sin el módulo en el plan no se pinta, aunque sea una tienda de ropa", () => {
    const { container } = renderCard(usuario({ modules: [] }));

    expect(container).toBeEmptyDOMElement();
  });

  it("sin `tenants:manage` no se pinta: el interruptor es de quien administra", () => {
    const { container } = renderCard(usuario({ permissions: ["pos:sell", "products:read"] }));

    expect(container).toBeEmptyDOMElement();
  });

  it("con la suscripción en solo lectura se ve, pero no se cambia", () => {
    renderCard(usuario({ writeAccess: false }));

    expect(screen.getByRole("checkbox", { name: INTERRUPTOR })).toBeDisabled();
  });
});
