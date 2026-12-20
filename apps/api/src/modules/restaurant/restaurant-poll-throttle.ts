import { Throttle } from "@nestjs/throttler";

/**
 * F10-SEC2-17 — cuántas lecturas de sondeo del restaurante caben por IP en
 * cada ventana, APARTE del límite global.
 *
 * El salón y la cuenta abierta se vuelven a pedir solos cada pocos segundos en
 * el celular de cada mesero, y los celulares de un restaurante salen a
 * internet por la misma IP que la caja (el wifi del local). Contados en el
 * límite global por IP, unos cuantos meseros bastaban para que la caja de ese
 * wifi recibiera 429 al cobrar. Con su propio balde, el sondeo no gasta lo que
 * la caja necesita.
 *
 * Mil por minuto alcanzan para unos 250 celulares mirando el salón cada 15 s
 * (o la mitad con dos pantallas abiertas cada uno): holgado para el sondeo
 * normal, y aun así un tope para quien pegue sin sesión.
 */
export const RESTAURANT_POLL_LIMIT = 1_000;

/** La ventana del balde de sondeo: la misma de un minuto que el límite global. */
export const RESTAURANT_POLL_WINDOW_MS = 60_000;

/**
 * La clave del balde en Redis. Sigue el contrato de las claves del límite
 * (`throttle:{nombre}:{tracker}`, siempre con TTL) con un nombre propio, así
 * que nunca suma en `throttle:default:{ip}`, el balde de todo lo demás.
 */
export function restaurantPollThrottleKey(tracker: string): string {
  return `throttle:restaurant-poll:${tracker}`;
}

/**
 * Pone una lectura de sondeo del restaurante en su propio balde por IP.
 *
 * Por qué por IP y no por usuario: el límite corre ANTES de revisar la sesión
 * (a propósito, para no gastar una verificación de firma en quien ya rebasó su
 * cuota; ver `app.module.ts`). En ese punto lo único confiable es la IP: una
 * clave por usuario tendría que leer el token sin verificarlo, y cualquiera sin
 * sesión podría inventarse un usuario distinto en cada petición para estrenar
 * balde. Por IP, quien llegue sin sesión también tiene tope: el de este balde.
 *
 * Solo va en lecturas que el web repite solo (el salón y la cuenta abierta).
 * Todo lo demás, también lo que escribe el mesero, sigue en el límite global.
 */
export const RestaurantPollThrottle = (): MethodDecorator & ClassDecorator =>
  Throttle({
    default: {
      limit: RESTAURANT_POLL_LIMIT,
      ttl: RESTAURANT_POLL_WINDOW_MS,
      generateKey: (_context, tracker) => restaurantPollThrottleKey(tracker),
    },
  });
