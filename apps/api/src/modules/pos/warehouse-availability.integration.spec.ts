import { ConfigService } from "@nestjs/config";
import { lotExpiryToday } from "@sellpoint/shared";
import type { Env } from "../../config/env.schema";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";
import { sellableStock } from "./warehouse-availability";

/**
 * Integration (Postgres real) — F4-CART-01: qué hay REALMENTE para vender en
 * el almacén del turno.
 *
 * Los tres casos que separan esta función de un `SELECT quantity` a secas:
 *
 *  1. un producto con lotes vale lo que suman sus lotes NO vencidos —
 *     `stock_by_warehouse` incluye lo caducado y mentiría;
 *  2. un COMPUESTO no tiene existencias propias: vale lo que alcanzan sus
 *     componentes, la misma cuenta que F2-BOM-02;
 *  3. el almacén ACOTA: lo que está en otra bodega no se vende en este turno.
 */
describe("sellableStock (F4-CART-01)", () => {
  let prisma: PrismaService;
  let tenantId: string;
  let central: string;
  let sucursal: string;

  let simple: string;
  let conLotes: string;
  let todoVencido: string;
  let compuesto: string;
  let componenteEscaso: string;
  let mixto: string;
  let residuoNegativo: string;
  let lotesAgotados: string;

  // Ayer en el día del NEGOCIO (la zona por omisión, CDMX), no en UTC: entre
  // las 18:00 y la medianoche de CDMX, el «ayer» de UTC todavía es hoy ahí.
  const AYER = lotExpiryToday("America/Mexico_City");
  AYER.setUTCDate(AYER.getUTCDate() - 1);
  const EL_AÑO_QUE_VIENE = new Date();
  EL_AÑO_QUE_VIENE.setUTCFullYear(EL_AÑO_QUE_VIENE.getUTCFullYear() + 1);

  beforeAll(async () => {
    prisma = new PrismaService(
      new ConfigService<Env, true>({ DATABASE_URL: process.env.DATABASE_URL }),
    );
    await prisma.onModuleInit();

    const stamp = Date.now();
    const tenant = await prisma.tenant.create({ data: { name: `Tenant lookup ${stamp}` } });
    tenantId = tenant.id;

    await prisma.withTenantContext(tenantId, async (tx) => {
      central = (
        await tx.warehouse.create({
          data: {
            tenantId,
            code: `WH-${Math.random().toString(36).slice(2, 10)}`,
            name: `Central ${stamp}`,
          },
        })
      ).id;
      sucursal = (
        await tx.warehouse.create({
          data: {
            tenantId,
            code: `WH-${Math.random().toString(36).slice(2, 10)}`,
            name: `Sucursal ${stamp}`,
          },
        })
      ).id;

      const producto = async (sku: string, extra: Record<string, unknown> = {}) =>
        (
          await tx.product.create({
            data: { tenantId, sku: `${sku}-${stamp}`, name: sku, ...extra },
          })
        ).id;

      const saldo = (productId: string, warehouseId: string, quantity: number) =>
        tx.stockByWarehouse.create({ data: { tenantId, productId, warehouseId, quantity } });

      const lote = async (
        productId: string,
        warehouseId: string,
        lotCode: string,
        expiresAt: Date | null,
        quantity: number,
      ) => {
        const lot = await tx.productLot.create({
          data: { tenantId, productId, lotCode: `${lotCode}-${stamp}`, expiresAt },
        });
        await tx.stockLot.create({
          data: { tenantId, lotId: lot.id, warehouseId, location: "", quantity },
        });
      };

      // 1. Simple: 7 en Central, 99 en Sucursal (que NO se debe contar).
      simple = await producto("SIMPLE");
      await saldo(simple, central, 7);
      await saldo(simple, sucursal, 99);

      // 2. Con lotes: 20 vivos + 5 vencidos. `stock_by_warehouse` dice 25.
      conLotes = await producto("LOTES", { tracksLots: true });
      await saldo(conLotes, central, 25);
      await lote(conLotes, central, "vivo", EL_AÑO_QUE_VIENE, 20);
      await lote(conLotes, central, "muerto", AYER, 5);

      // 3. Todo vencido: hay mercancía en el anaquel, pero nada vendible.
      todoVencido = await producto("VENCIDO", { tracksLots: true });
      await saldo(todoVencido, central, 12);
      await lote(todoVencido, central, "unico", AYER, 12);

      // 5. Mixto (Carlos, 2026-10-31): 24 en total, 10 vivos y 5 vencidos en
      //    lotes. Los 9 que ningún lote cubre son saldo SIN lote, y se venden.
      mixto = await producto("MIXTO", { tracksLots: true });
      await saldo(mixto, central, 24);
      await lote(mixto, central, "vivo", EL_AÑO_QUE_VIENE, 10);
      await lote(mixto, central, "muerto", AYER, 5);

      // 6. Residuo negativo: los lotes suman 10 y el producto dice 5. Lo que
      //    falta no se inventa: solo cuentan los lotes vivos.
      residuoNegativo = await producto("NEGATIVO", { tracksLots: true });
      await saldo(residuoNegativo, central, 5);
      await lote(residuoNegativo, central, "vivo", EL_AÑO_QUE_VIENE, 10);

      // 7. Lotes agotados: la fila del lote existe en cero y el saldo es 7.
      //    Sin lotes con saldo vale el total, igual que antes.
      lotesAgotados = await producto("AGOTADOS", { tracksLots: true });
      await saldo(lotesAgotados, central, 7);
      await lote(lotesAgotados, central, "agotado", EL_AÑO_QUE_VIENE, 0);

      // 4. Compuesto: lleva 2 del componente escaso (hay 9 → alcanza para 4)
      //    y 1 del simple (hay 7 → alcanza para 7). El techo es 4.
      componenteEscaso = await producto("ESCASO");
      await saldo(componenteEscaso, central, 9);
      compuesto = await producto("COMBO", { isComposite: true });
      await tx.productComposition.createMany({
        data: [
          {
            tenantId,
            parentProductId: compuesto,
            componentProductId: componenteEscaso,
            quantity: 2,
          },
          { tenantId, parentProductId: compuesto, componentProductId: simple, quantity: 1 },
        ],
      });
    });
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  const consultar = (warehouseId: string, ids: string[]) =>
    prisma.withTenantContext(tenantId, (tx) => sellableStock(tx, tenantId, warehouseId, ids));

  it("un producto simple vale su saldo en ESE almacén, no la suma de todos", async () => {
    const mapa = await consultar(central, [simple]);
    expect(mapa.get(simple)?.available.toString()).toBe("7");
  });

  it("un producto con lotes NO cuenta lo vencido, aunque el saldo total lo incluya", async () => {
    const mapa = await consultar(central, [conLotes]);
    // `stock_by_warehouse` dice 25. Vendible: 20.
    expect(mapa.get(conLotes)?.available.toString()).toBe("20");
    expect(mapa.get(conLotes)?.expired.toString()).toBe("5");
  });

  it("un producto con TODO su stock vencido queda en cero, y dice cuánto hay vencido", async () => {
    const mapa = await consultar(central, [todoVencido]);
    // El dato de vencido es lo que evita que el mensaje mienta: "no hay"
    // mientras el anaquel tiene doce cajas a la vista.
    expect(mapa.get(todoVencido)?.available.toString()).toBe("0");
    expect(mapa.get(todoVencido)?.expired.toString()).toBe("12");
  });

  it("un compuesto vale lo que alcanzan sus componentes, no un saldo propio", async () => {
    const mapa = await consultar(central, [compuesto]);
    // 9 escasos ÷ 2 = 4 (piso); 7 simples ÷ 1 = 7. Manda el que limita.
    expect(mapa.get(compuesto)?.available.toString()).toBe("4");
  });

  it("un compuesto sin componentes en ESTE almacén queda en cero", async () => {
    const mapa = await consultar(sucursal, [compuesto]);
    // En Sucursal hay 99 simples pero cero escasos: no se arma ninguno.
    expect(mapa.get(compuesto)?.available.toString()).toBe("0");
  });

  /**
   * «que salga Lo sin lote primero» (Carlos, 2026-10-31): si la venta toma el
   * saldo sin lote antes que los lotes, el buscador tiene que ofrecerlo. Con
   * solo los lotes, el POS escondía nueve piezas que la caja sí cobra.
   */
  it("un producto con lotes Y saldo sin lote vale el residuo más los lotes vivos", async () => {
    const mapa = await consultar(central, [mixto]);
    // 24 − (10 + 5) = 9 sin lote; 9 + 10 vivos = 19. Los 5 vencidos, aparte.
    expect(mapa.get(mixto)?.available.toString()).toBe("19");
    expect(mapa.get(mixto)?.expired.toString()).toBe("5");
  });

  it("un residuo NEGATIVO no resta ni suma: valen solo los lotes vivos", async () => {
    const mapa = await consultar(central, [residuoNegativo]);
    expect(mapa.get(residuoNegativo)?.available.toString()).toBe("10");
  });

  it("con todos sus lotes en cero, el producto vale su saldo total, como antes", async () => {
    const mapa = await consultar(central, [lotesAgotados]);
    expect(mapa.get(lotesAgotados)?.available.toString()).toBe("7");
    expect(mapa.get(lotesAgotados)?.expired.toString()).toBe("0");
  });

  it("devuelve una entrada por cada producto pedido, aunque no tenga stock", async () => {
    const mapa = await consultar(sucursal, [conLotes, todoVencido]);
    expect(mapa.get(conLotes)?.available.toString()).toBe("0");
    expect(mapa.get(todoVencido)?.available.toString()).toBe("0");
  });
});
