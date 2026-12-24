-- F10-SESS (2026-12-24): desde dónde se abrió o se renovó cada sesión, para
-- reconocer la que se quiere cerrar.
--
-- Aditiva: dos columnas que admiten NULL. Las sesiones de antes, y las que abra
-- la API anterior durante el despliegue, salen sin estos datos hasta que se
-- renuevan (quince minutos).
ALTER TABLE "refresh_tokens" ADD COLUMN "user_agent" VARCHAR(512);
ALTER TABLE "refresh_tokens" ADD COLUMN "ip" VARCHAR(45);
