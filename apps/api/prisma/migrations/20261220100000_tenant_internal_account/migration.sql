-- Cuenta interna (Carlos, 2026-12-20): el negocio donde vive el usuario del
-- backoffice no vence, no recibe correos de cobro y no cuenta como cliente.
--
-- Vive en `tenants` y no en `tenant_subscriptions` a propósito: el CHECK
-- `tenant_subscriptions_status_coherent` no admite una suscripción activa sin
-- vencimiento, y la suscripción guardada sigue siendo la verdad del cobro. Al
-- quitar la marca, el negocio vuelve exactamente a la suscripción que tenía.
--
-- Aditiva: el API anterior no conoce las columnas y escribe `tenants` sin
-- ellas; el DEFAULT y los NULL las dejan coherentes. El CHECK ata la marca a
-- su motivo y su fecha, como `tenants_suspended_coherent`.
ALTER TABLE tenants
  ADD COLUMN is_internal        BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN internal_reason    VARCHAR(300) NULL,
  ADD COLUMN internal_marked_at TIMESTAMPTZ NULL,
  ADD COLUMN internal_marked_by UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  ADD CONSTRAINT tenants_internal_coherent
    CHECK (
      (is_internal AND internal_reason IS NOT NULL AND internal_marked_at IS NOT NULL)
      OR (NOT is_internal AND internal_reason IS NULL AND internal_marked_at IS NULL
          AND internal_marked_by IS NULL)
    );

COMMENT ON COLUMN tenants.is_internal IS
  'Cuenta interna: sin vencimiento, sin correos de cobro y fuera del MRR. Solo la pone un administrador de plataforma, con motivo.';
