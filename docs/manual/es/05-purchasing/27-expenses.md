---
title: Gastos
who: dueño
plan: Desde Basic
---

La renta, la luz, el internet, la papelería: todo lo que pagas para que el
negocio funcione y que no es mercancía para vender. Registrarlo en **Gastos** te
deja ver cuánto se va cada mes, en qué, y qué te falta por pagar.

La mercancía que compras para revender no va aquí: va en **Compras** (capítulo
28, «Compras con la factura del proveedor»).

## El listado

En el menú, en **Compras y gastos › Gastos**, está el listado, con un resumen arriba que suma
lo que tengas filtrado: el total, el impuesto, lo **Pendiente de pago**, lo
**Pagado** y cuánto va en cada categoría. Los gastos van del día más reciente al
más viejo, y los del mismo día, del último que registraste al primero.

![El listado de gastos con su resumen](screen:expenses-list)

Puedes **Buscar** por folio, descripción, referencia o proveedor, y filtrar por
**Estado** (activo o anulado), por **Pago** (pendiente o pagado), por
**Categoría** y por fechas. **Exportar** baja a Excel lo que estás viendo.

Si llegas desde un aviso del panel («2 gastos vencidos sin pagar»), el listado
abre con **Pago** en **Pendiente** (capítulo 30, «Avisos y próximos a vencer»).

## Registrar un gasto

1. Presiona **Registrar gasto**.
2. Escribe la **Fecha del gasto** (no puede ser posterior a hoy) y elige la
   **Categoría**.
3. En **Sucursal**, confirma a cuál se carga el gasto: viene puesta la que
   tienes asignada (o la única, si tu negocio tiene una sola sucursal). Si no
   tienes sucursal asignada, elígela ahí — sin ella no puedes guardar.
4. En **A quién se le pagó**, elige un **Proveedor** de tu catálogo o escribe un
   **Beneficiario**: la persona o el lugar al que le pagaste. Es uno u otro, no
   los dos.
5. Escribe el **Monto** tal como dice el comprobante y, si hubo, el
   **Descuento**. En **Impuesto** queda el del negocio; cámbialo si el
   comprobante trae otro. En **Referencia** anota el número de la factura, el
   recibo o la nota.
6. En **Pago**, di cómo se pagó o si está **Pendiente de pago** (lo ves en la
   siguiente sección).
7. Escribe una **Descripción** («Recibo de luz del bimestre») y, si quieres,
   **Notas**.
8. Presiona **Guardar**.

![Registrar un gasto](screen:expense-form)

El gasto toma su folio (`GAS-000001`) y queda en la sucursal que elegiste.

Si lo pagas en efectivo desde el cajón de un turno abierto (siguiente
sección), la sucursal es la de ese turno: el selector se apaga porque ahí ya
no hay nada que elegir.

## Pagado o por pagar

En **Pago** eliges una de dos cosas:

- **Ya se pagó**: elige **Efectivo**, **Tarjeta** o **Transferencia**. Puedes
  anotar la **Cuenta de caja o banco** de donde salió («Cuenta principal», «Caja chica»).
  Si fue en efectivo y tienes un turno de caja abierto, en **Caja de origen**
  puedes indicar que salió de ese cajón: se resta del efectivo que el turno
  espera al cerrar (capítulo 10, «Gastos pagados desde el cajón»).
- **Pendiente de pago**: la factura llegó pero todavía no la pagas. Escribe en
  **Vence** la fecha límite, para no olvidarla: el panel te avisa desde siete
  días antes y, si pasa sin pagarse, como vencido. No puede ser anterior a la
  fecha del gasto.

Cuando pagues uno pendiente, ábrelo con **Ver** y presiona **Marcar como
pagado**. Elige el **Método de pago** y confirma: el gasto queda pagado completo,
con fecha de hoy.

![Un gasto pendiente de pago](screen:expense-pending)

## Corregir o anular

Con **Editar** corriges los datos de un gasto. La **Sucursal** no se puede
cambiar después de guardar, y una vez pagado tampoco el monto, el descuento ni
el impuesto: si hay un error en alguno de esos, **Anúlalo** y regístralo de
nuevo. Mientras está pendiente, el formulario pide **Vence** y no la **Cuenta de
caja o banco**: la cuenta se anota al marcarlo como pagado.

**Anular** pide un motivo, que queda en el historial. El gasto deja de contar en
los totales, pero no se borra. Un gasto que salió del cajón de un turno que ya se
cerró no se puede anular: registra un gasto de ajuste.

## Los gastos desde la caja

Lo que tu cajero paga con el efectivo de su turno, en las categorías marcadas
**Se puede pagar desde la caja** (la sección siguiente), llega aquí solo: es un
gasto pagado en **Efectivo**, que salió del cajón de su turno, con la categoría
que eligió y su nota como descripción (o el nombre de la categoría, si no
escribió nota). Cuenta en los totales y en la utilidad como cualquier otro, y su
importe es el efectivo que salió, sin impuesto aparte. Cómo lo registra el
cajero está en el capítulo 10. Mientras su turno siga abierto, el cajero puede
anularlo; tú lo anulas aquí, como cualquier gasto.

## Las categorías

En el menú, en **Compras y gastos › Categorías de gastos**, hay tres clases de
categorías, cada una en su pestaña: **De gastos** (la pantalla abre en esta), **De entradas de efectivo** y
**De retiros de efectivo**. En las tres puedes agregar las tuyas con **Nueva
categoría**, cambiarles el nombre con **Editar**, o **Desactivar** las que no
uses: dejan de ofrecerse, pero conservan su historial. **Eliminar** solo
funciona con una categoría que nunca se usó. La clase se elige al crearla y no
cambia después.

Las tres tienen la columna **Desde la caja**: dice **Sí** en las que tu cajero
ve en **Efectivo**, en el punto de venta (capítulos 5 y 10). Tu cajero solo ve
las que están activas y marcadas, y solo si su rol puede verlas: lo dice la
columna **Quién lo ve** (más abajo, en «Quién lo ve en la caja»). Y la columna
**Afecta la utilidad** dice cuáles cuentan en tu utilidad neta (más abajo, en
«Afecta la utilidad»).

### De gastos

Tu negocio empieza con 18 categorías (Renta, Luz, Agua, Internet, Nómina,
Papelería y otras). Son las que se ofrecen al registrar un gasto y en el filtro
**Categoría** del listado.

Marca **Se puede pagar desde la caja** en las que tu cajero puede pagar con el
efectivo de su turno, por ejemplo **Limpieza** o **Papelería**: el cajero podrá
pagarla con efectivo de su turno y queda registrada como gasto (capítulo 10).
Ninguna nace marcada.

### De entradas de efectivo

Son los motivos con que tu cajero registra el efectivo que entra a su cajón sin
una venta (capítulo 5). Tu negocio empieza con cuatro, activos y marcados:
**Fondo para cambio**, **De la caja fuerte**, **Aportación del dueño** y
**Otro**. Agrega los tuyos, por ejemplo **Abono de un cliente** o **Devolución
de un proveedor**: al presionar **Nueva categoría** aparecen **Sugerencias**;
presiona una para escribir su nombre, o escribe el que quieras. Una entrada sube
el efectivo esperado del turno, pero no es un gasto ni cuenta en la utilidad,
salvo con una categoría marcada con **Afecta la utilidad** (más abajo).

### De retiros de efectivo

Son los motivos con que tu cajero saca efectivo de su cajón sin que sea un
gasto: lo lleva a la caja fuerte o al banco, o se lo lleva el dueño (capítulo
5). Tu negocio empieza con cuatro, activos y marcados: **A la caja fuerte**,
**Depósito al banco**, **Retiro del dueño** y **Otro**. Un retiro baja el
efectivo esperado del turno, pero no es un gasto ni cuenta en la utilidad,
salvo con una categoría marcada con **Afecta la utilidad** (más abajo). Lo
que se le paga a alguien con el efectivo del cajón, como la nómina, sí es un
gasto: se marca en **De gastos**.

En las de entrada y en las de retiro, la casilla se llama **Se puede usar desde
la caja** y nace marcada al crear una nueva: tu cajero solo ve las que tienen
esta marca. Quítasela a las que no quieras que use. Con **Otro**, tu cajero
tiene que escribir una nota.

### Quién lo ve en la caja

Con la casilla de **Desde la caja** marcada, en las tres clases, el formulario
trae **Quién lo ve en la caja**:

- **Todos los roles**, como nace: la ve cualquiera que use la caja.
- **Solo estos roles**: aparece una casilla por cada rol de tu negocio
  (capítulo 33) y debajo dice «Solo los usuarios con alguno de estos roles lo
  ven en la caja.». Marca los que la ven; por ejemplo, **Retiro del dueño** solo
  para **Administrador**, y **Fondo para cambio** para **Administrador** y
  **Cajero**. Si no marcas ninguno, dice «Elige al menos un rol.» y no te deja
  guardar.

Basta con que la persona tenga uno de los roles marcados. La regla vale para
todos, también para el Administrador: si su rol no está marcado, tampoco la ve
en la caja. El rol solo decide lo que se ve en **Efectivo**: no cambia los
permisos de nadie, y al registrar un gasto aquí se ofrecen las categorías de
siempre.

La columna **Quién lo ve** lo resume: **Todos los roles**, los roles separados
por coma, o **—** si la categoría no tiene **Desde la caja**. Si borras el único
rol de una categoría que lo tenía, dice **Ningún rol**: nadie la ve en la caja
hasta que le elijas otro rol o la pases a **Todos los roles**. Si le quitas
**Desde la caja**, el grupo se esconde y los roles que tenía se conservan para
cuando la vuelvas a marcar.

### Afecta la utilidad

Los gastos siempre bajan tu utilidad neta. Una entrada o un retiro de efectivo,
no, salvo que su categoría tenga **Afecta la utilidad**. Esa casilla está en el
formulario de las de entrada y de las de retiro, debajo de **Se puede usar desde
la caja**;
nace sin marcar y no depende de ella: puedes tener una sin la otra.

- En una de **entrada**, debajo dice «Cuenta como otro ingreso: suma a tu
  utilidad neta. No la marques si es el abono de una venta: esa venta ya
  cuenta.». Por ejemplo, **Venta de reciclables**: es dinero que te queda y no
  viene de una venta.
- En una de **retiro**, debajo dice «Cuenta como otro egreso: resta de tu
  utilidad neta. Si es un gasto, créalo en «De gastos».».

No marques **Abono de un cliente** cuando el cliente te paga una venta que ya
registraste: esa venta ya contó en tu utilidad el día que se hizo, y el abono
la contaría dos veces.

Los traslados con que nace tu negocio no se pueden marcar: **Fondo para cambio**,
**De la caja fuerte**, **Aportación del dueño**, **A la caja fuerte**,
**Depósito al banco** y **Retiro del dueño**. Ahí la casilla sale deshabilitada y dice «Un traslado
nunca cuenta en la utilidad.»: mover dinero del negocio de un lugar a otro no es
ganancia ni pérdida. **Otro** sí se puede marcar, igual que las que agregues;
si agregaste una propia que también es un traslado, no la marques.

Cuenta desde que la marcas: cada entrada o retiro guarda la marca que tenía su
categoría al registrarse, así que marcarla o quitarla después no cambia lo que
ya se registró. Una entrada o un retiro anulado nunca cuenta. En **Efectivo**,
tu cajero no ve ningún número de utilidad, pero al elegir el motivo una línea le
dice si cuenta: «No es una venta, pero sube la utilidad.» en una entrada marcada
y «No queda como gasto, pero baja la utilidad.» en un retiro marcado (capítulo 5).

La columna **Afecta la utilidad** dice **Sí** o **No** en cada categoría; en
**De gastos** siempre dice **Sí**, porque los gastos siempre cuentan. Cuánto
sumaron y restaron en el mes lo dice el panel (capítulo 30).
