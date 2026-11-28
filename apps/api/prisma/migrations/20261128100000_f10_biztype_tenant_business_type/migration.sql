-- F10-BIZTYPE-02 — el tipo de negocio (el giro), un dato del PERFIL del
-- negocio como su país (2026-11-28).
--
-- Guarda un código de la lista general de `packages/shared/src/business-types.ts`
-- (`restaurant`, `cafe`, `pharmacy`… `other`). Sin CHECK con la lista, a
-- propósito: los tipos son código, como `MODULE_KEYS`; un valor guardado que
-- ya no esté en la lista se lee como «sin tipo», con aviso en el log.
--
-- `template_choice` se queda para lo que se reservó en F1 (la plantilla de
-- campos): el tipo dice qué ES el negocio; la plantilla, qué campos aceptó.
--
-- La migración es ADITIVA: una columna opcional que nace vacía y sin
-- backfill. Los negocios que ya existen quedan sin tipo y lo eligen en Mi
-- perfil cuando quieran; sin tipo, el producto se comporta igual que hoy.
-- `tenants` ya tiene su RLS; una columna nueva no la cambia.

ALTER TABLE "tenants" ADD COLUMN "business_type" VARCHAR(32);
