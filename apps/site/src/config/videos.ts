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
import autopartsStory from "../assets/images/videos/autoparts-story.png";
import autopartsTour from "../assets/images/videos/autoparts-tour.png";
import bakeryStory from "../assets/images/videos/bakery-story.png";
import bakeryStoryEn from "../assets/images/videos/bakery-story-en.png";
import bakeryTour from "../assets/images/videos/bakery-tour.png";
import bakeryTourEn from "../assets/images/videos/bakery-tour-en.png";
import butcherStory from "../assets/images/videos/butcher-story.png";
import butcherTour from "../assets/images/videos/butcher-tour.png";
import cafeStory from "../assets/images/videos/cafe-story.png";
import cafeStoryEn from "../assets/images/videos/cafe-story-en.png";
import cafeTour from "../assets/images/videos/cafe-tour.png";
import cafeTourEn from "../assets/images/videos/cafe-tour-en.png";
import cashShift from "../assets/images/videos/cash-shift.png";
import clothingStory from "../assets/images/videos/clothing-story.png";
import clothingTour from "../assets/images/videos/clothing-tour.png";
import connectDevices from "../assets/images/videos/connect-devices.png";
import cosmeticsStory from "../assets/images/videos/cosmetics-story.png";
import cosmeticsTour from "../assets/images/videos/cosmetics-tour.png";
import dashboard from "../assets/images/videos/dashboard.png";
import entriesExits from "../assets/images/videos/entries-exits.png";
import firstSale from "../assets/images/videos/first-sale.png";
import giftsStory from "../assets/images/videos/gifts-story.png";
import giftsTour from "../assets/images/videos/gifts-tour.png";
import groceryStory from "../assets/images/videos/grocery-story.png";
import groceryStoryEn from "../assets/images/videos/grocery-story-en.png";
import groceryTour from "../assets/images/videos/grocery-tour.png";
import groceryTourEn from "../assets/images/videos/grocery-tour-en.png";
import hardwareStory from "../assets/images/videos/hardware-story.png";
import hardwareTour from "../assets/images/videos/hardware-tour.png";
import inviteTeam from "../assets/images/videos/invite-team.png";
import loadProducts from "../assets/images/videos/load-products.png";
import pharmacyStory from "../assets/images/videos/pharmacy-story.png";
import pharmacyTour from "../assets/images/videos/pharmacy-tour.png";
import physicalCount from "../assets/images/videos/physical-count.png";
import purchases from "../assets/images/videos/purchases.png";
import quotes from "../assets/images/videos/quotes.png";
import restaurantStory from "../assets/images/videos/restaurant-story.png";
import restaurantStoryEn from "../assets/images/videos/restaurant-story-en.png";
import restaurantTour from "../assets/images/videos/restaurant-tour.png";
import restaurantTourEn from "../assets/images/videos/restaurant-tour-en.png";
import shoesStory from "../assets/images/videos/shoes-story.png";
import shoesTour from "../assets/images/videos/shoes-tour.png";
import splitPayment from "../assets/images/videos/split-payment.png";
import stationeryStory from "../assets/images/videos/stationery-story.png";
import stationeryTour from "../assets/images/videos/stationery-tour.png";
import stockKardex from "../assets/images/videos/stock-kardex.png";
import ticketSetup from "../assets/images/videos/ticket-setup.png";
import weightAndPacks from "../assets/images/videos/weight-and-packs.png";
import { ROUTES, type Route } from "./markets";

/**
 * Los giros que pueden tener videos, en el orden del selector —el mismo de las
 * píldoras de «Para quién»—. La clave es también el ancla que se comparte:
 * `/es-mx/videos/#restaurant`. La tienda de ropa (2026-12-08) va donde «Para
 * quién» pone las boutiques: entre las farmacias y las cafeterías. El
 * 2026-12-11 llegaron tres giros: la zapatería, junto a la tienda de ropa porque
 * las dos venden por modelo, talla y color; la refaccionaria, donde «Para quién»
 * la pone, antes de las cafeterías; y la tienda de regalos y fiestas al final,
 * porque «Para quién» no la menciona. La ferretería llegó ese mismo día y va
 * donde «Para quién» la pone: entre las farmacias y las boutiques. El 2026-12-13
 * llegaron la panadería y la papelería, donde «Para quién» las pone (en Canadá, la
 * panadería también va antes de los cafés), y los cosméticos, que no menciona,
 * junto a la ropa y la zapatería porque también venden por modelo. La carnicería
 * (2026-12-17), que «Para quién» no menciona, va junto a la panadería: las dos
 * venden lo que se pesa o se hornea cada día.
 */
export const VIDEO_TRADES = [
  "grocery",
  "restaurant",
  "pharmacy",
  "hardware",
  "bakery",
  "butcher",
  "stationery",
  "clothing",
  "shoes",
  "cosmetics",
  "autoparts",
  "cafe",
  "gifts",
] as const;
export type VideoTrade = (typeof VIDEO_TRADES)[number];

/** Lo que tiene todo video, sea de un giro o no. */
export interface BaseVideo {
  /** Lo que va después de `watch?v=` en la dirección de YouTube. */
  youtubeId: string;
  /** Las versiones del sitio donde se ofrece. */
  routes: readonly Route[];
  title: string;
  summary: string;
  /** Lo que dura, como lo enseña YouTube: `4:31`. */
  duration: string;
  /** La misma miniatura que tiene en YouTube (1280×720). */
  thumbnail: ImageMetadata;
}

export interface Video extends BaseVideo {
  trade: VideoTrade;
  /**
   * El que se ve primero y más grande en su giro: el que más convence. Uno por
   * giro como máximo (hay prueba).
   */
  featured?: boolean;
}

/**
 * Las listas de tutoriales, en el orden de la página: las mismas tres de @SellPointyMexico
 * (Carlos, 2026-12-17). «Primeros pasos» es lo del primer día, en cualquier plan;
 * «Controla tu inventario», lo que viene desde el plan Pro; y «Tu día a día», lo
 * que sirve cuando ya vendes. La clave es también el ancla de su sección.
 */
export const TUTORIAL_PLAYLISTS = ["first-steps", "inventory", "day-to-day"] as const;
export type TutorialPlaylist = (typeof TUTORIAL_PLAYLISTS)[number];

/** Un tutorial: no es de un giro, va en una lista y se comparte con su ancla. */
export interface Tutorial extends BaseVideo {
  /** `/es-mx/videos/#first-sale`. No puede ser la clave de un giro ni la de una lista. */
  anchor: string;
  playlist: TutorialPlaylist;
}

// En cada giro, dos videos por canal; en México, de @SellPointyMexico: el corto de Diego —la historia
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
    youtubeId: "3hdznspA28Q",
    trade: "restaurant",
    routes: ["es-mx"],
    title: "Un día en el restaurante de Diego",
    summary:
      "Comandas en papel, platillos sin costo y un día sin saber cuánto ganó. Así cambió su restaurante con SellPointy.",
    duration: "5:08",
    thumbnail: restaurantStory,
    featured: true,
  },
  {
    youtubeId: "EV92Aw4cjyw",
    trade: "restaurant",
    routes: ["es-mx"],
    title: "Tu restaurante en 4 pasos",
    summary:
      "Da de alta tus insumos, registra tu compra, arma tus recetas y vende en la mesa: el inventario se descuenta solo.",
    duration: "4:45",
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
  // La ferretería (Carlos, 2026-12-11): el corto con la voz de Antonio y el
  // recorrido con la de Fernanda.
  {
    youtubeId: "Njp-mEld3iY",
    trade: "hardware",
    routes: ["es-mx"],
    title: "Un día en la ferretería de Diego",
    summary:
      "La broca buscada en el cajón, el cemento que se acaba sin avisar y un día sin saber cuánto ganó. Así cambió su ferretería con SellPointy.",
    duration: "4:15",
    thumbnail: hardwareStory,
    featured: true,
  },
  {
    youtubeId: "zBhU3MySmqA",
    trade: "hardware",
    routes: ["es-mx"],
    title: "Tu ferretería en 4 pasos",
    summary:
      "Da de alta tu pintura por modelo, acabado y color, registra tu compra, revisa tu existencia y vende por pieza y por kilo en la misma cuenta.",
    duration: "4:03",
    thumbnail: hardwareTour,
  },
  // La panadería y la papelería (Carlos, 2026-12-13): el corto con la voz de
  // Antonio y el recorrido con la de Fernanda.
  {
    youtubeId: "lgdsW6zaC0Q",
    trade: "bakery",
    routes: ["es-mx"],
    title: "Un día en la panadería de Diego",
    summary:
      "La charola sumada de memoria, las conchas que se acaban antes de la hora pico y un día sin saber cuánto ganó. Así cambió su panadería con SellPointy.",
    duration: "4:12",
    thumbnail: bakeryStory,
    featured: true,
  },
  {
    youtubeId: "-YuE8yApJ7o",
    trade: "bakery",
    routes: ["es-mx"],
    title: "Tu panadería en 4 pasos",
    summary:
      "Da de alta tu pan, registra lo que horneas, cobra la charola y cuenta lo que no se vendió, para decidir cuánto hornear mañana.",
    duration: "3:53",
    thumbnail: bakeryTour,
  },
  // La carnicería (Carlos, 2026-12-17): el corto con la voz de Antonio y el
  // recorrido con la de Fernanda.
  {
    youtubeId: "Sl5Koi4Ghts",
    trade: "butcher",
    routes: ["es-mx"],
    title: "Un día en la carnicería de Diego",
    summary:
      "Los gramos calculados de cabeza, el hueso y el recorte sin anotar y un día sin saber cuánto ganó. Así cambió su carnicería con SellPointy.",
    duration: "4:23",
    thumbnail: butcherStory,
    featured: true,
  },
  {
    youtubeId: "noYan-ueMIQ",
    trade: "butcher",
    routes: ["es-mx"],
    title: "Tu carnicería en 4 pasos",
    summary:
      "Da de alta tus cortes con su precio por kilo, registra lo que te llega, cobra lo que marca la báscula y anota el hueso y el recorte.",
    duration: "3:56",
    thumbnail: butcherTour,
  },
  {
    youtubeId: "cpDSoz15X-M",
    trade: "stationery",
    routes: ["es-mx"],
    title: "Un día en la papelería de Diego",
    summary:
      "La lista de útiles precio por precio, las copias en un frasco de monedas y un día sin saber cuánto ganó. Así cambió su papelería con SellPointy.",
    duration: "4:26",
    thumbnail: stationeryStory,
    featured: true,
  },
  {
    youtubeId: "oYAsnrC3KCY",
    trade: "stationery",
    routes: ["es-mx"],
    title: "Tu papelería en 4 pasos",
    summary:
      "Da de alta tus productos con el lector, registra tu compra por caja, agrega tus copias como servicio y cobra todo en el mismo ticket.",
    duration: "4:35",
    thumbnail: stationeryTour,
  },
  // La tienda de ropa (Carlos, 2026-12-08): el corto con la voz de Antonio y el
  // recorrido con la de Fernanda. Los modelos con tallas y colores llegaron a
  // producción con la versión 1.9.0.
  {
    youtubeId: "CXckuGlvkEI",
    trade: "clothing",
    routes: ["es-mx"],
    title: "Un día en la tienda de ropa de Diego",
    summary:
      "La talla buscada pila por pila, el corte de caja que no cuadra y un día sin saber cuánto ganó. Así cambió su tienda de ropa con SellPointy.",
    duration: "4:09",
    thumbnail: clothingStory,
    featured: true,
  },
  {
    youtubeId: "XD3esZyaQ-Y",
    trade: "clothing",
    routes: ["es-mx"],
    title: "Tu tienda de ropa en 4 pasos",
    summary:
      "Da de alta tu ropa por modelo, talla y color, registra tu compra, revisa tu existencia y vende: el inventario se descuenta solo.",
    duration: "3:52",
    thumbnail: clothingTour,
  },
  // La zapatería, la refaccionaria y la tienda de regalos y fiestas (Carlos,
  // 2026-12-11): el corto con la voz de Antonio y el recorrido con la de
  // Fernanda.
  {
    youtubeId: "SNUZ1RUBajo",
    trade: "shoes",
    routes: ["es-mx"],
    title: "Un día en la zapatería de Diego",
    summary:
      "Los pares que llegan sin anotar, el número buscado caja por caja en la bodega y un día sin saber cuánto ganó. Así cambió su zapatería con SellPointy.",
    duration: "4:14",
    thumbnail: shoesStory,
    featured: true,
  },
  {
    youtubeId: "4x90BYJHEDY",
    trade: "shoes",
    routes: ["es-mx"],
    title: "Tu zapatería en 4 pasos",
    summary:
      "Da de alta tu calzado por modelo, número y color, registra tu compra, revisa tu existencia y vende sin ir a la bodega a buscar el número.",
    duration: "3:57",
    thumbnail: shoesTour,
  },
  // Los cosméticos (Carlos, 2026-12-13), con las mismas voces. Salen junto con el
  // tipo de negocio «Cosméticos y perfumería», que enciende los modelos por tono.
  {
    youtubeId: "VDhrYy9_p88",
    trade: "cosmetics",
    routes: ["es-mx"],
    title: "Un día en la tienda de cosméticos de Diego",
    summary:
      "El labial buscado tono por tono, un producto vencido en el anaquel y un día sin saber cuánto ganó. Así cambió su tienda con SellPointy.",
    duration: "4:25",
    thumbnail: cosmeticsStory,
    featured: true,
  },
  {
    youtubeId: "xebg-xxeVaI",
    trade: "cosmetics",
    routes: ["es-mx"],
    title: "Tu tienda de cosméticos en 4 pasos",
    summary:
      "Da de alta tu labial con todos sus tonos, registra tu compra con lote y caducidad, revisa lo que está por vencer y vende por tono.",
    duration: "4:10",
    thumbnail: cosmeticsTour,
  },
  {
    youtubeId: "wiCNCOoMVXA",
    trade: "autoparts",
    routes: ["es-mx"],
    title: "Un día en la refaccionaria de Diego",
    summary:
      "Cotizaciones en un papelito, el filtro de aceite que se acaba sin avisar y un día sin saber cuánto ganó. Así cambió su refaccionaria con SellPointy.",
    duration: "4:16",
    thumbnail: autopartsStory,
    featured: true,
  },
  {
    youtubeId: "gTT6b7GRb0M",
    trade: "autoparts",
    routes: ["es-mx"],
    title: "Tu refaccionaria en 4 pasos",
    summary:
      "Da de alta tus piezas con su número de parte, registra tu compra, cotiza el trabajo del mecánico y cóbralo cuando regresa: escaneas el folio y todo pasa al carrito.",
    duration: "3:47",
    thumbnail: autopartsTour,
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
  {
    youtubeId: "7qfMbSHD4Zc",
    trade: "gifts",
    routes: ["es-mx"],
    title: "Un día en la tienda de regalos y fiestas de Diego",
    summary:
      "Paquetes para fiesta armados a mano, las piñatas que se acaban sin avisar y un sábado sin saber cuánto ganó. Así cambió su tienda con SellPointy.",
    duration: "4:19",
    thumbnail: giftsStory,
    featured: true,
  },
  {
    youtubeId: "UEddkmNZHL0",
    trade: "gifts",
    routes: ["es-mx"],
    title: "Tu tienda de regalos y fiestas en 4 pasos",
    summary:
      "Da de alta tus artículos, registra tu compra, arma tu paquete de fiesta y véndelo como un solo producto: cada cosa que lleva se descuenta sola de tu inventario.",
    duration: "4:03",
    thumbnail: giftsTour,
  },

  // Canadá en inglés, de @SellPointyCanada (Carlos, 2026-12-06): el corto de
  // Diego con la voz de Erik y el recorrido con la de Danielle. Sin farmacia,
  // porque Canadá no la anuncia (CONTENIDO §7.4).
  {
    youtubeId: "igXLKLHgPSI",
    trade: "grocery",
    routes: ["en-ca"],
    title: "A day at Diego's grocery store",
    summary:
      "Cases counted by hand, the price of cheese on a calculator and a day without knowing how much he made. Here's how his store changed with SellPointy.",
    duration: "4:27",
    thumbnail: groceryStoryEn,
    featured: true,
  },
  {
    youtubeId: "VUFyYOCaq0w",
    trade: "grocery",
    routes: ["en-ca"],
    title: "Your grocery store in 3 steps",
    summary:
      "Sell by weight and by the piece, from adding your products to ringing them up, and your inventory updates itself, gram by gram.",
    duration: "3:14",
    thumbnail: groceryTourEn,
  },
  {
    youtubeId: "msAcKTj8qe0",
    trade: "restaurant",
    routes: ["en-ca"],
    title: "A day at Diego's restaurant",
    summary:
      "Orders on paper, dishes with no known cost and a day without knowing how much he made. Here's how his restaurant changed with SellPointy.",
    duration: "5:29",
    thumbnail: restaurantStoryEn,
    featured: true,
  },
  {
    youtubeId: "tcJLUkpXq3c",
    trade: "restaurant",
    routes: ["en-ca"],
    title: "Your restaurant in 4 steps",
    summary:
      "Add your ingredients, record your purchase, build your recipes and sell at the table: your inventory updates itself.",
    duration: "4:49",
    thumbnail: restaurantTourEn,
  },
  // La bakery llegó el 2026-12-13, con las mismas voces.
  {
    youtubeId: "LUYMKdzXW2s",
    trade: "bakery",
    routes: ["en-ca"],
    title: "A day at Diego's bakery",
    summary:
      "Adding up every order in his head, running out of croissants and a day without knowing how much he made. Here's how his bakery changed with SellPointy.",
    duration: "4:29",
    thumbnail: bakeryStoryEn,
    featured: true,
  },
  {
    youtubeId: "K3PZmnvBfq8",
    trade: "bakery",
    routes: ["en-ca"],
    title: "Your bakery in 4 steps",
    summary:
      "Add what you bake, record each batch, ring up the order and count what didn't sell, so you can decide how much to bake tomorrow.",
    duration: "3:53",
    thumbnail: bakeryTourEn,
  },
  {
    youtubeId: "P90naWlAVj4",
    trade: "cafe",
    routes: ["en-ca"],
    title: "A day at Diego's café",
    summary:
      "Cashing out by hand, running out of milk in front of a customer and a day without knowing how much he made. Here's how his café changed with SellPointy.",
    duration: "3:28",
    thumbnail: cafeStoryEn,
    featured: true,
  },
  {
    youtubeId: "KyB7Y4zCxcw",
    trade: "cafe",
    routes: ["en-ca"],
    title: "Your café in 4 steps",
    summary:
      "Add your supplies, build the cappuccino recipe and ring it up: the coffee and the milk come off your stock on their own, cup by cup.",
    duration: "3:24",
    thumbnail: cafeTourEn,
  },
];

/**
 * Los tutoriales, en las mismas listas y el mismo orden que en YouTube (Carlos,
 * 2026-12-14; tres listas desde el 2026-12-17). No son de un giro, así que no
 * tienen píldora: se ven siempre, debajo de los videos por giro, una sección por
 * lista. Canadá no los lleva: están en español y hablan de RFC, IVA y pesos.
 */
export const TUTORIALS: readonly Tutorial[] = [
  {
    anchor: "first-sale",
    youtubeId: "2SisbYBRvGI",
    playlist: "first-steps",
    routes: ["es-mx"],
    title: "Haz tu primera venta",
    summary:
      "Crea tu cuenta, configura tu negocio, agrega tu primer producto y cóbralo, paso a paso.",
    duration: "4:32",
    thumbnail: firstSale,
  },
  {
    anchor: "load-products",
    youtubeId: "F0x-v4OmbEQ",
    playlist: "first-steps",
    routes: ["es-mx"],
    title: "Carga todos tus productos",
    summary:
      "Da de alta tu catálogo con el lector de código de barras o con un archivo de Excel, y corrige los errores antes de guardar.",
    duration: "3:20",
    thumbnail: loadProducts,
  },
  {
    anchor: "connect-devices",
    youtubeId: "ipRFUu-prCg",
    playlist: "first-steps",
    routes: ["es-mx"],
    title: "Conecta tu lector y tu impresora",
    summary: "Prueba tu lector de códigos, úsalo en la caja e imprime tu primer ticket.",
    duration: "2:51",
    thumbnail: connectDevices,
  },
  {
    anchor: "ticket-setup",
    youtubeId: "Wg4mM5jRp3U",
    playlist: "first-steps",
    routes: ["es-mx"],
    title: "Configura tu ticket",
    summary:
      "Elige tu papel, completa tus datos, sube tu logotipo y escribe un mensaje para tus clientes.",
    duration: "2:28",
    thumbnail: ticketSetup,
  },
  {
    anchor: "cash-shift",
    youtubeId: "AaXcIi8SQm8",
    playlist: "first-steps",
    routes: ["es-mx"],
    title: "Abre y cierra tu turno de caja",
    summary:
      "Registra tus retiros de efectivo, cuenta tu dinero y mira al momento si falta o sobra.",
    duration: "3:14",
    thumbnail: cashShift,
  },
  {
    anchor: "invite-team",
    youtubeId: "_vPFwYD6HZ4",
    playlist: "first-steps",
    routes: ["es-mx"],
    title: "Invita a tu equipo",
    summary: "Dale a cada persona su propio usuario y su rol, para saber quién cobró cada venta.",
    duration: "2:36",
    thumbnail: inviteTeam,
  },
  {
    anchor: "entries-exits",
    youtubeId: "6YK6HIxNrds",
    playlist: "inventory",
    routes: ["es-mx"],
    title: "Registra tus entradas y salidas",
    summary:
      "Registra lo que llega y lo que sale sin venderse, para saber siempre cuántas piezas debes tener.",
    duration: "3:13",
    thumbnail: entriesExits,
  },
  {
    anchor: "purchases",
    youtubeId: "OLBnSieUpBQ",
    playlist: "inventory",
    routes: ["es-mx"],
    title: "Registra tus compras",
    summary: "Captura las facturas de tu proveedor y deja al día tus existencias y tus costos.",
    duration: "3:00",
    thumbnail: purchases,
  },
  {
    anchor: "stock-kardex",
    youtubeId: "NLqdZoh46sU",
    playlist: "inventory",
    routes: ["es-mx"],
    title: "Cuánto tienes y por qué cambió",
    summary:
      "Mira tus existencias, lee el kardex renglón por renglón y fija un mínimo para saber cuándo volver a pedir.",
    duration: "2:16",
    thumbnail: stockKardex,
  },
  {
    anchor: "physical-count",
    youtubeId: "Mnd5_c5ARo8",
    playlist: "inventory",
    routes: ["es-mx"],
    title: "Haz tu inventario físico",
    summary:
      "Descarga la hoja, cuenta, súbela y confirma, para que tu sistema y tu estante vuelvan a cuadrar.",
    duration: "2:39",
    thumbnail: physicalCount,
  },
  {
    anchor: "split-payment",
    youtubeId: "dx-wh6TP7xY",
    playlist: "day-to-day",
    routes: ["es-mx"],
    title: "Cobra con varios métodos",
    summary:
      "Una parte con tarjeta y otra en efectivo en la misma venta, con el cambio y la propina en su lugar.",
    duration: "2:47",
    thumbnail: splitPayment,
  },
  {
    anchor: "weight-and-packs",
    youtubeId: "i7OJvgQMAXQ",
    playlist: "day-to-day",
    routes: ["es-mx"],
    title: "Vende por peso y por caja",
    summary:
      "Da de alta lo que se pesa y la caja de lo que vendes por pieza, y cobra todo junto sin calculadora.",
    duration: "3:05",
    thumbnail: weightAndPacks,
  },
  {
    anchor: "quotes",
    youtubeId: "b-edDz9eBOc",
    playlist: "day-to-day",
    routes: ["es-mx"],
    title: "Cotiza y cobra la cotización",
    summary: "Arma una cotización, entrégala en papel y cóbrala después con un escaneo.",
    duration: "2:27",
    thumbnail: quotes,
  },
  {
    anchor: "dashboard",
    youtubeId: "sYJnprChGDI",
    playlist: "day-to-day",
    routes: ["es-mx"],
    title: "Revisa cómo va tu negocio",
    summary: "Qué revisar cada mañana en tu Panel y qué reporte abrir cuando tengas una duda.",
    duration: "2:45",
    thumbnail: dashboard,
  },
];

export const tutorials = (route: Route): Tutorial[] =>
  TUTORIALS.filter((video) => video.routes.includes(route));

export interface TutorialGroup {
  playlist: TutorialPlaylist;
  videos: Tutorial[];
}

/** Las listas con tutoriales en una versión, en el orden de la página. */
export function tutorialsByPlaylist(route: Route): TutorialGroup[] {
  return TUTORIAL_PLAYLISTS.map((playlist) => ({
    playlist,
    videos: tutorials(route).filter((video) => video.playlist === playlist),
  })).filter((group) => group.videos.length > 0);
}

export const youtubeUrl = (video: BaseVideo) =>
  `https://www.youtube.com/watch?v=${video.youtubeId}`;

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
