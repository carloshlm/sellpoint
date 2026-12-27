import {
  type DocumentCounts,
  formatAddress,
  formatQuantity,
  type Locale,
  localeToBcp47,
  unitName,
} from "@sellpoint/shared";
import type PdfPrinter from "pdfmake";
import type { TDocumentDefinitions } from "pdfmake/interfaces";
import { withPdfSlot } from "./pdf-slot";

/** Traduce una clave; lo inyecta el service con el locale del usuario. */
export type Translate = (key: string) => string;

/** Las fuentes estándar del visor, como en el PDF de inventario. */
export const FONTS = {
  Roboto: {
    normal: "Helvetica",
    bold: "Helvetica-Bold",
    italics: "Helvetica-Oblique",
    bolditalics: "Helvetica-BoldOblique",
  },
};

export const GRIS = "#666666";

/** El negocio, tal como lo deja imprimir su configuración del ticket (F4-TICKETCFG-07). */
export interface PdfTenant {
  name: string;
  legalName: string | null;
  address: string | null;
  phone: string | null;
  /** La del NEGOCIO: las fechas del papel se leen en su calendario. */
  timezone: string;
  showBusinessName: boolean;
  showAddress: boolean;
  showPhone: boolean;
}

/**
 * Los bloques que comparten TODOS los papeles de hoja carta: el documento de
 * inventario, el cierre de turno, la compra, la orden de compra y los papeles
 * del consultorio. Funciones puras que devuelven nodos de pdfmake; cada
 * renderer arma con ellas su `docDefinition` y se prueba leyendo QUÉ dice el
 * papel, no comparando bytes.
 *
 * Nacieron en `medical-clinic/medical-pdf-blocks.ts` (F9-CLINIC-DOC-05) y ahí
 * se quedaron cuando los demás papeles empezaron a usarlas, así que el núcleo
 * dependía del consultorio. Se mudaron aquí el 2026-12-06; en el consultorio
 * quedan solo el bloque del paciente y la firma del médico. La barrera
 * `modules/no-vertical-imports.spec.ts` impide que vuelva a pasar.
 */
export function fecha(value: Date, locale: Locale, timeZone: string): string {
  const bcp47 = localeToBcp47(locale);
  // F10-MANFIX-19 — la HORA en el idioma PLANO («es»/«en»): con `es-MX` el
  // MISMO `Intl.DateTimeFormat` que arma la fecha imprimía «4:15 p.m.», el
  // formato de 12 horas que la 16 ya había sacado de la barra del turno y el
  // panel del vendedor. La FECHA sigue con el `locale` convertido a BCP-47
  // porque ahí sí importa conservar el cero a la izquierda del mes.
  try {
    const fecha = new Intl.DateTimeFormat(bcp47, { dateStyle: "short", timeZone }).format(value);
    const hora = new Intl.DateTimeFormat(locale, { timeStyle: "short", timeZone }).format(value);
    return `${fecha} ${hora}`;
  } catch {
    const fecha = new Intl.DateTimeFormat(bcp47, {
      dateStyle: "short",
      timeZone: "UTC",
    }).format(value);
    const hora = new Intl.DateTimeFormat(locale, { timeStyle: "short", timeZone: "UTC" }).format(
      value,
    );
    return `${fecha} ${hora}`;
  }
}

/** Un día de calendario (`YYYY-MM-DD`) en palabras, sin que el huso lo corra. */
export function fechaDeCalendario(iso: string, locale: Locale): string {
  return new Intl.DateTimeFormat(localeToBcp47(locale), {
    dateStyle: "long",
    timeZone: "UTC",
  }).format(new Date(`${iso}T12:00:00Z`));
}

export const dato = (label: string, value: string | null) =>
  value === null || value === "" ? [] : [{ text: [{ text: `${label}: `, bold: true }, value] }];

/**
 * «Renglones» y «Piezas», una por fila, debajo de la tabla (Carlos,
 * 2026-12-23): los mismos números que trae la factura del proveedor. Lo que va
 * a granel lleva su propia fila, con el nombre de su unidad: «Kilogramos: 2.500».
 */
export function bloqueDeConteo(counts: DocumentCounts, t: Translate, locale: Locale) {
  return {
    stack: [
      { text: `${t("pdf.countLines")}: ${counts.lines}` },
      ...(counts.pieces === null ? [] : [{ text: `${t("pdf.countPieces")}: ${counts.pieces}` }]),
      ...counts.measures.map(({ unit, quantity }) => ({
        text: `${unitName(unit, locale, { plural: true })}: ${formatQuantity(quantity, unit)}`,
      })),
    ],
    bold: true,
    fontSize: 9,
    margin: [0, 10, 0, 0] as [number, number, number, number],
  };
}

export function encabezadoNegocio(tenant: PdfTenant, t: Translate) {
  return [
    ...(tenant.showBusinessName
      ? [{ text: tenant.legalName ?? tenant.name, bold: true, fontSize: 13 }]
      : []),
    ...(tenant.address === null || !tenant.showAddress
      ? []
      : [{ text: tenant.address, fontSize: 9, color: GRIS }]),
    ...(tenant.phone === null || !tenant.showPhone
      ? []
      : [
          {
            text: `${t("pdf.phone")}: ${tenant.phone}`,
            fontSize: 9,
            color: GRIS,
          },
        ]),
  ];
}

/** F1-ADDR-07: la dirección en una línea, en el orden de su país. */
export function direccionEnLinea(tenant: {
  address: string | null;
  addressLine2: string | null;
  city: string | null;
  region: string | null;
  postalCode: string | null;
  country: string | null;
}): string | null {
  const linea = formatAddress(
    {
      line1: tenant.address,
      line2: tenant.addressLine2,
      city: tenant.city,
      region: tenant.region,
      postalCode: tenant.postalCode,
    },
    tenant.country,
  );
  return linea === "" ? null : linea;
}

/**
 * Del `docDefinition` al binario, para todos los papeles de hoja carta. Pasa
 * por el lugar único de los PDF (`pdf-slot.ts`): si no le toca a tiempo, lanza
 * `PdfBusyException` (503).
 */
export function renderizar(printer: PdfPrinter, definition: unknown): Promise<Buffer> {
  return withPdfSlot(
    () =>
      new Promise<Buffer>((resolve, reject) => {
        const pdf = printer.createPdfKitDocument(definition as TDocumentDefinitions);
        const chunks: Buffer[] = [];
        pdf.on("data", (chunk: Buffer) => chunks.push(chunk));
        pdf.on("end", () => resolve(Buffer.concat(chunks)));
        pdf.on("error", reject);
        pdf.end();
      }),
  );
}
