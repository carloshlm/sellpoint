---
title: Lotes y próximos a vencer
who: dueño
plan: En Plus
---

Si vendes cosas que caducan —leche, medicinas, alimentos—, SellPointy puede
llevar cada **lote** por separado: con su código y su fecha de caducidad. Así
sabes qué partida tienes, cuál vence primero y cuál ya no puedes vender.

## Encender los lotes en un producto

En la ficha del producto, pestaña **Información**, marca **Este producto se
controla por lote y caducidad** y guarda. Solo actívalo en los productos que de
verdad traen lote; en los demás déjalo apagado.

Una vez que un producto tiene existencias repartidas en lotes, la casilla ya no
se puede desmarcar: primero hay que sacar o vender esas existencias.

Encender los lotes es del plan Plus. En Basic y Pro la casilla aparece apagada
con el aviso «El control por lote y caducidad es de un plan superior». Lo mismo
pasa al importar productos (capítulo 20): una fila con SI en `controla_lotes` se
marca con error si el producto es nuevo o todavía no llevaba lote.

## Qué cambia al encenderlos

- **Al recibir mercancía**, la entrada te pide el **Lote** y su **Caducidad** en
  cada línea (capítulo 23, «Entradas y salidas»). Lo mismo al recibir una
  orden de compra (capítulo 29, «Órdenes de compra y recepciones»). La
  caducidad lleva el año completo, entre 2000 y 2099, y no puede ser de antes
  de hoy, porque no se recibe mercancía caducada (con **Editar lote** y
  **Asignar lote** sí puedes poner una fecha pasada, para un lote que de verdad
  caducó).
- **Al vender o dar salida**, SellPointy descuenta primero lo que no tiene lote
  (por ejemplo, lo que ya tenías cuando encendiste el control por lote) y
  después el lote que vence antes. No tienes que elegirlo, aunque en una salida
  puedes hacerlo («Elegir el lote de una salida», más abajo). La excepción es
  una salida con motivo **Caducado**: esa saca primero los lotes, porque lo que
  no tiene lote no tiene caducidad.
- **Lo vencido no se vende.** El punto de venta no toma piezas de un lote
  vencido. Para sacarlas del inventario, dales salida con motivo **Caducado**.
- **El día que caduca, el lote todavía sirve.** Cuenta como vencido a partir del
  día siguiente, según la **Zona horaria** de tu negocio (capítulo 1), no la de
  la computadora: una venta a las ocho de la noche todavía toma el lote que
  caduca ese día.

## Dónde ver tus lotes

En la ficha del producto, la pestaña **Stock por sucursal** muestra los lotes de
cada sucursal con su cantidad y su caducidad.

![Los lotes de un producto, por sucursal](screen:lots-stock)

- **Sin lote** es lo que la sucursal tiene sin un lote asignado, por ejemplo lo
  que ya había cuando encendiste los lotes. Va antes que los lotes porque la
  venta lo toma primero. No tiene caducidad, pero con **Asignar lote** puedes
  ponerle una (sección siguiente).
- **Se descuenta primero** marca lo que va a salir en la próxima venta: el
  renglón **Sin lote** si lo hay y, si no, el lote que vence antes y todavía no
  está vencido: un lote vencido nunca lleva esta marca.
- **Vence pronto** avisa que la caducidad está cerca.
- **Editar lote** corrige el código o la caducidad si se capturaron mal. Cuidado:
  la caducidad decide qué lote sale primero, así que cambiarla puede cambiar de
  qué partida sale la próxima venta.

## Elegir el lote de una salida

En una salida, y también en un traspaso, cada producto que lleva lote tiene la
columna **Lote**. Cada renglón sale de un solo lote: el que ves elegido.

![Una salida que pide más de lo que tiene el lote, con el botón para pasar lo que falta](screen:exit-lot-choice)

- Al agregar el producto, el renglón abre en el lote que vence primero, con su
  caducidad y lo que hay. Si una parte de lo que hay no tiene lote, sale primero
  y se lee **Sin lote**.
- Para sacar de otro, abre la lista: arriba está el **Recomendado** y abajo
  **Otros lotes**. Cada lote dice cuándo vence y cuánto hay en la sucursal. Un
  lote vencido también aparece, con la fecha en que **venció**.
- Un lote que ya tiene su renglón se ve en la lista, pero no se puede elegir otra
  vez: dice, por ejemplo, **ya está en el renglón 1**. Para sacar más de ese lote,
  cambia la cantidad en ese renglón. En otra presentación sí se puede: 3 cajas y 5
  piezas del mismo lote van en dos renglones, y la lista dice cuánto **queda**.
- Si pides más de lo que el lote tiene, sumando todos los renglones que lo usan,
  el renglón te avisa y no puedes confirmar. Por ejemplo: **ST2 tiene 50 y se
  piden 160**.
- Para sacar lo que falta de otro lote, presiona **Pasar 110 al siguiente lote**:
  el renglón se queda con los 50 y se abre otro con los 110, en el lote que vence
  después. Si ese lote ya tiene su renglón, se suman ahí.
- Si no alcanza ni juntando todos los lotes, el renglón te dice cuánto queda, por
  ejemplo **Solo quedan 180 en total y se piden 200**. Baja la cantidad y, si
  todavía no cabe en ese lote, aparece el botón para pasar lo que falta.
- También puedes agregar otra vez el producto: se abre otro renglón con el
  siguiente lote que tenga existencias. Primero escribe la cantidad del renglón
  que ya está; mientras esté vacía, el cursor regresa a él. Si todos los
  lotes con existencias ya tienen su renglón, la pantalla te lo dice.
- La salida que se crea con **Dar salida por caducado** trae ya elegidos los
  lotes que caducaron. Si pides más de lo que tiene uno, lo que falta solo puede
  pasar a otro lote vencido.

En el punto de venta no se elige: la venta siempre toma primero lo que vence
antes.

## Ponerle lote a lo que entró sin lote

Si encendiste los lotes en un producto que ya tenía existencias, esas piezas
quedan en el renglón **Sin lote**. Para ponerles su lote y su caducidad:

1. En la ficha del producto, abre **Stock por sucursal**.
2. En el renglón **Sin lote** de la sucursal, toca **Asignar lote**.
3. Escribe el **Código de lote**, la **Caducidad** y la **Cantidad**. La
   cantidad empieza con todo lo que hay sin lote.
4. Si esas piezas son de varios lotes, cambia la cantidad y toca **Agregar otro
   lote**: el renglón nuevo propone lo que falta por asignar.
5. Toca **Guardar**.

Qué debes saber:

- El total de la sucursal no cambia: solo le pones lote a piezas que ya tienes.
  Por eso no puedes asignar más de lo que hay sin lote; lo que no asignes se
  queda en **Sin lote**.
- Si escribes el código de un lote que ya existe, las piezas se suman a ese lote
  y se trae su caducidad. Un lote tiene una sola caducidad: si escribes otra,
  SellPointy no lo guarda y te explica por qué.
- Puedes poner una caducidad pasada, para piezas que de verdad caducaron.
  SellPointy te pregunta antes de guardar, porque esas piezas quedan vencidas y
  la venta ya no las toma.
- Si mientras asignabas cambió lo que hay sin lote (otra persona asignó o
  vendió, o tu primer **Guardar** sí entró aunque no viste la respuesta),
  SellPointy no lo guarda: te dice cuánto hay ahora para que lo revises y
  vuelvas a intentarlo.
- La asignación queda en el kardex con el motivo **Asignación de lote**, y en
  **Movimientos › Entradas** con su folio.
- Pide el mismo permiso que registrar entradas y salidas.

## Próximos a vencer

En **Movimientos › Próximos a vencer** ves, de todas tus sucursales, los lotes
que están por caducar, del más próximo al más lejano. Si tienes varias, con
**Sucursal** puedes ver solo una. Lo que no tiene lote no aparece aquí: no tiene
caducidad.

![Los lotes que vencen en los próximos 90 días](screen:expiring-soon)

Arriba eliges el plazo: **7 días**, **30 días** (el que se abre) o **90 días**.
**Vencidos** muestra solo lo que ya caducó y sigue en tus sucursales.
**Exportar Excel** baja la lista que estás viendo, con el mismo plazo y la misma
sucursal.

### Cuánto vale lo que vence

Si puedes consultar reportes (el permiso `reports:read`), la lista también te
dice cuánto dinero tienes en lo que vence, para que decidas qué poner al frente
o en promoción:

- La columna **Valor** es la cantidad del renglón por el costo promedio de tus
  compras, el mismo con el que el panel valora tu inventario.
- Arriba de la tabla, el total del plazo que elegiste: por ejemplo, «$4,300.00
  al costo en los próximos 30 días» o, con **Vencidos**, «al costo, ya
  vencido».
- Un producto que nunca compraste con costo dice «—» en **Valor** y no suma.
  Si hay alguno, el total te avisa cuántos se quedaron fuera: «sin contar 2
  productos sin costo». Para que cuente, captura su costo la próxima vez que lo
  compres.

El Excel trae lo mismo en dos columnas al final, **Costo promedio** y
**Valor**. Sin ese permiso, la lista y el Excel no muestran nada de dinero.

### Dar salida a lo caducado

Puedes sacar varios lotes de una sucursal, o todos, con una sola salida:

1. Si tienes varias sucursales, elige una en **Sucursal**.
2. Elige **Vencidos**.
3. Marca la casilla de cada lote que vas a sacar, o la de arriba de la tabla para
   seleccionar todo lo vencido. Abajo ves cuántos llevas y, si puedes consultar
   reportes, cuánto valen al costo.
4. Presiona **Dar salida por caducado**. Si tienes varias sucursales, el botón
   dice cuál es: por ejemplo, **Dar salida en Sucursal Centro**. Se abre una
   **Salida** en borrador con el motivo **Caducado**, los lotes, todas sus piezas
   y la nota ya cargados.
5. Compárala con lo que hay en el anaquel, ajusta la cantidad de lo que no vas a
   sacar completo y presiona **Confirmar**. Hasta entonces no se descuenta nada.

![Dos lotes vencidos seleccionados y uno que ya está en una salida](screen:expired-exit-selection)

Qué debes saber:

- Cada salida es de una sola sucursal. Con **Todas las sucursales** puedes
  consultar la lista, pero no hay casillas: la pantalla te dice «Elige una
  sucursal para dar salida a lo caducado». Si tienes caducados en varias, haz una
  salida en cada una.
- Un lote que ya está en una salida sin confirmar dice, por ejemplo, **Ya está en
  SAL-000024** y no se puede seleccionar. Abre esa salida desde ahí para
  confirmarla o anularla; si la anulas, el lote vuelve a tener su casilla.
- Solo lo vencido lleva casilla. Si un lote todavía se puede vender, ponlo al
  frente del anaquel o en promoción, y el punto de venta lo irá descontando
  primero. Si de todos modos lo vas a sacar, registra una salida con su propio
  motivo (capítulo 23, «Entradas y salidas»).
- Puedes sacar hasta 500 lotes a la vez.
- Pide el mismo permiso que registrar entradas y salidas.

## Si pasas de Plus a Pro

Los productos que ya llevan lote lo conservan. Sus entradas siguen pidiendo
**Lote** y **Caducidad**, las ventas siguen descontando primero el lote que vence
antes y la pestaña **Stock por sucursal** sigue mostrando sus lotes.

Lo que cambia:

- Ya no puedes encender los lotes en otro producto.
- En la ficha de un producto con lote, la casilla sigue marcada con el aviso
  «Este producto conserva su control por lote. Si lo apagas, volver a
  encenderlo es de un plan superior». Puedes apagarla (si ya no le quedan
  existencias en lotes), pero volver a encenderla pide Plus.
- Corregir un lote es de Plus: en **Stock por sucursal**, **Editar lote**
  aparece apagado y, debajo de la tabla, el aviso «Corregir el código o la
  caducidad de un lote es de un plan superior». Lo mismo con **Asignar lote**,
  con el aviso «Ponerle lote a lo que entró sin lote es de un plan superior».
- **Próximos a vencer** aparece con candado.
- Si vuelves a subir tu plantilla de productos, el SI de los que ya llevan lote
  no marca error.
