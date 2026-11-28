import type { SaleChannel } from "@sellpoint/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { createI18n } from "@/i18n";
import * as posApi from "@/lib/pos/api";
import { createQueryClient } from "@/lib/query-client";
import type { AuthUser } from "@/stores/auth.store";
import { buildAuthUser } from "@/test/auth-fixture";
import { buildTenantBlock } from "@/test/tenant-fixture";
import { SaleChannelsSettings } from "./sale-channels-settings";

vi.mock("@/lib/pos/api", () => ({
  listSaleChannels: vi.fn(),
  createSaleChannel: vi.fn(),
  updateSaleChannel: vi.fn(),
  deleteSaleChannel: vi.fn(),
}));
const mocked = vi.mocked(posApi);

/**
 * F10-CHANNEL-08 — la tarjeta «Canales de venta» en Mi perfil: solo con
 * `tenants:manage`; lista el catálogo, da de alta (también desde una
 * sugerencia del país), edita, desactiva y borra; el 409 del API se muestra
 * con su mensaje.
 */
const user = (permissions: string[]): AuthUser =>
  buildAuthUser({ permissions, tenant: buildTenantBlock({ country: "MX" }) });

const canal = (extra: Partial<SaleChannel> = {}): SaleChannel => ({
  id: "c-1",
  name: "Mostrador",
  kind: "counter",
  defaultPaymentMethod: null,
  isDefault: true,
  isActive: true,
  sortOrder: 10,
  ...extra,
});

const catalogo = (): SaleChannel[] => [
  canal(),
  canal({
    id: "c-2",
    name: "Uber Eats",
    kind: "delivery_app",
    defaultPaymentMethod: "transfer",
    isDefault: false,
    sortOrder: 20,
  }),
];

function renderCard(u: AuthUser) {
  return render(
    <I18nextProvider i18n={createI18n()}>
      <QueryClientProvider client={createQueryClient()}>
        <SaleChannelsSettings user={u} />
      </QueryClientProvider>
    </I18nextProvider>,
  );
}

const fila = (nombre: string) => screen.getByRole("row", { name: new RegExp(nombre) });

beforeEach(() => {
  vi.clearAllMocks();
  mocked.listSaleChannels.mockResolvedValue(catalogo());
  mocked.createSaleChannel.mockImplementation(async (input) =>
    canal({
      id: "c-9",
      isDefault: false,
      ...input,
      defaultPaymentMethod: input.defaultPaymentMethod ?? null,
    }),
  );
  mocked.updateSaleChannel.mockImplementation(async (id, input) => ({
    ...(catalogo().find((c) => c.id === id) as SaleChannel),
    ...input,
  }));
  mocked.deleteSaleChannel.mockResolvedValue(undefined);
});

describe("Canales de venta en Mi perfil (F10-CHANNEL-08)", () => {
  it("sin `tenants:manage` la tarjeta no se pinta ni pide el catálogo", () => {
    const { container } = renderCard(user(["pos:sell"]));

    expect(container).toBeEmptyDOMElement();
    expect(mocked.listSaleChannels).not.toHaveBeenCalled();
  });

  it("lista los canales con su tipo, su pago por omisión y su estado", async () => {
    renderCard(user(["tenants:manage"]));

    const mostrador = await screen.findByRole("row", { name: /Mostrador/ });
    expect(within(mostrador).getByText("Por omisión")).toBeInTheDocument();
    expect(within(mostrador).getByText("Activo")).toBeInTheDocument();
    const uber = fila("Uber Eats");
    expect(within(uber).getByText("Aplicación de reparto")).toBeInTheDocument();
    expect(within(uber).getByText("Transferencia")).toBeInTheDocument();
  });

  it("da de alta un canal con su nombre, tipo, pago por omisión y si es el por omisión", async () => {
    const u = userEvent.setup();
    renderCard(user(["tenants:manage"]));
    await screen.findByRole("row", { name: /Mostrador/ });

    await u.click(screen.getByRole("button", { name: "Agregar canal" }));
    const form = screen.getByRole("form", { name: "Nuevo canal" });
    await u.type(within(form).getByLabelText("Nombre"), "  Para llevar ");
    await u.selectOptions(within(form).getByLabelText("Tipo"), "takeout");
    await u.selectOptions(within(form).getByLabelText("Método de pago por omisión"), "cash");
    await u.click(within(form).getByLabelText("Usar por omisión"));
    await u.click(within(form).getByRole("button", { name: "Guardar" }));

    await waitFor(() =>
      expect(mocked.createSaleChannel).toHaveBeenCalledWith({
        name: "Para llevar",
        kind: "takeout",
        defaultPaymentMethod: "cash",
        isDefault: true,
        isActive: true,
      }),
    );
    expect(await screen.findByText("Guardamos el canal Para llevar.")).toBeInTheDocument();
  });

  it("una sugerencia del país llena el formulario; las que ya existen no se ofrecen", async () => {
    const u = userEvent.setup();
    renderCard(user(["tenants:manage"]));
    await screen.findByRole("row", { name: /Mostrador/ });

    await u.click(screen.getByRole("button", { name: "Agregar canal" }));
    const form = screen.getByRole("form", { name: "Nuevo canal" });
    const sugerencias = within(form).getByRole("group", { name: "Sugerencias" });
    expect(within(sugerencias).queryByRole("button", { name: "Uber Eats" })).toBeNull();
    expect(within(sugerencias).queryByRole("button", { name: "Mostrador" })).toBeNull();

    await u.click(within(sugerencias).getByRole("button", { name: "Rappi" }));

    expect(within(form).getByLabelText("Nombre")).toHaveValue("Rappi");
    expect(within(form).getByLabelText("Tipo")).toHaveValue("delivery_app");
    expect(within(form).getByLabelText("Método de pago por omisión")).toHaveValue("transfer");
  });

  it("una sugerencia genérica se oculta por su TIPO, no por su nombre (Carlos, 2026-11-28)", async () => {
    const u = userEvent.setup();
    mocked.listSaleChannels.mockResolvedValue([
      ...catalogo(),
      canal({ id: "c-3", name: "Barra", kind: "dine_in", isDefault: false, sortOrder: 30 }),
    ]);
    renderCard(user(["tenants:manage"]));
    await screen.findByRole("row", { name: /Barra/ });

    await u.click(screen.getByRole("button", { name: "Agregar canal" }));
    const sugerencias = within(screen.getByRole("form", { name: "Nuevo canal" })).getByRole(
      "group",
      { name: "Sugerencias" },
    );

    expect(within(sugerencias).queryByRole("button", { name: "En mesa" })).toBeNull();
    expect(within(sugerencias).getByRole("button", { name: "Para llevar" })).toBeInTheDocument();
  });

  it("sin nombre no se manda nada y se dice por qué", async () => {
    const u = userEvent.setup();
    renderCard(user(["tenants:manage"]));
    await screen.findByRole("row", { name: /Mostrador/ });

    await u.click(screen.getByRole("button", { name: "Agregar canal" }));
    const form = screen.getByRole("form", { name: "Nuevo canal" });
    await u.click(within(form).getByRole("button", { name: "Guardar" }));

    expect(within(form).getByText("Escribe el nombre del canal.")).toBeInTheDocument();
    expect(mocked.createSaleChannel).not.toHaveBeenCalled();
  });

  it("edita un canal con el formulario lleno con lo suyo", async () => {
    const u = userEvent.setup();
    renderCard(user(["tenants:manage"]));
    const uber = await screen.findByRole("row", { name: /Uber Eats/ });

    await u.click(within(uber).getByRole("button", { name: "Editar" }));
    const form = screen.getByRole("form", { name: "Editar canal" });
    expect(within(form).getByLabelText("Nombre")).toHaveValue("Uber Eats");
    expect(within(form).getByLabelText("Método de pago por omisión")).toHaveValue("transfer");
    await u.clear(within(form).getByLabelText("Nombre"));
    await u.type(within(form).getByLabelText("Nombre"), "Uber Eats Centro");
    await u.click(within(form).getByRole("button", { name: "Guardar" }));

    await waitFor(() =>
      expect(mocked.updateSaleChannel).toHaveBeenCalledWith("c-2", {
        name: "Uber Eats Centro",
        kind: "delivery_app",
        defaultPaymentMethod: "transfer",
        isDefault: false,
        isActive: true,
      }),
    );
  });

  it("desactiva un canal desde su renglón", async () => {
    const u = userEvent.setup();
    renderCard(user(["tenants:manage"]));
    const uber = await screen.findByRole("row", { name: /Uber Eats/ });

    await u.click(within(uber).getByRole("button", { name: "Desactivar" }));

    await waitFor(() =>
      expect(mocked.updateSaleChannel).toHaveBeenCalledWith("c-2", { isActive: false }),
    );
  });

  it("el 409 de borrar un canal en uso se muestra con el mensaje del API", async () => {
    mocked.deleteSaleChannel.mockRejectedValue({
      statusCode: 409,
      code: "pos.channel_in_use",
      message: "Ese canal ya tiene ventas o cotizaciones y no se puede borrar.",
    });
    const u = userEvent.setup();
    renderCard(user(["tenants:manage"]));
    const mostrador = await screen.findByRole("row", { name: /Mostrador/ });

    await u.click(within(mostrador).getByRole("button", { name: "Eliminar" }));
    await u.click(screen.getByRole("button", { name: "Borrar" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Ese canal ya tiene ventas o cotizaciones y no se puede borrar.",
    );
    expect(mocked.deleteSaleChannel).toHaveBeenCalledWith("c-1");
  });

  it("sin canales, la tarjeta lo dice y ofrece agregar uno", async () => {
    mocked.listSaleChannels.mockResolvedValue([]);
    renderCard(user(["tenants:manage"]));

    expect(
      await screen.findByText(
        "Todavía no tienes canales de venta. Mientras no agregues uno, la caja cobra como siempre.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.getByRole("button", { name: "Agregar canal" })).toBeInTheDocument();
  });
});
