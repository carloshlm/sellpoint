# Correo a la DGIS: ¿un sistema de recetas que no pide ningún dato del paciente necesita la certificación NOM-024?

| | |
|---|---|
| **Estado** | 🔴 **PENDIENTE DE ENVIAR** (redactado el 2026-09-26; ajustado el 2026-12-31: el nombre del paciente se escribe a mano en la receta impresa) |
| **Quién lo manda** | Carlos, desde el correo donde quiera recibir la respuesta |
| **Qué destraba** | Activar en producción el módulo «Recetas médicas» (F9-RX) |
| **Contexto** | `IMPLEMENTACION.md`: el módulo F9-RX, F9-CLINIC-NOM024-01 (el trámite y los contactos) y la bitácora del 2026-09-21, del 2026-09-23 y del 2026-12-31 |

**Antes de enviar:**

- La **pregunta 1 es la que importa**: usa la definición de la propia norma (3.49) para que la respuesta no quede a medias.
- La **pregunta 2 es opcional**. Dice dónde está el límite: si contestan que teclear el nombre y la edad solo para imprimirlos no cambia nada, más adelante el médico podría dejar de escribirlos a mano. Si se prefiere no abrir otro tema, se borra.
- La pregunta 3 está porque la guía de la DGIS no menciona el costo del trámite.
- El correo describe el sistema **como quedaría** (está en el plan F9-RX, sin construir): por eso habla en condicional. Si el plan cambia, se ajusta antes de mandarlo.

**Después de enviar:** cambiar el estado de arriba a «Enviado el AAAA-MM-DD» y anotarlo en la bitácora. Cuando llegue la respuesta, pegarla al final de este archivo y anotar en F9-RX-00 qué se decide.

---

**Para:** angel.serrano@salud.gob.mx
**CC:** blanca.pinette@salud.gob.mx
**Asunto:** Consulta sobre si aplica la NOM-024-SSA3-2012 a un sistema que imprime recetas y no captura datos del paciente

---

Buenos días:

Me dirijo a la Dirección General de Información en Salud para solicitar su orientación, por escrito, sobre si un sistema con el alcance que describo abajo requiere la certificación conforme a la NOM-024-SSA3-2012.

Soy Carlos Hernandez Hernandez, persona física, titular y desarrollador de SellPointy (sellpointy.com), un sistema en línea de punto de venta e inventario para negocios pequeños. Un consultorio médico nos pidió usarlo, y antes de ofrecérselo queremos saber si esta forma de uso está dentro del alcance de la norma.

**Lo que el sistema haría en el consultorio:**

1. Elaborar la receta: el médico elige los medicamentos e indica presentación, dosis, vía de administración, frecuencia y duración del tratamiento.
2. Imprimirla con el nombre, el domicilio y la cédula profesional del médico, y la institución que le expidió el título, como piden el artículo 29 del Reglamento de Insumos para la Salud y el artículo 83 de la Ley General de Salud. El nombre del paciente, su edad y las indicaciones generales saldrían como renglones en blanco: el médico los llenaría a mano y firmaría la receta de su puño y letra. El documento válido es el impreso y firmado.
3. Cobrar los medicamentos en la farmacia con el folio de la receta, como cualquier venta del punto de venta.

**El sistema no capturaría ningún dato del paciente:**

- No tendría ningún campo para el nombre, la edad ni otro dato del paciente. Como se escriben a mano en el papel ya impreso, el sistema no los recibiría, no los mostraría y no los guardaría.
- Guardaría solo el folio, la fecha, el médico que prescribe y los medicamentos con su presentación, dosis, vía, frecuencia y duración. Con esa información no se podría saber de qué paciente es la receta.

**Lo que el sistema no haría:**

- No registraría historia clínica, notas de evolución, signos vitales, exploración física ni diagnósticos, ni con el catálogo CIE-10 ni en texto libre, y tampoco en la receta.
- No permitiría consultar las recetas de un paciente.
- No intercambiaría información con otros sistemas ni con la Secretaría de Salud.
- El expediente clínico lo seguiría llevando el médico por su cuenta, fuera de SellPointy, conforme a la NOM-004-SSA3-2012.

En su «Guía rápida para la Certificación» (21 de mayo de 2025) leímos que, si un sistema no registra información de ninguna de las guías de intercambio de información en salud, «es probable que no le sea aplicable la Certificación». Por eso les pregunto:

1. ¿Un sistema con el alcance descrito se considera un Sistema de Información de Registro Electrónico para la Salud, según el numeral 3.49 de la NOM-024-SSA3-2012, y por lo tanto requiere la certificación?
2. ¿Cambiaría la respuesta si el médico tecleara el nombre y la edad del paciente únicamente para que salgan impresos, sin que se envíen a nuestros servidores ni se guarden en ninguna base de datos?
3. Si la certificación sí aplicara, ¿qué guías de intercambio de información corresponderían, y el trámite tiene algún costo?

Les agradecería su respuesta por este medio. Quedo a sus órdenes para cualquier dato adicional que necesiten.

Atentamente,

Carlos Hernandez Hernandez
SellPointy · sellpointy.com

---

## Respuesta de la DGIS

*(Todavía no hay.)*
