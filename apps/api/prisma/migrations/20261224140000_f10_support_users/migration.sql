-- F10-SIGNINS-02 (Carlos, 2026-12-24): el usuario con el que SellPointy entra a
-- dar soporte no sale en los «Inicios de sesión» que ve el negocio.
--
-- Aditiva y con valor por omisión: la API anterior sigue creando usuarios sin
-- conocerla durante el despliegue, y nadie es de soporte hasta que se marca
-- desde el backoffice.
ALTER TABLE "users" ADD COLUMN "is_support" BOOLEAN NOT NULL DEFAULT false;
