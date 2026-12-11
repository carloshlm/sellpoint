---
title: El ticket: imprimirlo y reimprimirlo
who: cajero
---

## Al cobrar, el ticket sale solo

En cuanto cobras una venta (capítulo 6), SellPointy abre el **cuadro de
impresión** del navegador con el ticket listo: elige tu impresora de tickets e
imprime. Arriba queda el aviso verde **Venta VTA-000483 cobrada.** con el botón
**Imprimir ticket**, por si el cliente quiere otro, hasta que presionas
**Cobrar** en la siguiente venta.

- Si en el cuadro eliges **Guardar como PDF**, el archivo se llama como el
  folio de la venta, por ejemplo `VTA-000483.pdf`.
- Si el navegador no deja imprimir directo, abre el ticket en otra pestaña o lo
  descarga como archivo PDF.
- Si avisa **No pudimos abrir el ticket. Puedes reimprimirlo desde el
  historial.**, la venta **sí quedó cobrada**: no la cobres otra vez.
  Reimprime su ticket como se explica abajo.

## Qué dice el ticket

![El ticket de la venta VTA-000482, en papel de 58 mm](screen:ticket)

1. El logotipo y los datos del negocio que eligió quien lo administra
   (capítulo 12): arriba, el nombre del negocio; debajo, el nombre legal junto
   al RFC, la dirección y el teléfono. En la tienda de ejemplo, **Abarrotes La
   Esquina** y, debajo, **Ana Pérez · RFC: PEAA850315AB3**.
2. El **folio** de la venta (VTA-000482), la fecha y la hora, la sucursal y
   quién **Atendió**. Si el negocio usa canales de venta (capítulo 12), bajo el
   folio va el canal de la venta, como **Mostrador**, y, si es de una
   aplicación de reparto, su número de pedido: **Rappi · RP-4821**. Una venta
   sin canal no lleva ese renglón.
3. Lo que se llevó el cliente: cada producto con su cantidad, su precio y su
   importe. La presentación va con su nombre («1 Caja con 12 (12 piezas)»), y
   si el producto se controla por lotes, sale el **Lote** que se vendió.
4. Si quien administra el negocio lo activó (capítulo 12), arriba de los
   totales una línea dice cuántas filas, unidades y servicios lleva el ticket,
   por ejemplo **Filas: 3 · Unidades: 6 · Servicios: 1**.
5. Los totales: el subtotal, el descuento si lo hubo, el impuesto y el
   **TOTAL**, en mayúsculas y con letra más grande para que se distinga de un
   vistazo, y cómo pagó el cliente. Si pagó en efectivo, también con cuánto
   (**Recibido**) y su **Cambio**: en la venta VTA-000482 el total fue $243.50,
   el cliente pagó con $300.00 y se llevó $56.50 de cambio.

   Si pagó con varios métodos (capítulo 6), en lugar de un solo método el
   ticket lleva un renglón por cada uno con su importe, por ejemplo
   **Efectivo $58.50** y **Tarjeta $200.00**. El **Recibido** y el **Cambio**
   son de la parte en efectivo: con un billete de $100.00, **Cambio $41.50**.

   Si la venta tuvo propina (capítulo 6), el bloque de cobro la agrega con su
   porcentaje, por ejemplo **Propina 15 %**. En efectivo, el **Cambio** ya la
   descuenta: lo recibido menos la cuenta y la propina. Con tarjeta o
   transferencia dice **Total en la terminal** o **Total transferido**, que es
   la cuenta más la propina. Si la cuenta fue con tarjeta o transferencia y la
   propina en efectivo, solo dice **(en efectivo)**. Sin propina, el ticket no
   cambia. Con varios métodos, el **Total en la terminal** (o el **Total
   transferido**) es la parte con ese método más la propina: $40.00 con
   tarjeta y $14.00 de propina dan $54.00. Si una parte se pagó en efectivo y
   la propina también, el **Cambio** ya la descuenta, como en una venta en
   efectivo.
6. El mensaje del pie y un **código de barras** con su número: al escanearlo en
   el historial aparece la venta (capítulo 8).

## El ancho del papel

El ticket sale al ancho del rollo de tu impresora: **58 mm**, que es el valor
de entrada, u **80 mm**. El ancho se elige por computadora, porque la impresora
está conectada a ella: en la computadora donde imprimes, entra a **Mi perfil** ›
**Preferencias** › **Ancho del papel de esta computadora** (capítulo 4, «Mi
perfil: tus datos»). Se elige una sola vez.

Una impresora térmica no imprime hasta la orilla del rollo: en papel de 80 mm
imprime unos 72 mm, y en papel de 58 mm, unos 48. SellPointy arma el ticket a
ese ancho, así que no se corta. Si aun así sale corrido hacia un lado, revisa
en el cuadro de impresión, en **Más ajustes**, que los **Márgenes** digan
**Ninguno** y la **Escala** esté al 100 %.

## Reimprimir un ticket

Si el cliente perdió su ticket o se atascó el papel:

1. En el menú, entra a **Historial**.
2. Busca la venta: escanea el código de barras del ticket en **Folio o
   código**, o escribe el folio o solo una parte, como «482».
3. Presiona **Reimprimir** en su renglón. Se abre el cuadro de impresión, como
   al cobrar.

![La venta encontrada con el código de su ticket](screen:ticket-reprint)

El ticket reimpreso es el mismo papel de la venta, con lo recibido y el cambio
si se pagó en efectivo, y con la propina si la hubo. También se reimprime el de una venta cancelada, por si
el cliente llega a reclamar con él en la mano. El papel de una cotización se
reimprime desde **Cotización** (capítulo 9).
