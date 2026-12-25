---
title: Modelos con tallas y colores
who: dueño
plan: En Plus
---

Si vendes un mismo artículo en varias tallas, colores o medidas, como una
tienda de ropa y calzado, una ferretería o una tienda de cosméticos con sus
tonos, un **modelo** te deja darlo de alta de una vez. Unos tenis en cinco tallas y dos colores son diez productos: con el
modelo los creas todos juntos, con el mismo precio y el mismo costo.

Cada combinación del modelo es una **variante**, y cada variante es un producto
completo: tiene su código interno, su código de barras, su precio y su propia
existencia en cada sucursal. Se vende, se recibe y se cuenta como cualquier
otro producto (capítulo 16, «Productos»). El modelo solo las junta para que
las des de alta, veas su existencia y cambies su precio de una vez.

Viene con el plan Plus y nace apagado. Quien administra el negocio lo enciende
en **Mi perfil** › **Modelos con tallas y colores** con **Usar modelos con
tallas y colores** (capítulo 12, «Datos del negocio y el ticket»). Apagarlo no
borra modelos ni productos: las variantes siguen en tu lista de productos como
cualquier otro.

## Quién hace qué

| Tarea | Quién la hace |
|---|---|
| Ver la ficha de un modelo: su existencia y sus tallas, colores o medidas | Quien tiene **Ver productos**: el **Administrador**, el **Encargado**, el **Cajero** y el rol **Consulta**. |
| Dar de alta un modelo, agregar o quitar valores, y cambiar el precio y el costo en bloque | Quien tiene **Editar productos**: el **Administrador** y el **Encargado**. |

Cada permiso aparece con su nombre en **Sistema** › **Roles** (apéndice B).

## Dar de alta un modelo

1. En **Catálogos › Productos**, presiona **Agregar modelo**.
2. Escribe el **Nombre del modelo**, como «Tenis Runner». Así empieza el nombre
   de cada variante: «Tenis Runner · 26 · Negro».
3. Escribe el **Código del modelo**, como `TENRUN`, de hasta 20 caracteres. Así
   empieza el código interno de cada variante: `TENRUN-26-NEGRO`.
4. En **Tallas, colores o medidas** van los ejes del modelo: hasta dos, con el
   nombre que use tu tienda. Vienen como **Talla** y **Color**; cámbialos si tu
   tienda dice **Medida** o **Largo**. Si el modelo solo cambia en una cosa,
   como un tornillo en sus medidas, presiona **Quitar este eje** en el segundo.
   Para volver a tener dos, presiona **Agregar un segundo eje**.
5. En **Valores de «Talla»** escribe una talla y presiona Enter. También puedes
   pegar varias separadas por coma: 26, 27, 28. Cada valor queda como una
   etiqueta; si te equivocaste, quítala con su ×. Haz lo mismo con los colores.
6. En **Lo que comparten las variantes** eliges el impuesto, el costo y el
   precio con que nace cada variante, igual que al dar de alta un producto.
7. Revisa la **Vista previa**: dice cuántas variantes se van a crear y el
   nombre y el código interno de cada una.
8. Presiona **Guardar**. Se abre la ficha del modelo.

![Agregar modelo, con la vista previa de sus seis variantes](screen:product-model-new)

- La cintura y el largo de un pantalón se escriben como una sola talla: 32/30.
- Un valor repetido se marca en rojo y no deja guardar hasta que lo quites. Es
  repetido aunque cambien las mayúsculas, porque daría el mismo código interno:
  si ya está «Negro» y escribes «negro», dice «“negro” se repite en “Color”:
  quítalo.».
- Un modelo lleva hasta 200 variantes. Si tus ejes darían más, la vista previa
  lo dice, por ejemplo: «Serían 210 variantes y un modelo lleva hasta 200.
  Quita algunos valores de sus ejes.».
- Si ya tienes un producto con el código interno de alguna variante, no se
  guarda nada y SellPointy te dice cuáles: «Ya tienes productos con el código
  interno de estas variantes: TENRUN-27-BLANCO. Cambia el código del modelo o
  esos valores.». En la vista previa, esas variantes dicen **Ya existe**.
- Si ya tienes otro modelo con ese código, el aviso va debajo del **Código del
  modelo**: «Ya tienes un modelo con ese código.».

## La ficha del modelo

La ficha se abre al guardar el modelo y desde la lista de productos, tocando
el nombre del modelo en la columna **Modelo**. Arriba dice el nombre del
modelo y su código. **Ver sus variantes en Productos** abre la lista de
productos con solo las variantes de este modelo. Para regresar a la lista
completa, presiona **Productos** en la barra de arriba.

### La existencia por talla y color

La tarjeta **Existencia** es una tabla con un renglón por cada valor del primer
eje y una columna por cada valor del segundo: las tallas por los colores. Si el
modelo tiene un solo eje, la tabla tiene una sola columna, **Existencia**.

![La ficha de las calcetas escolares: su existencia y sus valores](screen:product-model-sheet)

- Cada celda es una variante: tócala para abrir su ficha en Productos, con su
  kardex, sus presentaciones y su código de barras.
- En rojo, las variantes que no tienen existencia.
- Una celda con «—» es una combinación que no se vende: no tiene variante, o
  su variante se archivó.
- En **Sucursal** eliges una para ver solo su existencia. Con **Todas las
  sucursales**, cada celda suma las sucursales que puedes ver.

### Agregar o quitar una talla, un color o una medida

En la tarjeta **Tallas, colores o medidas** está cada eje con sus valores.

- **Agregar un valor:** escríbelo en **Nuevo valor de «Talla»** (o del eje que
  sea) y presiona **Agregar a «Talla»**. Se crean sus variantes, una por cada
  valor del otro eje, con el impuesto, el costo y el precio de la primera
  variante del modelo. Si ese valor ya existió, vuelven las mismas variantes,
  con su historia.
- **Quitar un valor:** presiona la × de su etiqueta. Sus variantes se archivan:
  dejan de ofrecerse, pero conservan su historia. Si fue un error, agrégalo de
  nuevo y vuelven.

Una variante con existencia no se quita. Si alguna tiene, el aviso dice cuáles
y cuánto tienen, por ejemplo: «No se puede quitar: estas variantes todavía
tienen existencias: CALC-MEDIANA-BLANCO. Sácalas o ajústalas a cero
primero.». Para sacarlas, usa una salida o un conteo (capítulos 23 y 25).
Cada eje necesita al menos un valor: el último no se puede quitar.

Quien solo tiene **Ver productos** ve los valores, pero no los cambia.

### Precio y costo en bloque

La tarjeta **Precio y costo en bloque** cambia el precio, el costo o los dos en
varias variantes a la vez.

1. Escribe solo lo que quieres cambiar: el **Costo**, el **Precio de venta** o
   los dos.
2. Si no eliges ninguna variante, el cambio va a todas: «Se aplica a las 6
   variantes del modelo.». Para cambiar solo algunas, márcalas en la tabla; la
   casilla del encabezado las marca todas, y luego desmarcas las que no: «Se
   aplica solo a las 2 variantes elegidas.».
3. Presiona **Guardar**. Al terminar dice, por ejemplo, «Listo: 2 variantes con
   el precio o el costo nuevo.».

![Las dos tallas chicas elegidas, con su precio nuevo](screen:product-model-prices)

Si presionas **Guardar** sin escribir nada, dice «Escribe el precio, el costo o
los dos.». El precio de una sola variante también se cambia desde su ficha,
como el de cualquier producto (capítulo 16).

## Tus modelos en la lista de productos

Con los modelos encendidos, **Catálogos › Productos** cambia en tres cosas:

- Arriba de la lista está **Agregar modelo**, junto a **Nuevo producto**.
- La columna **Modelo** dice de qué modelo es cada variante; tocar su nombre
  abre la ficha del modelo. Un producto sin modelo dice «—».
- El filtro **Modelo** deja en la lista solo las variantes de un modelo. Con
  **Todos los modelos** vuelve la lista completa.

![La lista de productos con solo las calcetas escolares](screen:products-list-models)

Cada variante se abre con **Ver**, como cualquier producto.

## Venderlo en la caja

Con tu turno abierto, entra a **Venta** y escribe en el campo de búsqueda parte
del nombre o del código del modelo, por ejemplo «calcetas». Arriba de los
productos aparece el modelo con su código y sus ejes (**CALC · Talla × Color**),
y a la derecha dice **Elegir**. Presiónalo: se abre una ventana con el nombre
del modelo y la indicación **Elige la variante que se lleva el cliente.**

![Las calcetas escolares en la caja, con la existencia de cada talla y color](screen:pos-variant-picker)

- Hay un renglón por cada valor del primer eje, por ejemplo **Talla Chica**,
  con un botón por cada color. Si el modelo tiene un solo eje, como una playera
  solo por talla, son solo los botones.
- Cada botón dice cuántas hay en tu sucursal, por ejemplo **3 piezas
  disponibles**, y su precio.
- **Agotada**: no hay en tu sucursal y no se puede elegir. Si el negocio
  encendió **Vender sin existencias**, también dice **Agotada**, pero sí se
  puede elegir.
- **—**: esa combinación ya no se vende porque quitaste su talla o su color.

Presiona la variante y entra al carrito como cualquier producto. La ventana se
cierra y el campo queda listo para el siguiente. Con la **×** o con Esc se
cierra sin agregar nada.

Mientras el modelo aparece arriba, la lista de abajo no repite sus tallas y
colores: los eliges en la ventana, donde se ven en orden y con lo agotado
marcado. Así un modelo con muchas tallas no tapa a los demás productos que
encontró tu búsqueda. Si escribes algo que solo tienen las variantes, como un
color («Azul marino») o el código de una talla («CALC-CHICA»), el modelo no
aparece arriba y la lista sí las muestra. Arriba caben hasta cinco modelos; si
tu búsqueda encuentra más, las tallas y colores de los que no caben salen en la
lista.

Escanear no cambia: cada variante tiene su propia etiqueta, y al escanearla
entra directo al carrito, sin pasar por el modelo.

Si el negocio apagó **Mostrar existencias en el punto de venta**, los botones
no dicen cuántas hay.

## Con Excel

La plantilla de productos también da de alta modelos y les agrega variantes:
trae las columnas del modelo y sus ejes. Lo explica el capítulo 20,
«Importar y exportar con Excel», en «Modelos con tallas y colores».
