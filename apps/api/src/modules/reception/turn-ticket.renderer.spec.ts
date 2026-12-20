import { TICKET_LOGO_SVG } from "@sellpoint/shared";
import { buildTurnTicketDefinition, type TurnTicketInput } from "./turn-ticket.renderer";

/**
 * El papel del turno (Carlos, 2026-09-02): una tira térmica, como el ticket
 * de venta, con el número en grande, el nombre del negocio y la fecha y hora
 * en que se generó — todo centrado. Se testea el `docDefinition`, no el
 * binario: lo que importa es QUÉ dice el papel.
 */
describe("buildTurnTicketDefinition", () => {
  const t = (key: string) => key;
  const base: TurnTicketInput = {
    logo: null,
    showBusinessName: true,
    tenant: { name: "Clínica San Rafael" },
    number: 5,
    customerName: "Rosa Luna Ríos",
    createdAt: new Date("2026-09-03T04:30:00.000Z"), // 2-sep 22:30 en CDMX
    timeZone: "America/Mexico_City",
    locale: "es",
    width: "58mm",
  };
  const textos = (def: unknown) => JSON.stringify(def);

  // 2026-12-20 — la térmica solo tiene negro: un gris claro sale tenue o no sale.
  it("las líneas del papel van en negro, nunca en gris", () => {
    const colores = textos(buildTurnTicketDefinition(base, t)).match(
      /"(?:line|fill)?[cC]olor":"[^"]+"/g,
    );

    expect(colores).not.toBeNull();
    expect((colores ?? []).filter((c) => !c.endsWith('"#000000"'))).toEqual([]);
  });

  it("sale del ancho pedido, con alto automático y TODO centrado", () => {
    const def = buildTurnTicketDefinition(base, t) as {
      pageSize: { width: number; height: string };
      content: { alignment?: string }[];
    };
    expect(def.pageSize.height).toBe("auto");
    const ancho = buildTurnTicketDefinition({ ...base, width: "80mm" }, t) as {
      pageSize: { width: number };
    };
    expect(ancho.pageSize.width).toBeGreaterThan(def.pageSize.width);
    // Ninguna línea de texto se alinea a la izquierda: es un papel para leer de frente.
    for (const bloque of def.content) {
      if ("text" in bloque) {
        expect(bloque.alignment).toBe("center");
      }
    }
  });

  it("dice el negocio, TURNO, el número en grande, el cliente y cuándo se generó", () => {
    const def = buildTurnTicketDefinition(base, t) as {
      content: { text?: unknown; fontSize?: number; bold?: boolean }[];
    };
    const numero = def.content.find((b) => b.text === "5");
    expect(numero?.bold).toBe(true);
    expect(numero?.fontSize).toBeGreaterThanOrEqual(40);
    const json = textos(def);
    expect(json).toContain("Clínica San Rafael");
    expect(json).toContain("ticket.turn");
    expect(json).toContain("Rosa Luna Ríos");
    expect(json).toContain("ticket.turnFooter");
    // La fecha en el calendario del NEGOCIO: 2 de septiembre, no 3 (UTC).
    expect(json).toMatch(/2\/9\/2026|02\/09\/26/);
    // F10-MANFIX-19: 22:30, sin «a.m.» ni «p.m.» — el mismo formato que el
    // ticket de venta (`fechaCorta`, ahora compartida entre los dos papeles
    // del mostrador).
    expect(json).toMatch(/22:30/);
    expect(json).not.toMatch(/a\.\s?m\.|p\.\s?m\./i);
  });

  it("sin cliente, no inventa una línea vacía", () => {
    const def = buildTurnTicketDefinition({ ...base, customerName: null }, t) as {
      content: { text?: unknown }[];
    };
    expect(def.content.some((b) => b.text === "")).toBe(false);
    expect(textos(def)).not.toContain("Rosa");
  });

  it("en inglés la fecha se lee en su formato", () => {
    const json = textos(buildTurnTicketDefinition({ ...base, locale: "en" }, t));
    expect(json).toMatch(/9\/2\/26|9\/2\/2026/);
  });

  /** F4-TICKETCFG-06 — el papel del turno lleva el logotipo y respeta el nombre. */
  describe("la configuración del ticket (F4-TICKETCFG-06)", () => {
    it("con logotipo y el nombre apagado: la imagen arriba y ninguna razón social", () => {
      const def = buildTurnTicketDefinition(
        { ...base, logo: { dataUrl: "data:image/png;base64,AAAA" }, showBusinessName: false },
        t,
      );
      const contenido = def.content as Record<string, unknown>[];
      expect(contenido[0]).toMatchObject({
        image: "data:image/png;base64,AAAA",
        alignment: "center",
      });
      const json = JSON.stringify(def);
      expect(json).not.toContain(base.tenant.name);
      // El número sigue siendo lo más grande del papel.
      expect(json).toContain('"fontSize":56');
    });

    it("un preset sale como svg, y sin logotipo el papel empieza por el nombre", () => {
      const conSvg = buildTurnTicketDefinition(
        { ...base, logo: { svg: TICKET_LOGO_SVG.clinic } },
        t,
      );
      expect((conSvg.content as Record<string, unknown>[])[0]).toMatchObject({
        svg: TICKET_LOGO_SVG.clinic,
      });
      // F10-MANFIX-14: el nombre del NEGOCIO, el que la gente conoce. El
      // turno no lleva renglón del RFC, así que el legal no tiene dónde ir.
      const sinLogo = buildTurnTicketDefinition(base, t);
      expect((sinLogo.content as Record<string, unknown>[])[0]).toMatchObject({
        text: base.tenant.name,
        bold: true,
      });
    });
  });
});
