import type { BusinessType, ModuleKey, PlanFeatures, SubscriptionBlock } from "@sellpoint/shared";
import { api } from "@/lib/api";

export type { SubscriptionBlock };

/**
 * F7-WEB-02/04 — el catálogo publicable de planes tal como lo emite
 * `GET /billing/plans`: el precio llega YA resuelto por el país del negocio
 * (con sesión) o por `?country=` (sin sesión) — el front jamás decide
 * monedas. Premium viene con `price: null`: su CTA es contactar.
 */
export interface PublicPlan {
  code: string;
  name: string;
  description: string | null;
  maxUsers: number | null;
  maxWarehouses: number | null;
  /** Columna dura, fuera de `features`: es lo que separa a Basic de Pro. */
  stockControl: boolean;
  dailySalesLimit: number | null;
  features: Partial<PlanFeatures>;
  price: { currency: string; monthly: string; yearly: string } | null;
}

export async function getPlans(): Promise<PublicPlan[]> {
  const { data } = await api.get<PublicPlan[]>("/billing/plans");
  return data;
}

/** F7-WEB-09 — el detalle del propio negocio (GET /billing/me). */
export interface MyBilling {
  /**
   * Cuenta interna (2026-12-20): no vence, así que «Mi plan» no muestra fecha
   * de pago. Opcional por si el API todavía no lo manda (despliegue a medias).
   */
  internal?: boolean;
  subscription: {
    status: string;
    billingCycle: string | null;
    dueAt: string | null;
    trialEndsAt: string | null;
    customPrice: string | null;
    plan: { code: string; name: string };
  };
  payments: {
    id: string;
    paidAt: string;
    amount: string;
    currency: string;
    method: string;
    billingCycle: string;
    planCode: string;
    /**
     * F10-MANFIX-05c: el NOMBRE del plan con el que se cobró («Plus»), para
     * mostrar — sale de un JOIN vigente contra el catálogo (`planId`, FK
     * estable). Opcional por si el API todavía no lo manda (despliegue a
     * medias): la pantalla cae al código.
     */
    planName?: string;
    status: string;
    periodStart: string;
    periodEnd: string;
    grossAmount: string;
    discountAmount: string;
    notes: string | null;
    /** Cuándo se capturó el pago (no cuándo se pagó): el segundo criterio de orden. */
    createdAt: string;
    voidedAt: string | null;
    voidReason: string | null;
  }[];
  activeDiscount: {
    kind: string;
    amount: string | null;
    maxPeriods: number | null;
    appliedPeriods: number;
  } | null;
  /** La zona del negocio: sus fechas de cobro se leen en SU calendario. */
  timezone: string;
  /** F9-MOD-05 — los módulos avanzados activos (solo claves del catálogo). */
  modules: ModuleKey[];
}

/** F7-CONTACT — «Escríbenos para activar tu plan»: el mensaje va a los administradores de la plataforma. */
export async function requestPlan(message: string): Promise<{ sent: true }> {
  const { data } = await api.post<{ sent: true }>("/billing/me/plan-request", { message });
  return data;
}

export async function getMyBilling(): Promise<MyBilling> {
  const { data } = await api.get<MyBilling>("/billing/me");
  return data;
}

/** F7-WEB-10 — la tabla del backoffice (GET /admin/billing/tenants). */
export interface AdminTenants {
  tenants: {
    tenantId: string;
    tenantName: string;
    /** F7-LIFECYCLE-07 — desde cuándo está desactivado; `null` = activo. */
    suspendedAt: string | null;
    country: string | null;
    planCode: string;
    planName: string;
    status: string;
    billingCycle: string | null;
    dueAt: string | null;
    lastPaymentAt: string | null;
    currency: string;
    timezone: string;
    /** F9-MOD-09 — los módulos avanzados activos (solo claves del catálogo). */
    modules: ModuleKey[];
    /** F10-BIZTYPE-04 — el tipo de negocio, o null si no lo ha elegido. */
    businessType: BusinessType | null;
    /** Cuenta interna (2026-12-20): no vence ni suma en el MRR. */
    isInternal: boolean;
    /**
     * Lo que pagaría por CADA plan vendible, con su cupón ya aplicado. Por
     * plan y no solo por el vigente: el formulario deja cambiar de plan, y
     * un negocio sin suscripción no tiene ninguno del cual sacar precio.
     */
    charges: { planCode: string; monthly: string; yearly: string; currency: string }[];
  }[];
  mrrByCurrency: Record<string, string>;
}

export async function getAdminTenants(): Promise<AdminTenants> {
  const { data } = await api.get<AdminTenants>("/admin/billing/tenants");
  return data;
}

/**
 * El detalle de UN negocio para el backoffice (GET /admin/billing/tenants/:id)
 * — la misma forma que `GET /billing/me`, porque es el mismo dato visto por
 * el dueño de la plataforma en vez de por el dueño del negocio.
 */
export type AdminTenantDetail = MyBilling;

/** F9-ADMIN-09 — activar/desactivar un módulo avanzado (POST/DELETE /admin/billing/tenants/:id/modules). */
export interface EnableModuleInput {
  moduleKey: ModuleKey;
  /** El precio pactado del Premium. Obligatorio si el negocio no es Premium todavía (422 si falta). */
  customPrice?: string;
  notes?: string | null;
  reason: string;
}

export async function enableModule(
  tenantId: string,
  input: EnableModuleInput,
): Promise<ModuleKey[]> {
  const { data } = await api.post<ModuleKey[]>(`/admin/billing/tenants/${tenantId}/modules`, input);
  return data;
}

/**
 * El precio pactado del negocio, sin tocar sus módulos ni su plan (Carlos,
 * 2026-11-14). `null` lo quita; en un plan sin precio publicado (Premium) el
 * API lo rechaza, porque ese plan no tendría qué cobrar.
 */
export async function updateCustomPrice(
  tenantId: string,
  input: { customPrice: string | null; reason: string },
): Promise<void> {
  await api.patch(`/admin/billing/tenants/${tenantId}/subscription`, input);
}

export async function disableModule(
  tenantId: string,
  moduleKey: ModuleKey,
  reason: string,
): Promise<ModuleKey[]> {
  const { data } = await api.delete<ModuleKey[]>(
    `/admin/billing/tenants/${tenantId}/modules/${moduleKey}`,
    { data: { reason } },
  );
  return data;
}

/**
 * F9-RESTO-34 — encender o apagar las mesas de UN negocio desde el backoffice
 * (`PATCH /admin/billing/tenants/:tenantId/modules/restaurant/switch`). El
 * negocio tiene que tener el módulo, por plan o por pacto: si no, 409
 * `billing.module_not_enabled`. No mira el tipo de negocio. El motivo es
 * obligatorio (3 a 500 caracteres) y queda en el rastro con quién y cuándo.
 */
export interface RestaurantSwitchInput {
  on: boolean;
  reason: string;
}

export interface RestaurantSwitchResult {
  usesRestaurant: boolean;
}

export async function switchRestaurant(
  tenantId: string,
  input: RestaurantSwitchInput,
): Promise<RestaurantSwitchResult> {
  const { data } = await api.patch<RestaurantSwitchResult>(
    `/admin/billing/tenants/${tenantId}/modules/restaurant/switch`,
    input,
  );
  return data;
}

/**
 * F10-VARIANT-08 — lo mismo para los modelos con tallas y colores
 * (`PATCH /admin/billing/tenants/:tenantId/modules/variants/switch`): exige el
 * módulo `variants` (409 si no), no mira el tipo de negocio y el motivo queda
 * en el rastro.
 */
export interface VariantsSwitchResult {
  usesVariants: boolean;
}

export async function switchVariants(
  tenantId: string,
  input: RestaurantSwitchInput,
): Promise<VariantsSwitchResult> {
  const { data } = await api.patch<VariantsSwitchResult>(
    `/admin/billing/tenants/${tenantId}/modules/variants/switch`,
    input,
  );
  return data;
}

export async function getAdminTenantDetail(tenantId: string): Promise<AdminTenantDetail> {
  const { data } = await api.get<AdminTenantDetail>(`/admin/billing/tenants/${tenantId}`);
  return data;
}

export async function voidPayment(tenantId: string, paymentId: string, reason: string) {
  const { data } = await api.post(`/admin/billing/tenants/${tenantId}/payments/${paymentId}/void`, {
    reason,
  });
  return data;
}

export interface RecordPaymentInput {
  billingCycle: "monthly" | "yearly";
  method: "transfer" | "cash" | "card" | "other" | "courtesy";
  paidAt: string;
  planCode?: string;
  /** Obligatorio: lo que el cliente transfirió de verdad. */
  amountReceived: string;
  /** Lo perdonado en este pago; recibido + descuento = precio del plan. */
  discountAmount?: string;
  /**
   * «Cubre hasta» acordado (`YYYY-MM-DD`): solo cuando difiere del
   * automático. Va con `agreedPrice` y el motivo en `notes`.
   */
  periodEnd?: string;
  /** El precio del acuerdo: recibido + descuento tiene que dar esto. */
  agreedPrice?: string;
  notes?: string;
}

/** «Debe pagar» y «Cubre del … al …»: la misma cuenta que hará el pago. */
export interface PaymentQuote {
  /** Primer día cubierto (`YYYY-MM-DD`, calendario del negocio). */
  periodStart: string;
  /** Último día cubierto sin acuerdo: el «Cubre hasta» automático. */
  periodEnd: string;
  gross: string;
  discount: string;
  net: string;
  currency: string;
}

export async function getPaymentQuote(
  tenantId: string,
  query: { billingCycle: "monthly" | "yearly"; planCode?: string; paidAt: string },
): Promise<PaymentQuote> {
  const { data } = await api.get<PaymentQuote>(
    `/admin/billing/tenants/${tenantId}/payments/quote`,
    { params: query },
  );
  return data;
}

export async function recordPayment(tenantId: string, input: RecordPaymentInput) {
  const { data } = await api.post(`/admin/billing/tenants/${tenantId}/payments`, input);
  return data;
}
