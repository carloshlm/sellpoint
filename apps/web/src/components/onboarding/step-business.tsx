import { zodResolver } from "@hookform/resolvers/zod";
import {
  type BusinessType,
  businessTypeHasTrait,
  businessTypesFor,
  type Currency,
  ISO_COUNTRY_CODES,
  localeToBcp47,
  normalizePostalCode,
  normalizeTaxId,
  resolveAddressFormat,
  taxIdExample,
} from "@sellpoint/shared";
import * as React from "react";
import { type UseFormSetValue, useForm } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { businessTypeLabelKey, usesVariantsHintKeys } from "@/business-types/labels";
import { AddressFields } from "@/components/form/address-fields";
import { SelectField } from "@/components/form/select-field";
import { TextField } from "@/components/form/text-field";
import { TEXT_LIMITS } from "@/components/form/text-limits";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { usePlan } from "@/lib/billing/use-plan";
import type { TenantBlock } from "@/lib/tenant/api";
import type { DetectedLocation } from "@/lib/tenant/detect-country";
import {
  getCuratedTimezones,
  getDefaultCurrency,
  getTaxIdAbbreviation,
  needsRegion,
  resolveCountryTimezones,
} from "@/lib/tenant/markets";
import {
  ADDRESS_FORM_FIELD,
  type BusinessStepValues,
  businessStepSchema,
} from "@/lib/tenant/schemas";
import { CurrencySelector } from "./currency-selector";

// Catálogo curado de zonas horarias por país (decisiones de Carlos,
// 2026-08-16): vive en `@/lib/tenant/markets` (`CURATED_TIMEZONES`), acá
// solo se traduce cada IANA id con las MISMAS 45 claves i18n que existían
// antes de reorganizar el catálogo plano en un mapa país→zonas
// (`onboarding.step1.timezoneOptions.*`, es/en) — ver `markets.ts` para el
// detalle de qué zonas trae cada país curado.
const ALL_TIMEZONES = Intl.supportedValuesOf("timeZone");
const ALL_TIMEZONES_SET = new Set(ALL_TIMEZONES);

function detectBrowserTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    return "";
  }
}

interface StepBusinessProps {
  tenant: TenantBlock;
  isSubmitting: boolean;
  formError?: string | null;
  onSubmit: (values: BusinessStepValues) => void;
  /** Lo que el navegador dice de dónde está la persona (`detectBrowserCountry`). */
  detected?: DetectedLocation;
}

/**
 * Carlos (2026-10-31): un negocio que todavía no tiene país llega al paso 1
 * con el que detectó el navegador, y la zona horaria y la moneda ya son las
 * de ese país. La zona sigue la misma regla que al cambiar de país (la que ya
 * tenía si es del país, si no la del navegador, si no la única del país, si
 * no a elegir); un país no curado admite cualquier zona válida.
 */
function initialLocation(
  tenant: TenantBlock,
  detected: DetectedLocation | undefined,
): Pick<BusinessStepValues, "country" | "timezone" | "currency"> {
  const currency = tenant.currency as Currency;
  if (tenant.country || !detected?.country) {
    return { country: tenant.country ?? "", timezone: tenant.timezone, currency };
  }
  const zones = resolveCountryTimezones(detected.country);
  let timezone = tenant.timezone;
  if (zones && !zones.includes(timezone)) {
    timezone = zones.includes(detected.timeZone)
      ? detected.timeZone
      : zones.length === 1
        ? (zones.at(0) ?? "")
        : "";
  } else if (!zones && ALL_TIMEZONES_SET.has(detected.timeZone)) {
    timezone = detected.timeZone;
  }
  return { country: detected.country, timezone, currency: getDefaultCurrency(detected.country) };
}

/**
 * F10-BIZTYPE-05: el tipo guardado solo arranca elegido si el país lo ofrece;
 * si no, el campo arranca vacío para no mostrar un valor que no está en la
 * lista.
 */
function initialBusinessType(country: string, saved: BusinessType | null): BusinessType | "" {
  const options: readonly string[] = businessTypesFor(country || null);
  return saved !== null && options.includes(saved) ? saved : "";
}

/**
 * F9-RESTO-33: la casilla «Atiendo a mis clientes en mesas» aparece MARCADA.
 * Solo se respeta lo guardado cuando el negocio ya había elegido un tipo que
 * atiende en mesa (volvió al paso 1 y la había desmarcado).
 */
function initialUsesRestaurant(tenant: TenantBlock): boolean {
  return businessTypeHasTrait(tenant.businessType, "tableService") ? tenant.usesRestaurant : true;
}

/**
 * F10-VARIANT-08: lo mismo para «Usar modelos con tallas y colores», con el
 * rasgo `sellsVariants`: aparece MARCADA, salvo que el negocio ya hubiera
 * elegido un tipo con el rasgo y la hubiera desmarcado.
 */
function initialUsesVariants(tenant: TenantBlock): boolean {
  return businessTypeHasTrait(tenant.businessType, "sellsVariants") ? tenant.usesVariants : true;
}

/**
 * Al APARECER (el tipo elegido pasa a tener el rasgo), la casilla de un módulo
 * ofrecido llega marcada: quien elige «Restaurante» casi siempre atiende en
 * mesa, y quien elige «Ropa y calzado» casi siempre vende por talla. Si ya
 * estaba ofrecida al montar, se respeta lo guardado.
 */
function useCheckWhenOffered(
  offered: boolean,
  field: "usesRestaurant" | "usesVariants",
  setValue: UseFormSetValue<BusinessStepValues>,
) {
  const offeredBeforeRef = React.useRef(offered);
  React.useEffect(() => {
    if (offered && !offeredBeforeRef.current) {
      setValue(field, true);
    }
    offeredBeforeRef.current = offered;
  }, [offered, field, setValue]);
}

/** La casilla de un módulo que el paso 1 ofrece por un rasgo del tipo de negocio. */
function OfferedModuleCheckbox({
  id,
  label,
  hint,
  checked,
  onCheckedChange,
}: {
  id: string;
  label: string;
  hint: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <div className="flex items-start gap-3">
      <Checkbox
        id={id}
        checked={checked}
        onCheckedChange={(value) => onCheckedChange(value === true)}
      />
      <div className="flex flex-col gap-1">
        <Label htmlFor={id}>{label}</Label>
        <p className="text-muted-foreground text-xs">{hint}</p>
      </div>
    </div>
  );
}

/**
 * F1-WEB-ONBOARD-01, paso 1. A4 del design: `defaultValues` SIEMPRE salen
 * del tenant del server (nunca de un draft en memoria); el container le pasa
 * `key={effectiveStep}` para forzar un remount limpio en cada paso.
 *
 * `country` (ad-hoc post-Fase 1, 2026-08-16, MERCADOS.md §2): PRIMER campo,
 * requerido. Maneja tres derivaciones cuando el usuario CAMBIA de país (no
 * al montar — `defaultValues` respeta A4 y nunca se pisa solo, decisión 7):
 * 1. Etiqueta de identificación fiscal (sigla por país curado, genérica sin
 *    sigla para el resto del mundo).
 * 2. Zona horaria: país curado → SOLO sus zonas (si la actual no pertenece,
 *    se resetea a la única del país o a elegir); país no curado → catálogo
 *    IANA completo con la del navegador preseleccionada si es válida.
 * 3. Moneda: se re-preselecciona SOLO si el usuario no la tocó
 *    explícitamente — un `ref` booleano (no estado, no dispara re-render
 *    por sí solo) marca el toque real en el `onChange` de `CurrencySelector`.
 *
 * Única excepción a «nunca se pisa solo»: sin país guardado, el país del
 * navegador (`detected`) llega preseleccionado — ver `initialLocation`.
 *
 * F10-BIZTYPE-05: el tipo de negocio va justo después del país, con las
 * opciones de `businessTypesFor(country)`. Si el país cambia y el tipo elegido
 * no está en la lista nueva, se limpia (las listas solo filtran lo que se ve).
 */
function StepBusiness({ tenant, isSubmitting, formError, onSubmit, detected }: StepBusinessProps) {
  const { t, i18n } = useTranslation();
  const bcp47 = localeToBcp47(i18n.language.startsWith("en") ? "en" : "es");

  const defaultValues = React.useMemo<BusinessStepValues>(() => {
    const location = initialLocation(tenant, detected);
    return {
      ...location,
      businessType: initialBusinessType(location.country, tenant.businessType),
      region: tenant.region ?? "",
      legalName: tenant.legalName ?? "",
      taxId: tenant.taxId ?? "",
      address: tenant.address ?? "",
      addressLine2: tenant.addressLine2 ?? "",
      city: tenant.city ?? "",
      postalCode: tenant.postalCode ?? "",
      usesRestaurant: initialUsesRestaurant(tenant),
      usesVariants: initialUsesVariants(tenant),
    };
  }, [tenant, detected]);

  const {
    register,
    handleSubmit,
    watch,
    setValue,
    formState: { errors },
  } = useForm<BusinessStepValues>({
    resolver: zodResolver(businessStepSchema),
    defaultValues,
  });

  const country = watch("country");
  const currency = watch("currency");
  const businessType = watch("businessType");
  const usesRestaurant = watch("usesRestaurant");
  const usesVariants = watch("usesVariants");

  // F9-RESTO-33: las mesas se ofrecen solo a quien atiende en mesa y tiene el
  // módulo (viaja con el plan Plus y con la prueba gratis). Sin la casilla,
  // el paso manda `usesRestaurant: false`. Compara por RASGO, nunca por el
  // código del tipo (barrera de F10-BIZTYPE-07).
  const { hasModule } = usePlan();
  const offersTables =
    hasModule("restaurant") && businessTypeHasTrait(businessType || null, "tableService");
  useCheckWhenOffered(offersTables, "usesRestaurant", setValue);
  // F10-VARIANT-08: los modelos con tallas y colores, «como las mesas»: solo
  // a un tipo con el rasgo `sellsVariants` y con el módulo en el plan. Sin la
  // casilla, el paso manda `usesVariants: false`.
  const offersVariants =
    hasModule("variants") && businessTypeHasTrait(businessType || null, "sellsVariants");
  useCheckWhenOffered(offersVariants, "usesVariants", setValue);

  // Decisión 7: solo re-preselecciona la moneda si el usuario NO la tocó a
  // mano. `ref`, no `useState` — tocar la moneda no debe disparar un
  // re-render extra, solo cambiar el comportamiento de la próxima derivación.
  const currencyTouchedRef = React.useRef(false);

  // Deriva timezone/moneda SOLO ante un cambio real de país post-mount — NO
  // al montar (A4: `defaultValues` ya trae lo que el server tiene, nunca se
  // pisa solo). `previousCountryRef` arranca en el país inicial del tenant
  // para que el primer render nunca dispare la derivación.
  const previousCountryRef = React.useRef(country);
  React.useEffect(() => {
    if (country === previousCountryRef.current) {
      return;
    }
    previousCountryRef.current = country;

    // F4-TAX-18: la región es del país; otro país arranca sin ella.
    setValue("region", "", { shouldValidate: false });

    // F10-BIZTYPE-05: un tipo que el país nuevo no ofrece se limpia.
    const businessTypeOptions: readonly string[] = businessTypesFor(country || null);
    if (!businessTypeOptions.includes(watch("businessType"))) {
      setValue("businessType", "", { shouldValidate: false });
    }

    const countryZones = country ? resolveCountryTimezones(country) : undefined;
    if (countryZones) {
      const currentTimezone = watch("timezone");
      if (!countryZones.includes(currentTimezone)) {
        // Con una sola zona no hay nada que elegir; con varias, se intenta la
        // del navegador y si tampoco es de ese país, se deja vacío para que
        // el usuario elija (nunca se le adjudica una zona ajena en silencio).
        const browserTimezone = detectBrowserTimezone();
        const fallback = countryZones.includes(browserTimezone) ? browserTimezone : "";
        setValue("timezone", countryZones.length === 1 ? (countryZones.at(0) ?? "") : fallback, {
          shouldValidate: true,
        });
      }
    } else {
      const browserTimezone = detectBrowserTimezone();
      setValue("timezone", ALL_TIMEZONES_SET.has(browserTimezone) ? browserTimezone : "", {
        shouldValidate: true,
      });
    }

    if (!currencyTouchedRef.current) {
      setValue("currency", getDefaultCurrency(country), { shouldValidate: true });
    }
    // `watch`/`setValue` son referencias estables de react-hook-form — se
    // listan para satisfacer el linter, no porque cambien entre renders.
  }, [country, watch, setValue]);

  // F1-ADDR-05: el código postal sale NORMALIZADO (`m5v3l9` → `M5V 3L9`),
  // igual que lo guarda el API, para que lo que se ve sea lo que se manda.
  const submit = handleSubmit((values) =>
    onSubmit({
      ...values,
      postalCode: normalizePostalCode(values.country, values.postalCode),
      usesRestaurant: offersTables && values.usesRestaurant,
      usesVariants: offersVariants && values.usesVariants,
    }),
  );
  const addressFormat = resolveAddressFormat(country);
  const errorDe = (message: string | undefined) =>
    message ? t(message, { example: addressFormat.postalCodeExample ?? "" }) : undefined;

  const countryOptions = React.useMemo(() => {
    const displayNames = new Intl.DisplayNames([bcp47], { type: "region" });
    return [...ISO_COUNTRY_CODES]
      .map((code) => ({ value: code, label: displayNames.of(code) ?? code }))
      .sort((a, b) => a.label.localeCompare(b.label, bcp47));
  }, [bcp47]);

  const businessTypeOptions = businessTypesFor(country || null).map((code) => ({
    value: code,
    label: t(businessTypeLabelKey(code)),
  }));

  const taxIdAbbreviation = getTaxIdAbbreviation(country);
  const taxIdLabel = taxIdAbbreviation
    ? t("onboarding.step1.taxIdWithAbbr", { abbr: taxIdAbbreviation })
    : t("onboarding.step1.taxId");
  // F1-TAXID-03: el ejemplo del país en el hint y en el error; al salir del
  // campo el valor se normaliza para que el usuario VEA lo que se va a guardar.
  const ejemploFiscal = taxIdExample(country || null);

  // Las zonas de un país curado tienen etiqueta propia en i18n; las del resto
  // del mundo se muestran con su identificador IANA (no hay 418 traducciones).
  const curatedZones = getCuratedTimezones(country);
  const countryZones = resolveCountryTimezones(country);
  const timezoneOptions = curatedZones
    ? curatedZones.map((tz) => ({ value: tz, label: t(`onboarding.step1.timezoneOptions.${tz}`) }))
    : (countryZones ?? ALL_TIMEZONES).map((tz) => ({ value: tz, label: tz }));

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4">
      <div>
        <h2 className="text-lg font-semibold">{t("onboarding.step1.title")}</h2>
        <p className="text-sm text-muted-foreground">{t("onboarding.step1.subtitle")}</p>
      </div>
      {formError && (
        <p
          role="alert"
          data-testid="step-business-error"
          className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive"
        >
          {formError}
        </p>
      )}
      <SelectField
        label={t("onboarding.step1.country")}
        error={errors.country?.message ? t(errors.country.message) : undefined}
        options={[
          { value: "", label: t("onboarding.step1.countryPlaceholder") },
          ...countryOptions,
        ]}
        {...register("country")}
      />
      <SelectField
        label={t("onboarding.step1.businessType")}
        hint={t("onboarding.step1.businessTypeHint")}
        error={errors.businessType?.message ? t(errors.businessType.message) : undefined}
        options={[
          { value: "", label: t("onboarding.step1.businessTypePlaceholder") },
          ...businessTypeOptions,
        ]}
        {...register("businessType")}
      />
      {offersTables && (
        <OfferedModuleCheckbox
          id="onboarding-uses-restaurant"
          label={t("onboarding.step1.usesRestaurant")}
          hint={t("onboarding.step1.usesRestaurantHint")}
          checked={usesRestaurant}
          onCheckedChange={(checked) => setValue("usesRestaurant", checked)}
        />
      )}
      {offersVariants && (
        <OfferedModuleCheckbox
          id="onboarding-uses-variants"
          label={t("onboarding.step1.usesVariants")}
          hint={t(usesVariantsHintKeys(businessType))}
          checked={usesVariants}
          onCheckedChange={(checked) => setValue("usesVariants", checked)}
        />
      )}
      <TextField
        label={t("onboarding.step1.legalName")}
        // El registro ya no pide "Nombre del negocio" (Carlos, 2026-08-25):
        // este campo lo nombra — el hint lo aclara.
        hint={t("onboarding.step1.legalNameHint")}
        error={errors.legalName?.message ? t(errors.legalName.message) : undefined}
        maxLength={TEXT_LIMITS.legalName}
        {...register("legalName")}
      />
      <TextField
        label={taxIdLabel}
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
            setValue("taxId", normalizeTaxId(country || null, event.target.value), {
              shouldValidate: true,
            }),
        })}
      />
      {/* F1-ADDR-05: la dirección en los campos que el país usa, y UN solo
          select de región — el fiscal de F4-TAX (CA/US) vive acá adentro,
          con su hint, porque la región es una sola columna. */}
      <AddressFields
        country={country || null}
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
          line1: errorDe(errors.address?.message),
          line2: errorDe(errors.addressLine2?.message),
          city: errorDe(errors.city?.message),
          region: errorDe(errors.region?.message),
          postalCode: errorDe(errors.postalCode?.message),
        }}
        regionHint={needsRegion(country) ? t("onboarding.step1.regionHint") : undefined}
      />
      <SelectField
        label={t("onboarding.step1.timezone")}
        error={errors.timezone?.message ? t(errors.timezone.message) : undefined}
        options={timezoneOptions}
        {...register("timezone")}
      />
      <CurrencySelector
        value={currency}
        onChange={(next) => {
          currencyTouchedRef.current = true;
          setValue("currency", next, { shouldValidate: true });
        }}
        error={errors.currency?.message ? t(errors.currency.message) : undefined}
      />
      <div>
        <Button type="submit" disabled={isSubmitting}>
          {isSubmitting ? t("common.form.submitting") : t("onboarding.step1.continue")}
        </Button>
      </div>
    </form>
  );
}

export { StepBusiness };
