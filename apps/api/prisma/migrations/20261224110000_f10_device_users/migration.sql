-- F10-PASSKEY-07 (2026-12-24): en un equipo autorizado pueden entrar todos o
-- solo las personas que elija el administrador.
--
-- Aditiva: una columna con valor por omisión y una tabla nueva. Los equipos que
-- ya existen siguen valiendo para todos, y la API anterior no las conoce ni las
-- necesita durante el despliegue.

-- La marca va aparte de la lista: si a un equipo limitado se le acabaran las
-- personas, no se abre para todos.
ALTER TABLE "trusted_devices" ADD COLUMN "limited_to_users" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "trusted_device_users" (
    "device_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,

    CONSTRAINT "trusted_device_users_pkey" PRIMARY KEY ("device_id", "user_id")
);

-- CreateIndex
CREATE INDEX "trusted_device_users_user_id_idx" ON "trusted_device_users"("user_id");
CREATE INDEX "trusted_device_users_tenant_id_idx" ON "trusted_device_users"("tenant_id");

-- AddForeignKey
ALTER TABLE "trusted_device_users" ADD CONSTRAINT "trusted_device_users_device_id_fkey" FOREIGN KEY ("device_id") REFERENCES "trusted_devices"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "trusted_device_users" ADD CONSTRAINT "trusted_device_users_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "trusted_device_users" ADD CONSTRAINT "trusted_device_users_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ── RLS canónica: ENABLE + FORCE + tenant_isolation ───────────────────────
ALTER TABLE "trusted_device_users" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "trusted_device_users" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "trusted_device_users"
  FOR ALL
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
