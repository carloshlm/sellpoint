-- F10-TIPCALC — el ajuste del negocio «Calculadora de propina en el cobro».
--
-- Carlos (2026-12-01): «el sistema no debería registrar propinas». La propina
-- no es dinero del negocio: se reparte entre quienes atienden. Este ajuste
-- solo enciende, en el cobro, una calculadora que dice cuánto cambio dar
-- cuando la propina se da en efectivo. Nada de lo que calcula se guarda: ni la
-- venta, ni el ticket, ni el corte cambian. Molde: `uses_purchase_orders`.
--
-- Nace apagado (una farmacia nunca ve propinas), así que no hay backfill.
ALTER TABLE "tenants" ADD COLUMN "shows_tip_calculator" BOOLEAN NOT NULL DEFAULT false;
