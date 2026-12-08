BEGIN;
SET LOCAL lock_timeout = '10s';
LOCK TABLE finanzas.operacion_financiera IN ACCESS EXCLUSIVE MODE;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM finanzas.operacion_financiera WHERE id_reembolso IS NOT NULL
             GROUP BY id_reembolso HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'Hay identificadores históricos de reembolso duplicados. Conciliar antes de aplicar la migración 12';
  END IF;
END $$;

ALTER TABLE finanzas.operacion_financiera
  ADD COLUMN id_cobro_origen BIGINT REFERENCES finanzas.cobro_ecommerce(id_cobro),
  ADD COLUMN huella_reembolso BYTEA,
  ADD CONSTRAINT ck_operacion_reembolso_vinculado CHECK (
    (id_cobro_origen IS NULL AND huella_reembolso IS NULL) OR
    (id_reembolso IS NOT NULL AND id_cobro_origen IS NOT NULL AND huella_reembolso IS NOT NULL
      AND octet_length(huella_reembolso)=32 AND monto=trunc(monto))
  );
CREATE UNIQUE INDEX uq_operacion_reembolso ON finanzas.operacion_financiera(id_reembolso) WHERE id_reembolso IS NOT NULL;
CREATE INDEX ix_operacion_cobro_reembolsado ON finanzas.operacion_financiera(id_cobro_origen)
  WHERE id_cobro_origen IS NOT NULL AND estado IN ('pendiente','ejecutada');

-- Se comparte el bloqueo del cobro entre todas las reservas y ejecuciones. El subtotal
-- se lee en una sentencia separada después de tomar el bloqueo, con READ COMMITTED.
CREATE FUNCTION finanzas.validar_reembolso_vinculado() RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE ingresado NUMERIC; comprometido NUMERIC;
BEGIN
  IF NEW.id_reembolso IS NULL THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW.id_cobro_origen IS DISTINCT FROM OLD.id_cobro_origen
      OR NEW.huella_reembolso IS DISTINCT FROM OLD.huella_reembolso THEN
      RAISE EXCEPTION 'El vínculo y contenido original del reembolso son inmutables';
    END IF;
    IF NEW.estado <> 'ejecutada' THEN RETURN NEW; END IF;
  END IF;
  IF NEW.id_cobro_origen IS NULL OR EXISTS (
    SELECT 1 FROM finanzas.operacion_financiera WHERE id_reembolso IS NOT NULL AND id_cobro_origen IS NULL
      AND estado IN ('pendiente','ejecutada')
  ) THEN
    RAISE EXCEPTION 'Hay reembolsos sin vínculo al pago que requieren conciliación' USING HINT='REEMBOLSO_HISTORICO_SIN_VINCULO';
  END IF;

  SELECT m.monto INTO ingresado
    FROM finanzas.cobro_ecommerce c JOIN finanzas.solicitud_pago s USING (id_solicitud)
    JOIN finanzas.operacion_financiera o USING (id_operacion)
    JOIN finanzas.movimiento_financiero m USING (id_operacion)
    WHERE c.id_cobro=NEW.id_cobro_origen AND o.estado='ejecutada' AND m.tipo_flujo='ingreso' AND m.monto=o.monto
    FOR UPDATE OF c;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'El pago original no tiene un ingreso ejecutado' USING HINT='PAGO_ORIGINAL_NO_EJECUTADO';
  END IF;
  IF NEW.monto >= ingresado THEN
    RAISE EXCEPTION 'El reembolso debe ser menor que el pago original' USING HINT='REEMBOLSO_TOTAL_NO_ADMITIDO';
  END IF;
  SELECT COALESCE(SUM(monto),0) INTO comprometido FROM finanzas.operacion_financiera
    WHERE id_cobro_origen=NEW.id_cobro_origen AND estado IN ('pendiente','ejecutada') AND id_operacion<>NEW.id_operacion;
  IF comprometido + NEW.monto > ingresado THEN
    RAISE EXCEPTION 'El monto supera el saldo reembolsable' USING HINT='SALDO_REEMBOLSABLE_INSUFICIENTE';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER validar_reembolso_vinculado BEFORE INSERT OR UPDATE ON finanzas.operacion_financiera
  FOR EACH ROW WHEN (NEW.id_reembolso IS NOT NULL) EXECUTE FUNCTION finanzas.validar_reembolso_vinculado();

COMMIT;
