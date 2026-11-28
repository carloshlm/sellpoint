---
name: sellpoint-capacidad
description: >
  Cuánto aguanta el servidor de SellPointy y cuánto procesador gasta cada petición: dónde están
  los números (fuera del repo, que es público), cómo se miden con `infrastructure/load-test` y
  las reglas para que un reporte, un Excel o un PDF no frene a las cajas.
  Trigger: crear o cambiar un reporte, una exportación (Excel, CSV), un PDF o cualquier endpoint
  que recorra muchas filas; una consulta que pagina con OFFSET o pide la pantalla página por
  página; preguntas de capacidad, de cuántos negocios o cajeros aguanta el servidor, o de cambiar
  el plan de Vultr; o volver a correr la prueba de carga.
license: Apache-2.0
metadata:
  author: gentleman-programming
  version: "1.0"
---

## When to Use

- Vas a crear o cambiar un reporte, una descarga (Excel, CSV) o un PDF del API.
- Un endpoint recorre muchas filas o arma un archivo grande.
- Alguien pregunta cuánto aguanta el servidor, cuántos negocios caben o si conviene subir de plan.
- Vas a repetir la prueba de carga o a medir el costo de una petición.

## Dónde están los números

**Los números NO están en el repo, que es público.** Dicen cuánto aguanta el servidor de
producción y qué peticiones son caras: son un mapa para saturarlo. Viven en la Mac de Carlos,
fuera de git:

- `privado/capacidad/CAPACIDAD.md`: el resumen (capacidad medida, costo de cada petición del
  cajero y de la dueña, el arreglo del Excel de ventas y los pendientes). **Léelo primero.**
- `privado/capacidad/reporte/`: el reporte completo, en `.md` y en PDF.
- `privado/capacidad/resultados/`: la salida de cada corrida.

`privado/` está excluido en `.git/info/exclude`. Si no existe en esta máquina, pídele los números
a Carlos; no los inventes ni los estimes de memoria.

**Nunca subas cifras de capacidad al repo:** ni en un `.md`, ni en un comentario, ni en un
mensaje de commit o de PR. En el repo va el método; los números, en `privado/capacidad/`.

## Las reglas para no frenar a las cajas

El API es **un solo proceso de Node**. Mientras arma algo de un jalón no atiende a nadie más, y
una búsqueda de un cajero pasa por varios turnos del proceso (permisos, transacción, consulta):
en cada uno espera a que termine el tramo que esté corriendo. **Su espera es, más o menos, el
número de turnos por el tramo más largo.** De ahí las reglas:

1. **Una descarga no pide la pantalla página por página.** Cada página de un listado repite el
   conteo, los totales y lo que el pie necesite. Lee las filas por tandas (cientos, no miles)
   con el **cursor de Prisma** (`cursor: { id }, skip: 1`) y un orden con desempate por `id`.
   Ejemplo: `SalesReportService.exportRows`.
2. **Nunca pagines por fechas armadas en JavaScript.** Las columnas `timestamptz(6)` guardan
   microsegundos y una fecha de JS solo milisegundos: se pierden o se repiten filas. El cursor
   de Prisma compara en la base.
3. **`select` con las columnas que usas, no `include` de todo:** la venta trae más columnas de
   las que un renglón necesita, entre ellas un JSON, y leerlas todas cuesta procesador.
4. **Un archivo grande se arma por partes y cede el turno.** `serializeSpreadsheet` usa el
   escritor por partes de exceljs y cede cada 50 renglones (`ROWS_PER_YIELD`). Lo mismo aplica a
   un PDF o a cualquier ciclo largo: `await setImmediate()` (de `node:timers/promises`) cada pocas
   decenas de filas, para que cada tramo dure unos milisegundos.
5. **Lo que se repite en cada venta cuesta multiplicado.** El ciclo del cajero (búsqueda, venta,
   ticket) es lo que más pesa en el techo: un milisegundo de más ahí cuenta en cada venta de
   cada caja.
6. **Mide antes y después, en Vultr si el número importa.** La Mac es varias veces más rápida
   que un vCPU de Vultr, y su número sale inflado.

## Cómo medir

Todo vive en `infrastructure/load-test/` y su `README.md` trae el procedimiento completo, en la
Mac y en Vultr.

| Qué quieres saber | Con qué |
|---|---|
| Cuánto CPU gasta una petición (API y Postgres por separado) | `node cost.mjs` (el cajero); `COST_SET=reports node cost.mjs` (las pantallas de Reportes, el panel de la dueña y los Excel) |
| Si una descarga frena a las cajas | `node export-probe.mjs` (`EXPORT_PATH` para otra descarga) |
| Cuántos cajeros aguanta y qué se rompe primero | `node run-steps.mjs` (k6 por escalones, con el monitor) |
| Darle más ventas a un negocio para medir con más datos | `COST_ONLY=lookup,sale COST_REQUESTS=2600 node cost.mjs` |
| Un reporte en PDF con gráficas | `node report/build-report.mjs <md> <json> <pdf>` |

**En Vultr solo con la autorización explícita de Carlos**, en servidores temporales que él crea
(con su servidor, su llave y su operación), nunca en el de producción: ahí viven los clientes y
el cron de cobros.

Al terminar de medir, **actualiza `privado/capacidad/CAPACIDAD.md`** con lo nuevo (fecha, qué
cambió, antes y después), no el repo.
