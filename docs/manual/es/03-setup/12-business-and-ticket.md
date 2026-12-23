---
title: Datos del negocio y el ticket
who: dueño
---

Los datos de tu negocio y lo que sale impreso en el ticket se configuran en
**Mi perfil**: presiona tu nombre, arriba a la derecha, y elige **Mi perfil**, o
entra desde el menú de la izquierda. Estas tarjetas solo las ve quien administra
el negocio.

## Datos del negocio

La tarjeta **Datos del negocio** tiene lo que capturaste al configurar tu cuenta,
y lo puedes corregir cuando cambie: el tipo de negocio, el nombre del negocio, el
nombre legal, el RFC, la dirección, la zona horaria y un teléfono móvil.

![Datos del negocio, en Mi perfil](screen:business-details)

**Tipo de negocio.** Va justo debajo del país, con las mismas opciones que te
mostró el asistente de alta para tu país. Si tu negocio se dio de alta antes de
que el asistente lo preguntara, lo ves como **Sin elegir**: elige el tuyo y
presiona **Guardar cambios**. Si ninguno se parece al tuyo, elige **Otro**.
Cambiar el tipo no borra ni apaga nada de lo que ya tienes.

Dos datos **no se pueden cambiar**, porque de ellos dependen los impuestos y los
precios: el **país** y la **moneda**. Se eligen una sola vez, al configurar el
negocio.

**Meta mensual de ventas.** Es el número contra el que el panel mide cómo vas en
el mes. Si no quieres perseguir una meta, déjala vacía.

Al terminar, presiona **Guardar cambios**.

### Cómo trabaja tu negocio

Al final de la tarjeta hay cinco interruptores que cambian cómo se comporta
SellPointy. Cada uno **se guarda en cuanto lo marcas o lo desmarcas**; no
necesita **Guardar cambios**.

![Los interruptores de Datos del negocio](screen:business-switches)

| Interruptor | Qué hace |
|---|---|
| **Vender sin existencias** | Deja cobrar aunque el inventario marque cero. El kardex registra el faltante para que lo corrijas en el siguiente conteo. En el plan Basic, que no lleva control de inventario, la venta nunca se bloquea. |
| **Mostrar existencias en el punto de venta** | Apagado, el cajero no ve cuánto hay de cada producto al buscarlo ni el aviso de «más de lo que hay» en el carrito. La regla para cobrar sin existencias no cambia. |
| **Propinas en el cobro** | En el cobro se registra la propina y cómo se dio (capítulo 6). Sale en el ticket y en el cierre de turno; no cuenta como venta, no lleva impuestos y no cambia la utilidad ni el efectivo esperado. Nace apagado. |
| **Usar ubicaciones de sucursal** | Agrega el campo «Ubicación» a los productos (por ejemplo, «Pasillo 3») y ordena la hoja del inventario físico por el recorrido de la sucursal. |
| **Usar órdenes de compra** | Enciende el pedido al proveedor con recepciones parciales (capítulo 29). Apagado, una compra es solo la factura. Aparece desde el plan Pro, que trae Compras, pero solo se puede encender en Plus. |

## El ticket

La tarjeta **Configuración del ticket** decide qué de tu negocio sale en el papel.
Aplica al ticket de venta y a la cotización.

![Configuración del ticket](screen:ticket-settings)

1. **Logotipo.** Elige uno de los dibujos listos (Comida, Cafetería, Farmacia,
   Tienda, Consultorio o Taller), o presiona **Subir imagen** para usar el tuyo:
   PNG, JPG o WebP de hasta 2 MB y de hasta 16 megapíxeles (por ejemplo,
   4000 × 4000 puntos). Se guarda en escala de grises y al tamaño del
   ticket, porque así lo imprime una impresora térmica. En el papel, tu imagen
   ocupa hasta 47.6 × 12 mm en 80 mm y hasta 30.8 × 7.8 mm en 58 mm. Se ve
   mejor un logotipo horizontal, en negro y con letras gruesas: una imagen de
   635 × 160 puntos llena justo ese espacio. Una cuadrada sale más chica,
   porque la limita el alto.
2. **Qué se imprime.** Marca los datos que quieres en el papel: el nombre del
   negocio, el RFC, la dirección, el teléfono y el nombre de la sucursal. Los
   datos en sí se editan en **Datos del negocio**; aquí solo decides si salen.
   La última casilla, **Número de filas, unidades y servicios**, viene apagada:
   si la marcas, arriba de los totales sale una línea como **Filas: 3 ·
   Unidades: 6 · Servicios: 1**. Las **filas** son los renglones del ticket.
   Las **unidades** son lo que el cliente se lleva: cada pieza, caja o bolsa
   cuenta una, y lo que se vende a granel, como 0.750 kg de jitomate, cuenta una por
   renglón. Los **servicios** (y los cargos como un flete) van aparte, por su
   cantidad, y solo aparecen si la venta los trae.
3. **Mensaje del pie.** Una línea de hasta 160 caracteres, como «¡Gracias por tu
   compra! Vuelve pronto.». Si la dejas vacía, sale el mensaje de fábrica.
4. Presiona **Guardar**.

**El nombre en el papel.** Arriba y en negritas va el **nombre del negocio**, el
que tus clientes conocen. El **nombre legal** va en el renglón del RFC, por
ejemplo **Ana Pérez · RFC: PEAA850315AB3** debajo de **Abarrotes La Esquina**, y
solo si es distinto del nombre del negocio: si es el mismo, el ticket lo dice
una vez. El nombre legal viaja con el RFC: si apagas el RFC, tampoco sale. El
papel del turno de Recepción lleva solo el nombre del negocio.

Lo demás del ticket sale siempre: lo que se vendió, los totales, cómo pagó el
cliente y, si pagó en efectivo, con cuánto (**Recibido**) y su **Cambio**
(capítulo 7).

Si tu negocio tiene el módulo **Recepción**, el ticket de venta también puede
llevar el **número de turno**. En **Configuración Recepción** › **Servicios que
generan turno al venderse**, busca cada servicio por su nombre o código y
agrégalo a la lista; con **Quitar** lo sacas, y **Guardar** deja los cambios.
Al cobrar en la caja uno o varios de esos servicios, se genera **un turno por
venta** y su número sale en grande en el ticket, también al reimprimirlo.

El **ancho del papel** (58 u 80 mm) no se elige aquí: es un ajuste de la
computadora donde se imprime, no del negocio —la impresora está conectada a
ella, no a tu cuenta—, y lo elige quien cobra, no solo quien administra. Cada
persona lo elige en **Mi perfil** › **Preferencias** › **Ancho del papel de
esta computadora**, en la computadora donde imprime. El valor de entrada es
**58 mm**.

## Canales de venta

La tarjeta **Canales de venta** registra por dónde llega cada venta: el
mostrador, para llevar, a domicilio o una aplicación de reparto como Uber Eats o
Rappi. Sirve para saber cuánto vendes por cada lado. Si no das de alta ningún
canal, la caja cobra igual que siempre y no te pide nada nuevo.

![Canales de venta, en Mi perfil](screen:sale-channels)

Para dar de alta uno, presiona **Agregar canal**. Arriba del formulario salen
**Sugerencias**: los canales de siempre y las aplicaciones de reparto de tu
país. Las que ya tienes no salen: un canal de siempre, como **Mostrador**, deja
de sugerirse en cuanto tienes uno de su tipo, aunque lo hayas llamado distinto;
una aplicación, en cuanto tienes una con su nombre. Presiona una y el
formulario se llena solo; si no, captúralo tú:

1. **Nombre.** Así lo verá quien cobra, por ejemplo «Para llevar» o «Uber
   Eats». Hasta 40 caracteres, y no puede repetirse.
2. **Tipo.** Mostrador, En mesa, Para llevar, A domicilio, Aplicación de
   reparto u Otro: elige el que más se parezca.
3. **Método de pago por omisión.** Al elegir el canal en la caja, este método
   queda elegido. Una aplicación que te deposita después va como
   **Transferencia**: así ese dinero no entra al efectivo que la caja espera al
   cerrar el turno.
4. **Usar por omisión.** La caja lo deja elegido en cada venta. Solo puede haber
   uno: si marcas otro, el anterior deja de serlo.
5. **Activo.** Un canal inactivo ya no sale en la caja.
6. Presiona **Guardar**.

En la lista, **Editar** abre el mismo formulario. **Desactivar** saca el canal
de la caja sin perder nada: las ventas que ya tiene lo siguen mostrando en el
historial y en los reportes. **Eliminar** lo borra, pero solo si todavía no
tiene ventas ni cotizaciones; si ya las tiene, desactívalo. Puedes tener hasta
20 canales.

Cómo se elige el canal al cobrar está en el capítulo 6.

## Restaurante

Si tu negocio atiende en mesas, como un restaurante o una cafetería, y tiene el
plan Plus, **Mi perfil** muestra la tarjeta **Restaurante**: las mesas y la
cuenta de cada mesa, para atender a tus clientes en el salón (capítulo 35,
«Mesas y cuentas»). Que atiende en mesas lo dice el **Tipo de negocio** de
**Datos del negocio**. Si ya encendiste las mesas, la tarjeta sigue ahí aunque
cambies el tipo a uno que no atiende en mesas: cambiar el tipo no las apaga ni
borra nada.

Si tu negocio no atiende en mesas pero las necesitas, escríbenos: las
encendemos para tu negocio y la tarjeta aparece. Si ya diste de alta mesas, la
tarjeta sigue aquí aunque apagues **Usar mesas y cuentas**, para que puedas
volver a encenderlas.

![La tarjeta Restaurante, con las mesas encendidas](screen:restaurant-settings)

- **Usar mesas y cuentas** enciende el grupo **Restaurante** del menú. Viene
  apagado. Apagarlo no borra mesas ni cuentas: al volver a encenderlo, siguen
  ahí.
- Ya encendido, **Canal de las ventas en mesa** es el canal con que la caja
  registra lo que se cobra en una mesa. Se elige entre los canales activos de
  la tarjeta **Canales de venta**.
- **Llevar la cuenta por persona** anota a quién va cada cosa que se pide
  («Persona 1», «Para compartir»). Viene encendida.

Presiona **Guardar** para el canal y la cuenta por persona; el interruptor se
guarda solo. Quien no administra el negocio, como el cajero, ve la tarjeta pero
no la cambia.

## Modelos con tallas y colores

Si tu negocio vende un mismo modelo en varias tallas, colores o medidas, como
una tienda de ropa y calzado, una ferretería o una tienda de cosméticos, y tiene
el plan Plus, **Mi perfil** muestra la tarjeta **Modelos con tallas y colores**.
Que vende así lo dice el **Tipo de negocio** de **Datos del negocio**. Si ya los
encendiste, la tarjeta sigue ahí aunque cambies el tipo a otro: cambiar el tipo
no los apaga ni borra nada.

- **Usar modelos con tallas y colores** te deja dar de alta un modelo, como
  unos tenis o un labial, con todas sus tallas y colores de una vez. Cada talla
  y color es un producto con su propio código y su propia existencia. Viene
  apagado y se guarda solo al tocarlo. Apagarlo no borra modelos ni productos.

Si tu tipo de negocio es otro pero necesitas los modelos, escríbenos: los
encendemos para tu negocio y la tarjeta aparece. Si después los apagas, la
tarjeta se va con ellos; escríbenos otra vez para volver a encenderlos.
