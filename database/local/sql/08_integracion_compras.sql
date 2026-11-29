-- 08 · Integración con Compras: facturas validadas, solicitudes de pago y Outbox.
-- Migración incremental y aditiva sobre el modelo central (06). No modifica ni
-- borra filas existentes, no cambia el saldo de caja ni las funciones de 06.
--
-- Agrega:
--   finanzas.factura_proveedor  Facturas recibidas desde Compras ya validadas.
--   finanzas.solicitud_pago     Vínculo idempotente entre una solicitud externa,
--                               la operación financiera y (opcional) la factura.
--   finanzas.evento_outbox      Notificaciones pendientes de publicar, escritas en
--                               la misma transacción que el cambio de estado.
-- y una restricción UNIQUE(id_cxp,id_oc) en cuenta_pagar para la FK compuesta.
--
-- Aplicar una sola vez, después de 06. Respaldar antes. Reversa: 08_integracion_compras.down.sql.
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$ BEGIN
  IF to_regclass('finanzas.operacion_financiera') IS NULL THEN
    RAISE EXCEPTION 'Falta el modelo central: aplicar 06_modelo_central.sql antes de 08';
  END IF;
  IF to_regclass('finanzas.factura_proveedor') IS NOT NULL
    OR to_regclass('finanzas.solicitud_pago') IS NOT NULL
    OR to_regclass('finanzas.evento_outbox') IS NOT NULL THEN
    RAISE EXCEPTION '08_integracion_compras.sql ya fue aplicada: no repetir';
  END IF;
END $$;

-- Saldo de caja e historial antes de migrar: la migración no debe alterarlos.
CREATE TEMP TABLE saldo_antes_08 ON COMMIT DROP AS SELECT saldo_actual FROM finanzas.v_saldo_caja;
CREATE TEMP TABLE conteo_antes_08 ON COMMIT DROP AS
  SELECT (SELECT count(*) FROM finanzas.operacion_financiera) AS operaciones,
         (SELECT count(*) FROM finanzas.movimiento_financiero) AS movimientos;

-- ---------------------------------------------------------------------------
-- 1. Facturas de proveedor validadas por Compras
-- ---------------------------------------------------------------------------
-- La FK compuesta garantiza que id_oc de la factura sea el de su cuenta por pagar.
ALTER TABLE finanzas.cuenta_pagar ADD CONSTRAINT uq_cxp_id_oc UNIQUE (id_cxp, id_oc);

CREATE TABLE finanzas.factura_proveedor (
  id_factura          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  id_factura_compras  BIGINT NOT NULL,                -- ID de la factura en Compras (clave de idempotencia)
  id_cxp              BIGINT NOT NULL,
  id_oc               BIGINT NOT NULL,                -- referencia lógica a Compras
  id_proveedor        BIGINT NOT NULL,                -- referencia lógica al proveedor en Compras
  rut_proveedor       VARCHAR(10) NOT NULL,           -- sin puntos, con guion y DV en mayúscula
  tipo_dte            SMALLINT NOT NULL DEFAULT 33,   -- 33 afecta, 34 exenta (SII)
  folio               BIGINT NOT NULL,
  monto_neto          NUMERIC(15,2) NOT NULL,
  monto_exento        NUMERIC(15,2) NOT NULL DEFAULT 0,
  monto_iva           NUMERIC(15,2) NOT NULL,
  monto_total         NUMERIC(15,2) NOT NULL,
  moneda              CHAR(3) NOT NULL DEFAULT 'CLP',
  fecha_emision       DATE NOT NULL,
  fecha_vencimiento   DATE,
  fecha_validacion    TIMESTAMPTZ NOT NULL,           -- cuándo Compras la validó
  id_validador        BIGINT NOT NULL,                -- usuario de Compras que validó
  fecha_recepcion     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_factura_compras UNIQUE (id_factura_compras),
  CONSTRAINT uq_factura_documento UNIQUE (rut_proveedor, tipo_dte, folio),
  CONSTRAINT factura_cxp_oc_fkey FOREIGN KEY (id_cxp, id_oc) REFERENCES finanzas.cuenta_pagar (id_cxp, id_oc),
  CONSTRAINT ck_factura_ids CHECK (id_factura_compras > 0 AND id_oc > 0 AND id_proveedor > 0 AND id_validador > 0 AND folio > 0),
  CONSTRAINT ck_factura_rut CHECK (rut_proveedor ~ '^[1-9][0-9]{0,7}-[0-9K]$'),
  CONSTRAINT ck_factura_tipo CHECK (tipo_dte IN (33, 34)),
  CONSTRAINT ck_factura_moneda CHECK (moneda = 'CLP'),
  CONSTRAINT ck_factura_no_negativos CHECK (monto_neto >= 0 AND monto_exento >= 0 AND monto_iva >= 0 AND monto_total > 0),
  CONSTRAINT ck_factura_suma CHECK (monto_neto + monto_exento + monto_iva = monto_total),
  CONSTRAINT ck_factura_exenta CHECK (tipo_dte <> 34 OR (monto_neto = 0 AND monto_iva = 0)),
  CONSTRAINT ck_factura_fechas CHECK (fecha_vencimiento IS NULL OR fecha_vencimiento >= fecha_emision),
  CONSTRAINT ck_factura_validacion CHECK (fecha_validacion::date >= fecha_emision)
);
CREATE INDEX ix_factura_cxp ON finanzas.factura_proveedor (id_cxp);
CREATE INDEX ix_factura_proveedor ON finanzas.factura_proveedor (id_proveedor);
COMMENT ON TABLE finanzas.factura_proveedor IS 'Facturas de proveedor validadas por Compras. Inmutables; su saldo se calcula desde solicitud_pago.';

-- La suma de facturas de una OC no puede superar el total de su cuenta por pagar.
CREATE FUNCTION finanzas.validar_factura_proveedor() RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE c RECORD; v_facturado NUMERIC;
BEGIN
  SELECT monto_total, estado INTO c FROM finanzas.cuenta_pagar WHERE id_cxp = NEW.id_cxp FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Cuenta por pagar inexistente' USING ERRCODE = '23503'; END IF;
  IF c.estado = 'anulada' THEN RAISE EXCEPTION 'La obligación de la orden de compra está anulada'; END IF;
  SELECT COALESCE(SUM(monto_total), 0) INTO v_facturado FROM finanzas.factura_proveedor WHERE id_cxp = NEW.id_cxp;
  IF v_facturado + NEW.monto_total > c.monto_total THEN
    RAISE EXCEPTION 'Las facturas superan el total de la obligación de la orden de compra';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER validar_factura BEFORE INSERT ON finanzas.factura_proveedor
  FOR EACH ROW EXECUTE FUNCTION finanzas.validar_factura_proveedor();

-- ---------------------------------------------------------------------------
-- 2. Solicitudes de pago recibidas desde otros módulos
-- ---------------------------------------------------------------------------
CREATE TABLE finanzas.solicitud_pago (
  id_solicitud        BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  id_operacion        BIGINT NOT NULL,
  modulo_origen       VARCHAR(20) NOT NULL,
  referencia_externa  VARCHAR(64) NOT NULL,           -- ID de la solicitud en el módulo origen (idempotencia)
  id_factura          BIGINT,
  id_solicitante      BIGINT,                         -- usuario del módulo origen, referencia lógica
  fecha_registro      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_solicitud_operacion UNIQUE (id_operacion),
  CONSTRAINT uq_solicitud_referencia UNIQUE (modulo_origen, referencia_externa),
  CONSTRAINT solicitud_operacion_fkey FOREIGN KEY (id_operacion) REFERENCES finanzas.operacion_financiera (id_operacion),
  CONSTRAINT solicitud_factura_fkey FOREIGN KEY (id_factura) REFERENCES finanzas.factura_proveedor (id_factura),
  CONSTRAINT ck_solicitud_modulo CHECK (modulo_origen IN ('compras', 'ventas', 'postventa')),
  CONSTRAINT ck_solicitud_referencia CHECK (referencia_externa ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$'),
  CONSTRAINT ck_solicitud_solicitante CHECK (id_solicitante IS NULL OR id_solicitante > 0),
  CONSTRAINT ck_solicitud_factura_compras CHECK (id_factura IS NULL OR modulo_origen = 'compras')
);
CREATE INDEX ix_solicitud_factura ON finanzas.solicitud_pago (id_factura) WHERE id_factura IS NOT NULL;

-- Regla de negocio en la base: la operación está pendiente, coincide con la
-- factura y la suma de solicitudes vigentes (pendientes + ejecutadas) no supera
-- el total de la factura. Las rechazadas liberan saldo.
CREATE FUNCTION finanzas.validar_solicitud_pago() RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE o finanzas.operacion_financiera%ROWTYPE; f RECORD; v_comprometido NUMERIC;
BEGIN
  SELECT * INTO o FROM finanzas.operacion_financiera WHERE id_operacion = NEW.id_operacion;
  IF NOT FOUND THEN RAISE EXCEPTION 'Operación inexistente' USING ERRCODE = '23503'; END IF;
  IF o.estado <> 'pendiente' THEN RAISE EXCEPTION 'Solo se registra una solicitud sobre una operación pendiente'; END IF;
  IF NEW.modulo_origen = 'compras' AND o.id_cxp IS NULL THEN RAISE EXCEPTION 'Una solicitud de Compras debe pagar una cuenta por pagar'; END IF;
  IF NEW.modulo_origen = 'ventas' AND o.id_cxc IS NULL THEN RAISE EXCEPTION 'Una solicitud de Ventas debe cobrar una cuenta por cobrar'; END IF;
  IF NEW.modulo_origen = 'postventa' AND o.id_reembolso IS NULL THEN RAISE EXCEPTION 'Una solicitud de Postventa debe pagar un reembolso'; END IF;
  IF NEW.id_factura IS NOT NULL THEN
    SELECT id_cxp, monto_total INTO f FROM finanzas.factura_proveedor WHERE id_factura = NEW.id_factura FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Factura inexistente' USING ERRCODE = '23503'; END IF;
    IF f.id_cxp IS DISTINCT FROM o.id_cxp THEN RAISE EXCEPTION 'La factura no pertenece a la cuenta por pagar de la operación'; END IF;
    SELECT COALESCE(SUM(op.monto), 0) INTO v_comprometido
      FROM finanzas.solicitud_pago s JOIN finanzas.operacion_financiera op USING (id_operacion)
      WHERE s.id_factura = NEW.id_factura AND op.estado IN ('pendiente', 'ejecutada');
    IF v_comprometido + o.monto > f.monto_total THEN
      RAISE EXCEPTION 'El monto supera el saldo disponible de la factura';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER validar_solicitud BEFORE INSERT ON finanzas.solicitud_pago
  FOR EACH ROW EXECUTE FUNCTION finanzas.validar_solicitud_pago();

-- Facturas y solicitudes son registros de auditoría: no se modifican ni borran.
CREATE FUNCTION finanzas.registro_inmutable() RETURNS TRIGGER LANGUAGE plpgsql AS $$ BEGIN
  RAISE EXCEPTION 'El registro % es inmutable', TG_TABLE_NAME;
END $$;
CREATE TRIGGER proteger_factura BEFORE UPDATE OR DELETE ON finanzas.factura_proveedor
  FOR EACH ROW EXECUTE FUNCTION finanzas.registro_inmutable();
CREATE TRIGGER proteger_solicitud BEFORE UPDATE OR DELETE ON finanzas.solicitud_pago
  FOR EACH ROW EXECUTE FUNCTION finanzas.registro_inmutable();

-- ---------------------------------------------------------------------------
-- 3. Outbox de notificaciones
-- ---------------------------------------------------------------------------
CREATE TABLE finanzas.evento_outbox (
  secuencia           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,  -- orden de creación
  id_evento           UUID NOT NULL DEFAULT gen_random_uuid(),          -- clave de idempotencia para el consumidor
  tipo_evento         VARCHAR(40) NOT NULL,
  version             SMALLINT NOT NULL DEFAULT 1,
  agregado_tipo       VARCHAR(40) NOT NULL DEFAULT 'operacion_financiera',
  agregado_id         BIGINT NOT NULL,
  destinatario        VARCHAR(20) NOT NULL,
  payload             JSONB NOT NULL,
  estado              VARCHAR(12) NOT NULL DEFAULT 'pendiente',
  intentos            INTEGER NOT NULL DEFAULT 0,
  proximo_intento     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ultimo_error        TEXT,
  fecha_creacion      TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  fecha_publicacion   TIMESTAMPTZ,
  CONSTRAINT uq_evento_id UNIQUE (id_evento),
  -- Una transición produce un solo evento aunque el disparador se repita.
  CONSTRAINT uq_evento_transicion UNIQUE (agregado_tipo, agregado_id, tipo_evento),
  CONSTRAINT ck_evento_tipo CHECK (tipo_evento IN ('pago.solicitado', 'pago.rechazado', 'pago.ejecutado')),
  CONSTRAINT ck_evento_version CHECK (version > 0),
  CONSTRAINT ck_evento_destinatario CHECK (destinatario IN ('compras', 'ventas', 'postventa')),
  CONSTRAINT ck_evento_estado CHECK (estado IN ('pendiente', 'publicado', 'fallido')),
  CONSTRAINT ck_evento_intentos CHECK (intentos >= 0),
  CONSTRAINT ck_evento_publicacion CHECK ((estado = 'publicado') = (fecha_publicacion IS NOT NULL)),
  CONSTRAINT ck_evento_payload CHECK (jsonb_typeof(payload) = 'object')
);
CREATE INDEX ix_outbox_pendientes ON finanzas.evento_outbox (proximo_intento, secuencia) WHERE estado = 'pendiente';
CREATE INDEX ix_outbox_destinatario ON finanzas.evento_outbox (destinatario, secuencia);
COMMENT ON TABLE finanzas.evento_outbox IS 'Outbox transaccional. Entrega al menos una vez; el consumidor deduplica por id_evento.';

-- Datos de la notificación: mismo formato que GET .../solicitudes-pago/:referencia.
-- p_estado fija el estado que describe el evento (al confirmar puede haber avanzado).
CREATE FUNCTION finanzas.datos_resultado_pago(p_id BIGINT, p_estado TEXT) RETURNS JSONB
LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object(
    'id_operacion', o.id_operacion::text,
    'estado', p_estado,
    'origen', CASE WHEN o.id_cxc IS NOT NULL THEN 'cobro' WHEN o.id_cxp IS NOT NULL THEN 'proveedor' ELSE 'reembolso' END,
    'monto', o.monto::text,
    'moneda', 'CLP',
    'metodo_pago', o.metodo_pago,
    'descripcion', o.descripcion,
    'fecha_solicitud', o.fecha_solicitud,
    'fecha_ejecucion', CASE WHEN p_estado = 'ejecutada' THEN o.fecha_ejecucion END,
    'solicitud', CASE WHEN s.id_solicitud IS NULL THEN NULL ELSE jsonb_build_object(
      'id_solicitud', s.id_solicitud::text, 'modulo_origen', s.modulo_origen,
      'referencia_externa', s.referencia_externa,
      'id_solicitante', s.id_solicitante::text, 'fecha_registro', s.fecha_registro) END,
    'referencias', jsonb_strip_nulls(jsonb_build_object(
      'id_cxc', o.id_cxc::text, 'id_venta', cc.id_venta::text,
      'id_cxp', o.id_cxp::text, 'id_oc', cp.id_oc::text,
      'id_reembolso', o.id_reembolso::text,
      'id_factura', f.id_factura::text, 'id_factura_compras', f.id_factura_compras::text,
      'id_proveedor', f.id_proveedor::text, 'rut_proveedor', f.rut_proveedor,
      'tipo_dte', f.tipo_dte, 'folio', f.folio::text)),
    'obligacion', CASE WHEN cc.id_cxc IS NOT NULL THEN jsonb_build_object('estado', cc.estado, 'saldo_pendiente', cc.saldo_pendiente::text)
                       WHEN cp.id_cxp IS NOT NULL THEN jsonb_build_object('estado', cp.estado, 'saldo_pendiente', cp.saldo_pendiente::text) END,
    'autorizacion', CASE WHEN p_estado = 'pendiente' OR a.id_autorizacion IS NULL THEN NULL ELSE jsonb_build_object(
      'decision', a.decision, 'observacion', a.observacion,
      'id_autorizador', a.id_autorizador::text, 'fecha_autorizacion', a.fecha_autorizacion) END,
    'movimiento', CASE WHEN p_estado <> 'ejecutada' OR m.id_mov_fin IS NULL THEN NULL ELSE jsonb_build_object(
      'id_mov_fin', m.id_mov_fin::text, 'tipo_flujo', m.tipo_flujo, 'fecha_movimiento', m.fecha_movimiento) END)
  FROM finanzas.operacion_financiera o
  LEFT JOIN finanzas.cuenta_cobrar cc ON cc.id_cxc = o.id_cxc
  LEFT JOIN finanzas.cuenta_pagar cp ON cp.id_cxp = o.id_cxp
  LEFT JOIN finanzas.solicitud_pago s ON s.id_operacion = o.id_operacion
  LEFT JOIN finanzas.factura_proveedor f ON f.id_factura = s.id_factura
  LEFT JOIN finanzas.autorizacion_financiera a ON a.id_operacion = o.id_operacion
  LEFT JOIN finanzas.movimiento_financiero m ON m.id_operacion = o.id_operacion
  WHERE o.id_operacion = p_id
$$;

-- Los disparadores son diferidos: se ejecutan al confirmar, cuando ya existen la
-- solicitud, la autorización y el movimiento de la misma transacción. Si la
-- transacción se revierte, el evento tampoco existe.
CREATE FUNCTION finanzas.registrar_evento_operacion() RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE v_tipo TEXT; v_estado TEXT;
BEGIN
  IF TG_OP = 'INSERT' THEN v_tipo := 'pago.solicitado'; v_estado := 'pendiente';
  ELSIF NEW.estado = 'ejecutada' THEN v_tipo := 'pago.ejecutado'; v_estado := 'ejecutada';
  ELSIF NEW.estado = 'rechazada' THEN v_tipo := 'pago.rechazado'; v_estado := 'rechazada';
  ELSE RETURN NULL;
  END IF;
  INSERT INTO finanzas.evento_outbox (tipo_evento, agregado_id, destinatario, payload)
  VALUES (v_tipo, NEW.id_operacion,
          CASE WHEN NEW.id_cxc IS NOT NULL THEN 'ventas' WHEN NEW.id_cxp IS NOT NULL THEN 'compras' ELSE 'postventa' END,
          finanzas.datos_resultado_pago(NEW.id_operacion, v_estado))
  ON CONFLICT ON CONSTRAINT uq_evento_transicion DO NOTHING;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER outbox_operacion_solicitada
  AFTER INSERT ON finanzas.operacion_financiera DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION finanzas.registrar_evento_operacion();
CREATE CONSTRAINT TRIGGER outbox_operacion_decidida
  AFTER UPDATE OF estado ON finanzas.operacion_financiera DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (OLD.estado IS DISTINCT FROM NEW.estado)
  EXECUTE FUNCTION finanzas.registrar_evento_operacion();

-- El contenido del evento es inmutable; solo cambia su estado de entrega.
-- Un evento publicado no vuelve a pendiente. Solo se purgan eventos publicados.
CREATE FUNCTION finanzas.proteger_outbox() RETURNS TRIGGER LANGUAGE plpgsql AS $$ BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.estado <> 'publicado' THEN RAISE EXCEPTION 'Solo se eliminan eventos publicados'; END IF;
    RETURN OLD;
  END IF;
  IF NEW.secuencia <> OLD.secuencia OR NEW.id_evento <> OLD.id_evento OR NEW.tipo_evento <> OLD.tipo_evento
    OR NEW.version <> OLD.version OR NEW.agregado_tipo <> OLD.agregado_tipo OR NEW.agregado_id <> OLD.agregado_id
    OR NEW.destinatario <> OLD.destinatario OR NEW.payload <> OLD.payload OR NEW.fecha_creacion <> OLD.fecha_creacion THEN
    RAISE EXCEPTION 'El contenido de un evento es inmutable';
  END IF;
  IF OLD.estado = 'publicado' AND NEW.estado <> 'publicado' THEN
    RAISE EXCEPTION 'Un evento publicado no vuelve a enviarse';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER proteger_evento BEFORE UPDATE OR DELETE ON finanzas.evento_outbox
  FOR EACH ROW EXECUTE FUNCTION finanzas.proteger_outbox();

-- ---------------------------------------------------------------------------
-- Verificación final
-- ---------------------------------------------------------------------------
DO $$ BEGIN
  IF (SELECT saldo_actual FROM finanzas.v_saldo_caja) IS DISTINCT FROM (SELECT saldo_actual FROM saldo_antes_08)
    OR (SELECT count(*) FROM finanzas.operacion_financiera) <> (SELECT operaciones FROM conteo_antes_08)
    OR (SELECT count(*) FROM finanzas.movimiento_financiero) <> (SELECT movimientos FROM conteo_antes_08)
  THEN RAISE EXCEPTION 'La migración 08 alteró el saldo o el historial'; END IF;
END $$;
COMMIT;
