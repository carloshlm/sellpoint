import fs from "node:fs";
import path from "node:path";
import type { I18nService } from "nestjs-i18n";
import { textoDelPdf } from "../../../test/e2e/support/pdf-text";
import {
  entitlementsDePruebas,
  negocioConSalon,
  type Producto,
  prismaDePruebas,
  producto,
  quotesDePruebas,
  type Salon,
  TODAS,
} from "../../../test/support/restaurant-scenario";
import type { PrismaService } from "../../infrastructure/prisma/prisma.service";
import { AuditService } from "../audit/audit.service";
import type { AuthUser } from "../auth/types/auth-user";
import { TicketService } from "../pos/ticket.service";
import { TicketSettingsService } from "../tenants/ticket-settings.service";
import { CheckTicketService } from "./check-ticket.service";
import { ChecksService } from "./checks.service";
import { joinTableSchema, openOrderSchema, orderRoundSchema, splitSchema } from "./dto/orders.dto";
import { JoinTablesService } from "./join-tables.service";
import { OrderLinesService } from "./order-lines.service";
import { OrdersService } from "./orders.service";
import { RestaurantSettingsService } from "./settings.service";

/**
 * Integration (Postgres real) — F9-RESTO-17: el papel de la cuenta antes de
 * pagar, impreso de verdad (se lee el TEXTO del PDF, no su estructura).
 *
 * Lo que fija:
 *  - en 58 y en 80 mm dice «*** CUENTA ***» y no «Cotización», la mesa, los
 *    renglones, el total y la leyenda de que el importe final es el del
 *    ticket de venta;
 *  - una sola cuenta no imprime «1 de 1»; con dos, la segunda dice «2 de 2»;
 *  - en inglés dice «*** BILL ***» y «Table»;
 *  - F10-RESTO-CUENTAS: con mesas unidas, debajo de la mesa dice «Unión de:
 *    Mesa 5, Mesa 6» (en inglés «Joined:»), solo mientras la cuenta de la
 *    mesa sigue abierta;
 *  - una cuenta a pagar de una sucursal fuera del alcance no existe (404).
 *
 * Los textos salen de los JSON de i18n del API, los mismos que usa la app.
 */

/** Las traducciones de verdad del API, con sus `{argumentos}`, sin levantar Nest. */
function i18nDeLosJson(): I18nService {
  const raiz = path.join(__dirname, "../../i18n");
  const textos: Record<string, Record<string, unknown>> = {};
  for (const lang of ["es", "en"]) {
    textos[lang] = {};
    for (const archivo of fs.readdirSync(path.join(raiz, lang))) {
      if (archivo.endsWith(".json")) {
        (textos[lang] as Record<string, unknown>)[archivo.replace(".json", "")] = JSON.parse(
          fs.readFileSync(path.join(raiz, lang, archivo), "utf8"),
        );
      }
    }
  }
  return {
    translate: (key: string, opciones: { lang: string; args?: Record<string, unknown> }) => {
      const valor = key
        .split(".")
        .reduce<unknown>(
          (nodo, parte) => (nodo as Record<string, unknown> | undefined)?.[parte],
          textos[opciones.lang],
        );
      return typeof valor !== "string"
        ? key
        : Object.entries(opciones.args ?? {}).reduce(
            (texto, [nombre, arg]) => texto.replace(`{${nombre}}`, String(arg)),
            valor,
          );
    },
  } as unknown as I18nService;
}

describe("CheckTicketService: el papel de la cuenta (F9-RESTO-17)", () => {
  let prisma: PrismaService;
  let orders: OrdersService;
  let lines: OrderLinesService;
  let checks: ChecksService;
  let papeles: CheckTicketService;
  let joins: JoinTablesService;

  let salon: Salon;
  let enchiladas: Producto;
  const META = { ip: "127.0.0.1", userAgent: "jest" };

  /** Una cuenta abierta con un platillo por persona, dividida como se pida. */
  const cuentaDividida = async (tableId: string, division: unknown) => {
    const cuenta = await orders.open(
      salon.duena,
      TODAS,
      openOrderSchema.parse({ tableId, guests: 2 }),
    );
    await lines.addRound(
      salon.duena,
      TODAS,
      cuenta.id,
      orderRoundSchema.parse({
        lines: [
          { productId: enchiladas.productId, quantity: 2, seat: 1 },
          { productId: enchiladas.productId, quantity: 1, seat: 2 },
        ],
      }),
    );
    return checks.split(salon.duena, TODAS, cuenta.id, splitSchema.parse(division), META);
  };

  const papel = async (checkId: string, width: "58mm" | "80mm", user: AuthUser = salon.duena) => {
    const archivo = await papeles.ticket(user, TODAS, checkId, width, user.locale);
    return { ...archivo, texto: textoDelPdf(archivo.body) };
  };

  beforeAll(async () => {
    prisma = await prismaDePruebas();
    const audit = new AuditService();
    const quotes = quotesDePruebas(prisma);
    orders = new OrdersService(prisma, entitlementsDePruebas(), audit);
    lines = new OrderLinesService(prisma, quotes, entitlementsDePruebas(), new AuditService());
    checks = new ChecksService(
      prisma,
      quotes,
      new RestaurantSettingsService(prisma, audit),
      entitlementsDePruebas(),
      audit,
    );
    papeles = new CheckTicketService(
      prisma,
      new TicketService(prisma, new TicketSettingsService(prisma, audit)),
      i18nDeLosJson(),
    );
    joins = new JoinTablesService(prisma, entitlementsDePruebas(), audit, i18nDeLosJson());
    salon = await negocioConSalon(prisma);
    enchiladas = await producto(prisma, salon, {
      name: "Enchiladas verdes",
      price: 95,
      stock: 100,
    });
  });

  afterAll(async () => {
    await prisma.onModuleDestroy();
  });

  it("en 58 y 80 mm dice «Cuenta», la mesa, los renglones, el total y su leyenda; una sola cuenta no dice «1 de 1»", async () => {
    const [unica] = (await cuentaDividida(salon.mesas[0], { mode: "single" })).checks;

    for (const width of ["58mm", "80mm"] as const) {
      const { texto, filename } = await papel(unica?.id ?? "", width);
      expect(filename).toBe(`${unica?.folio}.pdf`);
      expect(texto).toContain("*** CUENTA ***");
      expect(texto).not.toContain("COTIZACIÓN");
      expect(texto).toContain("MESA 1");
      expect(texto).toContain("Enchiladas verdes");
      expect(texto).toContain("285.00");
      expect(texto).toContain("El importe final es el del ticket de venta.");
      expect(texto).not.toContain("Precios de referencia");
      expect(texto).not.toContain("1 de 1");
    }
    const angosto = await papel(unica?.id ?? "", "58mm");
    const ancho = await papel(unica?.id ?? "", "80mm");
    expect(angosto.body.equals(ancho.body)).toBe(false);
  });

  it("dividida por persona, la segunda cuenta dice «Cuenta 2 de 2» y solo lo suyo", async () => {
    const [, segunda] = (await cuentaDividida(salon.mesas[1], { mode: "by_seat" })).checks;

    const { texto } = await papel(segunda?.id ?? "", "80mm");

    expect(texto).toContain("MESA 2");
    expect(texto).toContain("Cuenta");
    expect(texto).toContain("2 de 2");
    expect(texto).toContain("95.00");
    expect(texto).not.toContain("190.00");
  });

  it("en inglés dice «Bill» y «Table»", async () => {
    const [, segunda] = (await cuentaDividida(salon.mesas[2], { mode: "by_seat" })).checks;
    const enIngles: AuthUser = { ...salon.duena, locale: "en" };

    const { texto } = await papel(segunda?.id ?? "", "58mm", enIngles);

    expect(texto).toContain("*** BILL ***");
    expect(texto).toContain("TABLE 3");
    expect(texto).toContain("Bill");
    expect(texto).toContain("2 of 2");
    expect(texto).toContain("The final amount is the one on the sales receipt.");
    expect(texto).not.toContain("CUENTA");
  });

  it("con mesas unidas dice «Unión de:» debajo de la mesa y antes de la cuenta; en inglés, «Joined:»", async () => {
    const mesa = (name: string) =>
      prisma.withTenantContext(salon.tenantId, async (tx) => {
        const creada = await tx.restaurantTable.create({
          data: {
            tenantId: salon.tenantId,
            warehouseId: salon.centro,
            name,
            seats: 4,
            createdBy: salon.duena.userId,
          },
          select: { id: true },
        });
        return creada.id;
      });
    const principal = await mesa("Mesa 5");
    const unida = await mesa("Mesa 6");
    const abierta = await orders.open(
      salon.duena,
      TODAS,
      openOrderSchema.parse({ tableId: principal, guests: 2 }),
    );
    await joins.join(
      salon.duena,
      TODAS,
      abierta.id,
      joinTableSchema.parse({ tableId: unida }),
      META,
    );
    await lines.addRound(
      salon.duena,
      TODAS,
      abierta.id,
      orderRoundSchema.parse({
        lines: [
          { productId: enchiladas.productId, quantity: 1, seat: 1 },
          { productId: enchiladas.productId, quantity: 1, seat: 2 },
        ],
      }),
    );
    const [primera] = (
      await checks.split(
        salon.duena,
        TODAS,
        abierta.id,
        splitSchema.parse({ mode: "by_seat" }),
        META,
      )
    ).checks;

    const { texto } = await papel(primera?.id ?? "", "80mm");

    expect(texto).toContain("MESA 5");
    expect(texto).toContain("Unión de:");
    expect(texto).toContain("Mesa 5, Mesa 6");
    expect(texto.indexOf("MESA 5")).toBeLessThan(texto.indexOf("Unión de:"));
    expect(texto.indexOf("Mesa 5, Mesa 6")).toBeLessThan(texto.indexOf("1 de 2"));

    const enIngles = await papel(primera?.id ?? "", "58mm", { ...salon.duena, locale: "en" });
    expect(enIngles.texto).toContain("Joined:");
    expect(enIngles.texto).toContain("Mesa 5, Mesa 6");
  });

  it("con la cuenta de la mesa ya cerrada, el papel ya no dice «Unión de»: los punteros pueden mentir", async () => {
    const mesa = (name: string) =>
      prisma.withTenantContext(salon.tenantId, async (tx) => {
        const creada = await tx.restaurantTable.create({
          data: {
            tenantId: salon.tenantId,
            warehouseId: salon.centro,
            name,
            seats: 4,
            createdBy: salon.duena.userId,
          },
          select: { id: true },
        });
        return creada.id;
      });
    const principal = await mesa("Mesa 7");
    const unida = await mesa("Mesa 8");
    const abierta = await orders.open(
      salon.duena,
      TODAS,
      openOrderSchema.parse({ tableId: principal, guests: 1 }),
    );
    await joins.join(
      salon.duena,
      TODAS,
      abierta.id,
      joinTableSchema.parse({ tableId: unida }),
      META,
    );
    await lines.addRound(
      salon.duena,
      TODAS,
      abierta.id,
      orderRoundSchema.parse({ lines: [{ productId: enchiladas.productId, quantity: 1 }] }),
    );
    const [unica] = (
      await checks.split(
        salon.duena,
        TODAS,
        abierta.id,
        splitSchema.parse({ mode: "single" }),
        META,
      )
    ).checks;
    // Lo que hace la venta al cobrar la última: la cotización cargada y la
    // cuenta de la mesa cerrada. El puntero de la Mesa 8 se queda.
    await prisma.withTenantContext(salon.tenantId, async (tx) => {
      await tx.quote.update({
        where: { id: unica?.quoteId ?? "" },
        data: { status: "loaded", loadedAt: new Date() },
      });
      await tx.restaurantOrder.update({
        where: { id: abierta.id },
        data: { status: "closed", closedAt: new Date() },
      });
    });

    const { texto } = await papel(unica?.id ?? "", "80mm");

    expect(texto).toContain("MESA 7");
    expect(texto).not.toContain("Unión de:");
    expect(texto).not.toContain("Mesa 8");
  });

  it("una cuenta a pagar de una sucursal fuera del alcance no existe: 404", async () => {
    const otraMesa = await prisma.withTenantContext(salon.tenantId, (tx) =>
      tx.restaurantTable.create({
        data: {
          tenantId: salon.tenantId,
          warehouseId: salon.centro,
          name: "Mesa 9",
          seats: 2,
          createdBy: salon.duena.userId,
        },
        select: { id: true },
      }),
    );
    const [unica] = (await cuentaDividida(otraMesa.id, { mode: "single" })).checks;

    await expect(
      papeles.ticket(salon.duena, { warehouseIds: [salon.norte] }, unica?.id ?? "", "58mm", "es"),
    ).rejects.toMatchObject({ status: 404, response: { message: "restaurant.check_not_found" } });
  });
});
