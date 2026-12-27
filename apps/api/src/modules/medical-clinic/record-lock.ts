import type { Prisma } from "../../generated/prisma/client";

/**
 * F10-SEC2-30 — toma la fila del expediente hasta el fin de la transacción.
 *
 * Quien captura en un expediente (guardar una sección, emitir una orden) lo
 * llama ANTES de leer si sigue abierto. Sin el candado, un cierre que se
 * confirmaba entre la lectura y la escritura dejaba la captura guardada
 * DESPUÉS del cierre. Con él los dos se forman: si el cierre va primero, la
 * lectura que sigue ya lo ve cerrado; si va después, espera a que la captura
 * termine.
 *
 * No dice nada de si existe: eso lo responde la lectura que viene después.
 */
export async function lockRecord(
  tx: Prisma.TransactionClient,
  tenantId: string,
  recordId: string,
): Promise<void> {
  await tx.$queryRaw`
    SELECT id FROM medical_clinic_records
     WHERE id = ${recordId}::uuid AND tenant_id = ${tenantId}::uuid
       FOR UPDATE`;
}
