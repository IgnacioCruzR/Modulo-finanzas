-- Reversa exclusivamente en desarrollo y sin recepciones procesadas.
BEGIN;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM finanzas.evento_recibido) OR EXISTS (SELECT 1 FROM finanzas.procesamiento_externo) THEN
    RAISE EXCEPTION 'No se puede eliminar la trazabilidad de eventos aceptados';
  END IF;
END $$;
DROP TABLE finanzas.evento_recibido;
DROP TABLE finanzas.procesamiento_externo;
COMMIT;
