---
title: Cotizaciones
who: cajero
plan: Desde Pro
---

Una **cotización** contesta «¿cuánto me sale?» sin cobrar: es una lista con
folio, como COT-000002, que el cliente se lleva impresa y con la que regresa a
comprar. No descuenta inventario, no aparta mercancía y no necesita un turno
abierto.

Las cotizaciones vienen desde el plan Pro. En el plan Basic, **Cotización**
aparece en el menú con un candado.

## Hacer una cotización

1. En el menú, entra a **Cotización** y presiona **Nueva cotización**.
2. Revisa la **Sucursal**: los precios y la disponibilidad se calculan desde
   ahí. La que tienes asignada ya viene elegida. Si no te aparece ninguna, pide
   a quien administra el negocio que te dé acceso a una.
3. Agrega los productos y servicios igual que en una venta: con el lector, el
   código o el nombre, con sus cantidades y presentaciones (capítulo 6).
4. Si quieres, escribe una **Nota (opcional)** que saldrá en el papel, como
   «Para la fiesta del sábado. Llamar antes de enviar.».
5. Presiona **Generar cotización**.

![Una cotización antes de generarla: dos cajas de agua y el envío](screen:quote-new)

Aparece **Cotización COT-000003 generada.** y el papel se imprime solo, igual
que el ticket; el botón **Imprimir ticket** lo repite. En una tableta, el
teclado de la pantalla se cierra para que veas el aviso. El carrito y la nota
quedan vacíos, listos para la siguiente cotización.

## El papel de la cotización

Se parece a un ticket, pero arriba dice **COTIZACIÓN**, lleva tu nota y abajo
aclara **Precios de referencia. El precio final se calcula en caja al momento
de la compra.** Su código de barras es el del folio: al escanearlo en la caja,
la cotización se abre para cobrarla (lo ves más abajo).

![El papel de la cotización COT-000002](screen:quote-paper)

## Las cotizaciones del negocio

En **Cotización** ves todas las cotizaciones del negocio, de la más reciente a
la más antigua, con quién la hizo (**Cotizó**) y su total cuando se cotizó
(**Referencia**).

![Las cotizaciones: una vigente y una que ya se cobró](screen:quotes-list)

| Estado | Qué significa |
|---|---|
| **Vigente** | Todavía se puede cobrar. No vence: sigue vigente hasta que se cobra o se cancela. |
| **Ya cargada en una venta** | Ya se cobró. No se puede usar otra vez. |
| **Cancelada** | Se dio de baja. |

- Para buscar una, escribe su **Folio** o solo una parte, o filtra por
  **Estado** y por fechas (**Desde**, **Hasta**).
- **Origen** separa las que se hicieron en **Nueva cotización** de las que
  emitió un módulo de tu negocio, como las órdenes del consultorio o las
  cuentas del restaurante; esas llevan junto al folio el nombre del módulo, el
  mismo que dice el menú (**Consultorio Médico**, **Restaurante**). La lista
  abre en **Del mostrador**: para ver las otras, elige **De un módulo** o
  **Todas**. Al buscar por **Folio**, la cotización aparece sea cual sea su
  origen.
- **Reimprimir** saca otra vez el papel, en cualquier estado.
- **Cancelar** da de baja una cotización **Vigente**, y antes pregunta: debajo
  del renglón aparece un aviso con el folio, que te recuerda que la cotización
  deja de valer. Confirma con **Cancelar la cotización**, o presiona
  **Cancelar** para dejarla como estaba. No se borra: queda en la lista como
  **Cancelada**, y si el cliente regresa con el papel, ya no se puede cobrar.

## Cobrar una cotización

Cuando el cliente regresa con su papel:

1. Con tu turno abierto, entra a **Venta**.
2. Escanea el código de barras del papel, o escribe el folio completo
   (COT-000002) en el campo de búsqueda.
3. Se abre **Cargar la cotización COT-000002** con sus renglones. Revísalos con
   el cliente.
4. Presiona **Cargar al carrito** y cobra como cualquier venta (capítulo 6).

![La cotización lista para pasar al carrito](screen:quote-load)

Al cobrarla, la cotización queda como **Ya cargada en una venta**. Antes de
cobrar puedes cambiar cantidades, quitar renglones o agregar otras cosas, salvo
en una cotización que se cobra tal cual (más abajo).

Si llegas a **Venta** con un enlace que ya trae el folio, la cotización se abre
sola, como si la hubieras escaneado. Si todavía no abres tu turno, la caja te
lo pide primero y te recuerda cuál vas a cobrar: **Al abrir tu turno se abre la
cotización COT-000002 para cobrarla.** Al abrirlo, la cotización aparece.

Un enlace también puede pedir que la caja **cobre directo**, como el botón
**Cobrar** de las cuentas del restaurante (capítulo 35). Entonces la cotización
pasa sola al carrito y el cobro se abre de inmediato, en **Cómo paga**
(capítulo 6). La caja te muestra **Cargar la cotización COT-000002** como
siempre, para que la revises, si el carrito ya tenía otra venta (no se mezclan)
o si un renglón ya no se vende o no alcanza; y si la cotización ya se cobró o
se canceló, te dice su mensaje y no abre el cobro. Si presionas **Cancelar** en
el cobro, la cotización se queda en el carrito para cobrarla después; si el
enlace vuelve a pedir cobrar esa misma cotización, el cobro se abre sin
cargarla otra vez.

Cuando el enlace dice de dónde vienes, arriba se lee qué estás cobrando, por
ejemplo **Cobrando: Mesa 2 · Cuenta 2 de 4**, con un botón para regresar sin
cobrar, **Volver a Mesa 2**: la cotización sale del carrito y sigue esperando
la caja. Si vacías el carrito, ese aviso se quita. Al cobrar, el botón para
regresar aparece junto al aviso verde de la venta, y debajo de lo que el aviso
dice en grande (la mesa) se leen en chico los demás datos, uno por renglón, como
**Cuenta 2 de 4** y **Cobradas: 2 de 4**.

- **Se cobra el precio de hoy.** La cotización no congela precios: si uno
  cambió, verás el del papel tachado y **precio actualizado** junto al nuevo.
- **La disponibilidad es la de tu sucursal**, que puede no ser donde se cotizó.
  Un renglón que ya no se vende en tu sucursal dice **Ya no se vende desde esta
  sucursal** y no pasa al carrito; si no alcanza el inventario, el renglón dice
  cuánto falta.
- Si el folio ya se cobró o se canceló, aparece **Esa cotización ya se usó o se
  canceló.**

### Las que se cobran tal cual

Las cotizaciones que emite un módulo de tu negocio pueden cobrarse **tal
cual**, como las cuentas del restaurante (capítulo 35): la venta lleva
exactamente sus renglones, sin descuento. Las que haces en **Nueva
cotización** nunca son de estas.

- **Entra completa y a un carrito vacío.** Si el carrito ya tiene otra venta,
  **Cargar la cotización COT-000009** lo dice, por ejemplo **COT-000009 se
  cobra tal cual: se carga completa y en un carrito vacío.**, y **Cargar al
  carrito** no se puede presionar. Si el carrito está vacío pero un renglón ya
  no se vende en tu sucursal, dice **COT-000009 se cobra tal cual y no se puede
  cargar completa: corrígela en su origen.**: tampoco se carga, y se corrige
  donde se emitió.
- **En el carrito no se toca.** No se agrega, no se quita ni se cambia nada, y
  el cobro no ofrece descuento (capítulo 6, «Una cotización que se cobra tal
  cual»). Si algo falta o sobra, se corrige donde se emitió.
- **No se carga otra encima.** Mientras esté en el carrito, al abrir otra
  cotización aparece **El carrito ya tiene COT-000009, que se cobra tal cual:
  cóbrala o suéltala primero.**
- **Soltar la cotización** vacía el carrito. La cotización sigue **Vigente** y
  la puedes volver a cargar.
