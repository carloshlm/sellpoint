---
title: Mesas y cuentas
who: todos
plan: En Plus
---

El módulo **Restaurante** es para los negocios que atienden a sus clientes en
mesas: un restaurante, una cafetería, una fonda. Das de alta las mesas de cada
sucursal y abres la **cuenta** de cada mesa que se ocupa.

Viene con el plan Plus. Cuando tu negocio usa mesas y cuentas, el menú muestra
el grupo **Restaurante**.

## Quién hace qué

| Tarea | Quién la hace |
|---|---|
| Ver el salón y las cuentas | Quien tiene el permiso **Ver mesas y cuentas**: el **Administrador**, el **Encargado**, el **Cajero** y el rol **Consulta**. |
| Abrir la cuenta de una mesa | Quien tiene **Atender mesas**: el **Administrador**, el **Encargado** y el **Cajero**. En un restaurante, quien cobra es quien atiende. |
| Dar de alta, cambiar y desactivar mesas | Quien tiene **Configurar mesas**: el **Administrador** y el **Encargado**. El **Cajero** no. |

Cada permiso aparece con su nombre en **Sistema** › **Roles** (apéndice B).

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
