import { Logger } from "@nestjs/common";
import { TENANT_SELECT, type TenantRow, toTenantBlock } from "./tenant.types";

/**
 * F10-BIZTYPE-02 — el tipo de negocio viaja en el bloque del negocio. Lo que
 * guarda la base se lee con `businessTypeSchema`: un negocio sin tipo, o con
 * un código que ya no está en la lista, sale como `null` (sin tipo) y el
 * login sigue funcionando.
 */
function row(overrides: Partial<TenantRow> = {}): TenantRow {
  return {
    id: "tenant-1",
    name: "Acme",
    legalName: null,
    taxId: null,
    address: null,
    addressLine2: null,
    city: null,
    postalCode: null,
    phone: null,
    theme: null,
    timezone: "America/Mexico_City",
    currency: "MXN",
    templateChoice: null,
    onboarded: true,
    country: "MX",
    folioLanguage: "es",
    sellWithoutStock: false,
    usesLocations: false,
    posShowsStock: true,
    showsTipCalculator: false,
    usesPurchaseOrders: false,
    usesRestaurant: false,
    usesVariants: false,
    monthlySalesGoal: null,
    taxMode: "included",
    costTaxMode: "excluded",
    region: null,
    discountCodeSetAt: null,
    discountMaxPercent: null,
    ...overrides,
  };
}

describe("toTenantBlock — el tipo de negocio (F10-BIZTYPE-02)", () => {
  afterEach(() => jest.restoreAllMocks());

  it("un negocio sin tipo devuelve null", () => {
    expect(toTenantBlock(row({ businessType: null })).businessType).toBeNull();
    expect(toTenantBlock(row()).businessType).toBeNull();
  });

  it("un código de la lista general sale tal cual", () => {
    expect(toTenantBlock(row({ businessType: "restaurant" })).businessType).toBe("restaurant");
  });

  it("un valor que no está en la lista devuelve null, avisa en el log y no revienta", () => {
    const warn = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);

    const block = toTenantBlock(row({ businessType: "taqueria" }));

    expect(block.businessType).toBeNull();
    expect(block.name).toBe("Acme");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain("taqueria");
  });
});

/**
 * F10-VARIANT-08 — «Usar modelos con tallas y colores» viaja en el bloque del
 * negocio, como las mesas: el web decide con él qué ofrecer.
 */
describe("toTenantBlock — los modelos con variantes (F10-VARIANT-08)", () => {
  it("el bloque trae `usesVariants` tal como lo guarda la base, y el select lo pide", () => {
    expect(toTenantBlock(row()).usesVariants).toBe(false);
    expect(toTenantBlock(row({ usesVariants: true })).usesVariants).toBe(true);
    expect(TENANT_SELECT).toMatchObject({ usesVariants: true });
  });
});

/**
 * F10-BRANCHTAG — con más de una sucursal activa, la app nombra en cada
 * pantalla en cuál se está trabajando. Con una sola no hay cómo equivocarse.
 */
describe("toTenantBlock — varias sucursales (F10-BRANCHTAG)", () => {
  it("una sucursal, o ninguna, no son varias; dos sí", () => {
    expect(toTenantBlock(row()).hasMultipleWarehouses).toBe(false);
    expect(toTenantBlock(row({ _count: { warehouses: 1 } })).hasMultipleWarehouses).toBe(false);
    expect(toTenantBlock(row({ _count: { warehouses: 2 } })).hasMultipleWarehouses).toBe(true);
  });

  it("el select cuenta solo las activas", () => {
    expect(TENANT_SELECT._count).toEqual({
      select: { warehouses: { where: { isActive: true } } },
    });
  });
});
