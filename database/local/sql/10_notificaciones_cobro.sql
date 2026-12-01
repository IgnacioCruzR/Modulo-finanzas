-- 10 · Errores y notificaciones de cobro (E-Commerce y Ventas).
-- Migración incremental sobre 09. No crea tablas ni modifica filas: reemplaza dos funciones.
--
--   finanzas.datos_resultado_pago      Agrega el bloque `cobro` (output acordado con E-Commerce)
--                                      a los resultados de operaciones con cuenta por cobrar.
--                                      Así la respuesta de la API y las notificaciones del Outbox
--                                      salen de la misma función. Compras y Postventa no cambian.
--   finanzas.validar_cobro_ecommerce   Mismas reglas que 09; agrega el código de error del
--                                      contrato en el HINT para que la API lo devuelva.
--
-- Los eventos ya guardados en el Outbox no cambian (su contenido es inmutable).
-- Aplicar una sola vez, después de 09. Reversa: 10_notificaciones_cobro.down.sql.
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$ BEGIN
  IF to_regclass('finanzas.cobro_ecommerce') IS NULL THEN
    RAISE EXCEPTION 'Falta la integración 09: aplicar 09_integracion_ecommerce.sql antes de 10';
  END IF;
  IF position('cobro_ecommerce' IN pg_get_functiondef('finanzas.datos_resultado_pago(bigint,text)'::regprocedure)) > 0 THEN
    RAISE EXCEPTION '10_notificaciones_cobro.sql ya fue aplicada: no repetir';
  END IF;
END $$;

CREATE TEMP TABLE saldo_antes_10 ON COMMIT DROP AS SELECT saldo_actual FROM finanzas.v_saldo_caja;
CREATE TEMP TABLE conteo_antes_10 ON COMMIT DROP AS
  SELECT (SELECT count(*) FROM finanzas.operacion_financiera) AS operaciones,
         (SELECT count(*) FROM finanzas.movimiento_financiero) AS movimientos,
         (SELECT count(*) FROM finanzas.evento_outbox) AS eventos;

-- ---------------------------------------------------------------------------
-- 1. Resultado con bloque `cobro`
-- ---------------------------------------------------------------------------
-- Igual que en 08, más la clave `cobro` solo cuando la operación cobra una cuenta por cobrar:
-- null si el cobro se creó en Finanzas, el ResumenCobro si vino de E-Commerce.
-- p_estado fija el estado que describe el evento: con tarjeta, pago.solicitado dice
-- "pendiente" aunque al confirmar la transacción la operación ya esté ejecutada.
CREATE OR REPLACE FUNCTION finanzas.datos_resultado_pago(p_id BIGINT, p_estado TEXT) RETURNS JSONB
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
  || CASE WHEN o.id_cxc IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('cobro',
    CASE WHEN ce.id_cobro IS NULL THEN NULL ELSE jsonb_build_object(
      'id_operacion', o.id_operacion::text,
      'id_venta', ce.id_venta::text,
      'id_pedido', ce.id_pedido::text,
      'id_cliente', ce.id_cliente::text,
      'id_pago', s.referencia_externa,
      'metodo_pago', ce.metodo_pago,
      'referencia_transaccion', ce.referencia_transaccion,
      'fecha_confirmacion', ce.fecha_confirmacion,
      'id_evento_origen', ce.id_evento_origen::text,
      'estado_autorizacion', CASE p_estado WHEN 'ejecutada' THEN 'autorizada' ELSE p_estado END,
      'ingreso_registrado', p_estado = 'ejecutada' AND m.id_mov_fin IS NOT NULL,
      'fecha_registro', ce.fecha_recepcion,
      'fecha_ingreso', CASE WHEN p_estado = 'ejecutada' THEN m.fecha_movimiento END,
      'id_mov_fin', CASE WHEN p_estado = 'ejecutada' THEN m.id_mov_fin::text END,
      'motivo_rechazo', CASE WHEN p_estado = 'rechazada' THEN a.observacion END) END) END
  FROM finanzas.operacion_financiera o
  LEFT JOIN finanzas.cuenta_cobrar cc ON cc.id_cxc = o.id_cxc
  LEFT JOIN finanzas.cuenta_pagar cp ON cp.id_cxp = o.id_cxp
  LEFT JOIN finanzas.solicitud_pago s ON s.id_operacion = o.id_operacion
  LEFT JOIN finanzas.factura_proveedor f ON f.id_factura = s.id_factura
  LEFT JOIN finanzas.cobro_ecommerce ce ON ce.id_solicitud = s.id_solicitud
  LEFT JOIN finanzas.autorizacion_financiera a ON a.id_operacion = o.id_operacion
  LEFT JOIN finanzas.movimiento_financiero m ON m.id_operacion = o.id_operacion
  WHERE o.id_operacion = p_id
$$;

-- ---------------------------------------------------------------------------
-- 2. Reglas de 09 con código de error del contrato en el HINT
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION finanzas.validar_cobro_ecommerce() RETURNS TRIGGER LANGUAGE plpgsql AS $$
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
    RAISE EXCEPTION 'El pedido % ya está asociado a otra venta, o la venta % a otro pedido', NEW.id_pedido, NEW.id_venta
      USING HINT = 'PEDIDO_CON_OTRA_VENTA';
  END IF;

  IF EXISTS (SELECT 1 FROM finanzas.operacion_financiera
             WHERE id_cxc = s.id_cxc AND estado IN ('pendiente', 'ejecutada') AND id_operacion <> s.id_operacion) THEN
    RAISE EXCEPTION 'La venta ya tiene un cobro vigente' USING HINT = 'VENTA_YA_COBRADA';
  END IF;
  RETURN NEW;
END $$;

-- ---------------------------------------------------------------------------
-- Verificación final
-- ---------------------------------------------------------------------------
DO $$ BEGIN
  IF (SELECT saldo_actual FROM finanzas.v_saldo_caja) IS DISTINCT FROM (SELECT saldo_actual FROM saldo_antes_10)
    OR (SELECT count(*) FROM finanzas.operacion_financiera) <> (SELECT operaciones FROM conteo_antes_10)
    OR (SELECT count(*) FROM finanzas.movimiento_financiero) <> (SELECT movimientos FROM conteo_antes_10)
    OR (SELECT count(*) FROM finanzas.evento_outbox) <> (SELECT eventos FROM conteo_antes_10)
  THEN RAISE EXCEPTION 'La migración 10 alteró el saldo, el historial o el Outbox'; END IF;
END $$;
COMMIT;
