import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import type { App } from "supertest/types";
import type { Prisma } from "../../../src/generated/prisma/client";
import type { PrismaService } from "../../../src/infrastructure/prisma/prisma.service";
import { bearer } from "./billing-scenario";

/**
 * F9-RESTO por HTTP — lo que el mesero y la caja hacen con una cuenta, para
 * las e2e del restaurante que recorren el camino real (rutas, guardas y
 * transacciones de la app), y la mano para retener un candado desde otra
 * transacción cuando una prueba necesita que dos peticiones se crucen.
 */

/** La cuenta abierta como la responde el API (solo lo que miran las pruebas). */
export interface CuentaHttp {
  id: string;
  folio: string;
  status: string;
  checks: { id: string; quoteId: string; folio: string; checkNo: number; status: string }[];
}

/** Lo que la caja recibe al cargar un folio para cobrarlo. */
export interface ParaVender {
  id: string;
  channel: { id: string } | null;
  lines: { productId: string | null; quantity: string; item: { quoteLineId: string } | null }[];
}

/** Un renglón de una ronda: el producto, cuánto y de qué persona (`null` = para compartir). */
export interface RenglonDeRonda {
  productId: string;
  quantity: number;
  seat: number | null;
}

const http = (app: INestApplication<App>) => request(app.getHttpServer());

/** «Usar mesas y cuentas» encendido en Mi perfil. */
export async function encenderMesas(app: INestApplication<App>, token: string): Promise<void> {
  await http(app)
    .patch("/tenants/me")
    .set("Authorization", bearer(token))
    .send({ usesRestaurant: true })
    .expect(200);
}

/** Una mesa nueva en la sucursal. */
export async function crearMesa(
  app: INestApplication<App>,
  token: string,
  warehouseId: string,
  name = "Mesa 1",
): Promise<string> {
  const mesa = await http(app)
    .post("/restaurant/tables")
    .set("Authorization", bearer(token))
    .send({ warehouseId, name, seats: 4 })
    .expect(201);
  return (mesa.body as { id: string }).id;
}

/** Abre la cuenta de la mesa y devuelve su id. */
export async function abrirCuenta(
  app: INestApplication<App>,
  token: string,
  tableId: string,
  guests: number,
): Promise<string> {
  const abierta = await http(app)
    .post("/restaurant/orders")
    .set("Authorization", bearer(token))
    .send({ tableId, guests })
    .expect(201);
  return (abierta.body as { id: string }).id;
}

/** Una ronda de renglones en la cuenta. */
export async function pedirRonda(
  app: INestApplication<App>,
  token: string,
  orderId: string,
  lines: RenglonDeRonda[],
): Promise<CuentaHttp> {
  const ronda = await http(app)
    .post(`/restaurant/orders/${orderId}/lines`)
    .set("Authorization", bearer(token))
    .send({ lines })
    .expect(201);
  return ronda.body as CuentaHttp;
}

/** Pide la cuenta (`single`, `by_seat` o `custom`) y devuelve el detalle. */
export async function dividir(
  app: INestApplication<App>,
  token: string,
  orderId: string,
  cuerpo: Record<string, unknown>,
): Promise<CuentaHttp> {
  const dividida = await http(app)
    .post(`/restaurant/orders/${orderId}/checks`)
    .set("Authorization", bearer(token))
    .send(cuerpo)
    .expect(201);
  return dividida.body as CuentaHttp;
}

/** La cuenta como la lee la pantalla. */
export async function leerCuenta(
  app: INestApplication<App>,
  token: string,
  orderId: string,
): Promise<CuentaHttp> {
  const cuenta = await http(app)
    .get(`/restaurant/orders/${orderId}`)
    .set("Authorization", bearer(token))
    .expect(200);
  return cuenta.body as CuentaHttp;
}

/** La caja carga el folio para cobrarlo (exige un turno abierto). */
export async function paraVender(
  app: INestApplication<App>,
  token: string,
  folio: string,
): Promise<ParaVender> {
  const res = await http(app)
    .get(`/pos/quotes/folio/${folio}/for-sale`)
    .set("Authorization", bearer(token))
    .expect(200);
  return res.body as ParaVender;
}

/**
 * El cobro en efectivo de lo que la caja cargó, renglón por renglón, sin
 * esperar un código: quien llama decide qué afirmar (y cuándo esperar).
 */
export function cobrar(app: INestApplication<App>, token: string, carga: ParaVender) {
  return http(app)
    .post("/pos/sales")
    .set("Authorization", bearer(token))
    .send({
      paymentMethod: "cash",
      quoteId: carga.id,
      lines: carga.lines.map((l) => ({
        productId: l.productId,
        quoteLineId: l.item?.quoteLineId,
        quantity: Number(l.quantity),
      })),
    });
}

/** Un candado retenido por otra transacción, hasta que la prueba lo suelte. */
export interface CandadoRetenido {
  /** El proceso de Postgres que lo tiene: quien espera por él lo nombra en `pg_blocking_pids`. */
  pid: number;
  /** Suelta el candado deshaciendo la transacción: no deja nada escrito. */
  soltar: () => Promise<void>;
}

class Deshacer extends Error {}

/**
 * Abre una transacción del negocio, toma el candado que `tomar` pida y lo
 * retiene hasta `soltar()`. Se DESHACE al soltar, así que una fila que
 * `tomar` haya creado para tener qué bloquear (la serie de folios de un
 * negocio que todavía no la usa) no cambia la numeración.
 */
export async function retenerCandado(
  prisma: PrismaService,
  tenantId: string,
  tomar: (tx: Prisma.TransactionClient) => Promise<unknown>,
): Promise<CandadoRetenido> {
  let liberar: () => void = () => {};
  const compuerta = new Promise<void>((resolve) => {
    liberar = resolve;
  });
  let avisar: (pid: number) => void = () => {};
  const tomado = new Promise<number>((resolve) => {
    avisar = resolve;
  });
  const transaccion = prisma
    .withTenantContext(tenantId, async (tx) => {
      const [fila] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      await tomar(tx);
      avisar(Number(fila?.pid));
      await compuerta;
      throw new Deshacer();
    })
    .catch((error: unknown) => {
      if (!(error instanceof Deshacer)) throw error;
    });
  const pid = await Promise.race([
    tomado,
    transaccion.then(() => {
      throw new Error("La transacción que retiene el candado terminó antes de tomarlo");
    }),
  ]);
  return {
    pid,
    soltar: async () => {
      liberar();
      await transaccion;
    },
  };
}

/**
 * Retiene la fila de la serie de folios `key` del negocio: la venta (`sale`)
 * llega hasta su folio, con todo lo anterior ya hecho y tomado (la
 * cotización marcada), y ahí espera.
 */
export function retenerSerie(
  prisma: PrismaService,
  tenantId: string,
  key: string,
): Promise<CandadoRetenido> {
  return retenerCandado(
    prisma,
    tenantId,
    (tx) => tx.$executeRaw`
    INSERT INTO tenant_sequences (tenant_id, key, next_value)
    VALUES (${tenantId}::uuid, ${key}, 1)
    ON CONFLICT (tenant_id, key) DO UPDATE SET next_value = tenant_sequences.next_value`,
  );
}

/**
 * Espera a que algún proceso quede detenido por el candado de `pid` y
 * devuelve el suyo. Con esto la prueba sabe, sin adivinar con pausas, que
 * una petición ya llegó hasta el candado que otra tiene. Con `seguir`, deja
 * de esperar (y devuelve `null`) en cuanto responde `false`: para cuando lo
 * que se espera puede no pasar, porque la petición terminó antes.
 */
export async function esperarDetenidoPor(prisma: PrismaService, pid: number): Promise<number>;
export async function esperarDetenidoPor(
  prisma: PrismaService,
  pid: number,
  seguir: () => boolean,
): Promise<number | null>;
export async function esperarDetenidoPor(
  prisma: PrismaService,
  pid: number,
  seguir?: () => boolean,
): Promise<number | null> {
  for (let intento = 0; intento < 200; intento++) {
    if (seguir !== undefined && !seguir()) return null;
    const [fila] = await prisma.$queryRaw<{ pid: number }[]>`
      SELECT pid
        FROM pg_stat_activity
       WHERE datname = current_database()
         AND ${pid}::int = ANY (pg_blocking_pids(pid))
       LIMIT 1`;
    if (fila !== undefined) return Number(fila.pid);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Nadie quedó detenido por el candado del proceso ${pid}`);
}

/**
 * F9-RESTO-35 y 36 — espera a que `cuantos` procesos estén formados detrás del
 * candado de `pid`, directa o indirectamente: el segundo que pide la misma
 * fila espera al primero que ya la pidió, no al que la tiene. Así la prueba
 * sabe en qué orden llegaron, sin pausas a ciegas.
 */
export async function esperarEnFila(
  prisma: PrismaService,
  pid: number,
  cuantos: number,
): Promise<void> {
  for (let intento = 0; intento < 200; intento++) {
    const [fila] = await prisma.$queryRaw<{ n: number }[]>`
      WITH RECURSIVE fila (pid) AS (
        SELECT a.pid
          FROM pg_stat_activity a
         WHERE a.datname = current_database()
           AND ${pid}::int = ANY (pg_blocking_pids(a.pid))
        UNION
        SELECT a.pid
          FROM pg_stat_activity a
          JOIN fila f ON f.pid = ANY (pg_blocking_pids(a.pid))
         WHERE a.datname = current_database()
      )
      SELECT count(*)::int AS n FROM fila`;
    if ((fila?.n ?? 0) >= cuantos) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`No se formaron ${cuantos} procesos detrás del candado del proceso ${pid}`);
}

/** Retiene la fila de una cuenta abierta (`FOR UPDATE`), como la toma el mesero que la edita. */
export function retenerCuenta(
  prisma: PrismaService,
  tenantId: string,
  orderId: string,
): Promise<CandadoRetenido> {
  return retenerCandado(
    prisma,
    tenantId,
    (tx) => tx.$queryRaw`SELECT id FROM restaurant_orders WHERE id = ${orderId}::uuid FOR UPDATE`,
  );
}

/** La promesa, o un error con nombre si no termina en `ms`: una prueba trabada no espera 30 s. */
export function conPlazo<T>(promesa: PromiseLike<T>, ms: number, queEsperaba: string): Promise<T> {
  let reloj: NodeJS.Timeout | undefined;
  const plazo = new Promise<never>((_, reject) => {
    reloj = setTimeout(() => reject(new Error(`No terminó en ${ms} ms: ${queEsperaba}`)), ms);
  });
  return Promise.race([Promise.resolve(promesa), plazo]).finally(() => clearTimeout(reloj));
}
