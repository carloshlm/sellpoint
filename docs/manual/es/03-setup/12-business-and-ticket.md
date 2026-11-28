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

Al final de la tarjeta hay cuatro interruptores que cambian cómo se comporta
SellPointy. Cada uno **se guarda en cuanto lo marcas o lo desmarcas**; no
necesita **Guardar cambios**.

![Los interruptores de Datos del negocio](screen:business-switches)

| Interruptor | Qué hace |
|---|---|
| **Vender sin existencias** | Deja cobrar aunque el inventario marque cero. El kardex registra el faltante para que lo corrijas en el siguiente conteo. En el plan Basic, que no lleva control de inventario, la venta nunca se bloquea. |
| **Mostrar existencias en el punto de venta** | Apagado, el cajero no ve cuánto hay de cada producto al buscarlo ni el aviso de «más de lo que hay» en el carrito. La regla para cobrar sin existencias no cambia. |
| **Usar ubicaciones de sucursal** | Agrega el campo «Ubicación» a los productos (por ejemplo, «Pasillo 3») y ordena la hoja del inventario físico por el recorrido de la sucursal. |
| **Usar órdenes de compra** | Enciende el pedido al proveedor con recepciones parciales (capítulo 29). Apagado, una compra es solo la factura. Aparece desde el plan Pro, que trae Compras, pero solo se puede encender en Plus. |

## El ticket

La tarjeta **Configuración del ticket** decide qué de tu negocio sale en el papel.
Aplica al ticket de venta y a la cotización.

![Configuración del ticket](screen:ticket-settings)

1. **Logotipo.** Elige uno de los dibujos listos (Comida, Cafetería, Farmacia,
   Tienda, Consultorio o Taller), o presiona **Subir imagen** para usar el tuyo:
   PNG, JPG o WebP de hasta 2 MB. Se guarda en escala de grises y al tamaño del
   ticket, porque así lo imprime una impresora térmica.
2. **Qué se imprime.** Marca los datos que quieres en el papel: el nombre del
   negocio, el RFC, la dirección, el teléfono y el nombre de la sucursal. Los
   datos en sí se editan en **Datos del negocio**; aquí solo decides si salen.
   La última casilla, **Número de filas, unidades y servicios**, viene apagada:
   si la marcas, arriba de los totales sale una línea como **Filas: 3 ·
   Unidades: 6 · Servicios: 1**. Las **filas** son los renglones del ticket.
   Las **unidades** son lo que el cliente se lleva: cada pieza o caja cuenta
   una, y lo que se vende a granel, como 0.750 kg de jitomate, cuenta una por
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
