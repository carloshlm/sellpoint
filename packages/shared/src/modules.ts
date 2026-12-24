import { z } from "zod";

/**
 * F9-MOD-01 — el catálogo de módulos avanzados que un negocio puede tener
 * activados por encima de su plan base.
 *
 * Es CÓDIGO y no una tabla a propósito: un módulo sin código que lo
 * implemente no existe, así que su catálogo vive donde vive el código. Lo
 * que SÍ es dato es qué negocio tiene cuál (`tenant_modules`, F9-MOD-02).
 * Esta lista es la única fuente de verdad para el guard del API
 * (`@RequiresModule`), los toggles del backoffice y el grupo del menú del
 * cliente; los metadatos de UI (etiqueta, ícono, rutas) viven en el web.
 *
 * Activar un módulo PACTADO (`reception`, `medical_clinic`) vuelve al negocio
 * Premium con precio pactado (decisión de Carlos, 2026-09-02). Desde el
 * 2026-09-10 hay una segunda clase: el módulo DE PLAN (`expenses` desde Basic,
 * `purchases` y `trusted_devices` desde Pro), que se incluye solo con el plan contratado — ver
 * `plan-modules.ts` (`MODULE_MIN_PLAN`).
 *
 * F9-RESTO-02: `restaurant` (mesas, cuentas abiertas y cuentas separadas) es
 * un módulo DE PLAN desde Plus. Va al final para no mover el orden en que el
 * menú ya pinta los otros grupos.
 *
 * F10-VARIANT-01: `variants` (modelos con tallas, colores o medidas) es un
 * módulo DE PLAN desde Plus. No tiene carpeta propia en el API: el modelo es
 * parte del catálogo y vive en `products/`, porque la caja, el listado y la
 * planilla son núcleo y lo usan.
 *
 * F10-PASSKEY-05: `trusted_devices` («Solo desde equipos autorizados») es un
 * módulo DE PLAN desde Pro. Vive en `auth/` porque decide quién abre sesión.
 *
 * F10-SIGNINS: `sign_in_history` («Inicios de sesión»: quién entró, cuándo y desde
 * dónde) es un módulo DE PLAN desde Plus. También vive en `auth/`.
 */
export const MODULE_KEYS = [
  "reception",
  "medical_clinic",
  "purchases",
  "expenses",
  "restaurant",
  "variants",
  "trusted_devices",
  "sign_in_history",
] as const;
export type ModuleKey = (typeof MODULE_KEYS)[number];
export const moduleKeySchema = z.enum(MODULE_KEYS);
