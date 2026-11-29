-- F9-RESTO-36 — unir mesas (2026-11-28).
--
-- Carlos: «Y que tal si el cliente quiere juntar dos mesas?». Una mesa se UNE
-- a la cuenta abierta de otra: `joined_to_order_id` apunta a esa cuenta (la
-- principal), y la mesa unida queda ocupada por ella.
--
-- La ocupación es DERIVADA, como todo el estado del salón: una mesa está
-- ocupada si tiene su propia cuenta abierta o si su puntero apunta a una
-- cuenta ABIERTA. Cuando la principal se cierra (la venta) o se cancela, sus
-- mesas unidas quedan libres solas, sin tarea de limpieza ni cambio en el
-- gancho de la venta. Un puntero a una cuenta que ya no está abierta no ocupa
-- nada; el servicio lo limpia cuando estorba (al abrir esa mesa o al unirla
-- otra vez). La mesa unida no se desactiva.
--
-- Borrar una cuenta (nunca se borran; solo por si acaso) suelta el puntero
-- (SET NULL). El índice sirve a «las mesas unidas a esta cuenta» (el detalle,
-- la fusión y separar). La tabla ya tiene su RLS (F9-RESTO-05): la columna
-- nueva la hereda.

ALTER TABLE "restaurant_tables" ADD COLUMN "joined_to_order_id" UUID;

ALTER TABLE "restaurant_tables" ADD CONSTRAINT "restaurant_tables_joined_to_order_id_fkey"
  FOREIGN KEY ("joined_to_order_id") REFERENCES "restaurant_orders"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

CREATE INDEX "restaurant_tables_tenant_id_joined_to_order_id_idx"
  ON "restaurant_tables" ("tenant_id", "joined_to_order_id");
