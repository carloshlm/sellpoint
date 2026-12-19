-- Asignar lote a lo que quedó «Sin lote» (2026-12-19), parte 1.
--
-- El motivo nuevo del kardex: `lot_assignment`. Las piezas que entraron antes
-- de prender el control por lote se etiquetan con su lote y su caducidad: el
-- saldo sin lote baja y el del lote sube, con el total del almacén igual.
--
-- Va SOLO en esta migración porque Postgres no deja usar un valor de enum en
-- la misma transacción que lo agrega; el CHECK que lo menciona vive en la
-- parte 2. ADITIVA: el API anterior nunca escribe este valor.

ALTER TYPE "MovementReason" ADD VALUE IF NOT EXISTS 'lot_assignment';
