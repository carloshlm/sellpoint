-- F10-PASSKEY-06 (Carlos, 2026-12-24): el administrador elige cuántas passkeys
-- puede tener cada usuario, de 1 a 5. Sin elegir nada, 5.
--
-- Aditiva y con valor por omisión: la API anterior sigue creando y editando
-- usuarios sin conocerla durante el despliegue. A quien ya tenga más de 5 no se
-- le quita ninguna: solo no puede agregar otra.
ALTER TABLE "users" ADD COLUMN "max_passkeys" SMALLINT NOT NULL DEFAULT 5;
ALTER TABLE "users" ADD CONSTRAINT "users_max_passkeys_check" CHECK ("max_passkeys" BETWEEN 1 AND 5);
