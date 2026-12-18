-- Cancelar una venta en efectivo de un turno ya cerrado (2026-12-17).
--
-- El efectivo de esa devolución sale del turno ABIERTO de quien cancela, como
-- un retiro con su propio motivo: «Devolución de venta». El turno cerrado se
-- queda con el cuadre con el que cerró.
--
-- Va sola en su migración: Postgres no deja usar un valor de enum en la misma
-- transacción en que se agrega, y la migración siguiente lo usa en un CHECK.
--
-- ADITIVA: ninguna fila cambia; la API anterior nunca escribe este valor.

ALTER TYPE "CashMovementReason" ADD VALUE IF NOT EXISTS 'sale_refund';
