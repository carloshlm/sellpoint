-- F10-PASSKEY-05 (2026-12-22): equipos autorizados. Un administrador limita a
-- una persona a entrar solo desde los equipos que él aprobó.
--
-- Aditiva: una tabla nueva, una columna con valor por omisión y otra que admite
-- NULL. La API anterior sigue creando usuarios y sesiones sin conocerlas
-- durante el despliegue, y nadie queda limitado.

ALTER TABLE "users" ADD COLUMN "trusted_device_required" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "trusted_devices" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "status" VARCHAR(16) NOT NULL,
    "name" VARCHAR(60),
    "code" CHAR(4),
    "series_hash" TEXT NOT NULL,
    "secret_hash" TEXT NOT NULL,
    "previous_secret_hash" TEXT,
    "rotated_at" TIMESTAMPTZ(6) NOT NULL,
    "user_agent" VARCHAR(512),
    "requested_by_id" UUID,
    "authorized_by_id" UUID,
    "authorized_at" TIMESTAMPTZ(6),
    "last_used_by_id" UUID,
    "last_used_at" TIMESTAMPTZ(6),
    "expires_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "trusted_devices_pkey" PRIMARY KEY ("id"),
    -- Una solicitud lleva código y vence; un equipo autorizado lleva nombre y no.
    CONSTRAINT "trusted_devices_status_check" CHECK (
      ("status" = 'pending' AND "code" IS NOT NULL AND "expires_at" IS NOT NULL
        AND "name" IS NULL AND "authorized_at" IS NULL)
      OR
      ("status" = 'active' AND "code" IS NULL AND "expires_at" IS NULL
        AND "name" IS NOT NULL AND "authorized_at" IS NOT NULL)
    )
);

-- Desde qué equipo se abrió o se renovó la sesión. NULL = uno sin autorizar.
ALTER TABLE "refresh_tokens" ADD COLUMN "device_id" UUID;

-- CreateIndex
CREATE UNIQUE INDEX "trusted_devices_series_hash_key" ON "trusted_devices"("series_hash");
CREATE INDEX "trusted_devices_tenant_id_idx" ON "trusted_devices"("tenant_id");
CREATE INDEX "refresh_tokens_device_id_idx" ON "refresh_tokens"("device_id");

-- AddForeignKey
ALTER TABLE "trusted_devices" ADD CONSTRAINT "trusted_devices_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "trusted_devices" ADD CONSTRAINT "trusted_devices_requested_by_id_fkey" FOREIGN KEY ("requested_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "trusted_devices" ADD CONSTRAINT "trusted_devices_authorized_by_id_fkey" FOREIGN KEY ("authorized_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "trusted_devices" ADD CONSTRAINT "trusted_devices_last_used_by_id_fkey" FOREIGN KEY ("last_used_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "refresh_tokens" ADD CONSTRAINT "refresh_tokens_device_id_fkey" FOREIGN KEY ("device_id") REFERENCES "trusted_devices"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ── RLS canónica: ENABLE + FORCE + tenant_isolation ───────────────────────
-- Se lee siempre después de la contraseña o de la sesión: el negocio ya se conoce.
ALTER TABLE "trusted_devices" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "trusted_devices" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "trusted_devices"
  FOR ALL
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
