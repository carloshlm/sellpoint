-- F10-SEC2-19 — un aviso de cobro que no salió se vuelve a intentar.
--
-- `sent_at` en NULL significa «el correo no salió, reintentar». Se conserva el
-- DEFAULT: el aviso nace marcado (el cron lo reclama al insertarlo) y, durante
-- el despliegue, la API vieja sigue insertando con la marca como siempre.
ALTER TABLE "billing_notifications" ALTER COLUMN "sent_at" DROP NOT NULL;
