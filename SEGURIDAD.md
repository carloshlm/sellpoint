# Seguridad de SellPointy

Estas son las medidas con las que SellPointy cuida la información de los negocios que lo usan y los
datos personales que esos negocios capturan. **La regla de este documento:** solo aparece lo que ya
existe y se puede comprobar en el código, en la infraestructura o en la bitácora del proyecto, y cada
afirmación lleva su fuente. Lo que todavía no existe está en la
[sección 5](#5-lo-que-no-hay-todavía), también por escrito.

| | |
|---|---|
| **Revisado** | 2026-12-22 |
| **Responsable** | Carlos Hernandez Hernandez, persona física que opera SellPointy (Aviso de privacidad, P1) |
| **Preguntas de privacidad** | privacy@sellpointy.com |
| **Leyes que piden demostrar las medidas** | México: LFPDPPP · Canadá: PIPEDA · Estados Unidos: leyes estatales |

**Cómo leer las fuentes.** Van entre paréntesis o en la columna «Dónde está». Estas son las abreviaturas:

| Abreviatura | Significa |
|---|---|
| `api/` · `mig/` | `apps/api/src/` · `apps/api/prisma/migrations/` |
| `infra/` · `wf/` | `infrastructure/` · `.github/workflows/` |
| Bitácora AAAA-MM-DD | La entrada de esa fecha en `IMPLEMENTACION.md` §13 |
| F6-…, F9-…, F10-… | La tarea con ese código en `IMPLEMENTACION.md` (abierta) o en `IMPLEMENTACION-HECHO.md` (cerrada) |
| Aviso P·, Términos T·, Anexo A· | La cláusula en `SITIO-WEB-LEGAL.md`, el texto publicado en sellpointy.com |

---

## 1. Resumen

**Qué se protege.** Los datos de cada negocio (productos, ventas, inventario, compras, usuarios) y los
datos personales que el negocio captura de sus clientes, proveedores y empleados. En el módulo de
Consultorio médico, además, datos de salud de pacientes. Todo vive en una base de datos en un servidor
ubicado en la Ciudad de México (Aviso P5).

| Si alguien pregunta… | La respuesta corta |
|---|---|
| ¿Otro negocio puede ver mis datos? | No. La propia base de datos filtra cada consulta por negocio: aunque la aplicación tuviera un error, la base no entrega filas de otro negocio. |
| ¿Cómo se entra? | Cada persona entra con su propio usuario, un correo verificado y una contraseña de al menos 12 caracteres. La contraseña se guarda de forma irreversible, hay límites de intentos y las sesiones caducan. Quien quiera puede registrar una passkey (su huella, su rostro o el PIN de su equipo): desde entonces se le pide después de la contraseña. El administrador del negocio puede exigirla a quien decida. |
| ¿Quién puede hacer qué? | Lo decide el dueño del negocio con roles y permisos, y puede limitar a cada persona a ciertas sucursales. |
| ¿La información viaja protegida? | Sí, siempre por HTTPS. |
| ¿Y si se pierde el servidor? | Cada noche se hace un respaldo cifrado que se guarda fuera del servidor, con 14 días de historia. La restauración se ensayó el 2026-08-27 (19 segundos con la base de entonces) y otra vez el 2026-12-20, con la llave poscuántica: 6 segundos con un respaldo de 24 MB. |
| ¿Queda rastro de lo que se hace? | Sí. Las acciones importantes quedan en una bitácora: quién, qué, cuándo y desde dónde. |
| ¿Quién administra el servidor? | Solo Carlos. Se entra con llave SSH, sin contraseñas y sin acceso de administrador (`root`). |

**Lo que todavía no hay** (el detalle está en §5): no está verificado que el disco del servidor esté
cifrado, el segundo paso para entrar es opcional (salvo en el backoffice, que lo exige), no se registra quién consulta un expediente clínico y
SellPointy no está certificado conforme a la NOM-024-SSA3-2012.

---

## 2. Las medidas, capa por capa

### 2.1 Aislamiento entre negocios

| Medida | Qué hace | Dónde está | Desde |
|---|---|---|---|
| Seguridad por fila (RLS) con `FORCE` | Cada tabla de negocio lleva `tenant_id` y la política `tenant_isolation`. La base solo devuelve y solo deja escribir filas del negocio abierto; si no hay un negocio abierto, devuelve cero filas. La tienen todas las tablas con `tenant_id` salvo las tres de tokens de acceso (59 de 62 al 2026-09-25) | `mig/20260806171516_enable_rls_tenant_isolation`, `mig/*_f2_enable_rls`, `mig/*_f3_enable_rls` y la migración de cada módulo | 2026-08-06 |
| La aplicación no puede saltarse el RLS | La API se conecta con el rol `sellpoint_app`, que no es superusuario ni tiene `BYPASSRLS`. Las migraciones usan otro rol | `mig/20260806172006_app_db_user`; Bitácora 2026-08-06 | 2026-08-06 |
| Candado al arrancar | Si alguien configura por error un rol que se salta el RLS, la API se niega a arrancar | `api/infrastructure/prisma/prisma.service.ts` (`assertRolNoSaltaRls`) | 2026-08-31 |
| Una sola puerta para abrir un negocio | `withTenantContext` abre el negocio solo durante la transacción y con el negocio del token ya verificado, así que una conexión reutilizada nunca lo hereda | `prisma.service.ts` | 2026-08-06 |
| Excepciones acotadas | (1) Para iniciar sesión se busca el negocio por correo con una función que solo ve dos columnas (`auth_resolve_tenant_by_email`); los tokens de acceso se buscan por su huella. (2) El cobro automático y el backoffice abren las tablas de facturación y de módulos, nunca las de ventas o inventario (`billing_admin_bypass`). (3) Los catálogos globales, sin dueño, no llevan RLS (monedas, unidades, permisos, planes, CIE-10, códigos de barras) | `mig/20260807033400_auth_login_gateway`, `withBillingAdminContext` en `prisma.service.ts`, `apps/api/prisma/schema.prisma` | 2026-08-06 · 2026-08-27 |
| Probado en cada despliegue | Las pruebas de integración corren como `sellpoint_app` contra el RLS real | `wf/checks.yml`; `api/infrastructure/prisma/*-rls.integration.spec.ts` | 2026-08-12 |

### 2.2 Acceso: quién eres

| Medida | Qué hace | Dónde está | Desde |
|---|---|---|---|
| Contraseñas | Se guardan con argon2id (19 MiB, 2 pasadas) y exigen 12 caracteres como mínimo, sin reglas de composición (criterio NIST). Nunca se guardan ni se registran en claro | `api/infrastructure/crypto/argon2.hasher.ts`, `api/modules/auth/dto/register-tenant.dto.ts`; Bitácora 2026-08-12 | 2026-08-12 |
| Passkey después de la contraseña | Quien registra una passkey en «Mi perfil» ya no entra solo con su contraseña: el servidor responde un reto, sin token ni cookie, y la sesión se abre cuando el equipo lo firma tras comprobar la huella, el rostro o el PIN. Se ofrecen y se aceptan solo las passkeys de la persona que acertó la contraseña, así que varios usuarios pueden compartir un equipo. El reto dura 5 minutos, se usa una vez y admite 5 intentos, y en el segundo paso se revisan otra vez la persona y el negocio. La passkey pertenece al dominio: una de sandbox no sirve en producción ni en otra página. Del equipo solo se guarda la llave pública. Restablecer la contraseña por correo no se salta la passkey, y la renovación conserva la marca de la sesión | `api/modules/auth/passkeys/`, `auth.service.ts`, tablas `user_passkeys` y `auth_challenges`; `test/e2e/auth-passkeys.e2e-spec.ts` | 2026-12-22 (F10-PASSKEY) |
| Alta, respaldo y rescate de una passkey | Registrar, quitar o pedir códigos vuelve a pedir la contraseña y, si ya hay una passkey, una sesión que haya pasado el segundo paso: con la pura contraseña robada no se agrega otra. La primera cierra las demás sesiones, también las que se estén abriendo o renovando en ese momento, y entrega 10 códigos de respaldo de un solo uso (60 bits; se guarda solo su huella). Quien pierde todo la recupera con quien administra usuarios en su negocio, que no puede quitársela a alguien con más permisos que él, o desde el backoffice, con motivo obligatorio. El rescate no da acceso: borra las passkeys, cierra las sesiones y la cuenta sigue pidiendo su contraseña. Una cuenta del backoffice no se rescata por ninguna de las dos puertas. Cada alta, baja, rescate y código usado se avisa por correo a su dueño y queda en la bitácora | `…/passkeys/passkeys.service.ts`, `…/passkeys/recovery-codes.ts`, `api/modules/admin/passkey-rescue.service.ts`; `test/e2e/auth-passkeys.e2e-spec.ts`, `test/e2e/admin-passkey-rescue.e2e-spec.ts` | 2026-12-22 (F10-PASSKEY) |
| Exigir la passkey a una persona | El administrador la exige por usuario, en todos los planes. A quien no tiene ninguna se le cierran las sesiones en el acto y, al volver a entrar, acertar la contraseña le da un reto que solo sirve para registrar la primera: sin token ni cookie hasta que la registra. Ese paso confía en la contraseña, como el primer acceso de cualquier cuenta: quien la sepa antes que su dueño podría registrar la suya, y por eso el alta se avisa por correo y el administrador puede quitarla. Mientras se exija no se puede quitar la última. Nadie cambia esta regla a quien tiene más permisos que él, ni se la exige a sí mismo sin tener una (se quedaría fuera). Exigirla y abrir sesión se ordenan con el mismo candado, así que ninguna sesión abierta solo con contraseña se puede renovar después; a lo más, un token de acceso emitido en ese mismo instante termina de vencer, en 15 minutos o menos | `users.passkey_required`, `…/users/users-admin.service.ts`, `…/passkeys/second-step.service.ts`; `test/e2e/auth-passkeys.e2e-spec.ts` | 2026-12-22 (F10-PASSKEY-03) |
| Cuántas passkeys tiene cada quien | De 1 a 5 por persona; 5 si nadie lo cambia. El número lo define quien administra usuarios, con la misma regla de «Exigir la passkey»: no a quien tiene más permisos que él. La base rechaza un valor fuera de ese rango y el alta cuenta las passkeys con la persona bloqueada, así que dos altas a la vez no lo rebasan. Bajarlo no borra ninguna. No limita los equipos: una passkey de Apple o de Google sirve en todos los de esa cuenta | `users.max_passkeys`, `…/passkeys/passkeys.service.ts`, `…/users/users-admin.service.ts`; `test/e2e/auth-passkeys.e2e-spec.ts` | 2026-12-24 (F10-PASSKEY-06) |
| Equipos autorizados | Desde Pro. El administrador limita a una persona a los equipos que él autoriza, estando en el equipo o aprobando la solicitud de quien intenta entrar, con un código de 4 números para no confundirlas. Se autoriza el navegador, no a la persona: vale para todos los usuarios del negocio, o solo para los que elija el administrador, y cerrar sesión no lo quita. La credencial es una cookie `httpOnly` por negocio, de la que la base guarda solo la huella; cambia cada vez que alguien entra y, si aparece una ya reemplazada, se toma como copia: el equipo se quita, sus sesiones se cierran y se avisa a quien administra usuarios. Se revisa después de la contraseña y antes de la passkey, otra vez al abrir la sesión y en cada renovación. Limitar a alguien o quitar un equipo cierra las sesiones que tocan. Quien administra usuarios nunca queda limitado, para que siempre haya quien autorice, y sin el módulo o con el plan vencido no se limita a nadie. No es un candado de hardware: complementa la contraseña y la passkey, no las reemplaza | `…/auth/trusted-devices/`, `trusted_devices`, `users.trusted_device_required`, `refresh_tokens.device_id`; `test/e2e/auth-trusted-devices.e2e-spec.ts` | 2026-12-22 (F10-PASSKEY-05) |
| Quién entra desde cada equipo | Un equipo autorizado puede quedar solo para algunas personas, para que el celular de un cajero no abra la cuenta de otro. La lista vale para todos, también para quien no está limitado a equipos autorizados, salvo quien administra usuarios. Es la misma regla al entrar, al renovar y al cambiar la contraseña, con el equipo bloqueado: limitarlo cierra en el acto las sesiones de los demás en él, y quien esté entrando en ese momento espera y ve la lista nueva. Un intento de quien no está en ella responde 403, queda en la bitácora y no crea una solicitud. La marca va aparte de la lista: si se quedara sin personas, no se abre para todos. No impide usar otro navegador: para eso está «Solo desde equipos autorizados» en cada usuario | `trusted_devices.limited_to_users`, `trusted_device_users`, `DeviceGateService.judge`; `test/e2e/auth-trusted-devices.e2e-spec.ts` | 2026-12-24 (F10-PASSKEY-07) |
| Correo verificado | Nadie entra sin verificar su correo. El enlace de verificación dura 24 h y el de nueva contraseña, 30 min y un solo uso. En ambos casos es un token aleatorio de 256 bits del que solo se guarda su huella SHA-256 | `api/modules/auth/auth.service.ts`, `…/services/one-time-token.service.ts` | 2026-08-12 |
| Token de acceso | JWT firmado con RS256 que vive 15 min. El algoritmo está fijo: no acepta `none` ni HS256. Las llaves se generan en el servidor, entran por variable de entorno (`JWT_*_BASE64`) y nunca están en git. La rotación está documentada | `…/services/token.service.ts`, `api/config/env.schema.ts`, `infra/env.prod.example`; Bitácora 2026-08-27 (F6-SECRETS-01) | 2026-08-12 |
| Sesión (refresh) | Vive en una cookie `httpOnly`, `Secure` y `SameSite=Strict`, válida solo en el dominio de la app y en `/api/auth`. Dura 7 días, se renueva con el uso y tiene un tope de 30. Cada uso la rota, y si alguien reusa una ya rotada se revoca la sesión entera. Hay una excepción: si vuelve en menos de 30 s, se toma como una respuesta que se perdió por mala señal (o dos pestañas a la vez), y el servidor emite otra de la misma familia en lugar de cerrar la sesión. La app repite sola, dentro de esa ventana, una renovación que no contestó | `…/cookie/refresh-cookie.ts`, `…/services/refresh-token.service.ts`, `apps/web/src/lib/auth/refresh-interceptor.ts` | 2026-12-19 |
| Revocación inmediata | Suspender a un usuario, cambiar un rol o cambiar la contraseña invalida en el acto los tokens vivos (una época por usuario y por negocio en Redis). Suspender además cierra sus sesiones en la base, así que al reactivarlo ninguna revive, ni la de un equipo que estaba apagado; y como toma a la persona antes de cerrar, una sesión que se abre o se renueva en ese momento tampoco queda viva. Restablecer la contraseña cierra todas las sesiones y cambiarla cierra las demás. Un negocio desactivado no puede entrar ni renovar la sesión | `…/guards/jwt-auth.guard.ts`, `api/infrastructure/redis/perm-epoch.service.ts`, `api/modules/users/users-admin.service.ts`, `auth.service.ts` | 2026-08-12; sesiones al suspender, 2026-12-24 |
| En el navegador | El token de acceso vive solo en memoria, nunca en `localStorage`. La única excepción es la pestaña de «Ver como» del operador (§2.3): guarda su token de solo lectura en `sessionStorage`, que es de esa pestaña y se borra al terminar la vista | `apps/web/src/stores/auth.store.ts`, `apps/web/src/lib/auth/view-as.ts` | 2026-08-14 · 2026-12-20 |
| Sesiones a la vista | En «Mi perfil», cada usuario ve dónde está abierta su cuenta (navegador, sistema, equipo autorizado, IP, cuándo entró y último uso) y cierra una o todas las demás; quien administra usuarios hace lo mismo con las de su gente. El corte es inmediato: además de revocar la sesión en la base, se marca en Redis (`closed-session:{id}`) y el token vigente deja de servir sin esperar sus 15 min. Si Redis no responde, sigue sirviendo hasta que vence y ya no se renueva. Todo queda en auditoría | `api/modules/auth/sessions/`, `…/guards/jwt-auth.guard.ts` | 2026-08-14; cerrarlas, 2026-12-24 |
| Límites de intentos | En la app (valores por omisión): 5 intentos por IP cada 15 min en las rutas de acceso. Al entrar, 10 por hora por correo e IP y un tope de 100 por hora por correo sumando todas las IP: los fallos de otra persona con tu correo, desde otro lugar, no te dejan fuera. Pedir una contraseña nueva y reenviar la verificación comparten su propio límite de 10 por hora por correo, aparte del de entrar. Entrar o cambiar la contraseña bien no gasta intentos ni borra los fallos de antes: solo se descuenta a sí mismo. Cerrar sesión no cuenta, y se puede aunque los intentos estén agotados. El segundo paso (passkey o código de respaldo) cuenta en el límite por IP, con la misma regla. Un correo de más de 254 caracteres no genera contador propio. 300 peticiones por minuto por IP en toda la API, salvo el salón y la cuenta abierta del restaurante, que tienen su propio límite de 1,000. En el borde, nginx corta a 30 por minuto, con ráfaga de 10, en `/api/auth/` y responde 404 a esa ruta escrita de cualquier otra forma (mayúsculas incluidas); en todo `/api/` corta a 10 por segundo, con ráfaga de 300 (por encima de la app: solo frena a quien la satura). Las pruebas mandan peticiones simultáneas y comprueban que como mucho el límite llega a revisarse | `…/guards/auth-email-throttler.guard.ts`, `…/auth/auth-throttle.keys.ts`, `auth.service.ts`, `env.schema.ts`, `infra/nginx/conf.d/02-ratelimit.conf`, `infra/nginx/conf.d/app.sellpointy.com.conf` y `sandbox.sellpointy.com.conf`; `test/e2e/auth-throttling.e2e-spec.ts`, `test/e2e/sec2-attempts.e2e-spec.ts`, `infra/scripts/auth-case.test.sh` | 2026-08-12 · 2026-08-27 · 2026-12-18 (F10-SEC2-01) · 2026-12-19 (F10-SEC2-11) |
| Candado del código de autorización | Cinco intentos equivocados del código de autorización bloquean a la persona 15 minutos (429), aunque el sexto sea el bueno; la cuenta es una por persona para el descuento, el retiro de efectivo, el pago de un gasto con dinero de la caja y anular una entrada. La contraseña que confirma borrar un negocio en el backoffice tiene el mismo candado. Cada intento se cuenta antes de revisar la credencial, en un solo paso de Redis que también le pone su vencimiento: de muchas peticiones simultáneas, como mucho cinco llegan a revisarse, y un corte no deja un candado sin vencimiento. Acertar borra la cuenta | `api/modules/auth/attempt-counter.ts`, `…/pos/authorization-code.service.ts`, `api/modules/admin/admin-tenants.service.ts`; `test/e2e/sec2-attempts.e2e-spec.ts` | 2026-09-09 · 2026-12-19 (F10-SEC2-11) |
| El salón del restaurante no gasta el límite de la caja | El salón y la cuenta abierta, que el celular de cada mesero vuelve a pedir solo cada 15 s (y nada mientras la pantalla no se ve), cuentan en su propio límite de 1,000 lecturas por minuto por IP, aparte de las 300 de toda la API: muchos celulares en el wifi del local no le quitan a la caja su límite, y quien pide esas lecturas sin sesión también tiene tope. El salón sale de una memoria de 2 segundos por negocio, sucursales permitidas y filtros: un negocio nunca ve lo de otro ni un usuario la sucursal que no le toca. Lo que escribe el restaurante, y la venta que cobra una cuenta de mesa, la borran al terminar | api/modules/restaurant/restaurant-poll-throttle.ts, …/restaurant/floor-memo.ts, …/restaurant/invalidate-floor-memo.interceptor.ts, …/restaurant/restaurant-sale.hook.ts; test/e2e/sec2-floor-polling.e2e-spec.ts | 2026-12-19 (F10-SEC2-17) |
| Sin enumerar cuentas | Entrar, pedir una contraseña nueva y reenviar la verificación responden igual exista o no la cuenta, y al entrar se tarda lo mismo en ambos casos. El registro sí avisa si un correo ya tiene cuenta, dentro del límite por IP | `auth.service.ts`, `auth.controller.ts`; F10-MANFIX-11 | 2026-08-12 · 2026-09-24 |
| Términos aceptados con versión | Nadie crea una cuenta sin aceptar los Términos y el Aviso. Se guarda qué versión aceptó y cuándo, y queda en la bitácora. Si la versión cambia, todos vuelven a aceptar. La vigente es `2026-09-21` | `packages/shared/src/terms.ts`, `api/modules/legal/terms.service.ts`, columnas `users.terms_version` y `terms_accepted_at` | 2026-09-19 |

### 2.3 Autorización: qué puedes hacer

| Medida | Qué hace | Dónde está | Desde |
|---|---|---|---|
| Cerrado por omisión | Todo endpoint exige un token válido, salvo los marcados `@Public()`. Los controles corren en orden fijo: límite, identidad, solo lectura de «Ver como», permisos y plan | `api/app.module.ts` (`APP_GUARD`) | 2026-08-12 |
| Permisos por catálogo | Cada rol de un negocio tiene permisos del tipo `recurso:acción`. Más de 200 endpoints declaran `@RequirePermissions` y exigen todos los permisos que piden; sin usuario identificado, la respuesta es no | `api/modules/auth/guards/permissions.guard.ts` | 2026-08-12 |
| Sin escalada de privilegios | Nadie puede dar un permiso que no tiene ni asignar un rol con permisos que no tiene. El último administrador activo no se puede quitar (responde 409) | `api/modules/roles/roles.service.ts`, `…/role-assignment-guard.ts`, `…/tenant-admin-guard.ts`; Bitácora 2026-08-12 | 2026-08-12 |
| Roles de fábrica con llave fija | Administrador, Encargado, Cajero y Consulta llevan una clave inmutable (`system_key`) que sobrevive a un cambio de nombre | `mig/20261001120000_f10_manfix_role_system_key`; F10-MANFIX-22 | 2026-09-24 |
| Alcance por sucursal | Un usuario con almacenes asignados solo opera en ellos; el administrador los ve todos. Desde F10-SEC2-09 se revisa también al abrir algo por su identificador: anular una venta o una cotización, y ver, imprimir o modificar un documento de inventario, un traspaso, una compra, una orden de compra, una recepción o un gasto. Lo de una sucursal fuera del alcance responde lo mismo que lo que no existe (404). Filtrar un listado por una sucursal fuera del alcance devuelve la lista vacía. Desde el 2026-12-20, editar un lote también responde 404 si todas sus existencias están en sucursales fuera del alcance (un lote sin existencias en ninguna parte se puede editar) | `api/infrastructure/warehouse-scope/`, tabla `user_warehouse_scopes` con RLS (`mig/20260813211500_f1_scope_enable_rls`); `assertRecordInScope` en `api/modules/inventory/warehouse-scope.helpers.ts`, `api/modules/inventory/lots.service.ts` | 2026-08-13 · 2026-12-19 · 2026-12-20 |
| Plan y módulos | Lo que el plan no incluye no se puede crear (responde 402). Un módulo especializado apagado no responde ni siquiera para leer | `api/modules/billing/guards/subscription.guard.ts` (`@RequiresFeature`, `@RequiresModule`) | 2026-08-27 · 2026-09-02 |
| Backoffice del operador | Pide cuatro llaves a la vez: una marca en la base, el correo en la lista `BILLING_ADMIN_EMAILS`, un usuario activo y un correo verificado. La marca no viaja en el token, así que revocarla es inmediato, y con la lista vacía nadie entra. Desde el 2026-12-22 exige además haber entrado con el segundo paso (passkey o código de respaldo): con la contraseña sola responde 403, y la pantalla dice cómo registrar una passkey. Una cuenta de operador que todavía no tiene passkey registra la primera con su contraseña, como cualquier usuario: por eso se registra en cuanto se crea. Sin passkey ni códigos, el operador solo recupera el acceso desde el servidor (RUNBOOK §8). Desde ahí se ven los usuarios, los tableros y los reportes de cualquier negocio; no hay pantallas clínicas. Las acciones del backoffice quedan en la bitácora; sus consultas, no. Desde el 2026-12-20 el operador puede marcar un negocio como **cuenta interna** (sin vencimiento, sin correos de cobro y fuera del MRR), también el suyo: deja de cobrarle a un negocio, así que exige un motivo, que queda en la bitácora con su nombre, y la suscripción guardada no se toca | `api/modules/billing/guards/platform-admin.guard.ts`, `api/modules/admin/admin-tenants.controller.ts`, `test/e2e/admin-internal-account.e2e-spec.ts`, `test/e2e/admin-second-step.e2e-spec.ts`; Bitácora 2026-08-28 | 2026-08-28 · 2026-12-20 · 2026-12-22 (F10-PASSKEY-04) |
| Ver como un usuario | Desde el backoffice, el operador puede abrir la aplicación como la ve una persona de un negocio, sin pedirle su contraseña. Solo se abre desde una sesión con el segundo paso. Es de **solo lectura** y lo impone el servidor en todas las rutas, sin depender del rol ni del plan: cualquier petición que no sea de lectura responde 403. Dura 30 minutos, no se renueva y se corta en la siguiente petición si el operador pierde una de sus cuatro llaves o cambia su contraseña. Los expedientes del Consultorio quedan fuera (Anexo A9), no abre el backoffice y no se puede ver como un usuario inactivo, de un negocio desactivado ni como otro operador. Otra pestaña abierta desde la vista sigue siendo la vista, no la cuenta del operador. No crea una sesión en la cuenta de esa persona ni le cierra la suya. Exige un motivo: en la bitácora del operador quedan quién miró, a quién, por qué y hasta cuándo, y sin ese registro no hay vista | `api/modules/billing/guards/view-as.guard.ts`, `api/modules/admin/view-as.service.ts`, `packages/shared/src/view-as.ts`, `apps/web/src/lib/auth/view-as.ts`, `apps/web/src/lib/auth/view-as-links.ts`; `test/e2e/admin-view-as.e2e-spec.ts` | 2026-12-20 |

### 2.4 Bitácora de auditoría

| Medida | Qué hace | Dónde está | Desde |
|---|---|---|---|
| La tabla | `audit_logs` guarda quién hizo qué acción, sobre qué y cuándo, el antes y el después, la IP y el navegador. Tiene RLS, así que cada negocio solo tiene la suya | `api/modules/audit/audit.service.ts`, `mig/20260806171429_audit_log` | 2026-08-06 |
| Qué se registra | Más de cien acciones: entrar (con éxito o no, y cuando la contraseña es correcta pero falta la passkey o registrarla), salir, cambios y restablecimientos de contraseña, reuso de sesión y verificación de correo; passkeys y códigos de respaldo; usuarios, roles y alcances; la configuración del negocio; catálogos, productos, servicios y almacenes; movimientos de inventario, compras y gastos; cobros, planes y módulos del backoffice; el Consultorio; y la aceptación de los términos | `rg 'action: "' apps/api/src` (2026-09-25) | 2026-08-12, y crece con cada módulo |
| Lo que baja un total deja rastro | Anular una venta (también desde la corrección de una cuenta del restaurante, y marcando si el turno ya había cerrado), bajar la cantidad de un renglón en una mesa y cambiar un plan o sus precios escriben en la bitácora quién, cuándo, el antes y el después | `api/modules/pos/sales.service.ts` (`pos.sale_canceled`), `api/modules/restaurant/order-lines.service.ts` (`restaurant.line_quantity_decreased`), `api/modules/billing/admin-billing.service.ts` (`billing.plan_updated`); F10-SEC2-10 | 2026-12-19 |
| Lo que no se registra | Un intento con un correo que no existe (no hay negocio donde anotarlo) va solo al log de la aplicación. Las **lecturas** no se registran: nadie anota quién abrió un expediente, un reporte o una pantalla del backoffice (§5). La excepción es «Ver como un usuario» (§2.3): queda que se abrió la vista, aunque no cada pantalla que se miró en ella | `audit.service.ts` (docblock) | — |
| Inventario inalterable | Los movimientos de inventario no se pueden editar ni borrar, porque la base se lo prohíbe a la aplicación. Un documento confirmado tampoco se toca: se corrige con otro movimiento | `mig/20260818150000_f3_enable_rls` (`REVOKE UPDATE, DELETE`), `mig/20260818041500_f3_document_immutability` (trigger) | 2026-08-18 |
| Bitácora inalterable | Un renglón de `audit_logs` no se puede editar ni borrar: la base le quita esos privilegios a la aplicación, igual que a los movimientos de inventario. Con la conexión de la app no se puede limpiar el rastro | `mig/20261002100000_f10_sec_audit_logs_append_only`; prueba en `api/infrastructure/prisma/inventory-schema.integration.spec.ts` | 2026-09-25 |

### 2.5 En tránsito y en el borde

| Medida | Qué hace | Dónde está | Desde |
|---|---|---|---|
| HTTPS obligatorio | HTTP redirige a HTTPS con TLS 1.2 o 1.3. Los certificados son de Let's Encrypt, se renuevan por cron y llega un aviso por correo si alguno está por vencer | `infra/nginx/conf.d/app.sellpointy.com.conf`, `infra/nginx/snippets/ssl-params.inc`, `infra/scripts/renew-certs.sh`, `…/cert-expiry-check.sh` | 2026-08-06 |
| Intercambio de claves poscuántico | El saludo TLS prefiere X25519MLKEM768 (X25519 con ML-KEM-768, FIPS 203), que protege el tráfico de hoy contra «guardarlo ahora y descifrarlo después» con una computadora cuántica. X25519 y P-256 quedan de respaldo para navegadores viejos y TLS 1.2. Los certificados siguen firmados con ECDSA: en la web pública todavía no hay certificados poscuánticos, y una firma falsificada en el futuro no descifra lo de hoy | `infra/nginx/conf.d/03-tls-groups.conf`; prueba `infra/scripts/tls-groups.test.sh` | 2026-12-18 |
| Suites fuertes en TLS 1.2 | TLS 1.2 solo acepta intercambio de claves efímero (ECDHE) con cifrado autenticado (AES-GCM o ChaCha20-Poly1305): ninguna suite CBC, con SHA-1 o sin secreto hacia adelante. TLS 1.3 ya era así. Una prueba del CI falla si algún vhost o snippet vuelve a permitir otra | `infra/nginx/snippets/ssl-params.inc`; prueba `infra/scripts/tls-groups.test.sh` | 2026-12-19 (F10-SEC2-25) |
| Cabeceras de seguridad | HSTS de un año (sin `preload` ni `includeSubDomains`, a propósito: el mismo snippet lo usan dominios cuyos subdominios no viven todos en este servidor), `nosniff`, `X-Frame-Options`, `Referrer-Policy` y `Permissions-Policy` (la cámara solo para el escáner; micrófono, ubicación, pagos y USB apagados). La CSP solo permite el propio origen y el envío de errores a Sentry. La API suma Helmet | `infra/nginx/snippets/security-headers.inc`, el vhost de la app, `api/main.ts`; prueba `infra/scripts/csp-sentry.test.sh` | 2026-08-06 · 2026-08-27 |
| CORS | Solo los orígenes de la app hablan con la API usando credenciales. El sitio público usa dos rutas sin cookies | `api/main.ts`, `api/common/http/cors.ts`, `infra/env.prod.example` | 2026-08-06 |
| Logs sin secretos | nginx no guarda lo que va después de `?` en la URL ni el Referer con tokens. La API censura `authorization`, las cookies, las contraseñas y el Referer, y desde el 2026-12-20 tampoco guarda lo que va después de `?` (ni en la URL ni como consulta aparte), así que un teléfono, un correo o un nombre buscado no queda en su log | `infra/nginx/conf.d/01-noquery-log.conf`, `api/common/logging/pino-http.options.ts` (`redact` y serializador de la petición), `api/infrastructure/tenant-context/tenant-context.middleware.ts` | 2026-08-14 · 2026-12-20 |
| Correo autenticado | Los correos salen de `sellpointy.com` con SPF y DKIM. DMARC está en cuarentena (`p=quarantine`): un correo que suplante a `sellpointy.com` llega a spam. Los reportes de quién envía con el dominio se ven en Cloudflare (Email → DMARC Management) | F11-SITE-INFRA-05; el DNS de `_dmarc.sellpointy.com` | 2026-12-20 |
| Sin proxy delante | La app usa el DNS de Cloudflare en gris: nginx es la única capa y no hay WAF (§5) | Comentario del vhost de la app; Pospuestos de la Fase 6 | — |
| Documentación del API cerrada en producción | La documentación interactiva (`/api/docs`, OpenAPI) no se monta en producción: no expone datos, pero sí el mapa completo de rutas. En desarrollo y pruebas sigue disponible | `api/common/http/api-docs.ts` (`exposeApiDocs`), `api/main.ts` | 2026-09-25 |

### 2.6 En reposo

| Medida | Qué hace | Dónde está | Desde |
|---|---|---|---|
| Dónde viven los datos | En una base Postgres dentro de un servidor (VPS) de Vultr en la Ciudad de México, incluidas las imágenes (logotipos). Redis solo guarda datos de control: límites de intentos, épocas de sesión y cachés | Aviso P5; Bitácora 2026-08-04; `schema.prisma` (`logo_png`) | 2026-08-06 |
| Si Redis se detiene, se sigue vendiendo | Si Redis está detenido, cada consulta falla en el acto en lugar de esperar reintentos; si se queda colgado, cada una espera como mucho medio segundo y la conexión se reinicia. Quien hizo la consulta sigue sin él: el plan se lee de Postgres, el límite de peticiones queda en pausa y la revocación de tokens espera a que el token venza (15 minutos). Lo que pide el código de autorización (descuento, retiro de efectivo, pago de un gasto con dinero de la caja, anular una entrada) responde 503 hasta que Redis vuelva, y también si Redis no deja anotar el intento, para que el código no se pueda adivinar sin límite. La conexión avisa en el registro una vez al caerse y otra al volver; la revisión de permisos y el caché del plan siguen avisando en cada petición | `api/infrastructure/redis/redis.module.ts`, `…/throttle/redis-throttler.storage.ts`, `…/pos/authorization-code.service.ts`; `test/e2e/redis-down.e2e-spec.ts` | 2026-12-19 |
| Datos frescos donde se cobra | Al volver a la app (desbloquear el celular o cambiar de pestaña) ya no se vuelve a pedir todo lo que hay en pantalla, salvo el turno de caja, su arqueo, el salón del restaurante y la cuenta de una mesa: con esos datos viejos se podría cobrar o cerrar con cifras que ya cambiaron | `apps/web/src/lib/query-client.ts`, `apps/web/src/lib/pos/hooks.ts`, `apps/web/src/lib/restaurant/hooks.ts` | 2026-12-19 (F10-SEC2-26) |
| Un despliegue no corta una venta a la mitad | Con SIGTERM, el API deja de aceptar peticiones, espera hasta 15 s a que terminen las que están en curso y recién entonces desconecta la base y Redis. No usa `enableShutdownHooks()`, que desconecta la base antes de cerrar el servidor HTTP. Docker espera 20 s antes del SIGKILL, y la migración del despliegue tiene un tope de 384 MB de memoria | `apps/api/src/common/http/graceful-shutdown.ts`, `infrastructure/docker-compose.prod.yml` | 2026-12-19 |
| Lo vencido se borra solo | La limpieza diaria del API (04:30 CDMX, `DATA_RETENTION_ENABLED`) borra las sesiones terminadas, los enlaces de correo vencidos hace más de 7 días, los retos de passkey vencidos y las visitas del sitio de más de 13 meses. Una sesión nunca se borra antes de su tope de familia más un TTL, para no alargarle ese tope. Aparte, un script del servidor avisa por correo cuando el disco llega al 80 % | `apps/api/src/modules/maintenance/expired-data-retention.job.ts`, `infrastructure/scripts/disk-usage-check.sh` | 2026-12-19 |
| La base de datos corta lo que se queda colgado | Cada conexión del API arranca con tres topes que Postgres aplica por su cuenta: una consulta, 15 s; la espera de un candado, 5 s; una transacción abierta sin hacer nada, 15 s. Una consulta atorada ya no retiene su conexión ni sus candados, y si el API se cae a la mitad de una transacción, Postgres la cierra. Las migraciones y el respaldo usan sus propias conexiones, sin topes | `api/infrastructure/prisma/prisma.service.ts` (`SESSION_TIMEOUTS_MS`); prueba en `prisma.service.spec.ts` | 2026-12-19 |
| Exportar e importar con cuidado | Una celda que Excel tomaría por fórmula (empieza con `=`, `+`, `-` o `@` y no es un número) sale en el CSV con un apóstrofo adelante, para que Excel la muestre como texto y no la ejecute; al volver a importarla se lee sin él. La importación de productos rechaza precios y costos negativos, como ya lo hacían las de servicios y estudios; en la de líneas de una entrada, un costo negativo marca su fila y la línea se guarda sin costo | `api/common/spreadsheet/csv.ts`, `…/products/import.service.ts`, `…/inventory/document-import.service.ts` | 2026-12-19 (F10-SEC2-22) |
| Cada negocio con lo suyo, también en los bordes | No se puede eliminar la única sucursal asignada a una persona: sin ella, su alcance quedaría vacío y vería todas las sucursales. Las líneas de un borrador de inventario solo aceptan productos del mismo negocio, y cada presentación tiene que ser de su producto, al agregar, al editar y en el reemplazo masivo | `api/modules/warehouses/warehouses.service.ts`, `…/inventory/document-lines.service.ts` | 2026-12-19 (F10-SEC2-23) |
| El límite del plan no se brinca | Los usuarios y las sucursales del plan se cuentan dentro de la misma transacción que ocupa el lugar, con un candado por negocio: dos altas a la vez no pasan las dos por el último lugar libre. Cuenta igual al crear, al reactivar un usuario o una sucursal y al importar sucursales nuevas. El backoffice puede reactivar a un usuario aunque el negocio esté lleno | `api/modules/billing/plan-limit.service.ts` | 2026-12-19 (F10-SEC2-18) |
| La base no está expuesta | Solo nginx publica puertos (80 y 443). Postgres escucha únicamente en `127.0.0.1` y Redis no publica ninguno | `infra/docker-compose.prod.yml` | 2026-08-06 |
| Los sitios PHP, aparte, y Redis con contraseña | Los sitios PHP del mismo servidor corren en su propia red, donde solo está nginx: desde ahí ni Redis, ni Postgres, ni el API existen (sus nombres no resuelven y sus direcciones no responden). Redis pide contraseña en producción y en sandbox; sin ella en el `.env`, el compose no arranca. Desde el 2026-12-20, cada sitio PHP corre además con su propio usuario y su propio directorio temporal: ya no comparten `/tmp`, así que uno no puede leer ni dejarle archivos al otro, y `putenv` está deshabilitada junto con las funciones que invocan al sistema operativo | `infra/docker-compose.prod.yml`, `infra/docker-compose.sandbox.yml`, `infra/php-fpm/`, `infra/docker/php-fpm.Dockerfile`; `infra/scripts/compose-isolation.test.sh`, `infra/scripts/compose-hardening.test.sh` | 2026-12-19 (F10-SEC2-06) · 2026-12-20 (F10-SEC2-30) |
| Lo que se guarda como huella | Las contraseñas y el PIN del punto de venta, con argon2. Los tokens de sesión, los enlaces y los códigos de respaldo, con SHA-256 | `argon2.hasher.ts`, `api/modules/tenants/tenant-profile.service.ts`, `one-time-token.service.ts`, `recovery-codes.ts` | 2026-08-12 |
| Secretos | Los `.env` viven solo en el servidor, fuera de git, y su copia viaja cifrada a R2 (§3) | `.gitignore`, `infra/scripts/backup-postgres.sh` | 2026-08-27 |
| Cifrado del disco | **No verificado.** Se revisa en el panel de Vultr, no en el código. Carlos lo pospuso el 2026-09-25 (§5) | F9-CLINIC-NOM024-05, F6-DR-01 | — |

### 2.7 Entrada e integridad

| Medida | Qué hace | Dónde está | Desde |
|---|---|---|---|
| Validación | Cada cuerpo y cada consulta pasa por un esquema zod (más de 200 usos en los controladores). Los ids de ruta y de consulta tienen que ser UUID antes de tocar la base, y una prueba recorre el router y falla si una ruta nueva lo olvida | `api/common/pipes/zod-validation.pipe.ts`, `api/common/http/uuid-param.decorator.ts`, `apps/api/test/e2e/route-ids.e2e-spec.ts`; F10-MANFIX-17 y 20 | 2026-08-12 · 2026-09-24 |
| SQL parametrizado | Todas las consultas van parametrizadas (Prisma y `$queryRaw` con plantilla); no hay SQL armado con texto | `rg "queryRawUnsafe\|executeRawUnsafe"` sin resultados (2026-09-25) | — |
| Choques al mismo tiempo | Un choque de la base que ningún servicio atrapó (un duplicado, un bloqueo mutuo, una serialización o un candado que no llegó a tiempo) responde 409 «Alguien más cambió esto al mismo tiempo. Vuelve a intentarlo.» en vez de un error 500, y no va a Sentry | `api/common/filters/all-exceptions.filter.ts` y su prueba | 2026-12-20 |
| Inventario y compras al mismo tiempo | Confirmar un documento de inventario bloquea su fila desde el principio: un renglón o la cabecera guardados mientras tanto esperan y responden «no es borrador», en vez de quedar en el papel sin asentarse. Confirmar o anular dos veces la misma recepción de una orden de compra, o anularla mientras se registra su compra, espera el candado de la recepción y no suma ni resta dos veces. «Registrar compra de lo recibido» bloquea sus recepciones y nunca crea dos compras de lo mismo. Anular una compra y pedir su entrada toman el candado de la compra. Dos altas de conteo en el mismo almacén se forman con un candado y la segunda responde 409. Asignar lote compara lo que la persona vio «Sin lote» con lo que hay bajo el candado y responde 409 si cambió, así que un reintento no reparte dos veces | `api/modules/inventory/documents.service.ts`, `api/modules/purchase-orders/purchase-receipts.service.ts`, `api/modules/purchases/purchases.service.ts`; pruebas de carreras en `test/e2e/purchase-receipts`, `purchases`, `inventory-counts`, `inventory-entries` y `documents.service.integration.spec.ts` | 2026-12-20 |
| Cobro sin duplicados | El punto de venta manda un `Idempotency-Key`, así que reintentar un cobro no cobra dos veces | `api/modules/pos/pos.controller.ts`; Bitácora 2026-08-21 | 2026-08-21 |
| Descuentos solo con código y tope | El único descuento de una venta es el del ticket: lleva el código de autorización del negocio y respeta su tope. La venta no acepta descuento por renglón; la cantidad de la venta, de la cotización y de la orden médica lleva hasta cuatro decimales y un máximo, y un servicio se vende en enteros, salvo la cantidad exacta que ya trae la cotización de un módulo. En la orden médica, los estudios de laboratorio y de gabinete se piden en enteros (2026-12-20) | `api/modules/pos/dto/create-sale.dto.ts`, `api/modules/pos/service-quantity.ts`, `api/modules/pos/sales.service.ts`; `test/e2e/pos-price-paths.e2e-spec.ts` | 2026-12-19 (F10-SEC2-04) |
| Tamaño máximo | Cada petición a la API pesa como máximo 512 KB. Solo las rutas que reciben un archivo (las importaciones y el logotipo del ticket) aceptan hasta 7 MB, y únicamente con una sesión vigente: antes de leer el cuerpo se revisan la firma del token y que la sesión no se haya cerrado (la misma revisión del guard). Lo que pasa del tope recibe un 413 en JSON; un formulario urlencoded de más de 100 KB también. Una compresión o una codificación de texto desconocidas reciben 415, y un cuerpo que no se puede leer (compresión rota, formulario anidado de más) recibe 400: ninguno responde 500. En nginx, `/api/auth/` acepta 16 KB y el resto 8 MB | `api/common/http/body-limits.ts`, `api/common/http/body-parsers.ts`, el vhost de la app; `infra/scripts/api-body-limits.test.sh` | 2026-12-18 (F10-SEC2-01) · 2026-12-19 (F10-SEC2-28) |
| Textos con largo máximo | Todo texto que escribe una persona tiene un largo máximo en la API y en el formulario: nombres 100 (en Recepción 120), negocio y razón social 254, correo 254, atributos de texto 2,000, notas 500 (en Recepción 2,000). Un texto de usuario dentro de un correo sale tal cual: no se interpreta como una traducción | Los esquemas zod de cada módulo, `api/i18n/safe-formatter.ts`, `apps/web/src/components/form/text-limits.ts` | 2026-12-18 (F10-SEC2-02) |
| Hojas de cálculo y logotipos con tope de contenido | Una importación de Excel o CSV acepta como máximo 10,000 renglones (25,000 en un conteo físico, para que quepa el catálogo completo), 100 columnas, 32,767 caracteres por celda (el máximo de Excel) y 30 MB descomprimidos, y se revisa antes de cargarla completa, en todas sus partes y contando las celdas combinadas; las validaciones de datos no se cargan, y un archivo comprimido ambiguo se rechaza como ilegible. El logotipo del ticket acepta PNG, JPEG o WebP de hasta 16 megapíxeles. Se procesa una sola hoja de cálculo a la vez por proceso, al importar y al exportar: las demás esperan en fila hasta 5 s y, si no les toca, reciben un 503 con `Retry-After`, para que varias descargas grandes no congelen las cajas | `api/common/spreadsheet/spreadsheet-limits.ts`, `api/common/spreadsheet/spreadsheet-slot.ts`, `api/modules/tenants/logo-processor.ts` | 2026-12-18 (F10-SEC2-03) · 2026-12-19 (F10-SEC2-26 y 28) |

### 2.8 Operación

| Medida | Qué hace | Dónde está | Desde |
|---|---|---|---|
| El servidor | SSH solo con llave, sin contraseña y sin `root`. El firewall `ufw` solo abre los puertos 22, 80 y 443, y `fail2ban` vigila SSH. Según el guion de aprovisionamiento hay tres llaves autorizadas: la de Carlos (con frase de paso), una de automatización sin frase de paso en su equipo y la de GitHub Actions | `infra/scripts/bootstrap.sh` | 2026-08-06 |
| Un solo operador | Carlos opera solo: el servidor, la base y las cuentas de los proveedores (Vultr, Cloudflare, Sentry, Resend) son suyas | `bootstrap.sh`; F6-WATCH-01 y 02; Aviso P1 | — |
| Menos datos de operación en el repo público | La dirección del servidor y los correos personales no aparecen en el repositorio, que es público: se entra con el alias `sellpoint-prod` de `~/.ssh/config` y los despliegues la toman de un secreto de GitHub. Siguen en el historial de git, y la dirección se puede ver en el DNS porque no hay proxy delante (§5) | `RUNBOOK.md` §0 | 2026-12-19 (F10-SEC2-25) |
| Contenedores | La API y la web corren sin `root` y con memoria limitada. Al runtime de la API se le quitó `npm` después de que Trivy encontró una vulnerabilidad. Desde el 2026-12-20, todos los contenedores de producción y sandbox corren con `no-new-privileges` (ningún programa puede ganar más permisos de los que ya tiene), sin las capacidades de Linux que Docker da por omisión (cada uno recupera solo las que necesita para arrancar y manejar sus propios procesos; la API, la web y las migraciones, ninguna) y con tope de procesos, para que un bucle de procesos en uno no tumbe el servidor. La única excepción a las capacidades es certbot, que escribe los certificados | `infra/docker/api.Dockerfile`, `…/web.Dockerfile`, `docker-compose.prod.yml`, `docker-compose.sandbox.yml`; `infra/scripts/compose-hardening.test.sh`; Bitácora 2026-08-27 | 2026-08-27 · 2026-12-20 (F10-SEC2-30) |
| Despliegue | Solo con un push a `main`. Corren el lint, la revisión de tipos, las pruebas unitarias y de integración contra RLS real, las e2e y el build, y a la vez se construyen las imágenes en GHCR; si las dos cosas terminan bien, el sandbox corre su migración y una prueba de humo; al final va producción, que se revierte sola si su prueba de humo falla | `wf/deploy.yml`, `wf/checks.yml`, `infra/scripts/deploy-remote.sh`; F6-DRILL-02 | 2026-08-06 (pipeline único: 2026-09-10; pruebas e imágenes a la vez: 2026-12-13) |
| El despliegue confía en el servidor por su huella | Antes de conectarse, cada despliegue comprueba que la llave del servidor tenga la huella fijada en el repo; antes aceptaba la que el servidor presentara al primer uso. Si el servidor se reconstruye, el despliegue se detiene hasta actualizar la huella | `infra/scripts/pin-host-key.sh`, `infra/ssh/host-key.sha256`, `wf/deploy.yml`, `wf/deploy-sandbox.yml`, `wf/site.yml`; prueba `infra/scripts/pin-host-key.test.sh` | 2026-12-19 (F10-SEC2-25) |
| Dependencias | Dependabot revisa cada semana. Trivy busca vulnerabilidades críticas en la imagen de la API en cada despliegue, en modo informativo: avisa, pero no frena. Cuando lo vulnerable es una dependencia de otra dependencia, se fuerza la versión arreglada con un override acotado, que dice su motivo y se quita cuando la dependencia directa ya la pide. El primero fue `proxy-addr` 2.0.8 (CVE-2026-90711: suplantar la IP del cliente). Desde el 2026-12-19 también están encendidos los avisos de seguridad de Dependabot, y el CI corre `pnpm audit` sobre las dependencias de producción del API: un aviso alto o crítico queda como advertencia en el resumen del run, sin frenar el despliegue. Ese día el API quedó sin avisos altos. El 2026-12-22 se revisaron el web y el sitio: ningún aviso crítico llegaba al navegador ni al servidor. Se actualizaron `axios`, `vite` y `astro`, y se quitó el paquete `shadcn`, una herramienta completa de la que solo se usaba una hoja de estilos (ahora copiada en `apps/web/src/shadcn.css`). Quedan sin avisos críticos, y los dos altos están en `domutils`, que trae Astro para compilar y todavía no tiene arreglo compatible. Las imágenes base de la API y la web van fijadas por digest, como la de PHP, y Dependabot propone el digest nuevo cada semana. Desde el 2026-12-20 también nginx, Postgres y Redis van por versión y digest en los compose, y certbot por versión exacta, y Dependabot propone sus versiones nuevas, salvo los cambios de versión mayor de Postgres y Redis, que exigen migrar los datos a mano | `.github/dependabot.yml`, `wf/deploy.yml`, `wf/checks.yml`, `infrastructure/scripts/audit-api.py`, `pnpm-workspace.yaml` (`overrides`), `infra/docker/*.Dockerfile`, `infra/docker-compose.*.yml` | 2026-08-06 · 2026-08-27 · 2026-10-21 · 2026-12-19 · 2026-12-20 · 2026-12-22 |
| Monitoreo | Dos monitores externos revisan la app y el sandbox cada 5 min y avisan por correo. Sentry recibe solo errores: los 5xx de la API y los errores del navegador en `app.sellpointy.com` (estos, de verdad, desde el 2026-09-14; antes los bloqueaba la CSP). No guarda trazas ni graba sesiones. Desde el 2026-12-20, la API no le manda el cuerpo de las peticiones, y su filtro (`beforeSend`) quita lo que va después de `?`, las cookies y las cabeceras de sesión; los choques que se resuelven reintentando (409) no llegan. El navegador tiene el mismo filtro desde el mismo día: la URL de la página y las migas de navegación y de peticiones salen sin lo que va después de `?` o `#`, y sin cookies ni Referer | F6-WATCH-01; `api/common/logging/sentry-options.ts` y su prueba, `api/common/filters/all-exceptions.filter.ts`, `apps/web/src/lib/sentry.ts` y su prueba; Bitácora 2026-09-14 | 2026-08-27 · 2026-12-20 |
| Logs | Rotan a 10 MB × 3 archivos por servicio | `docker-compose.prod.yml` | 2026-08-14 |

### 2.9 Retención y borrado

| Medida | Qué hace | Dónde está | Desde |
|---|---|---|---|
| Desactivar antes de borrar | Un negocio se desactiva con fecha, autor y motivo, y deja de poder entrar. Es reversible | `mig/20260909100000_f7_tenant_lifecycle`, `auth.service.ts` | 2026-09-04 |
| Borrar solo por una puerta | La única forma de borrar un negocio es `purge_tenant()`. Se niega si el negocio está activo, y si es cliente (tiene al menos un pago real) no borra nada antes de 10 años en México ni de 7 en Canadá y Estados Unidos, contados desde la desactivación. El candado vive en la base, así que ni un guion se lo salta | `mig/20260930100000_f7_tenant_retention`; Bitácora 2026-09-21; `.claude/skills/sellpoint-delete-tenant/SKILL.md` | 2026-09-21 |
| Prospectos del sitio | Se borran solos a los 24 meses (Aviso P8) | `api/modules/site/site-leads-retention.job.ts` | 2026-09-18 |
| Lo borrado en los respaldos | Sigue en los respaldos hasta 14 días | `backup-postgres.sh` (`RETENTION_DAYS`) | — |

---

## 3. Respaldos y recuperación

| Aspecto | Cómo funciona |
|---|---|
| Frecuencia | Cada noche a las 03:15 de la Ciudad de México (09:15 UTC), por cron en el servidor |
| Qué se respalda | La base de producción completa (`pg_dump`) y los `.env` de producción y del sandbox |
| Cifrado | Con `age`, antes de salir del servidor. Desde el 2026-12-18 la llave es **poscuántica** (ML-KEM-768 con X25519): un respaldo robado hoy no se podrá abrir con una computadora cuántica en el futuro. La llave pública está en el servidor y la privada la guarda Carlos fuera de él |
| Destino | Cloudflare R2, en un bucket propio y con un token limitado a ese bucket |
| Historia | 14 días; de los `.env` solo se guarda la última versión |
| Si algo falla | Un respaldo vacío no se sube, y cualquier fallo manda un correo que dice en qué paso ocurrió. Si falta la llave o el programa que cifra, el respaldo no se sube: un respaldo sin cifrar no sale del servidor, y el correo lo avisa |

(Fuente: `infra/scripts/backup-postgres.sh`; F6-BACKUPS-01 y 02, F6-SECRETS-01; Bitácora 2026-08-27.)

**Tiempos medidos** en los ensayos de restauración (F6-DRILL-01, Bitácora 2026-08-27, y ensayo local del 2026-12-20):

| Métrica | Valor | Nota |
|---|---|---|
| RTO: cuánto tarda la restauración | 6 s de máquina | Medido el 2026-12-20 con un respaldo de 24 MB, en un Postgres local de la misma versión; el 2026-08-27 fueron 19 s con 388 KB |
| RPO: cuántos datos se pueden perder | Hasta 24 h | La edad del último respaldo; en el ensayo fueron 7 h 38 min |

**Cómo se probó.** Se bajó un respaldo real de R2, se descifró y se restauró en el sandbox, que vive
en el mismo servidor y con las mismas medidas. Después se entró con credenciales de producción y se
vio una venta real. Ese día el sandbox quedó como copia de producción. El paso a paso está en el
encabezado de `backup-postgres.sh`. En el ensayo de reversión (F6-DRILL-02, el mismo día) se
provocó un fallo a propósito: el despliegue se revirtió solo y el servicio siguió respondiendo.

**Límites que conviene saber:**

- Todo depende de la llave privada de Carlos: sin ella nadie puede leer los respaldos, ni un atacante ni otra persona del equipo.
- Se respalda la base, no la máquina. Los respaldos automáticos de Vultr están pospuestos (F6-DR-01).
- El procedimiento para que otra persona restaure está en [RUNBOOK.md](./RUNBOOK.md) §4 (F6-DR-02, 2026-09-26). Para ejecutarlo necesita la llave privada de `age` y una llave SSH que Carlos autorice: las dos dependen de él.

---

## 4. Datos de salud (Consultorio médico)

**Estado.** El módulo existe: expediente, historia clínica, notas, recetas y órdenes (F9-CLINIC,
F9-CLINIC-HC y F9-CLINIC-DOC, construidos del 2026-09-03 al 2026-09-09). Está en pausa por la
NOM-024: el 2026-09-21 se decidió que al cliente médico **no se le activa el módulo** hasta que un
abogado diga qué exposición hay por no estar certificado (Bitácora 2026-09-21). Ese cliente sí puede
usar el punto de venta, el inventario y la recepción.

| Qué lo protege hoy | Detalle | Fuente |
|---|---|---|
| Se enciende por negocio | Solo el operador lo activa, desde el backoffice. Apagado, la API no responde ni siquiera para leer | `@RequiresModule("medical_clinic")` en `api/modules/medical-clinic/*.controller.ts`; `subscription.guard.ts` |
| Permisos propios | `medical_clinic:read`, `medical_clinic:attend` y `medical_clinic:manage` | Controladores del módulo |
| Aislamiento | Sus tablas llevan RLS con `FORCE`, igual que las demás | `mig/20260903*_f9_clinic_*` |
| Rastro de los cambios | Crear un expediente, guardar una sección (con el texto de antes y el de después), cerrar el expediente, emitir o cancelar una orden y cambiar la configuración quedan en `audit_logs` | `api/modules/medical-clinic/sections.service.ts`, `records.service.ts`, `medical-orders.service.ts`; F9-CLINIC-DOC-08 (2026-09-09) |
| Lo que dicen los Términos | El Anexo A (A1–A11) forma parte de los Términos v2. El médico es el responsable de los datos y SellPointy, el encargado (A4). A6 dice que SellPointy no está certificado. Según A9, el personal de SellPointy no consulta expedientes salvo que el médico lo pida o una autoridad lo ordene por escrito. A10 obliga a avisar de una vulneración | `SITIO-WEB-LEGAL.md` (A1–A11); F11-SITE-LEGAL-05 |
| Fuera del módulo, no | Los Términos prohíben guardar datos de salud en las notas de una venta o en la ficha de un cliente del punto de venta | Términos T10 |

**Lo que falta** (también en §5): el registro de quién consulta cada expediente (F9-CLINIC-NOM024-04),
la aceptación del Anexo al activar el módulo (F9-CLINIC-NOM024-02), la certificación
(F9-CLINIC-NOM024-01), el cifrado por campo y la verificación del disco. Lo que promete A9 hoy es un
compromiso, no una barrera técnica: quien tiene acceso a la base (solo Carlos) puede leer los
expedientes.

---

## 5. Lo que no hay todavía

**Pendientes con tarea o decisión escrita:**

| Qué falta | Por qué importa | Estado (fuente) |
|---|---|---|
| Verificar el cifrado del disco del servidor | Si alguien se llevara el disco, podría leer los datos | Pospuesto por Carlos el 2026-09-25; se revisa en el panel de Vultr (F9-CLINIC-NOM024-05, F6-DR-01) |
| Respaldo de la máquina (auto-backups de Vultr) | Recuperaría el servidor entero; hoy solo se recuperan los datos | Pospuesto el 2026-09-25 (F6-DR-01) |
| Registro de consultas de expedientes | Ante una fuga de datos de salud no se podría saber quién vio qué | F9-CLINIC-NOM024-04 |
| Certificación NOM-024-SSA3-2012 | La norma prevé que el sistema de expediente clínico electrónico esté certificado | F9-CLINIC-NOM024-01; el piso realista es de 9 a 12 meses |
| Aceptación del Anexo A al activar el módulo | Sería una prueba más sólida de quién aceptó, cuándo y qué versión | F9-CLINIC-NOM024-02 |
| RLS en las tablas puente de roles | `user_roles` y `role_permissions` no tienen `tenant_id` ni RLS; solo guardan pares de identificadores | Backlog S3 de f1-rbac (Bitácora 2026-08-12) |
| Proxy de Cloudflare (WAF y origen oculto) | Filtraría ataques antes de que lleguen al servidor | Pospuesto hasta tener más clientes (Pospuestos de la Fase 6) |
| Logs centralizados y gestor de secretos | Hoy los logs se leen por SSH y los secretos viven en `.env` con una copia cifrada | Pospuestos por tamaño (Pospuestos de la Fase 6, F6-SECRETS-01) |
| Un escaneo que frene el despliegue | Trivy y `pnpm audit` solo informan | Decisión de la Fase 6 (F6-SUPPLY-02), ratificada en F10-SEC2-12 |
| Firmar las imágenes (cosign) | Probaría que la imagen que corre es la que se construyó | Pospuesto (F6-RELEASE) |

**Sin tarea todavía:**

| Qué falta | Por qué importa |
|---|---|
| Plan escrito de respuesta a incidentes | Los Términos prometen avisar «sin demora injustificada» (T7, A10) y no hay un procedimiento escrito |
| Bitácora consultable | No hay una pantalla para consultar `audit_logs`: se lee en la base. (Inalterable ya es, desde el 2026-09-25: §2.4) |
| Registro de las lecturas del backoffice | Las consultas del operador a los datos de un negocio desde las pantallas del backoffice no dejan rastro; abrir una vista de «Ver como», sí (§2.3) |
| Cifrado por campo | Con acceso a la base (solo Carlos), los datos, incluidos los de salud, se leen en claro |
| DMARC en modo de rechazo | Con `p=quarantine` (desde el 2026-12-20), un correo que suplante a `sellpointy.com` llega a spam, pero no se rechaza. Se sube a `p=reject` si los reportes salen limpios, desde el 2027-01-03 |
| Reinicio periódico del servidor | Las actualizaciones automáticas de seguridad del sistema operativo están activas (verificado el 2026-12-19), pero un kernel nuevo solo entra con un reinicio, y hoy se hace a mano (el último, el 2026-12-19) |
| Revisión externa | Nadie ajeno al proyecto ha revisado estas medidas (ni auditoría ni prueba de penetración) |

---

## 6. Cómo se mantiene este documento

**Quién:** quien cambie una medida (Carlos, o el asistente que trabaje con él) corrige su fila en el
**mismo commit**. El responsable es Carlos.

**Cuándo se toca:**

- [ ] Al agregar, quitar o cambiar una medida: su fila en §2, con la fuente y la fecha.
- [ ] Al cerrar un pendiente de §5: la fila pasa a §2 (o a §3 o §4) con su fuente.
- [ ] Al publicar una versión nueva de los Términos: revisar §4 y las cláusulas citadas.
- [ ] En cada cambio: actualizar la fecha de «Revisado» al principio.

**Reglas de escritura:** solo lo que se puede comprobar hoy, nunca lo prometido; la fuente entre
paréntesis; la fecha sale de la bitácora o de git, no del nombre de la migración, porque algunas
carpetas llevan fechas adelantadas (por ejemplo, `20261001120000_…` se escribió el 2026-09-24).

**Relación con otros documentos:**

| Documento | Qué aporta |
|---|---|
| [ARQUITECTURA.md](./ARQUITECTURA.md) §3.1 y §5 | El diseño de la seguridad: qué capas hay y por qué. Desde el 2026-09-26 (F10-SEC-03) §5 se escribe a partir de este documento y no repite sus valores (parámetros, vidas de tokens, límites, horarios): remite aquí. Donde difieran, manda este documento, y quien cambie una medida revisa también que §5 siga diciendo lo mismo |
| [RUNBOOK.md](./RUNBOOK.md) | Los procedimientos de operación: desplegar, volver atrás, restaurar, leer logs, levantar un ambiente, los incidentes vividos y dónde vive cada credencial. Existe desde el 2026-09-26 (F6-DR-02) |
| [SITIO-WEB-LEGAL.md](./SITIO-WEB-LEGAL.md) | Lo que SellPointy promete en el Aviso y en los Términos. Este documento muestra con qué se cumple |
| [IMPLEMENTACION.md](./IMPLEMENTACION.md) · [IMPLEMENTACION-HECHO.md](./IMPLEMENTACION-HECHO.md) | Las tareas (abiertas, como F9-CLINIC-NOM024, y cerradas, como las de F6) y la bitácora con fecha de cada decisión |
