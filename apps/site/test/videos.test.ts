import { describe, expect, it } from "vitest";
import { ROUTES, type Route } from "../src/config/markets";
import {
  isoDuration,
  TUTORIAL_PLAYLISTS,
  TUTORIALS,
  tutorials,
  tutorialsByPlaylist,
  VIDEO_ROUTES,
  VIDEO_TRADES,
  VIDEOS,
  videosByTrade,
  videosPath,
} from "../src/config/videos";
import { getMessages } from "../src/i18n";
import { readDist } from "./dist";

// F11-SITE-VIDEO — la página de videos por giro, leída del sitio construido.

const pageOf = (route: Route) => readDist(`${videosPath(route).slice(1)}index.html`);
const homeOf = (route: string) => readDist(`${route}/index.html`);
const escaped = (text: string) => text.replace(/&/g, "&amp;").replace(/"/g, "&quot;");

/** El panel de un giro: desde su `<section>` hasta su cierre. */
function panelOf(html: string, trade: string): string {
  const start = html.indexOf(`data-trade-panel="${trade}"`);
  expect(start, trade).toBeGreaterThan(-1);
  return html.slice(start, html.indexOf("</section>", start));
}

/** Los identificadores de YouTube de un panel, en el orden en que se ven. */
const youtubeIdsOf = (panel: string) =>
  [...panel.matchAll(/href="https:\/\/www\.youtube\.com\/watch\?v=([\w-]+)"/g)].map((m) => m[1]);

describe("la configuración de videos", () => {
  it("cada video se ofrece en al menos una versión, y ningún video se repite", () => {
    const all = [...VIDEOS, ...TUTORIALS];
    for (const video of all) expect(video.routes.length, video.youtubeId).toBeGreaterThan(0);
    const ids = all.map((video) => video.youtubeId);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("cada giro tiene a lo más UN destacado por versión", () => {
    // Dos destacados se pelearían el lugar grande y ninguno resaltaría.
    for (const route of ROUTES) {
      for (const { trade, videos } of videosByTrade(route)) {
        expect(videos.filter((video) => video.featured).length, `${route}:${trade}`).toBeLessThan(
          2,
        );
      }
    }
  });

  it("los tutoriales solo van donde hay página de videos, cada uno con su ancla", () => {
    for (const route of ROUTES)
      if (tutorials(route).length > 0) expect(VIDEO_ROUTES).toContain(route);
    const anchors = TUTORIALS.map((video) => video.anchor);
    expect(new Set(anchors).size).toBe(anchors.length);
    // El ancla de un giro marca su píldora, y la de una lista es su sección: un tutorial no
    // puede usar ninguna de las dos.
    for (const anchor of anchors) {
      expect(VIDEO_TRADES).not.toContain(anchor);
      expect(TUTORIAL_PLAYLISTS).not.toContain(anchor);
    }
  });

  it("la duración se escribe como en YouTube y se traduce a ISO 8601", () => {
    for (const video of [...VIDEOS, ...TUTORIALS])
      expect(video.duration).toMatch(/^\d{1,2}:[0-5]\d$/);
    expect(isoDuration("4:31")).toBe("PT4M31S");
  });
});

describe("la página de videos", () => {
  it("existe solo en las versiones que tienen videos — hoy, México en español y Canadá en inglés", () => {
    expect(VIDEO_ROUTES).toEqual(["es-mx", "en-ca"]);
  });

  // Los enlaces que dio Carlos el 2026-12-05: en cada giro, el corto de Diego
  // y después el recorrido. «Resaltado el video del corto de Diego que es el
  // video más importante para convencer clientes». El 2026-12-06 cambiaron los
  // dos del restaurante: el cobro en la mesa con la propina. El 2026-12-08 llegó
  // la tienda de ropa: «ya subí los videos puedes agregar el negocio de tienda
  // de ropa en la página de sellpointy.com en México». El 2026-12-11, tres giros
  // más: «puedes actualizar la página en producción con los nuevos tipos de
  // negocios» (refaccionaria, tienda de regalos y zapatería); y el mismo día,
  // «agrega ferretería a la página de videos». El 2026-12-13, la panadería, la
  // papelería y los cosméticos. El 2026-12-17, la carnicería: «ya he creado las 3
  // playlist y he subido los videos para México, puedes agregarlos a la página
  // sellpointy.com?».
  it.each([
    ["grocery", "zCrsQjdnK-A", "E_mo0jL5uHc"],
    ["restaurant", "3hdznspA28Q", "EV92Aw4cjyw"],
    ["pharmacy", "wCSLY--n4hI", "QpuePB0Lsts"],
    ["hardware", "Njp-mEld3iY", "zBhU3MySmqA"],
    ["bakery", "lgdsW6zaC0Q", "-YuE8yApJ7o"],
    ["butcher", "Sl5Koi4Ghts", "noYan-ueMIQ"],
    ["stationery", "cpDSoz15X-M", "oYAsnrC3KCY"],
    ["clothing", "CXckuGlvkEI", "XD3esZyaQ-Y"],
    ["shoes", "SNUZ1RUBajo", "4x90BYJHEDY"],
    ["cosmetics", "VDhrYy9_p88", "xebg-xxeVaI"],
    ["autoparts", "wiCNCOoMVXA", "gTT6b7GRb0M"],
    ["cafe", "Gt1_LzjKTr8", "N-NcJo5yU4w"],
    ["gifts", "7qfMbSHD4Zc", "UEddkmNZHL0"],
  ])(
    "%s: el corto de Diego va primero y destacado, y después el recorrido",
    (trade, story, tour) => {
      const panel = panelOf(pageOf("es-mx"), trade);
      expect(youtubeIdsOf(panel)).toEqual([story, tour]);
      const featured = panel.slice(0, panel.indexOf(tour));
      expect(featured).toMatch(/class="card featured"/);
      expect(featured).toContain(getMessages("es-mx").videos.featured);
      expect(panel.slice(panel.indexOf(tour))).not.toContain(getMessages("es-mx").videos.featured);
    },
  );

  // La ferretería y la tienda de ropa van donde «Para quién» pone las ferreterías
  // y las boutiques: entre las farmacias y las cafeterías. La zapatería la sigue (las dos venden por modelo,
  // talla y color), y a ella los cosméticos (por modelo y tono). La panadería y la
  // papelería van donde «Para quién» las pone, la refaccionaria también, y la tienda
  // de regalos y fiestas, que «Para quién» no menciona, al final. La carnicería, que
  // tampoco menciona, junto a la panadería: las dos venden lo del día.
  it("el selector de México lleva los trece giros, en el orden de «Para quién»", () => {
    const options = [...pageOf("es-mx").matchAll(/<input\b[^>]*type="radio"[^>]*value="([^"]+)"/g)];
    expect(options.map((m) => m[1])).toEqual([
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
    ]);
  });

  // Los enlaces de @SellPointyCanada que dio Carlos el 2026-12-06: el mismo orden,
  // el corto de Diego con la voz de Erik y el recorrido con la de Danielle.
  it.each([
    ["grocery", "igXLKLHgPSI", "VUFyYOCaq0w"],
    ["restaurant", "msAcKTj8qe0", "tcJLUkpXq3c"],
    ["bakery", "LUYMKdzXW2s", "K3PZmnvBfq8"],
    ["cafe", "P90naWlAVj4", "KyB7Y4zCxcw"],
  ])(
    "Canadá, %s: el corto de Diego va primero y destacado, y después el recorrido",
    (trade, story, tour) => {
      const panel = panelOf(pageOf("en-ca"), trade);
      expect(youtubeIdsOf(panel)).toEqual([story, tour]);
      const featured = panel.slice(0, panel.indexOf(tour));
      expect(featured).toMatch(/class="card featured"/);
      expect(featured).toContain(getMessages("en-ca").videos.featured);
    },
  );

  it("el selector de Canadá lleva cuatro giros: Canadá no anuncia farmacias (CONTENIDO §7.4)", () => {
    const options = [...pageOf("en-ca").matchAll(/<input\b[^>]*type="radio"[^>]*value="([^"]+)"/g)];
    expect(options.map((m) => m[1])).toEqual(["grocery", "restaurant", "bakery", "cafe"]);
  });

  it.each([...VIDEO_ROUTES])(
    "/%s/videos/: una píldora y un panel por cada giro con videos",
    (route) => {
      const html = pageOf(route);
      const { videos: copy } = getMessages(route);
      const groups = videosByTrade(route);
      const options = [...html.matchAll(/<input\b[^>]*type="radio"[^>]*value="([^"]+)"/g)].map(
        (m) => m[1],
      );
      expect(options).toEqual(groups.map((group) => group.trade));
      for (const { trade, videos } of groups) {
        const panel = panelOf(html, trade);
        expect(panel).toContain(escaped(copy.trades[trade]));
        expect(youtubeIdsOf(panel)).toEqual(videos.map((video) => video.youtubeId));
      }
      // Los giros sin videos no aparecen: una píldora que no lleva a nada es una promesa rota.
      for (const trade of VIDEO_TRADES.filter((t) => !groups.some((g) => g.trade === t))) {
        expect(html).not.toContain(`value="${trade}"`);
      }
    },
  );

  it.each([...VIDEO_ROUTES])(
    "/%s/videos/: las miniaturas viajan desde el sitio, no desde YouTube",
    (route) => {
      // La CSP solo deja cargar imágenes propias (`img-src 'self'`).
      const html = pageOf(route);
      const sources = [...html.matchAll(/<(?:img|source)\b[^>]*?\b(?:src|srcset)="([^"]+)"/g)].map(
        (m) => m[1] as string,
      );
      expect(sources.length).toBeGreaterThan(0);
      for (const source of sources) expect(source).toMatch(/^\/_astro\//);
      expect(html).not.toMatch(/ytimg|img\.youtube|youtube\.com\/embed/);
    },
  );

  it.each([...VIDEO_ROUTES])(
    "/%s/videos/: cada video abre YouTube en otra pestaña, y lo avisa",
    (route) => {
      const html = pageOf(route);
      const links = [
        ...html.matchAll(
          /<a\b([^>]*href="https:\/\/www\.youtube\.com[^"]*"[^>]*)>([\s\S]*?)<\/a>/g,
        ),
      ];
      expect(links.length).toBe(
        [...VIDEOS, ...TUTORIALS].filter((video) => video.routes.includes(route)).length,
      );
      for (const [, attrs, body] of links) {
        expect(attrs).toContain('target="_blank"');
        expect(attrs).toMatch(/rel="[^"]*noopener/);
        expect(body).toContain(getMessages(route).videos.newTab);
      }
    },
  );

  // Los tutoriales (Carlos, 2026-12-14). No son de un giro: se ven siempre, sin elegir nada, después
  // de los videos por giro y antes de «Empieza gratis». Desde el 2026-12-17 van en tres secciones,
  // las mismas listas de YouTube y en el mismo orden.
  it.each([
    [
      "first-steps",
      "Primeros pasos con SellPointy",
      ["2SisbYBRvGI", "F0x-v4OmbEQ", "ipRFUu-prCg", "Wg4mM5jRp3U", "AaXcIi8SQm8", "_vPFwYD6HZ4"],
    ],
    [
      "inventory",
      "Controla tu inventario",
      ["6YK6HIxNrds", "OLBnSieUpBQ", "NLqdZoh46sU", "Mnd5_c5ARo8"],
    ],
    [
      "day-to-day",
      "Tu día a día con SellPointy",
      ["dx-wh6TP7xY", "i7OJvgQMAXQ", "b-edDz9eBOc", "sYJnprChGDI"],
    ],
  ])("México: la sección «%s» lleva su lista de YouTube, en orden", (playlist, heading, ids) => {
    const html = pageOf("es-mx");
    const at = html.indexOf(`<section id="${playlist}"`);
    expect(at, playlist).toBeGreaterThan(-1);
    const block = html.slice(at, html.indexOf("</section>", at));
    expect(block).toMatch(new RegExp(`<h2[^>]*>${heading}</h2>`));
    expect(youtubeIdsOf(block)).toEqual(ids);
  });

  it("México: las tres listas van después de los giros, en su orden, y antes del cierre", () => {
    const html = pageOf("es-mx");
    const starts = TUTORIAL_PLAYLISTS.map((playlist) => html.indexOf(`<section id="${playlist}"`));
    expect(starts[0]).toBeGreaterThan(html.lastIndexOf('<section id="gifts"'));
    expect(starts).toEqual([...starts].sort((a, b) => a - b));
    expect(starts.at(-1)).toBeLessThan(html.indexOf(getMessages("es-mx").videos.closing));
    expect(tutorialsByPlaylist("es-mx").map((group) => group.playlist)).toEqual([
      ...TUTORIAL_PLAYLISTS,
    ]);
  });

  it.each([...VIDEO_ROUTES])("/%s/videos/: ningún id se repite en la página", (route) => {
    // Un ancla repetida abriría otra parte de la página que la que se compartió.
    const ids = [...pageOf(route).matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
  });

  it("cada tutorial se comparte con su ancla", () => {
    const html = pageOf("es-mx");
    for (const { anchor, youtubeId } of tutorials("es-mx")) {
      const at = html.indexOf(`<li id="${anchor}"`);
      expect(at, anchor).toBeGreaterThan(-1);
      expect(youtubeIdsOf(html.slice(at, html.indexOf("</li>", at)))).toEqual([youtubeId]);
    }
    // La del primer tutorial ya se compartió así: no puede cambiar.
    expect(tutorials("es-mx")[0]?.anchor).toBe("first-sale");
  });

  it("Canadá no lleva los tutoriales: están en español y hablan de RFC, IVA y pesos", () => {
    expect(tutorials("en-ca")).toEqual([]);
    for (const playlist of TUTORIAL_PLAYLISTS)
      expect(pageOf("en-ca")).not.toContain(`id="${playlist}"`);
  });

  // Más adelante tal vez se pida tarjeta para pagar con Stripe (Carlos, 2026-12-14).
  it("México: el cierre ya no promete «sin tarjeta»", () => {
    expect(pageOf("es-mx")).toContain("Pruébalo gratis 14 días, con todas las funciones.");
    expect(getMessages("es-mx").videos.closing).not.toContain("tarjeta");
  });

  it.each([...VIDEO_ROUTES])("/%s/videos/: el selector funciona sin JavaScript", (route) => {
    // Un renglón de CSS por giro, dentro de `@supports`: sin `:has()` se ven todos.
    const html = pageOf(route);
    for (const { trade } of videosByTrade(route)) {
      expect(html).toMatch(
        new RegExp(
          `@supports selector\\(:has\\(a\\)\\)\\{[^<]*input\\[value="${trade}"\\]:checked`,
        ),
      );
    }
  });
});

describe("los enlaces a la página de videos", () => {
  it.each([...ROUTES])(
    "/%s/: el pie y «Para quién» enlazan a videos solo si la versión los tiene",
    (route) => {
      const html = homeOf(route);
      const href = `href="${videosPath(route)}"`;
      if (VIDEO_ROUTES.includes(route)) {
        // Uno en el pie y otro debajo de los giros.
        expect(html.split(href).length - 1).toBe(2);
      } else {
        expect(html).not.toContain("/videos/");
      }
    },
  );
});
