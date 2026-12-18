import {
  hasValidMoneyScale,
  isCountryCode,
  isDiscountCode,
  isE164,
  MONEY_MAX,
  SUPPORTED_CURRENCIES,
} from "@sellpoint/shared";
import { z } from "zod";

// F1-WEB-ONBOARD: PATCH parcial (paso 1 del wizard + futura pantalla de
// configuración de F2), todos los campos opcionales pero al menos uno debe
// venir — mismo criterio que `update-user.dto.ts`. `currency` dispara
// `TenantCurrencyChangeableGuard` en el controller, este schema solo valida
// que sea una moneda soportada (F1-LOCALE-07). `country` (ad-hoc post-Fase 1,
// 2026-08-16, MERCADOS.md §2): sin CHECK SQL de países — la validación vive
// acá, contra el mismo catálogo (`isCountryCode`, `@sellpoint/shared`) que
// alimenta el selector del front, así que un país nuevo se habilita en un
// solo lugar sin migración.
export const updateTenantSchema = z
  .object({
    name: z.string().trim().min(1).max(254).optional(),
    legalName: z.string().trim().min(1).max(254).optional(),
    // F1-TAXID (2026-09-10): BORRABLE (null), como `phone` — capturarlo una
    // vez no lo vuelve obligatorio, y «» cuenta como «sin dato». El FORMATO se
    // valida en el service, que sí ve el país guardado.
    taxId: z
      .string()
      .trim()
      .max(32)
      .nullable()
      .transform((v) => (v === "" ? null : v))
      .optional(),
    address: z.string().trim().min(1).max(200).optional(),
    // F1-ADDR-03: la dirección estructurada. Los tres son BORRABLES (null),
    // como `phone`: capturarlos una vez no los vuelve obligatorios, y «» cuenta
    // como «sin dato». El CP se normaliza y se valida contra el país en el
    // service, que sí ve el país guardado.
    addressLine2: z
      .string()
      .trim()
      .max(120)
      .nullable()
      .transform((v) => (v === "" ? null : v))
      .optional(),
    city: z
      .string()
      .trim()
      .max(120)
      .nullable()
      .transform((v) => (v === "" ? null : v))
      .optional(),
    postalCode: z
      .string()
      .trim()
      .max(16)
      .nullable()
      .transform((v) => (v === "" ? null : v))
      .optional(),
    // El ÚNICO campo borrable (nullable): nunca lo exigió el wizard, así que
    // capturarlo una vez no lo vuelve obligatorio. Solo E.164 CANÓNICO
    // (`+525512345678`, isE164 de @sellpoint/shared — la misma fuente que el
    // selector del web): la UI compone país + número y manda un solo string;
    // aceptar separadores acá dejaría cinco formatos del mismo teléfono en la
    // base. Sin validación de longitudes por país, mismo criterio que country.
    phone: z.string().refine(isE164, { message: "tenants.invalid_phone" }).nullable().optional(),
    timezone: z.string().trim().min(1).max(64).optional(),
    currency: z.enum(SUPPORTED_CURRENCIES).optional(),
    templateChoice: z.string().trim().min(1).max(64).optional(),
    // F10-BIZTYPE-03: el tipo de negocio, o null para quitarlo. Acá solo la
    // forma: que sea un código de la lista GENERAL (`BUSINESS_TYPES`) lo decide
    // el service, con 422 como la región y el CP. Las listas por país solo
    // ordenan lo que ve la pantalla: el API acepta cualquier código de la lista.
    businessType: z.string().trim().min(1).max(32).nullable().optional(),
    country: z.string().refine(isCountryCode, { message: "tenants.invalid_country" }).optional(),
    // F4-TAX-18: la provincia (CA) o el estado (US), ISO 3166-2 sin el país.
    // Acá solo la forma; que pertenezca al país lo decide el service, porque
    // el país puede venir en el mismo body o estar ya guardado.
    region: z.string().trim().min(1).max(8).nullable().optional(),
    // El tema del negocio (2026-08-25/26): catálogo cerrado, sin CHECK SQL —
    // mismo criterio que currency/country. Seis se ofrecen en el wizard; los
    // quince, desde Mi perfil (SellPointy Claro, 2026-10-30, es el decimoquinto).
    // Un negocio nuevo nace con 'sellpointy' (DEFAULT de la columna, F10-THEME-04).
    theme: z
      .enum([
        "light",
        "dark",
        "sand",
        "cabin",
        "cotton",
        "sellpointy",
        "sellpointy-light",
        "espresso",
        "jade",
        "forest",
        "cotton-night",
        "violet",
        "amethyst",
        "sky",
        "marine",
      ])
      .optional(),
    // F7-POS-05: "Vender sin existencias". En planes CON control de stock lo
    // decide el admin; en Free/Basic la venta sin stock ya es implícita por
    // plan y este valor no cambia nada (la regla efectiva es un OR).
    sellWithoutStock: z.boolean().optional(),
    usesLocations: z.boolean().optional(),
    // F4-POSVIS: «Mostrar existencias en el punto de venta».
    posShowsStock: z.boolean().optional(),
    // F10-TIPCALC: «Calculadora de propina en el cobro». Un ajuste, no un
    // derecho: la propina no se registra, así que no lo cobra ningún plan.
    showsTipCalculator: z.boolean().optional(),
    // F9-PO-02: «Usar órdenes de compra». El web lo ofrece solo con el módulo
    // Compras; el API lo acepta siempre (es un ajuste, no un derecho).
    usesPurchaseOrders: z.boolean().optional(),
    // F9-RESTO-32: «Usar mesas y cuentas». A diferencia del de arriba, SÍ es
    // un derecho: encenderlo exige tener el módulo (402 en el servicio).
    usesRestaurant: z.boolean().optional(),
    // F10-VARIANT-08: «Usar modelos con tallas y colores». Como las mesas, es
    // un derecho: encenderlo exige tener el módulo `variants` (402).
    usesVariants: z.boolean().optional(),
    // F5-DASH-02: la meta mensual de ventas. Positiva y con 2 decimales — es
    // dinero, y la misma regla que valida precios (hasValidMoneyScale) valida
    // la meta: dos fuentes de verdad para "cuántos decimales tiene el dinero"
    // divergirían tarde o temprano. Nullable: dejar de perseguir un número es
    // tan válido como ponerlo (mismo criterio que phone).
    monthlySalesGoal: z
      .number()
      .positive()
      .max(MONEY_MAX)
      .refine(hasValidMoneyScale, { message: "tenants.invalid_goal" })
      .nullable()
      .optional(),
    // F4-DISC: el PIN de autorización de descuentos (4 a 8 dígitos). Viaja en
    // claro por HTTPS y se guarda hasheado; `null` lo quita y apaga los
    // descuentos. Solo el Admin llega acá (`tenants:manage`).
    discountCode: z
      .string()
      .refine(isDiscountCode, { message: "tenants.invalid_discount_code" })
      .nullable()
      .optional(),
    // F4-DISC: tope por ticket, % del subtotal con hasta 2 decimales; `null` = sin tope.
    discountMaxPercent: z
      .number()
      .positive()
      .max(100)
      .refine((v) => Number.isInteger(v * 100), { message: "tenants.invalid_discount_percent" })
      .nullable()
      .optional(),
  })
  .refine((data) => Object.values(data).some((value) => value !== undefined), {
    message: "tenants.invalid_body",
  });

export type UpdateTenantDto = z.infer<typeof updateTenantSchema>;
