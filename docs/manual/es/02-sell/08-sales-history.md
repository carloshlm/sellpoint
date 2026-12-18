---
title: Historial de ventas
who: cajero
---

En **Historial** están las ventas del negocio, de la más reciente a la más
antigua: las de todas las cajas y sucursales, no solo las tuyas. Sirve para
encontrar la venta de un cliente que regresa, reimprimir su ticket o revisar
qué se cobró.

![El historial de ventas: una con descuento, una cancelada y una de otra caja, pagada con varios métodos](screen:sales-history)

| Columna | Qué dice |
|---|---|
| **Folio** | El número de la venta, como VTA-000482. |
| **Código de barras** | El número del código que trae impreso el ticket. |
| **Vendió** | Quién la cobró. |
| **Pago** | Cómo pagó el cliente: **Efectivo**, **Tarjeta** o **Transferencia**. Si pagó con varios métodos (capítulo 6), dice **Varios métodos** y, debajo, en chico, cuánto entró por cada uno, por ejemplo **Efectivo $40.00 · Tarjeta $30.00**. |
| **Canal** | Solo si el negocio usa canales de venta (capítulo 12): por dónde llegó la venta y, si es de una aplicación, su número de pedido, como **Rappi · RP-4821**. Un guion si la venta no tiene canal. |
| **Descuento** | Lo que se descontó, o un guion si no hubo descuento. |
| **Estado** | **Cobrada**, en verde, o **Cancelada**, en rojo. |

Si la venta llevó propina (capítulo 6), debajo de su total dice en chico, por
ejemplo, **+ propina $17.85**. La propina va aparte: no se suma al total de la
venta.

## Buscar una venta

Arriba de la tabla tienes estos filtros, que se pueden combinar:

- **Folio o código**: escribe el folio o solo una parte («482» encuentra la
  VTA-000482), o escanea con el lector el código de barras del ticket.
- **Estado**: **Todas**, **Cobrada** o **Cancelada**.
- **Canal**, si el negocio usa canales de venta: **Todos**, uno de los canales
  o **Sin canal**, para las ventas que no tienen.
- **Desde** y **Hasta**: para ver solo ciertos días.

Se ven 20 ventas por página. Para ver más, usa **Siguiente** y **Anterior**,
abajo de la tabla.

**Reimprimir**, en cada renglón, saca otra vez el ticket de esa venta
(capítulo 7).

## Si una venta se cobró mal

**Tú no puedes cancelar una venta**: deshacer un cobro le toca a quien
administra el negocio. Por eso en tu historial no aparece el botón **Cancelar**.
Si una venta se cobró mal, avisa a la dueña o al encargado. Quien tiene el
permiso **Cancelar ventas** (de fábrica, los roles **Administrador** y
**Encargado**) ve **Cancelar** junto a **Reimprimir**; escribe el motivo en
**Por qué se anula** y confirma con **Cancelar la venta**.

Cuando una venta se cancela:

- **No se borra.** Se queda en el historial con el estado **Cancelada**, con el
  texto en gris.
- Lo que se vendió **vuelve al inventario** de la sucursal.
- Si se cancela mientras tu turno sigue abierto, **deja de contar en tu
  cierre**: su dinero ya no está en tu cajón (capítulo 5).
- Si se cobró en **efectivo** y tu turno sigue abierto, el dinero se devuelve de
  tu cajón, así que la cancelación no puede dejarlo por debajo de cero. Si ya
  llevaste efectivo a la caja fuerte y no alcanza, la venta no se cancela y el
  aviso dice cuánto hay. Registra primero una **entrada** de efectivo
  (capítulo 5) y después se puede cancelar.
- Si se cobró en **efectivo** y su turno **ya cerró**, ese cierre no cambia: se
  queda con el cuadre con el que cerró, y en el reporte de cierres la venta dice
  **Cancelada después del cierre** (capítulo 31). El dinero sale del turno
  abierto de quien cancela, como un retiro **Devolución de venta** con el folio
  de la venta en la nota (capítulo 5). Por eso, quien cancela necesita tener su
  turno abierto; si no, el aviso dice **Abre tu turno para devolver el efectivo
  de esta venta: el turno en que se cobró ya está cerrado.** Si en su cajón no
  alcanza, pasa lo mismo que con un turno abierto.
- Si se cobró con **varios métodos**, de tu cajón solo sale su parte en
  efectivo: en la venta de $258.50 del capítulo 6, pagada con **Efectivo
  $58.50 · Tarjeta $200.00**, el efectivo esperado baja $58.50. Lo que se pagó
  con tarjeta o transferencia nunca entró a tu cajón, así que tampoco sale de
  él.
- No se puede volver a cobrar. Si el cliente sí se lleva algo, se cobra como una
  venta nueva.
