BEGIN;
SET LOCAL lock_timeout = '10s';

ALTER TABLE finanzas.operacion_financiera
  ADD COLUMN id_venta_reembolso BIGINT,
  ADD COLUMN id_pedido_reembolso BIGINT,
  DROP CONSTRAINT ck_operacion_reembolso_vinculado,
  ADD CONSTRAINT ck_operacion_reembolso_vinculado CHECK (
    (id_cobro_origen IS NULL AND huella_reembolso IS NULL) OR
    (id_reembolso IS NOT NULL AND huella_reembolso IS NOT NULL
      AND octet_length(huella_reembolso)=32 AND monto=trunc(monto)
      AND (id_cobro_origen IS NOT NULL OR estado IN ('pendiente','rechazada')))
  ),
  ADD CONSTRAINT ck_reembolso_referencias_recepcion CHECK (
    (id_venta_reembolso IS NULL AND id_pedido_reembolso IS NULL) OR
    (id_reembolso IS NOT NULL AND id_venta_reembolso IS NOT NULL AND id_venta_reembolso>0
      AND id_pedido_reembolso IS NOT NULL AND id_pedido_reembolso>0)
  );

CREATE FUNCTION finanzas.comprobar_saldo_reembolsable(
  p_cobro BIGINT, p_operacion BIGINT, p_monto NUMERIC, p_bloquear BOOLEAN
) RETURNS NUMERIC LANGUAGE plpgsql AS $$
DECLARE ingresado NUMERIC; comprometido NUMERIC;
BEGIN
  IF p_cobro IS NULL OR EXISTS (
    SELECT 1 FROM finanzas.operacion_financiera WHERE id_reembolso IS NOT NULL AND huella_reembolso IS NULL
      AND estado IN ('pendiente','ejecutada')
  ) THEN
    RAISE EXCEPTION 'Hay reembolsos sin vínculo al pago que requieren conciliación' USING HINT='REEMBOLSO_HISTORICO_SIN_VINCULO';
  END IF;
  IF p_bloquear THEN
    -- El subtotal se lee después de adquirir el mismo bloqueo de la migración 12.
    PERFORM 1 FROM finanzas.cobro_ecommerce WHERE id_cobro=p_cobro FOR UPDATE;
  END IF;
  SELECT m.monto INTO ingresado
    FROM finanzas.cobro_ecommerce c JOIN finanzas.solicitud_pago s USING (id_solicitud)
    JOIN finanzas.operacion_financiera o USING (id_operacion)
    JOIN finanzas.movimiento_financiero m USING (id_operacion)
    WHERE c.id_cobro=p_cobro AND o.estado='ejecutada' AND m.tipo_flujo='ingreso' AND m.monto=o.monto;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'El pago original no tiene un ingreso ejecutado' USING HINT='PAGO_ORIGINAL_NO_EJECUTADO';
  END IF;
  IF p_monto >= ingresado THEN
    RAISE EXCEPTION 'El reembolso debe ser menor que el pago original' USING HINT='REEMBOLSO_TOTAL_NO_ADMITIDO';
  END IF;
  SELECT COALESCE(SUM(monto),0) INTO comprometido FROM finanzas.operacion_financiera
    WHERE id_cobro_origen=p_cobro AND estado IN ('pendiente','ejecutada') AND id_operacion<>p_operacion;
  IF comprometido + p_monto > ingresado THEN
    RAISE EXCEPTION 'El monto supera el saldo reembolsable' USING HINT='SALDO_REEMBOLSABLE_INSUFICIENTE';
  END IF;
  RETURN ingresado - comprometido;
END $$;

CREATE OR REPLACE FUNCTION finanzas.validar_reembolso_vinculado() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.huella_reembolso IS DISTINCT FROM OLD.huella_reembolso
      OR NEW.id_venta_reembolso IS DISTINCT FROM OLD.id_venta_reembolso
      OR NEW.id_pedido_reembolso IS DISTINCT FROM OLD.id_pedido_reembolso THEN
      RAISE EXCEPTION 'El contenido original del reembolso es inmutable';
    END IF;
    IF NEW.id_cobro_origen IS DISTINCT FROM OLD.id_cobro_origen AND NOT (
      OLD.id_cobro_origen IS NULL AND OLD.huella_reembolso IS NOT NULL
      AND OLD.estado='pendiente' AND NEW.estado='pendiente' AND NEW.id_cobro_origen IS NOT NULL
    ) THEN
      RAISE EXCEPTION 'El vínculo del reembolso es inmutable después de asignarlo';
    END IF;
    IF NEW.estado <> 'ejecutada' AND NEW.id_cobro_origen IS NOT DISTINCT FROM OLD.id_cobro_origen THEN
      RETURN NEW;
    END IF;
  ELSIF NEW.id_cobro_origen IS NULL AND NEW.huella_reembolso IS NOT NULL AND NEW.estado='pendiente' THEN
    RETURN NEW;
  END IF;

  PERFORM finanzas.comprobar_saldo_reembolsable(NEW.id_cobro_origen, NEW.id_operacion, NEW.monto, true);
  RETURN NEW;
END $$;

COMMIT;
