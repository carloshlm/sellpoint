-- F10-CASHREASON-09 — las entradas ganan los espejos de los traslados (2026-11-29).
--
-- Un traslado cambia el dinero de lugar y sigue siendo del negocio. Si el
-- efectivo puede salir a la caja fuerte o llevárselo el dueño, también puede
-- volver de la caja fuerte o ponerlo el dueño: «De la caja fuerte» y
-- «Aportación del dueño» son traslados, no motivos del negocio, y van en la
-- lista fija (decisión 8). El enum `CashMovementReason` no cambia: una entrada
-- acepta ahora `safe` y `owner`, como un retiro.
--
-- ADITIVA: el CHECK se recrea más permisivo; todo lo que existe lo cumple.

ALTER TABLE "cash_movements" DROP CONSTRAINT "cash_movements_reason_matches_type";
ALTER TABLE "cash_movements" ADD CONSTRAINT "cash_movements_reason_matches_type"
  CHECK (
    ("type" = 'in'  AND "reason" IN ('change_fund', 'safe', 'owner', 'other'))
    OR ("type" = 'out' AND "reason" IN ('safe', 'bank_deposit', 'owner', 'other'))
  );
