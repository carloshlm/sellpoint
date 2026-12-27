-- F10-SEC2-30 — un expediente cerrado no cambia (NOM-004), y la base lo cuida.
--
-- El API ya respondía 409 al capturar en un expediente cerrado, pero era la
-- única barrera: con la conexión de la aplicación bastaba un UPDATE para
-- cambiar lo que decía una consulta de hace meses. Mismo criterio que los
-- documentos de inventario (F3-DOC-02) y la bitácora (F10-SEC-01):
--
--  · Lo que se edita mientras está abierto y se sella al cerrar va con
--    TRIGGER, porque la barrera es el estado y no quién escribe: las secciones
--    y el encabezado del expediente.
--  · Lo que NUNCA se borra va por PRIVILEGIO: la aplicación no tiene un solo
--    DELETE sobre expedientes, órdenes ni renglones de orden. Una orden se
--    cancela, no se borra. Las secciones sí conservan el DELETE: guardar una
--    sección vacía en un expediente abierto borra su fila.
--  · Lo que dice una orden ya emitida tampoco cambia, ni con el expediente
--    abierto: es el papel que se llevó el paciente. También por PRIVILEGIO: la
--    aplicación solo puede tocar las columnas con que se cancela.
--
-- Los ENLACES a otras filas (paciente, turno, quién capturó, de qué consulta
-- se heredó) quedan fuera del candado: sus llaves foráneas son ON DELETE SET
-- NULL y perder el enlace no cambia lo que el expediente dice (el nombre, la
-- fecha de nacimiento y el número de turno están copiados en él).
--
-- `purge_tenant()` no se afecta: corre como SECURITY DEFINER y con
-- `session_replication_role = 'replica'`, que apaga los triggers.
--
-- ERRCODE 42501, el mismo que devuelve un REVOKE: para la aplicación, «esto no
-- se toca» es un solo error venga de donde venga.

-- ── Las secciones ─────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.medical_record_section_is_sealed()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  enlaces constant text[] := ARRAY['updated_by', 'source_record_id', 'updated_at'];
BEGIN
  IF TG_OP = 'UPDATE' AND (to_jsonb(NEW) - enlaces) = (to_jsonb(OLD) - enlaces) THEN
    RETURN NEW;
  END IF;
  -- Se miran los DOS expedientes: el que la tenía y el que la recibe. Al
  -- borrar un expediente en cascada la fila padre ya no está, así que no se
  -- encuentra nada y el borrado pasa.
  IF EXISTS (
    SELECT 1 FROM public.medical_clinic_records e
    WHERE e.status = 'closed'
      AND (
        (TG_OP <> 'INSERT' AND e.id = OLD.record_id)
        OR (TG_OP <> 'DELETE' AND e.id = NEW.record_id)
      )
  ) THEN
    RAISE EXCEPTION 'El expediente está cerrado: sus secciones no se agregan, no se cambian ni se borran.'
      USING ERRCODE = '42501';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$$;

COMMENT ON FUNCTION public.medical_record_section_is_sealed() IS
  'F10-SEC2-30: las secciones de un expediente cerrado no cambian (NOM-004). Deja pasar los enlaces (updated_by, source_record_id), que se quedan en NULL al borrar la fila a la que apuntan.';

CREATE TRIGGER medical_clinic_record_sections_sealed
  BEFORE INSERT OR UPDATE OR DELETE ON "medical_clinic_record_sections"
  FOR EACH ROW
  EXECUTE FUNCTION public.medical_record_section_is_sealed();

-- ── El encabezado ─────────────────────────────────────────────────────────
-- Mira OLD.status: abierto → cerrado pasa, y todo lo posterior queda sellado.
-- Sin esto bastaba reabrirlo con un UPDATE para volver a capturar.
CREATE OR REPLACE FUNCTION public.medical_record_is_sealed()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  enlaces constant text[] := ARRAY['patient_customer_id', 'turn_id', 'updated_at'];
BEGIN
  IF OLD.status = 'closed'
    AND (to_jsonb(NEW) - enlaces) IS DISTINCT FROM (to_jsonb(OLD) - enlaces) THEN
    RAISE EXCEPTION 'El expediente % está cerrado: no se reabre ni se modifica.', OLD.folio
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;

COMMENT ON FUNCTION public.medical_record_is_sealed() IS
  'F10-SEC2-30: el encabezado de un expediente cerrado no cambia ni se reabre (NOM-004). Deja pasar los enlaces al paciente y al turno, que se quedan en NULL al borrarlos.';

CREATE TRIGGER medical_clinic_records_sealed
  BEFORE UPDATE ON "medical_clinic_records"
  FOR EACH ROW
  EXECUTE FUNCTION public.medical_record_is_sealed();

-- ── Lo que la aplicación nunca borra ni cambia ──────────────────────────────────────
-- La guarda del IF es la de siempre: en una base recién creada el rol puede no
-- existir todavía.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sellpoint_app') THEN
    REVOKE DELETE ON
      "medical_clinic_records", "medical_clinic_orders", "medical_clinic_order_lines"
      FROM sellpoint_app;
    REVOKE UPDATE ON "medical_clinic_orders", "medical_clinic_order_lines" FROM sellpoint_app;
    GRANT UPDATE ("status", "canceled_at", "canceled_by", "updated_at")
      ON "medical_clinic_orders" TO sellpoint_app;
  END IF;
END
$$;
