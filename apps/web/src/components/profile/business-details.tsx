import { zodResolver } from "@hookform/resolvers/zod";
import {
  type BusinessType,
  businessTypesFor,
  COUNTRY_DIAL_CODES,
  type CountryCode,
  ISO_COUNTRY_CODES,
  isTaxId,
  needsRegion,
  normalizePostalCode,
  normalizeTaxId,
  resolveAddressFormat,
  splitE164,
  taxIdExample,
  taxIdLabel,
} from "@sellpoint/shared";
import { useMemo, useState } from "react";
import { useForm } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { businessTypeLabelKey } from "@/business-types/labels";
import { AddressFields } from "@/components/form/address-fields";
import { MoneyField } from "@/components/form/money-field";
import { ReadOnlyField } from "@/components/form/read-only-field";
import { SelectField } from "@/components/form/select-field";
import { TextField } from "@/components/form/text-field";
import { TEXT_LIMITS } from "@/components/form/text-limits";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { ErrorNotice } from "@/components/ui/error-notice";
import { Label } from "@/components/ui/label";
import { SuccessNotice } from "@/components/ui/success-notice";
import type { ApiError } from "@/lib/api";
import { usePlan } from "@/lib/billing/use-plan";
import { moneyInitialValue } from "@/lib/money";
import type { TenantBlock, UpdateTenantInput } from "@/lib/tenant/api";
import { useUpdateMyTenant } from "@/lib/tenant/hooks";
import { getCuratedTimezones, resolveCountryTimezones } from "@/lib/tenant/markets";
import {
  ADDRESS_FORM_FIELD,
  type BusinessDetailsValues,
  businessDetailsSchema,
} from "@/lib/tenant/schemas";
import type { AuthUser } from "@/stores/auth.store";

/**
 * "Datos del negocio" en Mi perfil (Carlos, 2026-08-25). Tarjeta APARTE de
 * "Tus datos": aquella habla de la persona (tu nombre, tu email), esta habla
 * de la empresa — mezclar ambas confunde de quién es cada dato.
 *
 * Lo que el wizard capturó una vez (nombre legal, identificación fiscal,
 * dirección) se edita aquí para siempre; el wizard no se toca.
 *
 * El teléfono se PINTA en dos partes (país con su dial + número nacional)
 * pero se GUARDA como un solo E.164 canónico (`+525512345678`): el split es
 * presentación, no modelo. El dial se preselecciona con el país del negocio,
 * que es también el desempate al descomponer un guardado — un dial no
 * identifica país ("1" es todo el NANP).
 *
 * Sin `tenants:manage` la tarjeta NO EXISTE — mismo criterio que el botón
 * Crear de los movimientos: deshabilitarla sugeriría que falta un clic, no
 * un permiso.
 *
 * El PATCH manda SOLO los campos modificados (dirtyFields): guardar no debe
 * ser una sobreescritura total — un admin con la pantalla abierta desde ayer
 * pisaría los cambios de otro en los campos que ni tocó. `useUpdateMyTenant`
 * re-sincroniza el store al terminar, así el resto de la app ve el tenant
 * fresco sin recargar.
 */

// Mismo respaldo que el wizard para un país NO curado: el catálogo IANA
// completo del runtime (no hay 418 traducciones que mantener).
const ALL_TIMEZONES = Intl.supportedValuesOf("timeZone");

/**
 * F10-BIZTYPE-06 — las opciones del tipo de negocio: las del país del negocio,
 * como en el asistente. «Sin elegir» solo aparece mientras no tenga tipo (no
 * hay por qué volver a quedarse sin uno), y un tipo guardado que su país no
 * ofrece se agrega al final para no mostrar un valor que no está en la lista.
 */
function businessTypeChoices(
  country: string | null,
  saved: BusinessType | null,
): readonly BusinessType[] {
  const list = businessTypesFor(country);
  return saved === null || list.includes(saved) ? list : [...list, saved];
}

/** El E.164 guardado, de vuelta a país + número para el formulario. */
function phoneFormDefaults(tenant: TenantBlock): { phoneCountry: string; phoneNumber: string } {
  if (tenant.phone) {
    const parts = splitE164(tenant.phone);
    if (parts) {
      const candidates = ISO_COUNTRY_CODES.filter(
        (code) => COUNTRY_DIAL_CODES[code] === parts.dialCode,
      );
      const tenantCountry = candidates.find((code) => code === tenant.country);
      return {
        phoneCountry: tenantCountry ?? candidates[0] ?? "",
        phoneNumber: parts.nationalNumber,
      };
    }
  }
  return { phoneCountry: tenant.country ?? "", phoneNumber: "" };
}

function BusinessDetails({ user }: { user: AuthUser }) {
  const { t, i18n } = useTranslation();
  const updateTenant = useUpdateMyTenant();
  const [apiError, setApiError] = useState<string | null>(null);
  const [sellWithoutStock, setSellWithoutStock] = useState(user.tenant.sellWithoutStock);
  const [usesLocations, setUsesLocations] = useState(user.tenant.usesLocations);
  const [posShowsStock, setPosShowsStock] = useState(user.tenant.posShowsStock);
  const [showsTipCalculator, setShowsTipCalculator] = useState(user.tenant.showsTipCalculator);
  const [usesPurchaseOrders, setUsesPurchaseOrders] = useState(user.tenant.usesPurchaseOrders);
  // F9-PO-02: el interruptor solo tiene sentido con el módulo Compras. Sin
  // él no hay «Compras» en el menú y encenderlo sería prometer una pantalla
  // que no existe.
  const { hasModule, hasFeature } = usePlan();
  const ofreceOrdenes = hasModule("purchases");
  // F9-PLANLIST-04: con Compras pero sin órdenes en el plan, el interruptor
  // se ve y no se enciende: dice qué falta en vez de desaparecer.
  const ordenesEnPlan = hasFeature("purchase_orders");
  const [succeeded, setSucceeded] = useState(false);

  const {
    register,
    handleSubmit,
    reset,
    watch,
    setValue,
    formState: { errors, isDirty, dirtyFields },
  } = useForm<BusinessDetailsValues>({
    resolver: zodResolver(businessDetailsSchema),
    defaultValues: {
      name: user.tenant.name,
      legalName: user.tenant.legalName ?? "",
      businessType: user.tenant.businessType ?? "",
      taxId: user.tenant.taxId ?? "",
      address: user.tenant.address ?? "",
      country: user.tenant.country ?? "",
      addressLine2: user.tenant.addressLine2 ?? "",
      city: user.tenant.city ?? "",
      region: user.tenant.region ?? "",
      postalCode: user.tenant.postalCode ?? "",
      timezone: user.tenant.timezone,
      // A dos decimales desde que abre: el API devuelve «25000», no «25000.00».
      monthlySalesGoal: moneyInitialValue(user.tenant.monthlySalesGoal),
      ...phoneFormDefaults(user.tenant),
    },
  });
  // F1-TAXID-03: el ejemplo del país para el hint y el error del registro fiscal.
  const ejemploFiscal = taxIdExample(user.tenant.country);

  // Mismo patrón que el selector de país del wizard (step-business): nombres
  // vía Intl.DisplayNames en el locale del usuario — nunca se guardan.
  const countryOptions = useMemo(() => {
    const displayNames = new Intl.DisplayNames([i18n.language], { type: "region" });
    return [...ISO_COUNTRY_CODES]
      .map((code) => ({
        value: code,
        label: `${displayNames.of(code) ?? code} (+${COUNTRY_DIAL_CODES[code]})`,
      }))
      .sort((a, b) => a.label.localeCompare(b.label, i18n.language));
  }, [i18n.language]);

  // El país NO se edita (Carlos, 2026-08-26, segunda pasada): quedó fijo el
  // mismo día que nació editable — los impuestos por país del roadmap
  // dependerán de él, el mismo criterio que congeló la moneda. Solo se
  // muestra su nombre en el locale del usuario.
  const country = user.tenant.country ?? "";
  const countryName = useMemo(() => {
    if (country === "") {
      return "";
    }
    const displayNames = new Intl.DisplayNames([i18n.language], { type: "region" });
    return displayNames.of(country) ?? country;
  }, [country, i18n.language]);

  // Mismo criterio del wizard (step-business): zonas curadas con etiqueta
  // i18n; el resto del mundo con su identificador IANA crudo. Con el país
  // fijo, la lista tampoco cambia.
  const curatedZones = getCuratedTimezones(country);
  const countryZones = country ? resolveCountryTimezones(country) : undefined;
  const timezoneOptions = curatedZones
    ? curatedZones.map((tz) => ({ value: tz, label: t(`onboarding.step1.timezoneOptions.${tz}`) }))
    : (countryZones ?? ALL_TIMEZONES).map((tz) => ({ value: tz, label: tz }));

  if (!user.permissions.includes("tenants:manage")) {
    return null;
  }

  const addressFormat = resolveAddressFormat(user.tenant.country);
  const errorDeDireccion = (message: string | undefined) =>
    message ? t(message, { example: addressFormat.postalCodeExample ?? "" }) : undefined;

  const onSubmit = handleSubmit((values) => {
    setApiError(null);
    setSucceeded(false);

    const patch: UpdateTenantInput = {};
    if (dirtyFields.timezone) patch.timezone = values.timezone;
    if (dirtyFields.name) patch.name = values.name.trim();
    if (dirtyFields.legalName) patch.legalName = values.legalName.trim();
    // F10-BIZTYPE-06: el código del tipo, solo si cambió; «Sin elegir» no viaja.
    if (dirtyFields.businessType && values.businessType !== "") {
      patch.businessType = values.businessType;
    }
    // F1-TAXID: el registro fiscal se valida EXACTAMENTE cuando viaja —si
    // cambió—, con la misma función que el servidor. Vacío BORRA (null).
    //
    // El aviso va ARRIBA y no en el campo (`setError`): con `resolver`, un
    // error puesto a mano no sobrevive al siguiente ciclo de validación —el
    // `onBlur` que normaliza lo dispara— y el mensaje desaparecía sin que
    // ningún test en jsdom lo viera (2026-09-10, destapado en el navegador).
    // El cuadro rojo se lleva el foco y con él el scroll, que es lo que
    // faltaba: el formulario es largo y el aviso vive arriba.
    if (dirtyFields.taxId) {
      const taxId = normalizeTaxId(user.tenant.country, values.taxId);
      if (taxId !== "" && !isTaxId(user.tenant.country, taxId)) {
        setApiError(t("validation.taxIdInvalid", { example: ejemploFiscal ?? "" }));
        return;
      }
      patch.taxId = taxId === "" ? null : taxId;
    }
    if (dirtyFields.address) patch.address = values.address.trim();
    // F1-ADDR-06: solo lo TOCADO viaja, y vacío BORRA (null) — un campo que
    // viajara siempre borraría la dirección en cada guardado de otra cosa.
    // La región de Canadá y Estados Unidos es fiscal y se cambia en
    // Impuestos: acá está bloqueada y jamás entra al PATCH.
    if (dirtyFields.addressLine2) patch.addressLine2 = values.addressLine2.trim() || null;
    if (dirtyFields.city) patch.city = values.city.trim() || null;
    if (dirtyFields.postalCode) {
      patch.postalCode = normalizePostalCode(user.tenant.country, values.postalCode) || null;
    }
    if (dirtyFields.region && !needsRegion(user.tenant.country)) {
      patch.region = values.region || null;
    }
    if (dirtyFields.monthlySalesGoal) {
      // Vacío BORRA (null) — mismo criterio que phone: capturar la meta una
      // vez no la vuelve obligatoria. Ya no hay coma que normalizar: el schema
      // la rechaza, como en costo y precio.
      const meta = values.monthlySalesGoal.trim();
      patch.monthlySalesGoal = meta === "" ? null : Number(meta);
    }
    if (dirtyFields.phoneNumber || dirtyFields.phoneCountry) {
      // Componer el canónico: dial del país + número sin espacios. Número
      // vacío BORRA (null): el wizard nunca exigió el teléfono, capturarlo
      // una vez no lo vuelve obligatorio.
      const digits = values.phoneNumber.replaceAll(" ", "").trim();
      const composed =
        digits === ""
          ? null
          : `+${COUNTRY_DIAL_CODES[values.phoneCountry as CountryCode]}${digits}`;
      // Cambiar solo el país con el número vacío compone lo mismo que ya
      // había: no hay nada que mandar (y un PATCH vacío es 400).
      if (composed !== user.tenant.phone) {
        patch.phone = composed;
      }
    }

    if (Object.keys(patch).length === 0) {
      reset(values);
      return;
    }

    updateTenant.mutate(patch, {
      onSuccess: () => {
        setSucceeded(true);
        // `values` pasa a ser el nuevo punto de partida: isDirty vuelve a
        // false y el botón se apaga hasta el próximo cambio real.
        reset(values);
      },
      onError: (error: ApiError) => {
        setApiError(error.statusCode === 0 ? t("common.errors.network") : error.message);
      },
    });
  });

  return (
    <Card data-testid="business-details">
      <CardHeader>
        <CardTitle>{t("common.profile.business.title")}</CardTitle>
        <CardDescription>{t("common.profile.business.subtitle")}</CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={onSubmit} noValidate className="flex max-w-md flex-col gap-4">
          {/* ErrorNotice y no un <p>: se lleva el FOCO (y con él el scroll) —
              el formulario es largo y el aviso vive arriba, así que un
              guardado rechazado parecía no hacer nada (Carlos, 2026-09-10). */}
          {apiError && <ErrorNotice testId="business-details-error">{apiError}</ErrorNotice>}
          {/* SuccessNotice y no un <p>: mueve el FOCO al cuadro (y con él el
              scroll) — en un celular el formulario es largo y el mensaje vive
              arriba, así que guardar parecía no hacer nada (Carlos, 2026-09-01). */}
          {succeeded && (
            <SuccessNotice testId="business-details-success">
              {t("common.profile.business.success")}
            </SuccessNotice>
          )}
          {/* El país quedó FIJO: los impuestos por país dependerán de él,
              mismo criterio que la moneda. */}
          <ReadOnlyField
            label={t("common.profile.business.country")}
            hint={t("common.profile.business.countryHint")}
            testId="business-country"
          >
            {countryName}
          </ReadOnlyField>
          {/* F10-BIZTYPE-06: justo debajo del país, como en el asistente,
              porque sus opciones dependen de él. */}
          <SelectField
            label={t("common.profile.business.businessType")}
            hint={t("common.profile.business.businessTypeHint")}
            options={[
              ...(user.tenant.businessType === null
                ? [{ value: "", label: t("common.profile.business.businessTypeUnset") }]
                : []),
              ...businessTypeChoices(user.tenant.country, user.tenant.businessType).map((code) => ({
                value: code,
                label: t(businessTypeLabelKey(code)),
              })),
            ]}
            {...register("businessType")}
          />
          <TextField
            label={t("common.profile.business.name")}
            autoComplete="organization"
            error={errors.name?.message ? t(errors.name.message) : undefined}
            maxLength={TEXT_LIMITS.tenantName}
            {...register("name")}
          />
          <TextField
            label={t("common.profile.business.legalName")}
            error={errors.legalName?.message ? t(errors.legalName.message) : undefined}
            maxLength={TEXT_LIMITS.legalName}
            {...register("legalName")}
          />
          <TextField
            // F4-TAXMARK-04: «RFC», «GST/HST No.»… según el país; genérico si no hay sigla.
            label={taxIdLabel(user.tenant.country) ?? t("common.profile.business.taxId")}
            hint={
              ejemploFiscal === null
                ? undefined
                : t("validation.taxIdExample", { example: ejemploFiscal })
            }
            error={
              errors.taxId?.message
                ? t(errors.taxId.message, { example: ejemploFiscal ?? "" })
                : undefined
            }
            maxLength={TEXT_LIMITS.taxId}
            {...register("taxId", {
              onBlur: (event) =>
                setValue("taxId", normalizeTaxId(user.tenant.country, event.target.value), {
                  shouldDirty: true,
                  shouldValidate: true,
                }),
            })}
          />
          {/* F1-ADDR-06: la dirección en los campos del país del negocio. */}
          <AddressFields
            country={user.tenant.country}
            value={{
              line1: watch("address"),
              line2: watch("addressLine2"),
              city: watch("city"),
              region: watch("region"),
              postalCode: watch("postalCode"),
            }}
            onChange={(field, next) =>
              setValue(ADDRESS_FORM_FIELD[field], next, { shouldValidate: true, shouldDirty: true })
            }
            errors={{
              line1: errorDeDireccion(errors.address?.message),
              line2: errorDeDireccion(errors.addressLine2?.message),
              city: errorDeDireccion(errors.city?.message),
              region: errorDeDireccion(errors.region?.message),
              postalCode: errorDeDireccion(errors.postalCode?.message),
            }}
            regionLocked={needsRegion(user.tenant.country)}
          />
          {/* Un importe como cualquier otro (Carlos, 2026-09-08): la moneda del
              negocio a la vista y dos decimales al salir del campo. */}
          <MoneyField
            label={t("common.profile.business.monthlySalesGoal")}
            hint={t("common.profile.business.monthlySalesGoalHint")}
            error={
              errors.monthlySalesGoal?.message ? t(errors.monthlySalesGoal.message) : undefined
            }
            value={watch("monthlySalesGoal")}
            onChange={(next) =>
              setValue("monthlySalesGoal", next, { shouldValidate: true, shouldDirty: true })
            }
          />
          <SelectField
            label={t("common.profile.business.timezone")}
            options={[
              { value: "", label: t("common.profile.business.timezonePlaceholder") },
              ...timezoneOptions,
            ]}
            error={errors.timezone?.message ? t(errors.timezone.message) : undefined}
            {...register("timezone")}
          />
          {/* La moneda SOLO se muestra: se congela con la operación y
              editarla prometería una conversión que el sistema no hace. */}
          <ReadOnlyField
            label={t("common.profile.business.currency")}
            hint={t("common.profile.business.currencyHint")}
            testId="business-currency"
          >
            {t(`onboarding.step1.currencyOptions.${user.tenant.currency}`)}
          </ReadOnlyField>
          <div className="flex flex-col gap-4 sm:flex-row sm:gap-3">
            <SelectField
              className="sm:w-56 sm:shrink-0"
              label={t("common.profile.business.phoneCountry")}
              options={[
                { value: "", label: t("common.profile.business.phoneCountryPlaceholder") },
                ...countryOptions,
              ]}
              error={errors.phoneCountry?.message ? t(errors.phoneCountry.message) : undefined}
              {...register("phoneCountry")}
            />
            <TextField
              className="sm:flex-1"
              label={t("common.profile.business.phone")}
              type="tel"
              autoComplete="tel-national"
              inputMode="numeric"
              error={errors.phoneNumber?.message ? t(errors.phoneNumber.message) : undefined}
              {...register("phoneNumber")}
            />
          </div>
          {/* F7-POS-05: "Vender sin existencias" — decisión de Carlos
              (2026-08-27). Guardado INMEDIATO (fuera del form): es un toggle
              operativo, no un dato del wizard. En planes sin control de stock
              (Basic/Free) la venta sin existencias es del plan: se muestra
              activado y bloqueado. */}
          <div className="flex items-start justify-between gap-4 rounded-md border p-3">
            <div className="space-y-1">
              <Label htmlFor="sell-without-stock">
                {t("common.profile.business.sellWithoutStock")}
              </Label>
              <p className="text-muted-foreground text-xs">
                {user.subscription.stockControl
                  ? t("common.profile.business.sellWithoutStockHint")
                  : t("common.profile.business.sellWithoutStockPlanNote")}
              </p>
            </div>
            <Checkbox
              id="sell-without-stock"
              aria-label={t("common.profile.business.sellWithoutStock")}
              checked={!user.subscription.stockControl || sellWithoutStock}
              disabled={!user.subscription.stockControl || updateTenant.isPending}
              onCheckedChange={(checked) => {
                const next = checked === true;
                setSellWithoutStock(next);
                updateTenant.mutate(
                  { sellWithoutStock: next },
                  {
                    // Si el PATCH falla, el switch vuelve a decir la verdad.
                    onError: () => setSellWithoutStock(!next),
                  },
                );
              }}
            />
          </div>

          {/*
            F4-POSVIS (Carlos, 2026-09-04): «¿el vendedor ve cuánto hay?» es
            otra pregunta que «¿se puede cobrar de más?» (arriba). Apagado, el
            API no manda la existencia al punto de venta: ni «N disponibles»,
            ni «más de lo que hay», ni «faltan N». La regla del cobro no cambia.
          */}
          <div className="flex items-start justify-between gap-4 rounded-md border p-3">
            <div className="space-y-1">
              <Label htmlFor="pos-shows-stock">{t("common.profile.business.posShowsStock")}</Label>
              <p className="text-muted-foreground text-xs">
                {t("common.profile.business.posShowsStockHint")}
              </p>
            </div>
            <Checkbox
              id="pos-shows-stock"
              aria-label={t("common.profile.business.posShowsStock")}
              checked={posShowsStock}
              disabled={updateTenant.isPending}
              onCheckedChange={(checked) => {
                const next = checked === true;
                setPosShowsStock(next);
                updateTenant.mutate(
                  { posShowsStock: next },
                  { onError: () => setPosShowsStock(!next) },
                );
              }}
            />
          </div>

          {/*
            F10-TIPCALC (Carlos, 2026-12-01): «el sistema no debería registrar
            propinas». El ajuste solo enciende la calculadora del cobro, que
            dice cuánto cambio dar cuando la propina se da en efectivo. Nace
            apagado: una farmacia nunca ve propinas.
          */}
          <div className="flex items-start justify-between gap-4 rounded-md border p-3">
            <div className="space-y-1">
              <Label htmlFor="shows-tip-calculator">
                {t("common.profile.business.showsTipCalculator")}
              </Label>
              <p className="text-muted-foreground text-xs">
                {t("common.profile.business.showsTipCalculatorHint")}
              </p>
            </div>
            <Checkbox
              id="shows-tip-calculator"
              aria-label={t("common.profile.business.showsTipCalculator")}
              checked={showsTipCalculator}
              disabled={updateTenant.isPending}
              onCheckedChange={(checked) => {
                const next = checked === true;
                setShowsTipCalculator(next);
                updateTenant.mutate(
                  { showsTipCalculator: next },
                  { onError: () => setShowsTipCalculator(!next) },
                );
              }}
            />
          </div>

          {/*
            Las UBICACIONES son de NEGOCIO y no de plan: cobrar por un campo
            de texto sería débil, y quien contrata el plan más chico para su
            mostrador es justo quien más necesita acordarse de dónde dejó las
            cosas. Apagado por defecto — un almacén sin pasillos no necesita
            un campo más en cada alta de producto.
          */}
          <div className="flex items-start justify-between gap-4 rounded-md border p-3">
            <div className="space-y-1">
              <Label htmlFor="uses-locations">{t("common.profile.business.usesLocations")}</Label>
              <p className="text-muted-foreground text-xs">
                {t("common.profile.business.usesLocationsHint")}
              </p>
            </div>
            <Checkbox
              id="uses-locations"
              aria-label={t("common.profile.business.usesLocations")}
              checked={usesLocations}
              disabled={updateTenant.isPending}
              onCheckedChange={(checked) => {
                const next = checked === true;
                setUsesLocations(next);
                updateTenant.mutate(
                  { usesLocations: next },
                  { onError: () => setUsesLocations(!next) },
                );
              }}
            />
          </div>

          {ofreceOrdenes && (
            <div className="flex items-start justify-between gap-4 rounded-md border p-3">
              <div className="space-y-1">
                <Label htmlFor="uses-purchase-orders">
                  {t("common.profile.business.usesPurchaseOrders")}
                </Label>
                <p className="text-muted-foreground text-xs">
                  {t("common.profile.business.usesPurchaseOrdersHint")}
                </p>
                {!ordenesEnPlan && (
                  <p className="text-muted-foreground text-xs">
                    {t("common.profile.business.usesPurchaseOrdersLocked")}
                  </p>
                )}
              </div>
              <Checkbox
                id="uses-purchase-orders"
                aria-label={t("common.profile.business.usesPurchaseOrders")}
                checked={usesPurchaseOrders}
                disabled={updateTenant.isPending || !ordenesEnPlan}
                onCheckedChange={(checked) => {
                  const next = checked === true;
                  setUsesPurchaseOrders(next);
                  updateTenant.mutate(
                    { usesPurchaseOrders: next },
                    { onError: () => setUsesPurchaseOrders(!next) },
                  );
                }}
              />
            </div>
          )}

          <Button type="submit" disabled={!isDirty || updateTenant.isPending}>
            {updateTenant.isPending
              ? t("common.form.submitting")
              : t("common.profile.business.submit")}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

export { BusinessDetails };
