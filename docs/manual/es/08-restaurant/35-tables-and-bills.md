---
title: Mesas y cuentas
who: todos
plan: En Plus
---

El módulo **Restaurante** es para los negocios que atienden a sus clientes en
mesas: un restaurante, una cafetería, una fonda. Das de alta las mesas de cada
sucursal y abres la **cuenta** de cada mesa que se ocupa.

Viene con el plan Plus y nace apagado. Quien administra el negocio lo enciende
en **Mi perfil** › **Restaurante** con **Usar mesas y cuentas** (capítulo 12,
«Datos del negocio y el ticket»): al encenderlo, el menú muestra el grupo
**Restaurante**. Ahí mismo se elige el canal de las ventas en mesa. Si el tipo
de tu negocio no atiende en mesas, esa tarjeta no aparece: escríbenos y las
encendemos para tu negocio.

## Quién hace qué

| Tarea | Quién la hace |
|---|---|
| Ver el salón y las cuentas | Quien tiene el permiso **Ver mesas y cuentas**: el **Administrador**, el **Encargado**, el **Cajero**, el **Mesero** y el rol **Consulta**. |
| Abrir la cuenta de una mesa y pedir | Quien tiene **Atender mesas**: el **Administrador**, el **Encargado**, el **Cajero** y el **Mesero**. |
| Cobrar la cuenta en la caja | Quien tiene **Vender en caja**: el **Administrador**, el **Encargado** y el **Cajero**. El **Mesero** atiende, pero no cobra. |
| Anular el cobro de una cuenta, o volver a cobrarla | Quien tiene **Atender mesas** y también **Cancelar ventas**: el **Administrador** y el **Encargado**. El **Cajero** no. |
| Dar de alta, cambiar y desactivar mesas | Quien tiene **Configurar mesas**: el **Administrador** y el **Encargado**. El **Cajero** y el **Mesero** no. |

El **Mesero** es un rol de fábrica que solo nace en los negocios de tipo
**Restaurante** o **Cafetería**: ve el salón y las cuentas, abre mesas, pide y
pide la cuenta, y nada más. No cobra, no abre la caja y no cambia las mesas
(capítulo 33). Si tu negocio ya existía y es de alguno de esos dos tipos, el
rol ya está en **Sistema** › **Roles**; si cambias el tipo de tu negocio en
**Mi perfil**, aparece solo.

Cada permiso aparece con su nombre en **Sistema** › **Roles** (apéndice B).

## El salón

**Restaurante** › **Mesas** es el salón de un vistazo: una tarjeta por cada mesa
activa de la sucursal. Está pensado para el celular o la tableta de quien
atiende. Si tienes más de una sucursal, elige la **Sucursal** arriba; a quien
tiene una asignada, le aparece ya elegida.

![El salón en el celular de Luis, el cajero](screen:restaurant-floor)

- Una mesa **Libre** dice para cuántas personas es.
- Una mesa **Ocupada** tiene su cuenta abierta: dice el folio de la cuenta,
  cuántas personas son, cuánto tiempo lleva y el **Total estimado**. El
  estimado se calcula con los precios de hoy; lo que se cobra es lo que diga
  el ticket de la caja.
- Una mesa que se juntó con otra dice **Unida a Mesa 3** (con el nombre de la
  otra mesa) y el folio de la cuenta que comparten. Tocarla entra a esa cuenta.
  Las personas, el tiempo y el total se leen en la tarjeta de la otra mesa.

Arriba, un resumen cuenta las mesas de cada estado. La pantalla se actualiza
sola cada 15 segundos: si otro mesero abre una mesa, en un momento la ves
ocupada.

### Abrir una mesa

1. Toca una mesa **Libre**.
2. Toca cuántas personas son. Si son más que los lugares de la mesa, escribe
   cuántas en **Personas**, de 1 a 30, y presiona **Abrir cuenta**.
3. Entras a la cuenta de la mesa, con su folio (`CTA-000001`).

![¿Cuántas personas son?](screen:restaurant-open-table)

Una mesa tiene una sola cuenta abierta. Si otro mesero abrió esa mesa un
instante antes que tú, entras a la cuenta que él abrió. Tocar una mesa
**Ocupada** también entra a su cuenta.

Abrir una mesa necesita el permiso **Atender mesas**. Con **Ver mesas y
cuentas** nada más, ves el salón y las cuentas, pero no abres mesas.

## La cuenta de una mesa

Al abrir una mesa, o al tocar una **Ocupada**, entras a su cuenta. Arriba
dice el nombre de la mesa, el folio de la cuenta, cuántas personas son y a
qué hora se abrió. Junto a las personas está **Cambiar** (más abajo, «Juntar
mesas y agregar personas»). Si se juntaron mesas, arriba se leen todas: **Mesa
3 + Mesa 1**.

![La cuenta de la Mesa 3](screen:restaurant-order)

- Lo que se pidió va por persona: **Persona 1**, **Persona 2**… y al final
  lo que es **Para compartir**, cada grupo con lo que suma lo suyo: lo que ya
  se cobró más lo que falta, sin lo anulado. Si tu negocio no
  lleva la cuenta por persona (**Llevar la cuenta por persona**, en **Mi
  perfil** › **Restaurante**), todo va en una sola lista.
- Cada renglón dice cuánto se pidió, qué, la nota para la cocina y lo que
  suma. **Ya no alcanza** avisa que, con lo que hay en la sucursal y lo que
  ya está pedido en las cuentas abiertas, ese renglón no se podría surtir.
- Abajo está el **Total estimado**: se calcula con los precios de hoy, y lo
  que se cobra es lo que diga el ticket de la caja. Si tu negocio cobra los
  impuestos aparte, también dice los **Impuestos estimados**.

Pedir no descuenta nada del inventario: las existencias bajan cuando la caja
cobra la cuenta. Mientras tanto, lo pedido en las cuentas abiertas de la
sucursal cuenta como comprometido: una ronda que pida más de lo que queda no
se agrega.

La pantalla se actualiza sola cada 15 segundos: si otro mesero pide en la
misma cuenta, en un momento lo ves.

Cuando algo sale bien (agregar una ronda, cambiar de mesa, unir o separar una
mesa, pedir la cuenta), un aviso verde lo confirma. Se queda hasta lo siguiente que hagas en la cuenta: si
eso tiene su propio aviso, lo reemplaza; si no (corregir o anular un renglón,
cambiar las personas, rehacer, cancelar o anular el cobro de una cuenta,
cancelar la mesa), se quita.

### Pedir

**Pedir** está debajo de la cuenta (en una pantalla ancha, a un lado). Lo que
pide la mesa se arma en una ronda y se agrega de una vez:

1. En **¿Para quién?**, toca la persona a la que va lo que vas a agregar, o
   **Para compartir**.
2. En **Buscar producto o servicio**, escribe el nombre, el SKU o el código
   de barras, y toca lo que pidieron. Entra a la ronda con cantidad 1.
3. En cada renglón de la ronda cambias la **Cantidad** (con **−** y **+**),
   la **Presentación** si el producto tiene más de una, **Para quién** y la
   **Nota para la cocina** («sin cebolla», «bien cocido»). **Quitar** lo saca
   de la ronda. Un servicio se pide en unidades enteras, como en la caja.
4. Cuando la mesa termine de pedir, presiona **Agregar a la cuenta**.

![Una ronda para la Mesa 3](screen:restaurant-order-round)

La ronda se agrega entera o no se agrega: si algo ya no alcanza, el aviso
dice qué falta y la ronda se queda como estaba para que la corrijas. Una
ronda lleva hasta 50 renglones.

Pedir necesita el permiso **Atender mesas**, y con él basta para buscar en el
catálogo: el buscador de la cuenta es el mismo de la caja, pero no pide
**Vender en caja**, así que el **Mesero** también pide. Buscar solo ofrece lo
que se puede pedir mientras la cuenta está abierta. Un producto que guardaste sin
precio, como un insumo, no sale.

### Corregir y anular un renglón

Debajo de cada renglón pendiente están **Corregir** y **Anular**:

- **Corregir** cambia la **Cantidad**, **Para quién** y la **Nota para la
  cocina**. Presiona **Guardar**. Si subes la cantidad, se vuelve a revisar
  que alcance. La cantidad de un servicio va en unidades enteras.
- **Anular** quita el renglón de lo que se cobra: escribe el **Motivo** y
  presiona **Anular renglón**. El renglón se queda en la cuenta, tachado y con
  su motivo, para que se sepa qué pasó.

Un renglón **Por cobrar** ya va en una cuenta que espera la caja, y uno
**Cobrado** ya se pagó: los dos se ven, pero ya no se corrigen ni se anulan.
Para corregir uno **Por cobrar**, rehaz su cuenta (más abajo, «Las cuentas por
cobrar»).

### Cambiar de mesa y cancelar la mesa

- **Cambiar de mesa** pasa la cuenta, con todo lo pedido, a otra mesa
  **Libre** de la misma sucursal: toca la mesa a la que se cambian. Si otro
  mesero la abrió un instante antes, el aviso lo dice.
- **Cancelar la mesa** es para una mesa que se va sin consumir o una cuenta
  abierta por error. Escribe el **Motivo** y presiona **Cancelar la mesa**: la
  mesa queda libre, y las cuentas por cobrar que esperaban la caja se
  cancelan. Si ya se cobró una parte, el botón no se puede presionar y debajo
  dice **Ya se cobró parte de la mesa: cancela las cuentas por cobrar una por
  una.** Lo que falta se cancela cuenta por cuenta, con **Cancelar** (más
  abajo, «Las cuentas por cobrar»).

![Las mesas libres a las que se puede pasar la cuenta](screen:restaurant-order-move)

### Juntar mesas y agregar personas

Si el cliente junta dos mesas, une la otra a esta cuenta:

1. Presiona **Unir mesa**.
2. Toca la mesa que se junta. Aparecen las mesas **Libres** de la sucursal y
   las ocupadas que todavía no piden la cuenta: en esas se lee **Su cuenta se
   suma a esta**.
3. Lee lo que va a pasar y presiona **Unir mesa**. Si tocaste otra, **Elegir
   otra** te regresa a la lista.

![Las mesas que se pueden juntar con la Mesa 3](screen:restaurant-order-join)

- Una mesa **Libre** queda ocupada por esta cuenta. En el salón se ve
  **Ocupada**, con **Unida a** y el nombre de esta mesa.
- Si la mesa estaba **Ocupada**, su cuenta se suma a esta: lo que pidieron
  pasa aquí y sus personas se suman a las de esta cuenta, numeradas después de
  las tuyas (si esta cuenta era de 3, su **Persona 1** pasa a ser la **Persona
  4**). Lo que era **Para compartir** sigue siéndolo. Esa otra cuenta queda
  cancelada: si la abres desde **Cuentas**, dice a cuál se unió. Entre las dos
  pueden ser hasta 30 personas.

Debajo de los botones de la cuenta se leen las **Mesas unidas**. **Separar** deja libre esa
mesa: lo que se pidió se queda en esta cuenta. Cuando la cuenta se cobra completa
o se cancela, sus mesas unidas quedan libres solas.

Si otro mesero abrió esa mesa, o pidió su cuenta, un instante antes que tú, el
aviso lo dice y no se une nada.

Si llega alguien más y arriman una silla, o alguien se va antes, cambia cuántas
personas son en la cuenta: presiona **Cambiar**, junto a las personas, y toca
cuántas son ahora, del 1 al 8. Si son más, escríbelo en **Personas**, de 1 a
30, y presiona **Guardar**. Los lugares de la mesa son solo una referencia: una
mesa para 4 puede llevar una cuenta de 5.

Al subir las personas, en **¿Para quién?** ya aparece la persona nueva para
pedirle lo suyo. Para quitar a una persona que ya tiene algo pedido, primero
pasa sus renglones a otra con **Corregir** (o anúlalos): si no, el aviso dice
cuál persona todavía tiene cosas pedidas y la cuenta se queda como estaba.

## Pedir la cuenta

Cuando la mesa pide la cuenta, presiona **Pedir la cuenta**, debajo del total,
y elige cómo se cobra:

- **Una sola cuenta**: todo lo pendiente va en una.
- **Una por persona**: sale una cuenta por cada persona que tiene algo
  pendiente. Si hay algo **Para compartir**, elige en **Lo compartido se cobra
  a…** a qué persona se le suma. Esta forma aparece solo si se pidió algo a
  nombre de una persona.
- **Armar las cuentas**: para dividir como diga la mesa. En cada renglón,
  elige en **Va en** la cuenta a la que va y, si ayuda a entregarla, escribe el
  **Nombre de la cuenta** («Ana», «Los de la ventana»). **Agregar cuenta** suma
  otra, hasta 12. Mientras quede un renglón **Sin cuenta** no se puede pedir:
  el aviso dice cuántos faltan. Una cuenta a la que no le tocó ningún renglón
  no se pide.

Cada cuenta lleva hasta 500 renglones. Si la mesa pidió más, divídela en varias
con **Armar las cuentas**.

![Una cuenta por persona, con lo compartido sumado a una](screen:restaurant-split)

Presiona **Pedir la cuenta**. Cada cuenta sale como una cotización con su
folio (`COT-000123`), y el aviso dice con cuál se cobra en la caja: **Lista para
cobrar en caja con el folio …**. En el salón, la mesa pasa a **Por cobrar**.

### Las cuentas por cobrar

Arriba de lo pedido aparecen las **Cuentas por cobrar**: cada una con su número
(**Cuenta 2 de 3**; si es una sola, solo **Cuenta**), su nombre si lo tiene, su
folio, su total y si está **Por cobrar** o **Cobrada**. En las que están por
cobrar:

- **Imprimir cuenta** saca el papel de esa cuenta para llevarlo a la mesa. Si
  se juntaron mesas, debajo de la mesa dice cuáles, por ejemplo **Unión de:
  Mesa 3, Mesa 1** (la de la cuenta primero). Si los nombres no caben en el
  renglón, dice cuántas faltan, por ejemplo **Terraza norte, Barra, Patio +4**.
- **Cobrar** te lleva a **Venta** con la cuenta ya en el carrito y el cobro
  abierto: solo eliges cómo paga y presionas **Cobrar** (capítulo 6). Arriba
  se lee qué estás cobrando, por ejemplo **Cobrando: Mesa 2 · Cuenta 2 de 4**
  (el número de cuenta sale si hay más de una), con **Volver a Mesa 2** para
  regresar sin cobrar: la cuenta sale del carrito y sigue **Por cobrar**.
  Cobrada la venta, el aviso verde dice la mesa en grande y, debajo, en chico y
  uno por renglón, **Unión de: …** si se juntaron mesas, la cuenta (**Cuenta 2
  de 4**) y cuántas van cobradas (**Cobradas: 2 de 4**); junto
  al aviso aparece **Volver a Mesa 2** (con el nombre de la mesa) para regresar
  a esta cuenta. Si el carrito de la caja ya tenía otra venta, o un renglón ya
  no se vende o no alcanza, la caja te muestra la cotización para revisarla,
  como si hubieras escaneado el folio (capítulo 9, «Cotizaciones»). Lo ve quien
  tiene **Vender en caja**.
- **La cuenta se cobra tal cual.** En la caja no se le agrega ni se le quita
  nada, no se cambian cantidades, no lleva descuento y su canal no se cambia
  (capítulo 6, «Una cotización que se cobra tal cual»). Si algo falta o sobra,
  corrígelo aquí: presiona **Rehacer**, pide lo que falta o anula lo que sobra
  (una cortesía se anula con su motivo) y vuelve a pedir la cuenta. En la caja,
  **Soltar la cotización** vacía el carrito y la cuenta sigue **Por cobrar**.
  Con otra venta en el carrito, o con un renglón que ya no se vende, la cuenta
  no se carga hasta que lo resuelvas.
- **Rehacer** deshace esa cuenta: su cotización se cancela y sus renglones
  vuelven a estar pendientes, para corregirlos o dividir de otra forma. Una
  cuenta **Cobrada** ya no se rehace.
- **Cancelar** es para una cuenta que ya no se va a cobrar, por ejemplo la de
  alguien que se fue sin pagar. Escribe el **Motivo** y presiona **Cancelar la
  cuenta**: a diferencia de **Rehacer**, sus renglones no vuelven a pendientes,
  sino que quedan anulados con tu motivo. Si ya no queda nada por cobrar, la
  mesa se cierra si se cobró alguna otra cuenta, o se cancela si no se cobró
  ninguna.

El ticket de la venta de una cuenta dice la mesa en grande y, debajo, **Unión
de: …** si se juntaron mesas y **Cuenta 2 de 4**. **Cobradas: 2 de 4** (cuántas
cuentas de la mesa van cobradas, contando esta) es control interno: se ve en la
caja al cobrar, pero no sale en el ticket del cliente. Si se canceló una cuenta
de en medio, los números pueden no coincidir: **Cuenta 3 de 4** y **Cobradas: 2
de 3**.

Una cuenta **Cobrada** dice además el folio de su venta, por ejemplo **Venta
VTA-000026** (o **Venta VTA-000026 · anulada** si esa venta se anuló en el
historial), y quien puede sacar tickets de venta ve **Reimprimir ticket de
venta**: imprime el ticket que se le dio al cliente, no el papel de la cuenta
(ese es **Imprimir cuenta**, solo en las que están por cobrar).

En una cuenta **Cobrada**, mientras la mesa siga abierta, quien atiende la mesa
y además tiene **Cancelar ventas** ve:

- **Anular cobro**, para corregir una cuenta que se cobró mal. Escribe el
  **Motivo** (al menos 3 caracteres) y presiona **Anular cobro**: su venta se anula
  como en el historial de ventas (capítulo 8): el efectivo sale de lo esperado
  del turno (si el turno en que se cobró ya cerró, sale de tu turno abierto, y
  sin turno abierto te pide abrirlo) y el inventario regresa. La cuenta vuelve a **Por cobrar** con un
  folio nuevo y los mismos renglones; el papel que ya imprimiste lleva el folio
  viejo, así que imprímela otra vez si hace falta.
- **Volver a cobrar**, en lugar de **Anular cobro**, si esa venta ya se anuló
  en el historial de ventas. Hace lo mismo sin anular nada más: la cuenta
  vuelve a **Por cobrar** con un folio nuevo.

Lo que se pide después de pedir la cuenta queda pendiente y entra la siguiente
vez que la pidas. Cuando la caja cobra la última cuenta y ya no queda nada
pendiente, la cuenta de la mesa se cierra y la mesa vuelve a estar **Libre**.
Desde ese momento ya no hay **Anular cobro**: un cobro equivocado se corrige
anulando la venta en el historial de ventas, y la cuenta ya no regresa a **Por
cobrar**.

## El historial de cuentas

**Restaurante** › **Cuentas** es el historial: las cuentas de las mesas de una
sucursal, de la más reciente a la más vieja. Elige la **Sucursal** (a quien
tiene una asignada, le aparece ya elegida) y, si quieres, acota la lista:

- **Mesa**: las de esa sucursal, también las desactivadas, que conservan sus
  cuentas.
- **Estado**: **Abiertas**, **Cerradas** o **Canceladas**. Abre con **Todas**.
- **Desde** y **Hasta**: el día en que se abrió la cuenta.

![El historial de cuentas de la Sucursal Centro](screen:restaurant-orders)

Cada cuenta dice su folio (`CTA-000001`), cuándo se abrió, la mesa, cuántos
**Comensales** fueron, su **Estado** (**Abierta**, **Cerrada** o **Cancelada**)
y lo **Cobrado**: lo que cobraron las ventas de esa cuenta, como lo dice cada
ticket. En **Ventas** están los folios de esas ventas.

Si una de esas ventas se canceló después en el historial de ventas (capítulo 8,
«Historial de ventas»), o con **Anular cobro** desde la mesa, su folio aparece
tachado y con la marca **Anulada**, ya no cuenta en lo cobrado, y debajo se lee
cuánto se anuló (**Anulado: …**). Cancelar la venta en el historial de ventas
no vuelve a abrir la cuenta ni su cotización. Si la mesa sigue abierta, esa
cuenta ofrece **Volver a cobrar** en sus **Cuentas por cobrar**; si ya se
cerró, se cobra otra vez con una venta nueva.

La lista trae las cuentas por tandas: al final, **Ver más cuentas** trae las
siguientes.

Toca el folio de una cuenta para verla. Una **Abierta** es la misma pantalla que
se abre desde el salón. Una **Cerrada** o **Cancelada** se ve tal como quedó:
lo pedido, sus cuentas por cobrar con su folio y si se cobraron, sin nada que se
pueda cambiar. Abajo, en lugar del total estimado, dice el **Total cobrado**: lo
que suman sus cuentas cobradas. Para regresar al historial, presiona **Cuentas**
en la barra de arriba.

## Configurar las mesas

En **Restaurante** › **Configurar mesas** das de alta las mesas de cada
sucursal. Elige la **Sucursal**: la tabla muestra sus mesas en el orden en que
aparecen en el salón, con cuántos **Comensales** caben y su **Estado**.

![Las mesas de la Sucursal Centro](screen:restaurant-setup)

- **Agregar mesa**: escribe su **Nombre**, como la llaman en el salón («Mesa 4»,
  «Terraza 2», «Barra»), y cuántos **Comensales** caben, de 1 a 30. Presiona
  **Guardar**. El nombre no se repite en la misma sucursal; en otra, sí.
- **Crear varias mesas**: para dar de alta el salón completo de un golpe.
  Escribe **Cuántas**, el **Nombre antes del número** (con «Mesa» quedan «Mesa
  1», «Mesa 2»…; vacío, solo el número), **Desde el número** y los **Comensales
  de cada una**. Abajo se lee qué mesas se van a crear. Presiona **Crear
  mesas**: las que ya existían en la sucursal se saltan, y el aviso dice
  cuáles.

![Doce mesas de un golpe](screen:restaurant-setup-bulk)

- **Editar** cambia el nombre o los comensales de una mesa.
- **Desactivar** la quita del salón sin borrarla, y **Reactivar** la regresa.
- **Eliminar** borra una mesa que nunca tuvo cuentas. Si ya tuvo, no se borra:
  se desactiva para conservar su historial, y el aviso lo dice.

Una mesa con una cuenta abierta no se desactiva ni se elimina: el aviso lo
dice. Cada sucursal tiene a lo más 200 mesas.
