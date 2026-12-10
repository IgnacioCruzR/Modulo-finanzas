-- Integración local con RRHH. Solo esquema finanzas; aplicar inicialmente en QA.
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $$ BEGIN
  IF to_regclass('finanzas.evento_recibido') IS NULL THEN RAISE EXCEPTION 'Aplicar 13_idempotencia.sql antes de 14_integracion_rrhh.sql'; END IF;
END $$;
CREATE TEMP TABLE rrhh_antes ON COMMIT DROP AS
SELECT (SELECT saldo_actual FROM finanzas.v_saldo_caja) AS saldo,
       (SELECT md5(COALESCE(jsonb_agg(to_jsonb(o) ORDER BY id_operacion)::text,'')) FROM finanzas.operacion_financiera o) AS historial;

CREATE TABLE finanzas.remuneracion_rrhh (
  id_remuneracion BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  id_liquidacion BIGINT NOT NULL UNIQUE CHECK (id_liquidacion>0),
  id_empleado BIGINT NOT NULL CHECK (id_empleado>0),
  id_contrato BIGINT NOT NULL CHECK (id_contrato>0),
  periodo VARCHAR(7) NOT NULL CHECK (periodo ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  monto_liquido NUMERIC(10,2) NOT NULL CHECK (monto_liquido>0),
  fecha_programada_pago DATE NOT NULL,
  fuente JSONB NOT NULL CHECK (jsonb_typeof(fuente)='object'),
  fecha_recepcion TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TRIGGER proteger_remuneracion BEFORE UPDATE OR DELETE ON finanzas.remuneracion_rrhh
FOR EACH ROW EXECUTE FUNCTION finanzas.registro_inmutable();
ALTER TABLE finanzas.operacion_financiera ADD COLUMN id_remuneracion BIGINT
  REFERENCES finanzas.remuneracion_rrhh(id_remuneracion);
CREATE UNIQUE INDEX uq_operacion_remuneracion ON finanzas.operacion_financiera(id_remuneracion);
ALTER TABLE finanzas.operacion_financiera DROP CONSTRAINT ck_operacion_origen;
ALTER TABLE finanzas.operacion_financiera ADD CONSTRAINT ck_operacion_origen
  CHECK (num_nonnulls(id_cxc,id_cxp,id_reembolso,id_remuneracion)=1);
CREATE TABLE finanzas.autorizacion_rrhh (
  id_autorizacion BIGINT PRIMARY KEY REFERENCES finanzas.autorizacion_financiera(id_autorizacion),
  id_empleado_rrhh BIGINT NOT NULL CHECK (id_empleado_rrhh>0),
  rol VARCHAR(40) NOT NULL CHECK (rol='JEFE_FINANZAS'),
  fecha_verificacion TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TRIGGER proteger_evidencia_rrhh BEFORE UPDATE OR DELETE ON finanzas.autorizacion_rrhh
FOR EACH ROW EXECUTE FUNCTION finanzas.registro_inmutable();

-- La función central ya ejecuta un egreso sin cuenta para este cuarto origen.
-- Estos triggers añaden monto íntegro, calendario y protección del nuevo vínculo.
CREATE FUNCTION finanzas.validar_operacion_rrhh() RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE r finanzas.remuneracion_rrhh%ROWTYPE;
BEGIN
  IF TG_OP='UPDATE' AND NEW.id_remuneracion IS DISTINCT FROM OLD.id_remuneracion THEN
    RAISE EXCEPTION 'No se puede modificar el origen de remuneración';
  END IF;
  IF NEW.id_remuneracion IS NULL THEN RETURN NEW; END IF;
  SELECT * INTO r FROM finanzas.remuneracion_rrhh WHERE id_remuneracion=NEW.id_remuneracion;
  IF NOT FOUND THEN RAISE EXCEPTION 'Remuneración inexistente' USING ERRCODE='23503'; END IF;
  IF NEW.monto<>r.monto_liquido THEN RAISE EXCEPTION 'La remuneración requiere el monto completo'; END IF;
  IF NEW.estado='ejecutada' AND r.fecha_programada_pago>(CURRENT_TIMESTAMP AT TIME ZONE 'America/Santiago')::date THEN
    RAISE EXCEPTION 'La fecha programada de pago todavía no está habilitada';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER validar_operacion_rrhh BEFORE INSERT OR UPDATE ON finanzas.operacion_financiera
FOR EACH ROW EXECUTE FUNCTION finanzas.validar_operacion_rrhh();
CREATE FUNCTION finanzas.validar_autorizacion_rrhh() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM finanzas.operacion_financiera o
    JOIN finanzas.autorizacion_financiera a USING(id_operacion)
    WHERE o.id_operacion=NEW.id_operacion AND o.id_remuneracion IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM finanzas.autorizacion_rrhh e WHERE e.id_autorizacion=a.id_autorizacion)) THEN
    RAISE EXCEPTION 'La remuneración requiere evidencia del autorizador RRHH' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER evidencia_autorizacion_rrhh AFTER INSERT ON finanzas.autorizacion_financiera
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION finanzas.validar_autorizacion_rrhh();

ALTER TABLE finanzas.procesamiento_externo DROP CONSTRAINT procesamiento_externo_emisor_check;
ALTER TABLE finanzas.procesamiento_externo ADD CONSTRAINT procesamiento_externo_emisor_check
  CHECK (emisor IN ('compras','ecommerce','postventa','rrhh'));
ALTER TABLE finanzas.evento_outbox DROP CONSTRAINT ck_evento_destinatario;
ALTER TABLE finanzas.evento_outbox ADD CONSTRAINT ck_evento_destinatario
  CHECK (destinatario IN ('compras','ventas','postventa','rrhh'));

-- Conserva exactamente el contrato y el resultado de todos los otros orígenes.
ALTER FUNCTION finanzas.datos_resultado_pago(BIGINT,TEXT) RENAME TO datos_resultado_pago_pre_rrhh;
CREATE FUNCTION finanzas.datos_resultado_pago(p_id BIGINT,p_estado TEXT) RETURNS JSONB
LANGUAGE sql STABLE AS $$
  SELECT finanzas.datos_resultado_pago_pre_rrhh(p_id,p_estado) ||
    CASE WHEN r.id_remuneracion IS NULL THEN '{}'::jsonb ELSE jsonb_build_object(
      'origen','remuneracion',
      'referencias',jsonb_build_object('id_remuneracion',r.id_remuneracion::text,
        'id_liquidacion',r.id_liquidacion::text,'id_empleado',r.id_empleado::text,'id_contrato',r.id_contrato::text),
      'remuneracion',jsonb_build_object('period',r.periodo,'scheduledPaymentDate',r.fecha_programada_pago,
        'financialOperationId',o.id_operacion::text,
        'financialAuthorizationStatus',CASE p_estado WHEN 'ejecutada' THEN 'autorizada' ELSE p_estado END,
        'registeredAmount',CASE WHEN p_estado='ejecutada' THEN o.monto::text ELSE '0.00' END,
        'paymentExecutionDate',CASE WHEN p_estado='ejecutada' THEN o.fecha_ejecucion END,
        'financialMovementId',CASE WHEN p_estado='ejecutada' THEN m.id_mov_fin::text END,
        'rejectionReason',CASE WHEN p_estado='rechazada' THEN a.observacion END,
        'bankConfirmation','no_integrada','paidAmount',NULL),
      'autorizador_rrhh',CASE WHEN p_estado='pendiente' OR e.id_autorizacion IS NULL THEN NULL
        ELSE jsonb_build_object('employeeId',e.id_empleado_rrhh::text,'role',e.rol,'verifiedAt',e.fecha_verificacion) END)
    END
  FROM finanzas.operacion_financiera o
  LEFT JOIN finanzas.remuneracion_rrhh r USING(id_remuneracion)
  LEFT JOIN finanzas.autorizacion_financiera a USING(id_operacion)
  LEFT JOIN finanzas.autorizacion_rrhh e USING(id_autorizacion)
  LEFT JOIN finanzas.movimiento_financiero m ON m.id_operacion=o.id_operacion
  WHERE o.id_operacion=p_id
$$;
CREATE OR REPLACE FUNCTION finanzas.registrar_evento_operacion() RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE v_tipo TEXT; v_estado TEXT;
BEGIN
  IF TG_OP='INSERT' THEN v_tipo:='pago.solicitado'; v_estado:='pendiente';
  ELSIF NEW.estado='ejecutada' THEN v_tipo:='pago.ejecutado'; v_estado:='ejecutada';
  ELSIF NEW.estado='rechazada' THEN v_tipo:='pago.rechazado'; v_estado:='rechazada';
  ELSE RETURN NULL; END IF;
  INSERT INTO finanzas.evento_outbox(tipo_evento,agregado_id,destinatario,payload)
  VALUES(v_tipo,NEW.id_operacion,
    CASE WHEN NEW.id_remuneracion IS NOT NULL THEN 'rrhh' WHEN NEW.id_cxc IS NOT NULL THEN 'ventas'
      WHEN NEW.id_cxp IS NOT NULL THEN 'compras' ELSE 'postventa' END,
    finanzas.datos_resultado_pago(NEW.id_operacion,v_estado))
  ON CONFLICT ON CONSTRAINT uq_evento_transicion DO NOTHING;
  RETURN NULL;
END $$;
DO $$ BEGIN
  IF (SELECT saldo_actual FROM finanzas.v_saldo_caja) IS DISTINCT FROM (SELECT saldo FROM rrhh_antes)
    OR (SELECT md5(COALESCE(jsonb_agg(to_jsonb(o)-'id_remuneracion' ORDER BY id_operacion)::text,'')) FROM finanzas.operacion_financiera o)
      IS DISTINCT FROM (SELECT historial FROM rrhh_antes) THEN
    RAISE EXCEPTION 'La migración cambió el historial o la caja';
  END IF;
END $$;
COMMIT;
