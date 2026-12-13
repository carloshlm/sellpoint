# SellPoint — Mercados y Localización

> **Fuente de verdad de los países que SellPoint soporta**, y de las diferencias
> de nomenclatura que la UI tiene que respetar en cada uno. Mantener sincronizado
> con `packages/shared/src/i18n.ts` (monedas), `packages/shared/src/countries.ts`
> (catálogo ISO 3166-1 completo) y `apps/web/src/lib/tenant/markets.ts` (zonas
> horarias curadas, moneda por defecto y sigla fiscal por país),
> `packages/shared/src/tax-defaults.ts` (impuestos) y
> `packages/shared/src/names.ts` (cuántos apellidos pide cada país),
> `packages/shared/src/address.ts` (qué campos de dirección, en qué orden y con qué código postal) y
> `packages/shared/src/business-types.ts` (qué tipos de negocio ofrece cada país).

---

## 1. Países soportados

**26 países en cuatro bloques**: Norteamérica, Europa, Centroamérica y
Sudamérica. La columna **Moneda** es la que el negocio elegiría normalmente, no
una restricción: el selector de moneda es libre y ofrece las cinco habilitadas.

### Norteamérica

| País | Moneda esperada | Zonas horarias ofrecidas | Apellidos |
|---|---|---|---|
| México | MXN | Centro (CDMX), Sureste (Cancún), Sonora (Hermosillo), Pacífico (Tijuana) | Dos |
| Estados Unidos | USD | Este, Centro, Montaña, Arizona, Pacífico, Alaska, Hawái | Uno |
| Canadá | CAD | Terranova, Atlántico, Este, Centro, Montaña, Pacífico | Uno |

### Europa

| País | Moneda esperada | Zonas horarias ofrecidas | Apellidos |
|---|---|---|---|
| Portugal | EUR | Lisboa | Compuestos |
| España | EUR | Peninsular (Madrid), Canarias (Las Palmas) | Dos |
| Francia | EUR | París | Uno |
| Italia | EUR | Roma | Uno |
| Alemania | EUR | Berlín | Uno |
| Reino Unido (Inglaterra) | GBP | Londres | Uno |

**Monedas habilitadas:** `MXN`, `USD`, `CAD`, `EUR`, `GBP` — definidas en
`SUPPORTED_CURRENCIES` (`packages/shared/src/i18n.ts`), con test de contrato.

### Centroamérica

Ninguno tiene horario de verano: su offset es estable todo el año.

| País | Moneda por defecto | Zona horaria | Apellidos |
|---|---|---|---|
| Belice | USD | Belmopán (UTC-6) | Uno |
| Costa Rica | USD | San José (UTC-6) | Dos |
| El Salvador | USD | San Salvador (UTC-6) | Dos |
| Guatemala | USD | Ciudad de Guatemala (UTC-6) | Dos |
| Honduras | USD | Tegucigalpa (UTC-6) | Dos |
| Nicaragua | USD | Managua (UTC-6) | Dos |
| Panamá | USD | Ciudad de Panamá (UTC-5) | Dos |

### Sudamérica

| País | Moneda por defecto | Zonas horarias ofrecidas | Apellidos |
|---|---|---|---|
| Argentina | USD | Buenos Aires (UTC-3) | Uno |
| Bolivia | USD | La Paz (UTC-4) | Dos |
| Brasil | USD | Brasilia (UTC-3), Amazonas (UTC-4), Acre (UTC-5) | Compuestos |
| Chile | USD | Continental (UTC-4/-3), Isla de Pascua (UTC-6/-5) | Dos |
| Colombia | USD | Bogotá (UTC-5) | Dos |
| Ecuador | USD | Continental (UTC-5), Galápagos (UTC-6) | Dos |
| Paraguay | USD | Asunción (UTC-3) | Dos |
| Perú | USD | Lima (UTC-5) | Dos |
| Uruguay | USD | Montevideo (UTC-3) | Dos |
| Venezuela | USD | Caracas (UTC-4) | Dos |

> **Sobre la moneda por defecto:** Latinoamérica opera con **USD** por decisión
> operativa (2026-08-16), no porque su moneda local no exista. Cada moneda se
> irá habilitando conforme lleguen clientes que la necesiten — el proceso es el
> mismo que se usó para CAD, EUR y GBP: agregar el código a
> `SUPPORTED_CURRENCIES`, una migración con el `CHECK` ampliado y la fila del
> catálogo, y las etiquetas en ambos idiomas.

> **Sobre el horario de verano:** solo **Chile** lo tiene activo (Santiago
> alterna UTC-4/-3). Paraguay lo abolió en 2024 y Brasil en 2019. Por eso el
> catálogo guarda ciudades IANA y no offsets crudos: un `UTC-4` fijo mentiría
> media parte del año.

**Fuera de alcance por ahora:** de Portugal quedaron fuera Madeira y Azores por
decisión explícita.

---

## 2. Las etiquetas no universales — RESUELTA (2026-08-16, ad-hoc post-Fase 1)

El wizard de onboarding pedía **identificación fiscal** con la etiqueta fija
`"RFC / RUT"` en español. Eso estaba mal por dos motivos:

1. **RUT** es de Chile y Uruguay — países que en ese momento **no**
   soportábamos (hoy sí, con su propia sigla — ver tabla).
2. **No nombraba** el documento de los otros países que sí soportamos.

Se resolvió con la **opción B** del análisis original (campo `country` +
etiquetas por país), sin la **C** (validación de formato por país — sigue
fuera de alcance, cada país es un caso distinto y conviene diferirlo hasta
que haya clientes reales que lo pidan).

### Qué cambió

- **`Tenant.country`**: `CHAR(2)` nullable, ISO 3166-1 alpha-2 — migración
  aditiva, sin `CHECK` SQL (la validación vive en `updateTenantSchema` vía
  `isCountryCode`, `packages/shared/src/countries.ts`). Un tenant que ya
  había completado el paso 1 del wizard ANTES de este cambio tiene
  `country = NULL` y vuelve a caer en el paso 1 hasta elegirlo — consecuencia
  deliberada, no un bug.
- **País es el PRIMER campo del paso 1**, requerido. Los nombres se
  renderizan con `Intl.DisplayNames([locale], { type: "region" })` — CERO
  claves i18n de países — ordenados por nombre localizado.
- **Catálogo curado vs. resto del mundo** (`apps/web/src/lib/tenant/markets.ts`):
  - Los **26 países curados** (§1 de este documento) ofrecen SOLO sus zonas
    horarias propias en el selector (1 a 7 según el país; si es una sola,
    queda preseleccionada) y una sigla fiscal exacta (tabla abajo).
  - Cualquier otro país ISO válido (~224 más, ej. Japón) **también filtra
    sus zonas** (decisión de Carlos, 2026-08-16): elegir Japón deja
    `Asia/Tokyo`, no las 418 del mundo. El mapa país→zonas se genera desde
    el `zone.tab` de IANA a `apps/web/src/lib/tenant/country-timezones.ts`
    (247 países, 418 zonas) y lo resuelve `resolveCountryTimezones()`, que
    da precedencia al catálogo curado. Si el país tiene varias zonas se
    preselecciona la del navegador **solo si pertenece a ese país**; si no,
    queda vacío para que el usuario elija. Etiquetas = identificador IANA
    tal cual (no hay 418 traducciones). Solo los territorios sin zona en
    IANA (deshabitados, ej. Isla Bouvet) caen al catálogo completo. La
    etiqueta fiscal es la genérica sin sigla y la moneda preselecciona USD.

> **Gotcha de `Intl` (costó dos bugs):** `Intl.supportedValuesOf("timeZone")`
> devuelve los alias **legacy** (`Asia/Calcutta`), no los nombres modernos que
> usa IANA (`Asia/Kolkata`) — aunque `Intl` sí **acepta** los modernos. Filtrar
> el mapa contra esa lista borraba países enteros (India, Vietnam, Nepal,
> Myanmar, Eritrea, Feroe). La validez de una zona se prueba construyendo un
> `Intl.DateTimeFormat`, nunca consultando `supportedValuesOf`.
>
> **Gotcha de CLDR:** `Intl.DisplayNames` resuelve códigos ISO **retirados**
> al nombre del país sucesor (`VD` → "Vietnam", `DY` → "Benín"), así que
> generar el catálogo de países sin excluirlos produce entradas **duplicadas**
> en el selector. Excluidos: `HV`, `DY`, `NH`, `RH`, `VD`.
  - Cambiar de país **re-deriva** zona horaria y moneda (nunca al montar el
    form, solo ante un cambio real del usuario): si la zona actual no
    pertenece al país curado nuevo, se resetea (a la única del país o a
    elegir); la moneda se re-preselecciona SOLO si el usuario no la tocó a
    mano explícitamente.
- **Zona horaria y moneda siguen SIEMPRE visibles y editables** — el país
  solo preselecciona, nunca oculta ni fuerza un valor.

### Sigla fiscal exacta por país curado

| País | Sigla | País | Sigla |
|---|---|---|---|
| México | RFC | Argentina | CUIT |
| Estados Unidos | EIN | Bolivia | NIT |
| Canadá | BN | Brasil | CNPJ |
| Portugal | NIF | Chile | RUT |
| España | NIF | Colombia | NIT |
| Francia | SIREN/SIRET | Ecuador | RUC |
| Italia | Partita IVA | Paraguay | RUC |
| Alemania | USt-IdNr | Perú | RUC |
| Reino Unido | Company Number / VAT | Uruguay | RUT |
| Belice | TIN | Venezuela | RIF |
| Costa Rica | Cédula Jurídica | | |
| El Salvador | NIT | | |
| Guatemala | NIT | | |
| Honduras | RTN | | |
| Nicaragua | RUC | | |
| Panamá | RUC | | |

Formato en UI: `"Identificación fiscal (RFC)"` / `"Tax ID (RFC)"` para un
país curado; `"Identificación fiscal"` / `"Tax ID"` (sin paréntesis) para el
resto del mundo. **Sin validación de formato** — fuera de alcance (opción C).

> **2026-09-10 — la opción C entra como F1-TAXID.** El «cliente real» llegó con un
> ticket en la mano: F4-TAXMARK empezó a imprimir el registro fiscal con su nombre y los
> números guardados eran imposibles («GST/HST No.: CAN67843554», «RFC: CINCO8507223N4»).
> Se valida el FORMATO por país curado con el mismo molde que el código postal de F1-ADDR
> (patrón + ejemplo en shared, normalizar antes de validar, 422 en el servidor, hint con
> ejemplo en el campo); sin patrón donde no hay fuente oficial (NI, PA, BZ); lo ya guardado
> no se exige hasta que se toque. Detalle en IMPLEMENTACION-HECHO.md, módulo F1-TAXID.

---

## 3. Voz de la UI — LEY

**Todo texto visible para el usuario se escribe en español neutro y en inglés
americano neutro.** Aplica a la web, a los mensajes de error de la API y a los
correos — todo lo que viva en `apps/web/src/i18n/**` y `apps/api/src/i18n/**`.

### Con qué idioma arranca la app (2026-08-16)

**Las pantallas públicas arrancan en INGLÉS**, aunque la mayoría de los
clientes sean de México. Es una decisión de producto de Carlos, no un
descuido, y tiene tres consecuencias que se implementaron juntas:

1. **El detector de i18next NO mira `navigator`** (`apps/web/src/i18n/index.ts`,
   `INITIAL_LOCALE`). Si lo mirara, un navegador en español entregaría español
   y la decisión sería letra muerta. Solo pesan dos cosas: lo que la persona
   eligió a mano (cache de localStorage, clave `sellpoint.locale`) y, si no
   eligió nada, el inglés.
2. **Hay un selector visible en toda pantalla pública** — vive en `AuthCard`,
   así que lo heredan login, register, forgot/reset password, verify-email y
   accept-invitation, y ninguna pantalla pública futura puede nacer sin él.
   Es un control segmentado (`Español` / `English`) y no un `<select>`: con
   dos idiomas, dos botones cambian con un clic y no se confunden con un campo
   más del formulario. Los nombres son **endónimos** —cada idioma se nombra en
   sí mismo, nunca "Inglés" ni "Spanish"— porque quien cae en una pantalla que
   no entiende necesita reconocer su idioma escrito como él lo escribe.
3. **El idioma elegido acá es el de la cuenta nueva**: `register.tsx` manda el
   idioma vigente como `locale`, así que quien se registra en español recibe
   su correo de verificación en español.

> **Contrapeso obligatorio:** apenas hay sesión, manda el idioma de la
> **cuenta** (`lib/auth/ui-language.ts`, suscrito al `auth.store`). Sin esto,
> el inglés-first sería una regresión: un cliente mexicano con `locale: "es"`
> entrando desde un navegador nuevo aterrizaría en un dashboard en inglés.
> De paso cierra **W3 de f1-web-auth**, que estaba en backlog ("i18next no
> sincroniza con `user.locale` al bootear").

**No confundir con `DEFAULT_LOCALE`** (`es`, `packages/shared/src/i18n.ts`):
ese sigue siendo el fallback del **backend** cuando una request llega sin
`Accept-Language`, y el de formato de moneda. Son dos decisiones distintas y
se mantienen separadas a propósito.

### Español: neutro, nunca voseo

El producto es México-first y se vende a 26 mercados. El voseo rioplatense
(`podés`, `elegí`, `necesitás`, `escribinos`) suena extranjero en la mayoría de
ellos, así que **no se usa**, aunque el equipo hable así.

| ❌ Voseo | ✅ Neutro |
|---|---|
| No tenés permiso | No tienes permiso |
| Elegí un país | Elige un país |
| Revisá tu email | Revisa tu correo |
| Ingresá un email válido | Ingresa un correo válido |
| ¿Necesitás otra moneda? Escribinos | ¿Necesitas otra moneda? Escríbenos |
| Probá de nuevo | Intenta de nuevo |

Regla práctica: conjuga en **tú** (`tienes`, `puedes`, `eliges`) y usa
imperativos de tú (`elige`, `revisa`, `ingresa`, `intenta`). Evita también
regionalismos de cualquier país (`platicar`, `coger`, `ordenador`, `celu`).

### Inglés: americano neutro

Ortografía de EE. UU. (`color`, `organization`, `canceled`, `license` como
sustantivo), sin britanismos (`colour`, `whilst`, `apologise`) ni modismos.

### Guardarraíl

`apps/web/src/i18n/i18n.test.tsx` incluye un test que **falla en CI** si
aparece una forma voseante en cualquier archivo `es/*.json`. Igual que el
guardián de links de correo: la convención no depende de que alguien la
recuerde en el review.

---

## 4. Otras etiquetas a revisar con el mismo criterio

Candidatas detectadas al escribir este documento; ninguna verificada en
profundidad todavía:

- **Nombre de persona** — RESUELTO (2026-09-06, F1-NAME). Tres formatos de
  apellido, resueltos desde `tenants.country`: **`single`** un campo «Apellido»
  (EE. UU., Canadá, Reino Unido, Francia, Alemania, Italia, Belice,
  **Argentina** y todo el mundo no curado); **`double`** dos campos «Apellido
  paterno» / «Apellido materno (opcional)» (México, España y los 14 países
  hispanoamericanos restantes); **`compound`** un campo en plural «Apellidos»
  (Portugal y Brasil, donde el orden es materno→paterno y caben hasta cuatro).
  `single` no significa «una palabra» sino «un campo»: ahí adentro entran dos
  apellidos sin perder nada, y la búsqueda por `contains` los encuentra igual.
  Argentina va en `single` con fundamento: el CCyC art. 64 da UN apellido por
  defecto y el del otro progenitor «se puede agregar» a pedido, y el DNI lo
  guarda todo en un campo único. Los campos se llaman `lastName` y
  `secondLastName` en base, API y web — nombres universales, no mexicanos; la
  ETIQUETA sí habla el vocabulario local. **El formato decide qué PIDE el
  formulario, no qué ACEPTA el servidor**: un negocio canadiense puede registrar
  a una empleada mexicana con sus dos apellidos, y un segundo apellido ya
  guardado se muestra y se edita aunque el país sea de uno solo. El registro
  público siempre pide Nombre + un Apellido: ahí todavía no existe el negocio,
  así que no hay país. Catálogo completo en `packages/shared/src/names.ts`.
- **Dirección** — RESUELTO (2026-09-08, F1-ADDR). Los campos son UNIVERSALES en
  la base —`address` (calle y número), `address_line2`, `city`, `region` y
  `postal_code`, en `tenants` y en `warehouses`— y el formato lo decide
  `tenants.country` desde un catálogo copiado del de Google (libaddressinput, el
  de Chrome, Shopify y Stripe): qué campos se piden, en qué orden, con qué
  etiqueta y con qué regla de código postal. Un cliente en Canadá pidió City,
  Postal Code y Address 2 «que no existen en México»; es al revés: México pide
  lo mismo y suma la **colonia** (la línea 2 en México, Brasil y Colombia; en
  el resto es el interior o la unidad, opcional). El código postal va ANTES de
  la ciudad en México y España, y al final en Estados Unidos y Canadá. La
  **región** se pide con lista solo en **México** (32 estados, ISO 3166-2),
  **Canadá** (13) y **Estados Unidos** (50 y DC, la lista fiscal de F4-TAX): la
  columna admite códigos de ocho caracteres, nunca nombres, y los catálogos de
  subdivisiones de los otros 23 países quedaron pospuestos aunque Google los
  traiga (España, Italia). En Canadá y Estados Unidos la región es FISCAL y se
  edita en Impuestos; en México es postal y se edita en la dirección. **Aquí sí
  se valida por país** —la dirección y el país son del negocio—: `06000` vale
  en México, `M5V 3L9` en Canadá (se guarda normalizado: mayúsculas y espacio),
  `78701` o `78701-1234` en Estados Unidos, y un país sin regla acepta todo. Lo
  que un negocio NUEVO debe capturar lo marca el país (`require` de Google: los
  tres grandes exigen calle, ciudad, región y código postal); un negocio que ya
  existía conserva su texto libre en la línea 1 y completa el resto cuando
  quiera. El ticket y el PDF imprimen la dirección en UNA línea en el orden de
  su país (`formatAddress`: «123 Main St, Austin, TX 78701»; «Calle 5 #12, Col.
  Centro, 06000 Ciudad de México, Ciudad de México»), eligiendo el bloque
  entero del almacén si tiene calle o el del negocio, nunca mezclados. Catálogo
  completo en `packages/shared/src/address.ts`.
- **Nombre del impuesto de venta** — RESUELTO (2026-09-06, F4-TAX). El
  nombre no se traduce por locale: es un dato del negocio, sembrado por país
  en el vocabulario fiscal local («IVA 16%», «TVA 20%», «MwSt 19%»,
  «VAT 20%», «GST 5% + PST 7%», «HST 13%», «Sales tax 6.25%») y editable en
  Mi perfil → Impuestos. Canadá y Estados Unidos piden además la provincia o
  el estado (`tenants.region`, ISO 3166-2) en el paso 1 del wizard, porque de
  ahí sale la tasa; México y la UE trabajan con precio final al público
  (`tax_mode = included`), Norteamérica anglófona con el impuesto agregado al
  cobrar (`excluded`). Catálogo completo en `packages/shared/src/tax-defaults.ts`.
- **Tipo de negocio** — RESUELTO (2026-11-28, F10-BIZTYPE). Una lista general de
  trece códigos estables en inglés (`restaurant`, `cafe`, `bakery`, `grocery`,
  `convenience`, `fresh_food`, `pharmacy`, `stationery`, `hardware`, `clothing`,
  `cosmetics`, `beauty`, `other`) y, por país, cuáles se muestran y en qué orden, porque los
  giros cambian de un mercado a otro:

  | País | Opciones, en orden |
  |---|---|
  | **México** (12 y «Otro») | Tienda de abarrotes · Minisúper · Restaurante, bar o fonda · Cafetería · Farmacia · Papelería · Ferretería · Panadería o pastelería · Carnicería, pollería o frutería · Ropa y calzado · Cosméticos y perfumería · Estética o barbería · Otro |
  | **Canadá y Estados Unidos** (9 y «Other») | Restaurant, bar or pub · Café or coffee shop · Bakery · Convenience store · Grocery store · Pharmacy · Hardware store · Clothing and shoes · Salon or barbershop · Other |
  | **Los demás países** | Los trece, en el orden de la lista general |

  La papelería y la carnicería son de México. El minisúper empezó solo en
  Norteamérica anglófona (en México la tienda de abarrotes hace ese papel), y
  el 2026-12-07 se agregó a México, detrás de los abarrotes, porque el sitio ya
  lo prometía y el dueño de un minisúper no siempre se ve como abarrotes.
  «Cosméticos y perfumería» llegó el 2026-12-13, solo en México: vende por tono,
  y sin un tipo propio el dueño tenía que escribirnos para encender los modelos
  (rasgo `sellsVariants`). Con él, el tope de opciones por país pasó de doce a
  trece.
  Las listas solo ORDENAN y FILTRAN lo que se ve: el API acepta cualquier
  código de la lista general, y todas terminan en «Otro». Las etiquetas van por idioma
  (`common.businessTypes.<código>`), nunca por país. Se pregunta en el paso 1
  del asistente, justo después del país (obligatorio), y se cambia en Mi perfil.
  Lo que hace el producto con él se decide por un RASGO del tipo, nunca por el
  código (ARQUITECTURA.md, la ley de genericidad y su excepción). Catálogo
  completo en `packages/shared/src/business-types.ts`.
- **Formato de fecha y de número** — ya resuelto vía `Intl` con el locale del
  usuario, pero conviene verificarlo cuando haya reportes impresos.

---

*Documento de mercados de SellPoint. Creado el 2026-08-16 al habilitarse Europa.
Mantener sincronizado con [ARQUITECTURA.md](ARQUITECTURA.md) y
[CASOS_DE_USO.md](CASOS_DE_USO.md).*
