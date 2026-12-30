---
title: Productos
who: dueño
---

Un **producto** es todo lo que vendes y que ocupa lugar en tu anaquel: el agua,
el queso, el aceite. Tus productos están en el menú de la izquierda, en
**Catálogos › Productos**. Arriba de la lista tienes tres maneras de darlos de
alta: **Nuevo producto**, uno por uno; **Carga rápida**, con el lector de código
de barras; e **Importar**, con una hoja de Excel (capítulo 20).

![La lista de productos](screen:products-list)

En **Buscar** puedes escribir el código, el nombre o el código de barras. Con
**Solo compuestos** ves solo los que se arman con otros productos (capítulo 17).
La lista trae los productos activos; con **Solo desactivados** ves los que ya
retiraste. Para abrir un producto, presiona **Ver** en su renglón.

Si tu negocio usa los modelos con tallas y colores (plan Plus, capítulo 36),
arriba de la lista también tienes **Agregar modelo**, para dar de alta unos
tenis o un labial con todas sus tallas y colores de una vez. La lista suma
la columna **Modelo**, con el modelo de cada talla y color, y el filtro
**Modelo**, que deja solo las tallas y colores de un modelo. Mientras no los
uses, la lista se ve igual que siempre.

## Dar de alta un producto

1. Presiona **Nuevo producto**.
2. Captura los códigos. Necesitas **al menos uno** de los dos:
   - **Código de barras**: el que viene impreso en el empaque. Escanéalo con
     el lector, o tecléalo y presiona Enter: SellPointy busca el código en tu
     catálogo y en un catálogo público de productos, y si lo encuentra te
     sugiere el nombre. Si en lugar de Enter pasas al siguiente campo, también
     te lo sugiere, siempre que todavía no hayas escrito uno. Solo lleva
     dígitos, de 6 a 14. Si tiene letras o un número equivocado, al salir del
     campo aparece debajo, en rojo, qué está mal, y el producto no se guarda
     hasta que lo corrijas.
   - **Código interno**: la clave que usa tu negocio, como «AGUA-1L». Si lo
     dejas vacío, se usa el código de barras. Una clave con letras va aquí, no
     en **Código de barras**.
3. Escribe el **Nombre** como lo vas a buscar en la caja: marca, producto y
   tamaño. «Agua natural 1 L» y «Agua natural 600 ml» son dos productos.
   Lleva hasta **120 caracteres**, y debajo del campo ves cuántos van: si te
   pasas, el contador se pone en rojo y al guardar te dice cuántos sobran. Un
   producto que ya tenía un nombre más largo lo conserva; solo se te pide
   acortarlo si se lo cambias. Las tallas y colores de un modelo llevan hasta
   200, porque su nombre incluye esos datos.
4. Elige la **Unidad base**: **Pieza** para lo que se cuenta, o una unidad de
   peso, volumen o longitud (kilogramo, litro, metro…) para lo que se mide.
   Usa la unidad en la que pones el precio: el queso que vendes por kilo va en
   **Kilogramo**. Si eliges una unidad chica, como **Gramo**, y escribes un
   precio, la ficha te avisa que un precio por gramo solo admite centavos. Es
   solo un aviso: el producto se guarda igual.
5. En **Impuesto, costo y precio**, captura el **Costo** y el **Precio de
   venta**. Las etiquetas te dicen si van con el impuesto incluido o sin él,
   según lo que elegiste en el capítulo 13, «Impuestos». Debajo del precio ves
   cómo quedará en el ticket. Puedes guardarlo sin precio, por ejemplo si es un
   insumo: queda solo para compras y no sale al buscar en la caja ni al pedir en
   una mesa. En cuanto le pongas precio, se vende. Si de verdad lo regalas,
   escribe 0.
6. Si quieres un aviso cuando se esté acabando, pon un **Stock mínimo**: cuando
   las existencias bajen de ahí, el producto aparece como «bajo mínimo».
7. Presiona **Guardar**. Si algún dato no sirve, el producto no se guarda: el
   campo con el problema se marca en rojo con lo que hay que corregir, y el
   cursor queda en él.

![El formulario de un producto nuevo](screen:product-form)

El costo es opcional: vacío significa «todavía no lo sé», y cero significa «me
cuesta $0». Con él, SellPointy calcula tu utilidad.

Más abajo en el mismo formulario hay otros datos que aparecen solo si los usas:

- **Ubicación en la sucursal**, como «Pasillo 3», si encendiste **Usar
  ubicaciones de sucursal** en tus datos del negocio (capítulo 12).
- Los **campos propios** que agregaste al catálogo de productos (capítulo 21).
- **Este producto se controla por lote y caducidad**, para medicinas y
  alimentos (capítulo 26, «Lotes y próximos a vencer»). Encenderla es del plan
  Plus: en Basic y Pro aparece apagada con el aviso «El control por lote y
  caducidad es de un plan superior». Un producto que ya la tenía encendida la
  conserva aunque cambies de plan (capítulo 26 explica qué sigue igual).
- **Se arma a partir de otros productos del catálogo** (capítulo 17).

## Venta por peso

Lo que se vende a granel, como el queso o el frijol, lleva como **Unidad base**
la unidad en la que pones el precio: el queso que vendes a $210 el kilo va en
**Kilogramo**, con su precio por kilo. Es lo que te dice la ayuda del
formulario (paso 4 de «Dar de alta un producto»).

Lo suelto se vende escribiendo la cantidad. Al vender (capítulo 6), al dar
entrada, salida o traspaso (capítulos 23 y 24) y al comprar, pedir o recibir
(capítulos 28 y 29), junto a la cantidad hay dos botones, **kg** y **g**. Con
**kg** escribes kilos (**0.250**); con **g**, los gramos que marca la báscula
(**250**). SellPointy lo guarda en kilos y entre paréntesis dice los gramos,
por ejemplo **0.250 kilogramos (250 g)**. El importe sale del precio por kilo:
250 g de queso a $210 el kilo son $52.50. Igual con litros y mililitros (**L** y
**ml**) o metros y centímetros (**m** y **cm**). Un producto que ya tienes en
**Gramo** sigue igual, y los botones le sirven al revés: **g** y **kg**.

Un producto en **Pieza** se vende solo en enteros: media pieza no existe.

En el carrito, el ticket, las entradas y salidas, el stock y el kardex, una
cantidad redonda se ve entera (**100 kilogramos**) y una con decimales lleva
tres (**1.200 kilogramos**).

## Presentaciones: la caja, la bolsa, el paquete

Una **presentación** es un empaque, y su equivalencia dice cuánto trae en la
unidad base. El agua se vende por pieza y también en **Caja con 12**. El queso
se vende suelto, por kilo, y te llega en **Bolsa 1 Kg** y en **Bolsa 10 Kg**.
Cada presentación lleva su propio código de barras, su código interno y, si se
vende, su propio precio.

Una presentación nunca es una porción de venta. Si vendes 100, 200 o 300 g de
queso, no des de alta una presentación para cada cantidad: la cantidad se
escribe al vender, en gramos con el botón **g**. Arriba de la tabla de
presentaciones del queso, la ayuda te lo recuerda: «Una presentación es un
empaque: cuánto trae en kilogramos, como «Caja con 12» o «Bolsa 10 Kg». No
crees una por cada cantidad que vendes: la cantidad se escribe al vender.»

Todo producto nace con una presentación, la de su unidad base (en el agua, la
**Pieza**; en el queso, el **Kilogramo**). Para agregar otra:

1. Abre el producto con **Ver** y elige la pestaña **Presentaciones**.
2. Presiona **Agregar presentación**.
3. Escribe el **Nombre** («Bolsa 10 Kg»), la **Equivalencia** en la unidad base
   (10 kilogramos; en la caja de agua, 12 piezas), y si quieres su **Código de
   barras**, su **Código interno** y su **Precio**. Si la dejas sin precio,
   abajo dice «Sin precio, se usa solo para compras.»: se guarda con **Se
   vende** sin marcar. Es lo que quieres para las bolsas del queso, que compras
   en empaque y vendes por kilo.
4. Presiona **Agregar**. Si escaneas el código de barras antes de escribir el
   precio, el Enter del lector no la guarda: te lleva a **Precio**. Para
   guardarla sin precio, presiona **Agregar**.

![Las presentaciones del agua](screen:product-presentations)

Una **Bolsa 1 Kg** equivale a un kilo, pero es un empaque, no la presentación
base: la base es la que nació con el producto, el **Kilogramo**. En la bolsa no
hay botones **kg** y **g**, y la cantidad son bolsas: si en una entrada o en una
compra escribes **2** en la **Bolsa 1 Kg**, entran 2 bolsas, 2 kilogramos. Para
escribir gramos, elige el **Kilogramo**.

En la tabla decides, para cada presentación, si **Se compra**, si **Se vende**,
cuál es la **Predeterminada** para vender y si va en **Solo enteros** (sin
decimales en la caja). Estas casillas se guardan al marcarlas.

Lo que se vende necesita precio. Si marcas **Se vende** en una presentación sin
precio, o le borras el precio a una que se vende, no se guarda y el aviso te
pide ponérselo: «Ponle precio a «Bolsa 10 kg» para venderla.». Un precio en
cero escrito a propósito sí cuenta.

El **Código interno** es para la presentación que no trae código del
fabricante, como la bolsa de 10 kg que tú armas y etiquetas. Puede llevar
letras o números («BOLSA10K»). Cuando escaneas o tecleas el código de barras o
el código interno de una presentación —en la caja, en una entrada o salida, en
una compra o en una orden de compra—, el producto entra ya con esa
presentación: la bolsa de 10 kg, no el kilo.

Ningún código se repite en tu negocio. El código interno de una presentación no
puede ser el código interno de un producto, el de otra presentación ni un
código de barras, y al revés. El código interno de un producto tampoco puede
ser el código de barras de otro producto; su propio código de barras, sí. Si lo intentas, el aviso te dice quién ya lo
tiene, por ejemplo: «Ese código ya es el código interno de «Bolsa 10 Kilos» de
Bistec.»

## Carga rápida: escanear y dar de alta

Si tienes muchos productos con código de barras del fabricante, **Carga rápida**
es lo más rápido: escaneas, escribes el precio y sigues con el siguiente.

1. Presiona **Carga rápida**.
2. Escanea un código (o tecléalo y presiona Enter). Cada código agrega una línea.
3. Revisa el nombre. La etiqueta de cada línea te dice qué pasó: **Nombre
   sugerido** si lo encontramos, **Escribe el nombre** si el código es nuevo,
   **Ya lo tienes** si el producto ya está en tu catálogo. Un nombre nuevo
   lleva hasta 120 caracteres; cuando se acerca a ese límite, el contador
   aparece debajo.
4. Escribe el **Precio de venta**. Enter te regresa al código de barras para el
   siguiente.
5. Al terminar, presiona **Dar de alta** y confirma.

![Carga rápida, con un producto nuevo y uno que ya existe](screen:products-quick)

Los códigos nuevos se crean como productos; a los que ya tienes **solo se les
cambia el precio de venta**. Caben hasta 100 líneas por vez. La lista que
llevas se guarda en esa computadora, así que puedes salir de la pantalla o
recargarla y seguir después; al cerrar sesión se borra, para que quien use la
computadora después no la vea. Un código con letras, o con un número
equivocado, no agrega línea: la pantalla te dice qué tiene.

Cuando das de alta un producto cuyo código de barras todavía no está en el
catálogo público —por cualquiera de los tres caminos—, el nombre que escribiste
se suma a él y se les sugiere a otros negocios. Solo viajan el código y el
nombre: nunca tus precios, tus existencias ni nada de tu negocio.

## Cambiar, desactivar o eliminar

Abre el producto con **Ver**. En la pestaña **Información** cambias sus datos y
presionas **Guardar**.

- Si el producto ya tiene **Código de barras**, aparece bloqueado, para que un
  escaneo accidental no lo cambie. Si de verdad necesitas corregirlo, presiona
  **Cambiar**. Si el producto no tiene código, el campo queda abierto para que
  lo captures.
- La **Unidad base** queda fija cuando el producto ya tiene movimientos o
  existencias, o cuando forma parte de un producto compuesto. Debajo del campo
  dice por qué.
- Si elegiste mal la unidad al dar de alta el producto (unos óvulos en
  **Litro** cuando siempre registraste cajas), presiona **Corregir unidad**,
  elige la **Unidad correcta** y lee el aviso, que dice con tus números lo que
  va a cambiar: «Tus 7 movimientos y tu existencia de 3 se van a leer como
  piezas. No se convierte ninguna cantidad.» Para confirmar, presiona
  **Corregir unidad**. Solo cambia el nombre de la unidad: lo que registraste
  como 1 litro pasa a ser 1 pieza. Lo hace el dueño, porque hace falta el
  permiso de administrar el inventario; el Encargado ve la unidad fija con el
  aviso de que el dueño puede corregirla. No se puede
  corregir a **Pieza** si alguna cantidad registrada tiene decimales, porque
  eso dice que sí medías en la unidad anterior, ni si el producto forma parte
  de un producto compuesto.
- **Desactivar** lo retira sin perder su historia. Deja de salir en la lista de
  productos y su plantilla de Excel, en la caja, en las compras, los pedidos y
  los movimientos, en el conteo de inventario y en los reportes de existencias. Sus ventas y sus
  movimientos se conservan. Primero sus existencias tienen que estar en cero en
  todas las sucursales; si no, el aviso te dice en cuál quedan y cuántas.
  También lo haces desde la lista, sin abrir el producto. Para retirar varios de
  una vez, usa el reporte **Agotados** (capítulo 31).
- **Reactivar** lo regresa a todos esos lugares. En la lista, marca **Solo
  desactivados**, búscalo y presiona **Reactivar** en su renglón.
- **Eliminar** lo borra para siempre, con sus presentaciones. Solo se puede si
  nunca tuvo movimientos de inventario y no es parte de otro producto.
