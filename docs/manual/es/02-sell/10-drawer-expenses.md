---
title: Gastos pagados desde el cajón
who: cajero
plan: Desde Basic
---

A veces algo se paga con el dinero de la caja: unos rollos de papel para la
impresora de tickets o la bolsa de hielo, por ejemplo. Ese dinero sale de tu
cajón, así que al cerrar tu turno tiene que restarse de lo que debes tener.
SellPointy lo resta cuando el gasto se registra como pagado **desde tu turno**;
así, ese dinero no aparece como un faltante tuyo.

## ¿Gasto o retiro?

Los dos sacan dinero de tu cajón, pero no son lo mismo:

- **Es un gasto** cuando con ese dinero **se le paga algo a alguien**: los rollos
  de papel, el garrafón, la mensajería. Se registra como dice este capítulo, y
  aparece en los gastos y en la utilidad del negocio.
- **Es un retiro** cuando el dinero **solo cambia de lugar** y sigue siendo del
  negocio: lo llevas a la caja fuerte o al banco, o se lo lleva el dueño. Lo
  registras tú, con **Efectivo** en la barra del punto de venta (capítulo 5). No
  es un gasto: no baja la utilidad. La única excepción es un retiro con una
  categoría que el dueño marcó con **Afecta la utilidad**, y las que solo mueven
  el dinero, como **A la caja fuerte**, no se pueden marcar (capítulo 27).

Al cerrar tu turno, los dos se restan del efectivo esperado, cada uno en su
renglón: **Gastos en efectivo** y **Retiros de efectivo**.

## Pagar desde tu caja

Quien administra el negocio decide qué puedes pagar tú: en **Compras y
gastos › Categorías de gastos** marca **Se puede pagar desde la caja** en esas
categorías, por ejemplo **Limpieza** o **Papelería**, y puede dejar alguna solo
para ciertos roles (capítulo 27). Con eso, el gasto lo registras tú, sin salir de la venta:

1. En la barra de arriba de la pantalla de venta, presiona **Efectivo**.
2. Elige **Retiro**.
3. En **Motivo**, en el grupo **Tus gastos**, elige lo que pagaste, por ejemplo
   **Limpieza**. Debajo dice: «Queda registrado como gasto: baja la utilidad.». Con
   un motivo de **Categorías de retiro**, como **A la caja fuerte**, dice «Solo
   saca efectivo del cajón: no cambia la utilidad.»: un retiro no es un gasto.
4. Escribe el **Importe** que salió del cajón y, si quieres, una **Nota
   (opcional)**, por ejemplo «Cloro y jabón». Sin nota, el gasto se describe
   con el nombre de la categoría.
5. Si tu negocio tiene código de autorización, escribe el **Código de
   autorización**, igual que en un retiro (capítulo 14).
6. Presiona **Registrar gasto**.

El gasto queda registrado como pagado en efectivo desde tu turno, con su folio
(`GAS-000001`): aparece en **Movimientos del turno** como «Gasto · Limpieza ·
−$80.00» y en los gastos del negocio. El importe es lo que salió del cajón, sin
impuesto aparte. Como un retiro, un gasto no puede sacar más efectivo del que
debe haber en tu cajón.

¿Te equivocaste? Mientras tu turno siga abierto, presiona **Anular** junto al
gasto, escribe **Por qué se anula** y presiona **Anular el gasto**. No pide
código: el efectivo vuelve a esperarse en tu cajón. Solo anulas los gastos que
registraste tú; los demás los anula quien administra el negocio, desde
**Gastos**.

Si no ves **Tus gastos** en el motivo, tu negocio todavía no marcó ninguna
categoría, o ninguna para tu rol: pide a quien lo administra que registre el
gasto, como dice la sección siguiente.

## Cuando lo registra la dueña o el encargado

Lo que no está en **Tus gastos** lo registra la dueña o el encargado (quien
tenga el permiso **Registrar gastos**; de fábrica, los roles **Administrador** y
**Encargado**), y tiene que ser **mientras tu turno sigue abierto**. Avísale en
el momento y dale el comprobante.

En **Gastos** › **Registrar gasto**, esa persona:

1. Captura el gasto como cualquier otro: la fecha, la categoría, a quién se le
   pagó, el **Monto** y la descripción (capítulo 27).
2. En **Pago**, elige **Efectivo**. Aparece **Caja de origen**.
3. En **Caja de origen**, elige tu turno, por ejemplo **Turno de Luis Ramírez
   (Sucursal Centro)**. La sucursal del gasto queda fija: la de tu turno.
4. Presiona **Guardar**.

![Un gasto de $90 que salió del cajón del turno de Luis](screen:drawer-expense)

En **Caja de origen** solo aparecen los turnos abiertos. Un gasto que se
registra después de que cerraste tu turno ya no puede salir de tu cajón.

El turno de **otra persona** solo lo puede elegir quien supervisa la caja: quien
tiene el permiso **Ver reportes** (de fábrica, **Administrador** y
**Encargado**). Quien solo puede registrar gastos ve únicamente su propio
turno.

## Cómo se ve en tu cierre

Al cerrar tu turno (capítulo 5), el gasto aparece en **Gastos en efectivo**,
con signo de menos, y ya está restado del **Efectivo esperado**. Debajo viene
cada gasto con su folio, su categoría, su descripción, quién lo registró y su
monto, para que reconozcas cada salida de tu cajón:

![El gasto del cajón en el cierre de turno de Luis](screen:drawer-expense-close)

En la tienda de ejemplo, Luis abrió con $500.00 de fondo, cobró $430.50 en
efectivo y del cajón salieron $90.00 para los rollos: el efectivo esperado es
$840.50. Cuenta solo el dinero: el comprobante del gasto no se suma.

## Si algo no cuadra

- **El gasto se registró sin tu turno.** Si en **Caja de origen** se dejó **No
  sale de una caja**, no se resta, y al contar te faltará ese dinero. Mientras
  tu turno siga abierto, se puede anular y registrar de nuevo eligiendo tu
  turno. Si ya cerraste, explica la diferencia en la **Nota** del cierre.
- **El gasto se anuló.** Un gasto anulado mientras tu turno está abierto deja
  de restarse: ese dinero vuelve a esperarse en tu cajón. Un gasto que anulaste
  desde **Efectivo** sigue en la lista, tachado y marcado **Anulado**.
