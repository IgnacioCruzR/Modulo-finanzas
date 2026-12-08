BEGIN;
SET LOCAL lock_timeout = '10s';
LOCK TABLE finanzas.operacion_financiera IN ACCESS EXCLUSIVE MODE;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM finanzas.operacion_financiera WHERE id_cobro_origen IS NOT NULL) THEN
    RAISE EXCEPTION 'Hay reembolsos vinculados. La reversa perdería su trazabilidad e idempotencia';
  END IF;
END $$;

DROP TRIGGER validar_reembolso_vinculado ON finanzas.operacion_financiera;
DROP FUNCTION finanzas.validar_reembolso_vinculado();
DROP INDEX finanzas.ix_operacion_cobro_reembolsado;
DROP INDEX finanzas.uq_operacion_reembolso;
ALTER TABLE finanzas.operacion_financiera DROP CONSTRAINT ck_operacion_reembolso_vinculado,
  DROP COLUMN id_cobro_origen, DROP COLUMN huella_reembolso;

COMMIT;
