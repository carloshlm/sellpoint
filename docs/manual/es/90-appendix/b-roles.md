---
title: Qué puede hacer cada rol
who: todos
---

Estos son los permisos con los que nacen los cuatro roles de fábrica (capítulo
33). El quinto, el **Mesero**, solo nace en restaurantes y cafeterías y no
tiene columna: abajo, junto a los permisos de **Restaurante**, se explica lo
suyo. En la pantalla **Roles** cada permiso aparece con el mismo nombre de la
primera columna de estas tablas, agrupado por área del sistema.

Los roles de fábrica nacen con su nombre en el idioma en que se creó la cuenta.
Las tablas usan los de español; si la cuenta se creó en inglés, son **Admin**,
**Manager**, **Cashier** y **Viewer**, en ese mismo orden. En Plus se les
puede cambiar el nombre y siguen siendo los mismos roles: la columna
**Cajero** es la de tu rol de cajero, se llame como se llame.

## Vender y el catálogo

| Permiso | Qué permite | Administrador | Encargado | Cajero | Consulta |
|---|---|:---:|:---:|:---:|:---:|
| **Vender en caja** | Operar el punto de venta: abrir turno, cobrar e imprimir el ticket de las ventas que cobró | ✓ | ✓ | ✓ | — |
| **Generar cotizaciones** | Hacer cotizaciones | ✓ | ✓ | ✓ | — |
| **Ver historial de ventas** | Ver el historial de ventas y reimprimir el ticket de cualquier venta | ✓ | ✓ | ✓ | ✓ |
| **Cancelar ventas** | Cancelar una venta ya cobrada | ✓ | ✓ | — | — |
| **Ver productos** | Ver los productos | ✓ | ✓ | ✓ | ✓ |
| **Editar productos** | Crear y editar productos, presentaciones y composición | ✓ | ✓ | — | — |
| **Ver servicios** | Ver los servicios | ✓ | ✓ | ✓ | ✓ |
| **Editar servicios** | Crear, editar, desactivar y eliminar servicios | ✓ | ✓ | — | — |
| **Ver proveedores** | Ver los proveedores | ✓ | ✓ | — | ✓ |
| **Administrar proveedores** | Dar de alta, editar y retirar proveedores | ✓ | ✓ | — | — |
| **Ver catálogos** | Ver los subcatálogos y sus registros | ✓ | ✓ | — | ✓ |
| **Editar registros de catálogos** | Crear y editar registros de los subcatálogos | ✓ | ✓ | — | — |
| **Definir la estructura de catálogos** | Diseñar la estructura: subcatálogos y campos propios | ✓ | — | — | — |
| **Ver sucursales** | Ver las sucursales | ✓ | ✓ | — | ✓ |
| **Administrar sucursales** | Crear, editar y desactivar sucursales | ✓ | ✓ | — | — |

## Inventario, compras, gastos y administración

| Permiso | Qué permite | Administrador | Encargado | Cajero | Consulta |
|---|---|:---:|:---:|:---:|:---:|
| **Ver inventario** | Ver existencias, kardex, traspasos y documentos de inventario | ✓ | ✓ | — | ✓ |
| **Registrar entradas, salidas y traspasos** | Registrar y confirmar entradas, salidas y traspasos | ✓ | ✓ | — | — |
| **Cancelar traspasos y aprobar inventarios físicos** | Cancelar traspasos y aprobar inventarios físicos | ✓ | — | — | — |
| **Ver compras** | Ver las compras a proveedores | ✓ | ✓ | — | ✓ |
| **Registrar compras** | Registrar, editar y confirmar compras | ✓ | ✓ | — | — |
| **Anular compras** | Anular compras | ✓ | ✓ | — | — |
| **Ver gastos** | Ver los gastos | ✓ | ✓ | — | ✓ |
| **Registrar gastos** | Registrar, editar y pagar gastos, y administrar sus categorías | ✓ | ✓ | — | — |
| **Anular gastos** | Anular gastos | ✓ | ✓ | — | — |
| **Ver reportes** | Ver los reportes y los números del panel | ✓ | ✓ | — | ✓ |
| **Ver usuarios** | Ver los usuarios | ✓ | ✓ | — | ✓ |
| **Administrar usuarios** | Crear, editar y suspender usuarios | ✓ | — | — | — |
| **Ver roles y permisos** | Ver los roles y sus permisos | ✓ | ✓ | — | ✓ |
| **Administrar roles** | Crear y editar roles | ✓ | — | — | — |
| **Configurar el negocio** | Cambiar los datos del negocio y ver **Mi plan** | ✓ | — | — | — |

## Para leer las tablas

- Tener un permiso no basta si tu plan no incluye la función: **Registrar
  compras** no sirve en Basic, que no trae Compras (apéndice A).
- Quien tiene **Administrar usuarios** y **Administrar roles**, como el
  **Administrador**, ve todas las sucursales aunque tenga un alcance marcado
  (capítulo 32).
- La lista también muestra permisos de **Recepción** y **Consultorio médico**,
  módulos hechos a la medida para algunos negocios, que este manual no cubre.
  Los negocios con Consultorio tienen además el rol **Médico**, con dos
  permisos: **Ver catálogos del consultorio** y **Atender pacientes**. Este
  último abre las historias clínicas: lo traen el **Médico** y el
  **Administrador**, y el **Encargado** no, salvo que tú se lo des.
  Los de **Restaurante** (**Ver mesas y cuentas**, **Configurar mesas** y
  **Atender mesas**) los explica el capítulo 35, «Mesas y cuentas». El rol
  **Mesero**, que solo existe en los negocios de tipo **Restaurante** o
  **Cafetería**, tiene exactamente dos: **Ver mesas y cuentas** y **Atender
  mesas**. Ninguno de la caja ni de los reportes.
