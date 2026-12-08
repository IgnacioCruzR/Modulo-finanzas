-- 09 · Integración con E-Commerce y Ventas: cobros confirmados.
-- Migración incremental y aditiva sobre 08. No modifica ni borra filas existentes,
-- no cambia el saldo de caja ni las funciones de 06 y 08.
--
-- Agrega:
--   finanzas.cobro_ecommerce  Datos propios de E-Commerce de cada cobro recibido.
--                             El id_pago se guarda en solicitud_pago.referencia_externa
--                             (modulo_origen = 'ventas'), que ya es único.
-- y los disparadores de reglas e inmutabilidad de la tabla.
--
-- Aplicar una sola vez, después de 08. Respaldar antes. Reversa: 09_integracion_ecommerce.down.sql.
-- Contrato: docs/CONTRATO_INTEGRACION_ECOMMERCE.md.
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$ BEGIN
  IF to_regclass('finanzas.solicitud_pago') IS NULL OR to_regprocedure('finanzas.registro_inmutable()') IS NULL THEN
    RAISE EXCEPTION 'Falta la integración 08: aplicar 08_integracion_compras.sql antes de 09';
  END IF;
  IF to_regclass('finanzas.cobro_ecommerce') IS NOT NULL THEN
    RAISE EXCEPTION '09_integracion_ecommerce.sql ya fue aplicada: no repetir';
  END IF;
END $$;

-- Saldo de caja e historial antes de migrar: la migración no debe alterarlos.
CREATE TEMP TABLE saldo_antes_09 ON COMMIT DROP AS SELECT saldo_actual FROM finanzas.v_saldo_caja;
CREATE TEMP TABLE conteo_antes_09 ON COMMIT DROP AS
  SELECT (SELECT count(*) FROM finanzas.operacion_financiera) AS operaciones,
         (SELECT count(*) FROM finanzas.movimiento_financiero) AS movimientos;

-- ---------------------------------------------------------------------------
-- 1. Cobros confirmados por E-Commerce
-- ---------------------------------------------------------------------------
CREATE TABLE finanzas.cobro_ecommerce (
  id_cobro                BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  id_solicitud            BIGINT NOT NULL,                 -- solicitud_pago con el id_pago y la operación
  id_venta                BIGINT NOT NULL,                 -- referencia lógica a E-Commerce
  id_pedido               BIGINT NOT NULL,                 -- referencia lógica a E-Commerce
  id_cliente              BIGINT NOT NULL,                 -- referencia lógica a E-Commerce
  metodo_pago             VARCHAR(20) NOT NULL,            -- método informado por E-Commerce
  referencia_transaccion  VARCHAR(100) NOT NULL,           -- código de la pasarela o del banco
  fecha_confirmacion      TIMESTAMPTZ NOT NULL,            -- cuándo E-Commerce confirmó el cobro
  id_evento_origen        UUID NOT NULL,                   -- id_evento del cobro.confirmado recibido
  fecha_recepcion         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_cobro_solicitud UNIQUE (id_solicitud),
  CONSTRAINT uq_cobro_evento UNIQUE (id_evento_origen),
  CONSTRAINT cobro_solicitud_fkey FOREIGN KEY (id_solicitud) REFERENCES finanzas.solicitud_pago (id_solicitud),
  CONSTRAINT ck_cobro_ids CHECK (id_venta > 0 AND id_pedido > 0 AND id_cliente > 0),
  CONSTRAINT ck_cobro_metodo CHECK (metodo_pago IN ('tarjeta', 'transferencia')),
  CONSTRAINT ck_cobro_referencia CHECK (NULLIF(BTRIM(referencia_transaccion), '') IS NOT NULL)
);
CREATE INDEX ix_cobro_venta ON finanzas.cobro_ecommerce (id_venta);
CREATE INDEX ix_cobro_pedido ON finanzas.cobro_ecommerce (id_pedido);
COMMENT ON TABLE finanzas.cobro_ecommerce IS 'Cobros confirmados por E-Commerce. Inmutables; el estado se lee de la operación financiera.';

-- Reglas en la base para cubrir accesos concurrentes:
--  · el cobro pertenece a una solicitud de Ventas sobre una operación pendiente de la cuenta de esa venta;
--  · un pedido corresponde siempre a la misma venta, y una venta a un solo pedido;
--  · una venta tiene como máximo un cobro vigente (operación pendiente o ejecutada).
CREATE FUNCTION finanzas.validar_cobro_ecommerce() RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE s RECORD; v_venta BIGINT;
BEGIN
  SELECT sp.modulo_origen, o.id_operacion, o.id_cxc, o.estado INTO s
    FROM finanzas.solicitud_pago sp JOIN finanzas.operacion_financiera o USING (id_operacion)
    WHERE sp.id_solicitud = NEW.id_solicitud;
  IF NOT FOUND THEN RAISE EXCEPTION 'Solicitud inexistente' USING ERRCODE = '23503'; END IF;
  IF s.modulo_origen <> 'ventas' OR s.id_cxc IS NULL THEN
    RAISE EXCEPTION 'Un cobro de E-Commerce debe cobrar una cuenta por cobrar de Ventas';
  END IF;
  IF s.estado <> 'pendiente' THEN RAISE EXCEPTION 'Solo se registra un cobro sobre una operación pendiente'; END IF;

  SELECT id_venta INTO v_venta FROM finanzas.cuenta_cobrar WHERE id_cxc = s.id_cxc FOR UPDATE;
  IF v_venta IS DISTINCT FROM NEW.id_venta THEN
    RAISE EXCEPTION 'El cobro no corresponde a la venta de la cuenta por cobrar';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('finanzas.cobro_ecommerce.pedido:' || NEW.id_pedido, 0));
  IF EXISTS (SELECT 1 FROM finanzas.cobro_ecommerce
             WHERE (id_pedido = NEW.id_pedido AND id_venta <> NEW.id_venta)
                OR (id_venta = NEW.id_venta AND id_pedido <> NEW.id_pedido)) THEN
    RAISE EXCEPTION 'El pedido % ya está asociado a otra venta, o la venta % a otro pedido', NEW.id_pedido, NEW.id_venta;
  END IF;

  IF EXISTS (SELECT 1 FROM finanzas.operacion_financiera
             WHERE id_cxc = s.id_cxc AND estado IN ('pendiente', 'ejecutada') AND id_operacion <> s.id_operacion) THEN
    RAISE EXCEPTION 'La venta ya tiene un cobro vigente';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER validar_cobro BEFORE INSERT ON finanzas.cobro_ecommerce
  FOR EACH ROW EXECUTE FUNCTION finanzas.validar_cobro_ecommerce();

-- Los cobros son registros de auditoría: no se modifican ni borran.
CREATE TRIGGER proteger_cobro BEFORE UPDATE OR DELETE ON finanzas.cobro_ecommerce
  FOR EACH ROW EXECUTE FUNCTION finanzas.registro_inmutable();

-- ---------------------------------------------------------------------------
-- Verificación final
-- ---------------------------------------------------------------------------
DO $$ BEGIN
  IF (SELECT saldo_actual FROM finanzas.v_saldo_caja) IS DISTINCT FROM (SELECT saldo_actual FROM saldo_antes_09)
    OR (SELECT count(*) FROM finanzas.operacion_financiera) <> (SELECT operaciones FROM conteo_antes_09)
    OR (SELECT count(*) FROM finanzas.movimiento_financiero) <> (SELECT movimientos FROM conteo_antes_09)
  THEN RAISE EXCEPTION 'La migración 09 alteró el saldo o el historial'; END IF;
END $$;
COMMIT;
