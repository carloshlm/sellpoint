-- F10-PASSKEY-03 (2026-12-22): el administrador le exige una passkey a una
-- persona. Quien no tenga la registra al entrar, antes de abrir la sesión.
--
-- Aditiva y con valor por omisión: la API anterior sigue creando y editando
-- usuarios sin conocerla durante el despliegue, y nadie queda obligado.
ALTER TABLE "users" ADD COLUMN "passkey_required" BOOLEAN NOT NULL DEFAULT false;
