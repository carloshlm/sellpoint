import { Inject, Injectable } from "@nestjs/common";
import { CLOCK, type ClockPort } from "../../infrastructure/clock/clock.port";
import type { UserScope } from "../../infrastructure/warehouse-scope/request-warehouse-scope";
import type { ListTablesQuery } from "./dto/tables.dto";

/**
 * Cuánto dura una lectura del salón antes de volver a calcularla. Lo que ve el
 * mesero nunca queda más viejo que esto, más lo que tarde su próximo refresco.
 */
export const FLOOR_MEMO_TTL_MS = 2_000;

/**
 * Cada cuánto se tiran las lecturas caducadas de todos los negocios. Así la
 * memoria solo guarda los salones que alguien miró en los últimos segundos.
 */
export const FLOOR_MEMO_SWEEP_MS = 10_000;

/** Tope de negocios en la memoria; al pasarlo sale el más antiguo. Un seguro, no la regla. */
export const FLOOR_MEMO_MAX_TENANTS = 500;

interface Entry {
  value: Promise<unknown>;
  /** Mientras se calcula, no caduca: quien llega se suma al mismo cálculo. */
  expiresAt: number;
}

/**
 * La clave de una lectura del salón DENTRO de un negocio: el alcance del
 * usuario y todo lo que pidió. Dos peticiones comparten lectura solo si piden
 * lo mismo con el mismo alcance, así que la revisión del alcance
 * (`assertWarehouseInScope`) que corrió la primera vale igual para la segunda.
 */
export function floorMemoKey(scope: UserScope, query: ListTablesQuery): string {
  const scopeKey = scope.warehouseIds === "all" ? "all" : [...scope.warehouseIds].sort();
  return JSON.stringify([scopeKey, query.warehouseId ?? null, query.active ?? null]);
}

/**
 * F10-SEC2-17 — una memoria de dos segundos para el salón del restaurante.
 *
 * El salón se vuelve a pedir solo en el celular de cada mesero, y cada lectura
 * reprecia todas las cuentas abiertas de la sucursal (varias consultas). Con
 * muchos celulares mirando el mismo salón, casi todas esas lecturas calculan
 * lo mismo. Aquí la primera calcula y las que llegan en los dos segundos
 * siguientes reciben ese mismo resultado; las que llegan mientras se calcula,
 * también (se suman al cálculo en curso en lugar de empezar otro).
 *
 * ── Lo que nunca cruza ──────────────────────────────────────────────────
 *
 * Las lecturas se guardan POR NEGOCIO (`tenantId` del token ya verificado) y,
 * dentro de él, por alcance y por lo que se pidió (`floorMemoKey`). Un negocio
 * nunca lee lo de otro, ni un usuario limitado a una sucursal lo de otra. Lo
 * que falla no se guarda.
 *
 * ── Lo que se ve enseguida ──────────────────────────────────────────────
 *
 * Lo que escribe el restaurante (abrir, pedir, dividir, cobrar una cuenta,
 * editar mesas) tira las lecturas de su negocio al terminar
 * (`InvalidateFloorMemoInterceptor`), y la venta que cobra una cuenta de mesa
 * también (`RestaurantSaleHook`). Quien hizo el cambio lo ve en su siguiente
 * lectura. Lo demás que mueve un estimado (un precio nuevo, por ejemplo) se ve
 * cuando la lectura caduca: dos segundos como mucho.
 *
 * Vive en la memoria del proceso: el API corre en una sola instancia.
 */
@Injectable()
export class FloorMemo {
  private readonly byTenant = new Map<string, Map<string, Entry>>();
  private lastSweepAt = 0;

  constructor(@Inject(CLOCK) private readonly clock: ClockPort) {}

  /**
   * La lectura guardada de `key` en el negocio, si sigue viva; si no, la
   * calcula con `compute` y la guarda.
   */
  remember<T>(tenantId: string, key: string, compute: () => Promise<T>): Promise<T> {
    const now = this.clock.now().getTime();
    this.sweep(now);

    let entries = this.byTenant.get(tenantId);
    const cached = entries?.get(key);
    if (cached !== undefined && cached.expiresAt > now) {
      return cached.value as Promise<T>;
    }
    if (entries === undefined) {
      entries = new Map();
      this.byTenant.set(tenantId, entries);
      this.enforceTenantCap();
    }

    const entry: Entry = {
      value: Promise.resolve().then(compute),
      expiresAt: Number.POSITIVE_INFINITY,
    };
    entries.set(key, entry);
    entry.value.then(
      () => {
        entry.expiresAt = this.clock.now().getTime() + FLOOR_MEMO_TTL_MS;
      },
      () => {
        // Lo que falla no se guarda: la siguiente lectura lo vuelve a intentar.
        const current = this.byTenant.get(tenantId);
        if (current?.get(key) === entry) current.delete(key);
      },
    );
    return entry.value as Promise<T>;
  }

  /**
   * Tira todas las lecturas del negocio, también la que se esté calculando:
   * quien llegue después calcula de nuevo con lo que ya quedó escrito.
   */
  invalidate(tenantId: string): void {
    this.byTenant.delete(tenantId);
  }

  /** Cuántos negocios tienen algo guardado (para las pruebas del tope y del barrido). */
  get tenantCount(): number {
    return this.byTenant.size;
  }

  private sweep(now: number): void {
    if (now - this.lastSweepAt < FLOOR_MEMO_SWEEP_MS) return;
    this.lastSweepAt = now;
    for (const [tenantId, entries] of this.byTenant) {
      for (const [key, entry] of entries) {
        if (entry.expiresAt <= now) entries.delete(key);
      }
      if (entries.size === 0) this.byTenant.delete(tenantId);
    }
  }

  private enforceTenantCap(): void {
    while (this.byTenant.size > FLOOR_MEMO_MAX_TENANTS) {
      const oldest = this.byTenant.keys().next().value;
      if (oldest === undefined) return;
      this.byTenant.delete(oldest);
    }
  }
}
