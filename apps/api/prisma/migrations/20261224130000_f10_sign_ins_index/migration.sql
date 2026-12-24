-- F10-SIGNINS: «Inicios de sesión» lee solo los intentos de entrar, que son unos
-- cuantos entre todo lo que se registra. Con este índice no recorre el resto.
CREATE INDEX "audit_logs_sign_ins_idx" ON "audit_logs" ("tenant_id", "created_at" DESC)
  WHERE "action" LIKE 'auth.login.%';
