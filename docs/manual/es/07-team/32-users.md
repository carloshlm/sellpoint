---
title: Usuarios: invitar y asignarles sucursal
who: dueño
---

Cada persona que trabaja contigo necesita su propio usuario: así SellPointy sabe
quién cobró cada venta y le muestra a cada quien solo lo que le toca. Los
usuarios se administran en el menú de la izquierda, en **Sistema** ›
**Usuarios**. Crear, editar y suspender usuarios es del rol **Administrador**;
un **Encargado** puede ver la lista, pero no cambiarla.

![La lista de usuarios](screen:users-list)

Cada usuario tiene uno de tres estados:

| Estado | Qué significa |
|---|---|
| **Invitado** | Ya lo diste de alta, pero todavía no activa su cuenta con el correo de invitación. |
| **Activo** | Ya puede entrar. |
| **Suspendido** | No puede entrar hasta que lo reactives. |

Junto al estado aparece **Con passkey** en quien registró una: además de su
contraseña, SellPointy le pide su huella, su rostro o su PIN (capítulo 2). **Falta
su passkey** aparece en quien tiene que registrar una y todavía no lo hace. **Solo
equipos autorizados** aparece en quien limitaste a los equipos que tú apruebas.

## Invitar a alguien

1. Presiona **Nuevo usuario**.
2. Escribe su **Email**, su **Nombre** y su apellido. El correo es con el que va
   a entrar y **no se puede cambiar después**.
3. Elige su **Idioma**: en ese idioma le llega el correo de invitación.
4. En **Sucursal asignada**, elige desde dónde trabaja. Es la sucursal donde
   abre su turno de caja y la que se le propone en cada movimiento. Si la dejas
   en **Sin asignar**, tendrá que elegir sucursal cada vez.
5. Marca al menos un rol en **Roles**. Para quien cobra en la caja, **Cajero**.
   Lo que puede hacer cada rol está en el capítulo 33 y en el apéndice B.
6. Si quieres que entre con passkey, marca **Exigir passkey**. Lo ves más abajo, en
   **Exigir la passkey**. Desde el plan Pro, con **Solo desde equipos autorizados**
   decides también desde qué equipos entra.
7. Presiona **Crear usuario**.

![Nuevo usuario, llenado como ejemplo](screen:user-new)

Un rol aparece en gris cuando da permisos que tú no tienes: nadie puede dar más
de lo que tiene.

### El correo de invitación

La persona recibe un correo con el asunto **Te invitaron a SellPointy** y un
botón, **Definir mi contraseña**. Al abrirlo:

1. Llega a la pantalla **Activa tu cuenta**.
2. Escribe su contraseña en **Define tu contraseña**: al menos 12 caracteres.
3. Presiona **Activar mi cuenta** y después entra con su correo y su contraseña
   (capítulo 2).

**El enlace dura 7 días** y sirve una sola vez. Si se le venció o no lo
encuentra, búscalo en su correo no deseado o reenvíaselo tú: abre el menú de
**Acciones** de su renglón y elige **Reenviar invitación**. Al reenviarla, el
enlace anterior deja de servir.

## El menú de cada usuario

Los tres puntos de la columna **Acciones** abren lo que puedes hacer con esa
persona. Las opciones cambian según su estado.

![Las acciones de un usuario activo](screen:user-actions)

| Opción | Cuándo aparece | Qué hace |
|---|---|---|
| **Editar** | Siempre | Cambia su nombre, idioma, sucursal, roles y alcance, si le exiges passkey, cuántas puede tener y si lo limitas a los equipos autorizados. |
| **Suspender** | Si está activo | Le quita el acceso y **cierra todas sus sesiones abiertas**. Te pide confirmar. No puedes suspenderte a ti mismo. |
| **Reactivar** | Si está suspendido | Le devuelve el acceso con la misma contraseña. |
| **Reenviar invitación** | Si está invitado | Le manda un correo nuevo con un enlace nuevo. |
| **Restablecer contraseña** | Si está activo | Le manda el correo para elegir una contraseña nueva, el mismo de «¿Olvidaste tu contraseña?». |
| **Passkeys** | Si tiene alguna y no eres tú | Muestra sus passkeys y te deja quitárselas. |
| **Sesiones** | Si está activo y no eres tú | Muestra dónde está abierta su cuenta y te deja cerrarla. |

El usuario de soporte de SellPointy es distinto: en sus **Acciones** solo aparece **Suspender**, o
**Reactivar** si ya está suspendido. No puedes editarlo, pero sí quitarle el acceso cuando quieras:
al suspenderlo se cierran todas sus sesiones.

Un usuario **no se borra**: se suspende. Así su nombre sigue en las ventas y
los movimientos que hizo. Si intenta entrar, verá **Esta cuenta está
suspendida**.

## Ver dónde está abierta su cuenta

En sus **Acciones**, elige **Sesiones**. Ves cada navegador donde tiene abierta su cuenta, con
su último uso, cuándo entró, el país, su dirección en internet (IP) y, si es un equipo
autorizado, su nombre.

![Las sesiones de un usuario](screen:user-sessions)

- **Cerrar**, en un renglón, la cierra en ese equipo.
- **Cerrar todas** la cierra en todos.

Te pide confirmar. La sesión se corta en ese momento, pero la persona puede volver a entrar
con su contraseña. Si ya no debe entrar, usa **Suspender**: también cierra todas sus sesiones, y
al reactivarla tiene que iniciar sesión otra vez. Tus propias sesiones se cierran en **Mi
perfil** (capítulo 2).

## Ver quién entró y quién lo intentó (en Plus)

En el menú de la izquierda, en **Sistema** › **Inicios de sesión**, ves cada vez que alguien
de tu equipo entró a tu negocio y cada vez que lo intentó y no pudo, de la más reciente a la
más antigua.
Lo ve quien administra usuarios.

![Los inicios de sesión](screen:sign-ins)

Filtra por **Usuario**, por **Resultado** (**Entró** o **No entró**) y por fecha, con **Desde** y
**Hasta**. De cada intento ves:

| Columna | Qué dice |
|---|---|
| **Fecha y hora** | En la hora de tu negocio. |
| **Usuario** | Su nombre y su correo. |
| **Resultado** | Si entró y con qué lo confirmó, o por qué no pudo. |
| **Dispositivo** | El nombre del equipo autorizado, si entró desde uno, y su sistema: Windows, Android, iPhone. |
| **Navegador** | Chrome, Safari, Edge u otro. |
| **Ubicación** | El país. |
| **IP** | La dirección en internet desde la que entró. |

**Fíjate en los que dicen La contraseña era correcta.** Alguien la escribió bien, pero lo detuvo
la passkey o el equipo sin autorizar. Si no fue esa persona, otra sabe su contraseña: pídele que
la cambie y cierra sus sesiones.

- **La ubicación es solo el país**, porque la ciudad que se calcula con una dirección de internet
  falla seguido, sobre todo en un celular. Con una red privada (VPN) puede decir otro país.
- **Una raya (—)** quiere decir que ese dato no se sabe.
- No aparecen los intentos con un correo que no es de nadie en tu negocio.
- **No incluye los accesos del soporte de SellPointy**, y la pantalla lo dice al final. Si
  soporte tiene un usuario en tu negocio, lo ves en **Usuarios** como a los demás, y lo puedes
  suspender cuando ya no lo necesites. Ese usuario no puede abrir el **Consultorio Médico**, así
  que no ve los expedientes de tus pacientes.
- La lista no se puede editar ni borrar.

## Exigir la passkey

Con una passkey, saberse la contraseña de alguien no basta para entrar con su
usuario: SellPointy le pide además su huella, su rostro o el PIN de su equipo. Tú
decides a quién se la exiges. Te la recomendamos para quien puede cambiar precios,
ver reportes o administrar usuarios.

1. Abre sus **Acciones** y elige **Editar**. También puedes hacerlo al invitarlo.
2. En **Seguridad al entrar**, marca **Exigir passkey**.
3. Presiona **Guardar cambios**.

![Exigir passkey, al editar un usuario](screen:user-passkey-required)

- **Si todavía no tiene una passkey**, al guardar se cierra su sesión. La próxima vez
  que entre, después de su contraseña le pedimos registrarla (capítulo 2). Hasta
  entonces, en la lista aparece **Falta su passkey**. Avísale antes: si está
  cobrando, tendrá que volver a entrar.
- **Si ya tiene una**, sigue trabajando igual. Mientras se la exijas, no puede quedarse
  sin ninguna.
- **Para exigírtela a ti mismo**, primero registra la tuya en **Mi perfil**.
- No puedes cambiarle esto a alguien que tiene más permisos que tú. Quien administra
  usuarios sí puede dejar de exigírsela a sí mismo.

En una caja que comparten varias personas, la passkey conviene guardarla en el celular
de cada quien, no en la computadora.

### Cuántas passkeys puede tener

Debajo de **Exigir passkey**, en **Passkeys que puede tener**, eliges de 1 a 5. Si no
lo cambias, cada persona puede tener hasta 5: alcanza para su celular, su computadora y
una de repuesto.

- **Si bajas el número y ya tiene más**, no le quitamos ninguna. No puede agregar otra
  hasta que quite las que sobran.
- **Si le dejas solo una y además se la exiges**, no podrá cambiarla por su cuenta: para
  pasar a otro celular tendrás que usar **Quitar passkeys**. Por eso te recomendamos
  dejarle al menos 2.
- No puedes cambiarle este número a alguien que tiene más permisos que tú.

Este número no limita desde cuántos equipos entra alguien: una passkey guardada en su
cuenta de Apple o de Google sirve en todos los equipos de esa cuenta. Para eso están los
**equipos autorizados**.

### Si alguien perdió su passkey

Cuando alguien pierde su celular y tampoco tiene sus códigos de respaldo, abre sus
**Acciones**, elige **Passkeys** y presiona **Quitar passkeys**. Se quitan todas
junto con sus códigos, se cierran sus sesiones y le llega un aviso por correo.
Desde ese momento entra solo con su contraseña, y puede registrar otra passkey en
**Mi perfil**. Si se la exiges, la registra al volver a entrar.

Antes de quitarlas, confirma que quien te lo pide es esa persona. No puedes
quitárselas a alguien que tiene más permisos que tú, y las tuyas se quitan en **Mi
perfil**.

## Decidir desde qué equipos entra alguien (desde Pro)

Puedes hacer que un encargado o un cajero entre **solo desde las computadoras y los
celulares que tú autorices**. Aunque alguien se entere de su contraseña, no podrá usarla
en otro equipo.

### Autorizar un equipo

Los equipos se administran en el menú de la izquierda, en **Sistema** › **Equipos
autorizados**. Los ve quien administra usuarios.

![Equipos autorizados, con una solicitud por aprobar](screen:devices-list)

Hay dos formas de autorizar uno:

- **Estando en el equipo.** Entra ahí con tu usuario, abre **Equipos autorizados** y
  presiona **Autorizar este equipo**. Ponle un nombre que reconozcas, como «Caja 1».
- **A distancia.** Cuando alguien limitado intenta entrar desde un equipo nuevo, ve un
  código de 4 números y a ti te aparece en **Esperan tu autorización**. Pídele el código:
  si es el mismo, presiona **Aprobar**, ponle un nombre al equipo y avísale que vuelva a
  entrar.

> **Si no reconoces una solicitud, recházala** y pide a esa persona que cambie su
> contraseña: alguien más la sabe.

Un equipo se autoriza **una vez** y, si no eliges otra cosa, vale para todos tus
usuarios. Pueden turnarse en la misma caja: cerrar sesión no le quita la autorización.

La columna **Último uso** dice cuándo se usó ese equipo y quién lo usó. No incluye al
soporte de SellPointy, y la pantalla lo dice al final.

### Elegir quién puede entrar desde un equipo

El celular de un cajero no tiene por qué servirles a los demás. Si lo dejas solo para su
dueño, ese equipo rechaza la cuenta de cualquier otra persona, aunque la contraseña esté
bien escrita.

> **Hazlo junto con Solo desde equipos autorizados.** Si la cuenta de alguien puede abrirse
> en cualquier equipo, quien sepa su contraseña podría usarla en otro navegador, o en una
> ventana de incógnito, de ese mismo celular. Limita también a esa persona, como se explica
> enseguida, y ya no podrá.

1. Al autorizar el equipo, o con **Editar** en su renglón, marca **Solo algunas
   personas**.
2. Marca a quienes pueden entrar. Al aprobar una solicitud, quien la hizo ya viene
   marcado.
3. Presiona **Autorizar** o **Guardar**.

![Un equipo solo para una persona](screen:device-people)

- La columna **Quién puede entrar** dice **Todos** o los nombres que elegiste.
- Al limitar un equipo que ya se usaba se cierran las sesiones de los demás en él.
- A quien no esté en la lista le aparece **Este equipo está autorizado solo para otras
  personas**, y a ti no te llega ninguna solicitud.
- **Quien administra usuarios siempre puede entrar**, aunque no lo marques.

### Limitar a una persona

Autoriza primero los equipos que usa. Después:

1. En **Usuarios**, abre sus **Acciones** y elige **Editar**. También puedes hacerlo al
   invitarla.
2. En **Seguridad al entrar**, marca **Solo desde equipos autorizados**.
3. Presiona **Guardar cambios**.

Al guardar se cierran las sesiones que tenga abiertas en equipos sin autorizar. Avísale
antes: si está cobrando en uno de ellos, tendrá que volver a entrar.

- **Quien administra usuarios no se puede limitar**, para que siempre haya alguien que
  autorice los equipos. A esas personas te recomendamos exigirles la passkey.
- A quien no marques, sigue entrando desde cualquier equipo.

### Quitar un equipo

Si se perdió un celular o cambiaste una computadora, presiona **Quitar** en el renglón
de ese equipo. Se cierran las sesiones abiertas ahí, de cualquier usuario, y quienes
estén limitados tendrán que pedir permiso para volver a entrar en él.

### Lo que conviene saber

- La autorización es **del navegador**. Dos navegadores en la misma computadora cuentan
  como dos equipos, y borrar los datos de navegación obliga a autorizarlo otra vez.
- **En un iPhone, un iPad o una Mac, instala SellPointy antes de autorizar el equipo**
  (capítulo 3) y entra siempre desde la app instalada. Al instalarla desde Safari se
  copia la autorización, y si después usas las dos, SellPointy la toma por copiada y
  tendrás que autorizar el equipo otra vez.
- Es una protección fuerte contra una contraseña robada, pero no convierte al equipo en
  una llave: alguien con conocimientos técnicos y acceso a esa computadora podría copiar
  su autorización. Si SellPointy detecta que se usó en dos lugares, quita el equipo,
  cierra sus sesiones y te avisa por correo.
- Si cambias a Basic o tu plan vence, el límite deja de aplicarse para que nadie se quede
  fuera. Tus equipos se conservan y el límite vuelve al recuperar un plan que lo incluya.

## Limitar a un usuario a algunas sucursales

Si tienes varias sucursales, puedes hacer que alguien vea y opere solo algunas.
Esto se hace al **editar** al usuario, no al crearlo:

1. Abre sus **Acciones** y elige **Editar**.
2. En **Alcance por sucursal**, marca las sucursales que puede operar.
3. Presiona **Guardar cambios**.

![Sucursal asignada y alcance por sucursal](screen:user-store-scope)

- **Sin sucursales marcadas, el usuario ve TODAS.** Marca al menos una para
  limitarlo.
- La **Sucursal asignada** tiene que estar dentro de su alcance: las que quedan
  fuera se ven en gris.
- Quien tiene un rol que administra usuarios y roles, como **Administrador**,
  ve todas las sucursales siempre; la pantalla te lo avisa.

Con el alcance puesto, esa persona solo ve los reportes, el inventario y los
números del panel de sus sucursales. Si intenta operar en otra, SellPointy le
responde **No tienes acceso a esta sucursal**. Y si abre un enlace a algo de
otra sucursal (un gasto, una compra, un movimiento de inventario o la anulación
de una venta), SellPointy lo trata como si no existiera.

## Cuántos usuarios permite tu plan

| Plan | Usuarios |
|---|---|
| Basic | 3 |
| Pro | 6 |
| Plus | 20 |

Cuentan los usuarios **activos e invitados**; los suspendidos no. Si ya llegaste
al límite, al crear uno verás **Tu plan permite hasta 3 usuarios. Mejora tu plan
para invitar más.** (con el número de tu plan). Suspender a alguien libera su
lugar, y **reactivarlo** lo vuelve a ocupar: con el plan lleno, verás el mismo
aviso. Si cambias a un plan con menos usuarios, nadie queda suspendido: el
límite solo se revisa al invitar o al reactivar.
