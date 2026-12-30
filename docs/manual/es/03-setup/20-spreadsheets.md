---
title: Importar y exportar con Excel
who: dueño
---

Si ya tienes tu catálogo en una hoja de cálculo, no lo captures uno por uno:
súbelo con una **plantilla de Excel**. La misma plantilla sirve para corregir
muchos registros de una vez, por ejemplo para subir todos tus precios.

Se puede importar en cinco pantallas:

| Pantalla | Botón |
|---|---|
| Productos (capítulo 16) | **Importar** |
| Servicios (capítulo 18) | **Importar servicios** |
| Sucursales (capítulo 15) | **Importar sucursales** |
| Proveedores (capítulo 19) | **Importar proveedores** |
| Subcatálogos (capítulo 21) | **Importar** |

## Paso a paso

1. En la pantalla que quieras, presiona el botón de importar.
2. Presiona **Plantilla Excel**. La plantilla **ya trae lo que tienes dado de
   alta**, un renglón por registro, con las columnas de tu catálogo.
3. Ábrela en Excel, agrega renglones o corrige los que ya están, y guárdala como
   Excel (.xlsx).
4. Regresa a SellPointy y presiona **Elegir archivo** para subirla.
5. Antes de guardar nada, SellPointy revisa el archivo y te dice cuántas filas
   son válidas, cuántas son **para dar de alta** y cuántas **para actualizar**.
6. Si todo está bien, presiona **Importar**.

![El resumen antes de importar productos: la plantilla sin cambios solo actualiza](screen:import-products)

## El código manda

Cada renglón se reconoce por su **código** (en productos, la columna `sku`, que
es el **Código interno**):

- Si el código **ya existe**, el renglón **actualiza** ese registro. Por eso
  puedes bajar la plantilla, cambiar precios y volver a subirla sin duplicar
  nada.
- Si el código **es nuevo**, el renglón **da de alta** un registro.
- Mayúsculas y minúsculas dan igual: «agua-1l» es el mismo código que «AGUA-1L».
- Un código **repetido dentro del mismo archivo** es un error: dos renglones no
  pueden describir el mismo registro.

En productos, la plantilla trae solo los activos. Si subes un renglón con el
código de un producto desactivado, se actualizan sus datos y sigue desactivado;
para volver a venderlo, reactívalo (capítulo 16).

En proveedores el código puede ir vacío: el renglón da de alta uno nuevo con el
siguiente PROV-… .

## Las columnas de productos

| Columna | Qué va |
|---|---|
| `codigo_de_barras` | El código impreso en el empaque, solo dígitos (de 6 a 14). Opcional. Una clave con letras va en `sku`. |
| `sku` | El código interno. **Obligatorio.** |
| `nombre` | El nombre. **Obligatorio.** Hasta 120 caracteres; 200 si el renglón es una variante de un modelo. Un producto que ya tenía un nombre más largo se importa igual mientras no se lo cambies. |
| `unidad_base` | `unit` para pieza, `kg`, `gr`, `l`, `ml`… Vacía, un producto nuevo nace en pieza y uno que ya existe conserva la suya. En un producto que ya existe, no se cambia si tiene existencias, movimientos o forma parte de un producto compuesto: la fila marca el error. |
| `costo` | Con o sin impuesto, según tu ajuste de impuestos: el diálogo te lo recuerda. |
| `precio` | El precio de venta. Sin él, un producto nuevo queda solo para compras. |
| `stock_minimo` | La cantidad para el aviso de «bajo mínimo». |
| `ubicacion` | Dónde está en la sucursal. |
| `controla_lotes`, `es_compuesto` | SI o NO. |
| `impuesto` | El código de un grupo de impuesto, como `VAT16`. Vacío, usa el predeterminado (capítulo 13). |

Después vienen tus **campos propios**, con el nombre que les pusiste
(capítulo 21). En un campo que es lista de otro catálogo se escribe el
**código** del registro, como «P1».

La plantilla **no carga existencias**: para decir cuánto tienes de cada
producto, registra una entrada (capítulo 23, «Entradas y salidas»).

## Modelos con tallas y colores

Si tu plan incluye los modelos con tallas y colores y encendiste **Usar
modelos con tallas y colores** en **Mi perfil** (capítulo 12), la plantilla de
productos trae seis columnas más, después de `impuesto` y antes de tus campos
propios. Si no, la plantilla no las trae y la importación no las lee.

| Columna | Qué va |
|---|---|
| `codigo_de_modelo` | El código del modelo, como `TENRUN`. Los renglones con el mismo código son tallas o colores del mismo modelo. |
| `nombre_de_modelo` | El nombre del modelo, como «Tenis Runner». Solo hace falta para un modelo nuevo. |
| `eje_1`, `valor_1` | El primer eje y el valor de este renglón, como «Talla» y «26». |
| `eje_2`, `valor_2` | El segundo eje y su valor, como «Color» y «Negro». Vacíos si el modelo tiene un solo eje. |

Cada renglón con modelo es **una variante**: un producto con su propio precio,
su código de barras y su existencia.

- Si el modelo **no existe**, se da de alta con el nombre y los ejes de su
  primer renglón.
- Si **ya existe**, se le agregan las combinaciones nuevas, al final de cada
  eje. La que ya tiene, con el mismo `sku`, se actualiza como cualquier
  producto.
- Si dejas vacíos `sku` y `nombre`, salen del modelo y sus valores:
  `TENRUN-26-NEGRO` y «Tenis Runner · 26 · Negro».
- Mayúsculas y minúsculas dan igual en los ejes y los valores: «negro» es el
  mismo color que «Negro».
- Un renglón sin modelo, con las seis columnas vacías, se importa como siempre.

Si todavía no tienes productos, la plantilla trae también un renglón de
ejemplo con una variante.

Estos renglones marcan error, con su fila, como los demás:

- la misma combinación dos veces, o una que el modelo ya tiene con otro `sku`;
- un eje que no es del modelo, o uno de más o de menos;
- un eje sin su valor, o un valor sin su eje;
- un `sku` que ya es de un producto que no es esa variante: un producto que ya
  existe no se pasa a un modelo.

## Si hay errores

El resumen lista cada problema con su fila y, si la tiene, su código: por
ejemplo, «Fila 7 (AGUA-1L), columna «precio»: …». Tienes dos caminos:

- Corrige el archivo y vuelve a subirlo.
- Marca la casilla para **importar solo las filas válidas** y saltar las que
  tienen error.

Sin esa casilla, la importación es **todo o nada**: si alguna fila tiene error,
no se importa ninguna.

El archivo puede pesar hasta 5 MB en productos y hasta 2 MB en las demás
pantallas. Además, tiene que tener **hasta 10,000 renglones de datos** (sin
contar el encabezado), **hasta 100 columnas** y **hasta 32,767 caracteres en
cada celda**, el máximo de Excel. Si el archivo se pasa de alguno de esos
límites, SellPointy lo rechaza al instante y te dice cuál fue: divide la
planilla en partes y súbelas una por una, o acorta la celda. El conteo de
inventario es la excepción: su hoja acepta hasta 25,000 renglones (capítulo
25).

SellPointy arma y lee las hojas de cálculo de una en una, para que las cajas
no se detengan mientras tanto. Si justo en ese momento está ocupado con otra,
te pide esperar unos segundos y volver a intentarlo.

## Exportar

La plantilla de cada pantalla ya es una copia de lo que tienes. Además, en
**Reportes** el reporte **Catálogo** descarga tus productos activos con
sus campos propios (capítulo 31, «Reportes y exportarlos a Excel»).
