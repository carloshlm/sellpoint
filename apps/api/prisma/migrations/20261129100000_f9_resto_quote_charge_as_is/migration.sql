-- F9-RESTO-37 — la cotización que se cobra tal cual (2026-11-28).
--
-- Carlos: «creo que al cobrar la cuenta de una mesa ya no debería dejar
-- agregar productos». La caja no distingue una cotización del mostrador de
-- una de módulo, y un renglón quitado en la caja quedaba como cobrado en el
-- módulo. La marca es GENÉRICA, del núcleo: la pone el módulo que crea la
-- cotización (el restaurante, en cada cuenta a pagar) y la caja la obedece
-- sin saber de qué módulo vino (ley 16). Con ella, la venta trae exactamente
-- los renglones de la cotización y ningún descuento (F9-RESTO-39); lo que
-- sobra o falta se corrige en su origen.
--
-- La cotización de caja nace en `false` (`POST /pos/quotes` no la acepta) y
-- el consultorio tampoco la pone: en una farmacia se suman medicinas a la
-- consulta en el mismo ticket.
--
-- ADITIVA y sin backfill (invariante 5 del bloque 6): las cuentas a pagar
-- pendientes al desplegar se cobran como hoy hasta que se rehagan. La tabla
-- ya tiene su RLS (F4-QUOTE-01): la columna nueva la hereda.

ALTER TABLE "quotes" ADD COLUMN "charge_as_is" BOOLEAN NOT NULL DEFAULT false;
