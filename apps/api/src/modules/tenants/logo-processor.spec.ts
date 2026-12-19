import {
  TICKET_LOGO_MAX_HEIGHT,
  TICKET_LOGO_MAX_INPUT_BYTES,
  TICKET_LOGO_MAX_STORED_BYTES,
  TICKET_LOGO_MAX_WIDTH,
} from "@sellpoint/shared";
import sharp from "sharp";
import { LogoRejected, processTicketLogo } from "./logo-processor";

/**
 * F4-TICKETCFG-03 — el procesador de logotipos es una función PURA sobre
 * bytes: lo que entra es una foto cualquiera; lo que sale es lo que la
 * térmica puede imprimir. Las imágenes se GENERAN aquí con sharp — nada
 * binario en el repo.
 */
describe("processTicketLogo (F4-TICKETCFG-03)", () => {
  jest.setTimeout(30_000);

  /** Una foto a color, ruidosa (para que pese) y grande. */
  async function fotoAColor(width: number, height: number): Promise<Buffer> {
    const ruido = Buffer.alloc(width * height * 3);
    let semilla = 7;
    for (let i = 0; i < ruido.length; i += 1) {
      semilla = (semilla * 1103515245 + 12345) & 0x7fffffff;
      ruido[i] = semilla % 256;
    }
    return sharp(ruido, { raw: { width, height, channels: 3 } })
      .jpeg({ quality: 60 })
      .toBuffer();
  }

  it("una foto a color grande (más de 1 MB) sale como PNG gris, pequeño y proporcional", async () => {
    const entrada = await fotoAColor(3000, 2000);
    // Grande de verdad, pero dentro de lo que se acepta subir (2 MB).
    expect(entrada.byteLength).toBeGreaterThan(1_000_000);
    expect(entrada.byteLength).toBeLessThanOrEqual(TICKET_LOGO_MAX_INPUT_BYTES);
    const { png, width, height } = await processTicketLogo(entrada);
    expect(png.byteLength).toBeLessThanOrEqual(TICKET_LOGO_MAX_STORED_BYTES);
    expect(width).toBeLessThanOrEqual(TICKET_LOGO_MAX_WIDTH);
    expect(height).toBeLessThanOrEqual(TICKET_LOGO_MAX_HEIGHT);
    // 3:2 se conserva (tolerancia de un píxel de redondeo).
    expect(Math.abs(width / height - 1.5)).toBeLessThan(0.02);
    const meta = await sharp(png).metadata();
    expect(meta.format).toBe("png");
    expect(meta.width).toBe(width);
    // Gris de verdad: los tres canales valen lo mismo en cada píxel muestreado.
    const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
    for (let px = 0; px < 50; px += 1) {
      const i = px * Math.floor(data.length / 50 / info.channels) * info.channels;
      expect(data[i]).toBe(data[i + 1]);
      expect(data[i + 1]).toBe(data[i + 2]);
    }
  });

  it("un PNG con transparencia sale con fondo BLANCO: en térmica lo transparente se imprime negro", async () => {
    const conAlfa = await sharp({
      create: { width: 200, height: 100, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
    })
      .png()
      .toBuffer();
    const { png } = await processTicketLogo(conAlfa);
    const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
    expect(info.channels).toBeLessThanOrEqual(3);
    // Esquina superior izquierda: blanco.
    expect(data[0]).toBe(255);
  });

  it("una imagen pequeña no se agranda", async () => {
    const chica = await sharp({
      create: { width: 100, height: 40, channels: 3, background: "#333" },
    })
      .png()
      .toBuffer();
    const { width, height } = await processTicketLogo(chica);
    expect(width).toBe(100);
    expect(height).toBe(40);
  });

  it("lo que no es imagen rebota como not_image, sin procesar", async () => {
    await expect(processTicketLogo(Buffer.from("hola, no soy una imagen"))).rejects.toMatchObject({
      reason: "not_image",
    });
  });

  it("más de 2 MB de entrada rebota como too_large antes de tocar la imagen", async () => {
    const gigante = Buffer.alloc(2 * 1024 * 1024 + 1, 1);
    await expect(processTicketLogo(gigante)).rejects.toBeInstanceOf(LogoRejected);
    await expect(processTicketLogo(gigante)).rejects.toMatchObject({ reason: "too_large" });
  });

  it("una imagen diminuta rebota como too_small: no hay nada que imprimir", async () => {
    const puntito = await sharp({
      create: { width: 8, height: 8, channels: 3, background: "#000" },
    })
      .png()
      .toBuffer();
    await expect(processTicketLogo(puntito)).rejects.toMatchObject({ reason: "too_small" });
  });

  /** F10-SEC2-03 — tope de contenido: megapíxeles y formatos. */
  it("un PNG de más de 16 megapíxeles rebota como too_many_pixels, rápido y aunque pese pocos KB", async () => {
    const enorme = await sharp({
      create: { width: 5000, height: 4000, channels: 3, background: "#336699" },
    })
      .png({ compressionLevel: 9 })
      .toBuffer();
    expect(enorme.byteLength).toBeLessThan(TICKET_LOGO_MAX_INPUT_BYTES);
    const inicio = performance.now();
    await expect(processTicketLogo(enorme)).rejects.toMatchObject({ reason: "too_many_pixels" });
    expect(performance.now() - inicio).toBeLessThan(1000);
  });

  /**
   * 2026-12-19 — el logotipo del ticket se ensanchó (70 % del ancho útil y
   * 12 mm de alto en 80 mm): un logotipo horizontal de 635 × 160 se guarda
   * COMPLETO, sin reducirlo al ancho viejo de 384.
   */
  it("un logotipo horizontal de 1270 × 320 se guarda en 635 × 160, sin perder alto", async () => {
    const entrada = await fotoAColor(1270, 320);
    const { png, width, height } = await processTicketLogo(entrada);
    expect({ width, height }).toEqual({ width: 635, height: 160 });
    expect(png.byteLength).toBeLessThanOrEqual(TICKET_LOGO_MAX_STORED_BYTES);
    const meta = await sharp(png).metadata();
    expect({ width: meta.width, height: meta.height }).toEqual({ width: 635, height: 160 });
  });

  it("un logotipo de 384 × 160 (o de esa proporción) se sigue guardando en 384 × 160", async () => {
    for (const [w, h] of [
      [384, 160],
      [768, 320],
    ] as const) {
      const { width, height } = await processTicketLogo(await fotoAColor(w, h));
      expect({ width, height }).toEqual({ width: 384, height: 160 });
    }
  });

  it("exactamente 16 megapíxeles todavía se aceptan", async () => {
    const justo = await sharp({
      create: { width: 4000, height: 4000, channels: 3, background: "#336699" },
    })
      .png({ compressionLevel: 9 })
      .toBuffer();
    const { width, height } = await processTicketLogo(justo);
    expect(width).toBeLessThanOrEqual(TICKET_LOGO_MAX_WIDTH);
    expect(height).toBeLessThanOrEqual(TICKET_LOGO_MAX_HEIGHT);
  });

  it("un GIF rebota como unsupported_format", async () => {
    const gif = await sharp({
      create: { width: 100, height: 100, channels: 3, background: "#336699" },
    })
      .gif()
      .toBuffer();
    await expect(processTicketLogo(gif)).rejects.toMatchObject({ reason: "unsupported_format" });
  });

  it("PNG, JPEG y WebP siguen entrando", async () => {
    const base = sharp({
      create: { width: 200, height: 100, channels: 3, background: "#336699" },
    });
    for (const buffer of [
      await base.clone().png().toBuffer(),
      await base.clone().jpeg().toBuffer(),
      await base.clone().webp().toBuffer(),
    ]) {
      const { png } = await processTicketLogo(buffer);
      expect(png.byteLength).toBeGreaterThan(0);
    }
  });
});
