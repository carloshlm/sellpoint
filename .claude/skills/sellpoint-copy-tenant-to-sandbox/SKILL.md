---
name: sellpoint-copy-tenant-to-sandbox
description: >
  Cómo se copia la CONFIGURACIÓN y los CATÁLOGOS de un negocio de producción al sandbox de
  SellPointy (perfil, plan, sucursales, usuarios, roles, impuestos, ticket, catálogos
  personalizados, proveedores, productos, servicios y ajustes de los módulos), sin ventas, sin
  existencias y sin movimientos, con `infrastructure/scripts/tenant-copy-to-sandbox.sh`.
  Trigger: copiar, clonar, pasar o sincronizar un negocio (o «su configuración», «sus
  productos», «su catálogo») de producción a sandbox; preparar en sandbox un negocio igual al
  de producción para probar.
license: Apache-2.0
metadata:
  author: gentleman-programming
  version: "1.0"
---

## La regla en una frase

**Solo de producción a sandbox, primero `check` y después `run`.** Nunca al revés: el guion
no tiene camino para escribir en producción y así se queda.

## Antes de empezar

- **¿Es un cliente real?** La copia lleva datos personales de sus usuarios (correos,
  nombres y el hash de su contraseña) a un ambiente menos protegido. Con un negocio de
  pruebas, adelante; con un cliente real, solo con el visto bueno explícito de Carlos.
- **El servidor** no va en el repo, que es público. Lo dice la memoria de Claude
  (`ssh-produccion-sellpoint`). El guion lo recibe en `SELLPOINT_SSH=deploy@<servidor>`.
- **Qué NO se copia, aunque lo pidan de pasada:** ventas, cotizaciones, compras,
  movimientos, existencias, lotes, turnos de caja, clientes, expedientes del consultorio,
  folios, sesiones, tokens y bitácora de auditoría. Si Carlos pide alguno, es otra tarea:
  las existencias sin sus movimientos dejan un kardex que no cuadra.

## Pasos

1. **Revisa** (no cambia nada; acepta el tenant-id o el correo de un usuario del negocio):

   ```bash
   SELLPOINT_SSH=deploy@<servidor> infrastructure/scripts/tenant-copy-to-sandbox.sh <tenant-id | correo> check
   ```

   Lee el reporte: por tabla, cuántas filas son nuevas y cuántas ya existían, y qué
   usuarios se saltan. Si termina con un error, no sigas: arregla el guion (ver «Cómo
   funciona») y vuelve a revisar.
2. **Respalda la base del sandbox** en el servidor (unos 25 MB):

   ```bash
   ssh deploy@<servidor> 'docker exec sellpoint-sandbox-postgres pg_dump -U sellpoint -Fc sellpoint_sandbox > ~/sandbox-antes-copia-negocio-$(date +%Y%m%d%H%M).dump'
   ```
3. **Copia:** el mismo comando con `run`.
4. **Comprueba que repetirla no agrega nada:** corre `check` otra vez; ninguna tabla debe
   tener filas nuevas.
5. **Avisa:** quien tenga sesión abierta en ese negocio debe volver a entrar. Sus usuarios
   entran al sandbox con la contraseña de producción.

## Qué copia

El perfil del negocio, su suscripción y sus módulos pactados, sucursales, roles y sus
permisos, usuarios y sus roles, impuestos, ajustes del ticket, catálogos personalizados
(catálogos, campos y registros), proveedores y contactos, categorías de gastos, productos
con presentaciones y recetas, servicios y sus sucursales, y los ajustes y catálogos de los
módulos (consultorio, recepción, canales de venta, restaurante). La lista y su orden viven
en `TABLES` de `tenant-copy-to-sandbox-remote.sh`. Una tabla que no existe en las dos bases
se salta sola.

## Cómo funciona (para corregirlo)

- **Los datos no salen del servidor.** El guion local sube `tenant-copy-to-sandbox-remote.sh`
  a `/tmp` del servidor, lo corre con `ssh -n` y lo borra. Allá, cada tabla viaja de
  `sellpoint-postgres` (base `sellpoint_prod`) a un esquema temporal `copy_staging` de
  `sellpoint-sandbox-postgres` (base `sellpoint_sandbox`) con `\copy … csv` por tubería.
- **Una sola transacción** escribe todo: en `check` termina en `ROLLBACK` y en `run`, en
  `COMMIT`. El esquema temporal se borra al salir, también si algo falla.
- **Solo inserta o actualiza por llave primaria;** nunca borra en el sandbox. Copia las
  columnas que existen en las dos bases.
- **La misma fila con otro id.** Una migración crea filas en cada base por separado (el
  grupo de impuestos `VAT0`, el ticket o la suscripción de un negocio). Por cada llave
  única simple, sin expresiones ni `WHERE`, el guion reconoce la fila del sandbox y se queda
  con SU id. Anota el cambio en `copy_staging.__idmap` y corrige las llaves foráneas de las
  tablas que siguen. Por eso `TABLES` va en orden de llaves foráneas.
- **Catálogos globales por código:** `plans` y `permissions` tienen ids distintos en cada
  base y se mapean por `code`. `units` ya se referencia por código.
- **Usuarios:** el correo es único en TODA la base. El mismo correo en el mismo negocio se
  mapea; en otro negocio, el usuario se salta y se reporta.
- **El caché de facultades:** con `run`, borra `entitlements:<tenantId>` del Redis del
  sandbox para que el plan nuevo se vea sin esperar.

## Errores conocidos

| Síntoma en `check` | Causa | Arreglo |
|---|---|---|
| `duplicate key … <tabla>_tenant_id_code_key` | La llave única es una expresión o tiene `WHERE`, y el mapa no la cubre | Agrega un ajuste para esa tabla en el `case` del guion, como el de `users` |
| `operator does not exist: uuid = character varying` | Una llave foránea apunta a un catálogo global por código | Esa tabla no debe entrar en el mapa: solo se corrigen las que apuntan a tablas de `TABLES` |
| `violates foreign key constraint` | Una tabla quedó antes que la tabla a la que apunta | Reordena `TABLES` |

## Anti-patrones

- Correr `run` sin un `check` limpio, o sin el respaldo.
- Copiar existencias, ventas o movimientos «de una vez».
- Escribir el servidor, un correo o una contraseña en el repo.
- Usar el guion para llevar algo de sandbox a producción.
