// F11-SITE-VIDEO — la página de videos por giro (Carlos, 2026-12-05).
//
// Quien llega elige su giro y ve las miniaturas de sus videos; cada miniatura
// lleva a YouTube. El sitio NO incrusta el reproductor ni pide la miniatura a
// YouTube: la CSP del sitio no deja cargar nada de terceros (`img-src 'self'`,
// sin `frame-src`), y por eso las miniaturas viajan desde aquí, optimizadas.
//
// Un video aparece en las versiones del sitio que lista en `routes`: las del
// canal y el idioma en que se publicó. No se decide solo por idioma porque cada
// país tiene sus giros (Estados Unidos y Canadá no anuncian farmacias, CONTENIDO
// §7.3 y §7.4). Una versión sin videos no tiene página de videos.
//
// El título y el resumen van AQUÍ y no en `i18n/locales`: un video existe en un
// solo idioma y su texto viaja con él, como `LANGUAGE_NAMES` en `markets.ts`.
import type { ImageMetadata } from "astro";
import cafeStory from "../assets/images/videos/cafe-story.png";
import cafeTour from "../assets/images/videos/cafe-tour.png";
import groceryStory from "../assets/images/videos/grocery-story.png";
import groceryTour from "../assets/images/videos/grocery-tour.png";
import pharmacyStory from "../assets/images/videos/pharmacy-story.png";
import pharmacyTour from "../assets/images/videos/pharmacy-tour.png";
import restaurantStory from "../assets/images/videos/restaurant-story.png";
import restaurantTour from "../assets/images/videos/restaurant-tour.png";
import { ROUTES, type Route } from "./markets";

/**
 * Los giros que pueden tener videos, en el orden del selector —el mismo de las
 * píldoras de «Para quién»—. La clave es también el ancla que se comparte:
 * `/es-mx/videos/#restaurant`.
 */
export const VIDEO_TRADES = ["grocery", "restaurant", "pharmacy", "cafe"] as const;
export type VideoTrade = (typeof VIDEO_TRADES)[number];

export interface Video {
  /** Lo que va después de `watch?v=` en la dirección de YouTube. */
  youtubeId: string;
  trade: VideoTrade;
  /** Las versiones del sitio donde se ofrece. */
  routes: readonly Route[];
  title: string;
  summary: string;
  /** Lo que dura, como lo enseña YouTube: `4:31`. */
  duration: string;
  /** La misma miniatura que tiene en YouTube (1280×720). */
  thumbnail: ImageMetadata;
  /**
   * El que se ve primero y más grande en su giro: el que más convence. Uno por
   * giro como máximo (hay prueba).
   */
  featured?: boolean;
}

// En cada giro, dos videos de @SellPointyMexico: el corto de Diego —la historia
// que convence a un dueño, y por eso el destacado (Carlos, 2026-12-05)— y el
// recorrido paso a paso. Duraciones y miniaturas, las que enseña YouTube.
export const VIDEOS: readonly Video[] = [
  {
    youtubeId: "zCrsQjdnK-A",
    trade: "grocery",
    routes: ["es-mx"],
    title: "Un día en la tienda de Diego",
    summary:
      "Cajas contadas a mano, el precio del queso con calculadora y un día sin saber cuánto ganó. Así cambió su tienda con SellPointy.",
    duration: "4:08",
    thumbnail: groceryStory,
    featured: true,
  },
  {
    youtubeId: "E_mo0jL5uHc",
    trade: "grocery",
    routes: ["es-mx"],
    title: "Tu tienda en 3 pasos",
    summary:
      "Vende por peso y por pieza: el queso por kilo, el agua por pieza, y el inventario se descuenta solo, gramo a gramo.",
    duration: "3:04",
    thumbnail: groceryTour,
  },
  {
    youtubeId: "mWUMcsJbVVc",
    trade: "restaurant",
    routes: ["es-mx"],
    title: "Un día en el restaurante de Diego",
    summary:
      "Comandas en papel, platillos sin costo y un día sin saber cuánto ganó. Así cambió su restaurante con SellPointy.",
    duration: "4:31",
    thumbnail: restaurantStory,
    featured: true,
  },
  {
    youtubeId: "lpJ1chTPHhs",
    trade: "restaurant",
    routes: ["es-mx"],
    title: "Tu restaurante en 4 pasos",
    summary:
      "Da de alta tus insumos, registra tu compra, arma tus recetas y vende en la mesa: el inventario se descuenta solo.",
    duration: "4:40",
    thumbnail: restaurantTour,
  },
  {
    youtubeId: "wCSLY--n4hI",
    trade: "pharmacy",
    routes: ["es-mx"],
    title: "Un día en la farmacia de Diego",
    summary:
      "Medicamentos buscados anaquel por anaquel, cajas vencidas y un día sin saber cuánto ganó. Así cambió su farmacia con SellPointy.",
    duration: "4:03",
    thumbnail: pharmacyStory,
    featured: true,
  },
  {
    youtubeId: "QpuePB0Lsts",
    trade: "pharmacy",
    routes: ["es-mx"],
    title: "Tu farmacia en 3 pasos",
    summary:
      "Da de alta tus medicamentos, registra la mercancía con su lote y su caducidad, y vende: primero sale el lote que caduca antes.",
    duration: "1:38",
    thumbnail: pharmacyTour,
  },
  {
    youtubeId: "Gt1_LzjKTr8",
    trade: "cafe",
    routes: ["es-mx"],
    title: "Un día en la cafetería de Diego",
    summary:
      "El corte de caja a mano, la leche que se acaba frente al cliente y un día sin saber cuánto ganó. Así cambió su cafetería con SellPointy.",
    duration: "3:16",
    thumbnail: cafeStory,
    featured: true,
  },
  {
    youtubeId: "N-NcJo5yU4w",
    trade: "cafe",
    routes: ["es-mx"],
    title: "Tu cafetería en 4 pasos",
    summary:
      "Da de alta tus insumos, arma la receta del cappuccino y cobra: el café y la leche se descuentan solos, taza por taza.",
    duration: "3:16",
    thumbnail: cafeTour,
  },
];

export const youtubeUrl = (video: Video) => `https://www.youtube.com/watch?v=${video.youtubeId}`;

/** `4:31` → `PT4M31S`, para el `datetime` de `<time>`. */
export function isoDuration(duration: string): string {
  const [minutes, seconds] = duration.split(":").map(Number);
  return `PT${minutes}M${seconds}S`;
}

export interface TradeVideos {
  trade: VideoTrade;
  /** El destacado primero; los demás, en el orden de `VIDEOS`. */
  videos: Video[];
}

/** Los giros que tienen videos en una versión, en el orden del selector. */
export function videosByTrade(route: Route): TradeVideos[] {
  return VIDEO_TRADES.map((trade) => {
    const own = VIDEOS.filter((video) => video.trade === trade && video.routes.includes(route));
    return {
      trade,
      videos: [...own.filter((video) => video.featured), ...own.filter((video) => !video.featured)],
    };
  }).filter((group) => group.videos.length > 0);
}

/** Las versiones del sitio con página de videos: las que tienen al menos uno. */
export const VIDEO_ROUTES: readonly Route[] = ROUTES.filter(
  (route) => videosByTrade(route).length > 0,
);

export const hasVideos = (route: Route) => VIDEO_ROUTES.includes(route);

/** «Videos» se escribe igual en los tres idiomas (sin acento en la dirección). */
export const videosPath = (route: Route) => `/${route}/videos/`;
