-- MVP provisional Compras REST. Ejecutar primero en PostgreSQL aislado.
-- Aditiva: no migra obligaciones anteriores ni modifica movimientos/estados existentes.
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $$ BEGIN
  IF to_regclass('finanzas.procesamiento_externo') IS NULL THEN
    RAISE EXCEPTION 'Aplicar las migraciones hasta 14 antes de Compras REST';
  END IF;
END $$;

CREATE TABLE finanzas.orden_compra_importada (
  id_oc BIGINT PRIMARY KEY CHECK(id_oc>0), -- referencia lógica a Compras, sin FK entre esquemas
  id_cxp BIGINT NOT NULL UNIQUE REFERENCES finanzas.cuenta_pagar(id_cxp),
  fuente JSONB NOT NULL CHECK(jsonb_typeof(fuente)='object'),
  fecha_importacion TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TRIGGER proteger_oc_importada BEFORE UPDATE OR DELETE ON finanzas.orden_compra_importada
  FOR EACH ROW EXECUTE FUNCTION finanzas.registro_inmutable();

CREATE FUNCTION finanzas.validar_oc_importada() RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE c finanzas.cuenta_pagar%ROWTYPE;
BEGIN
  SELECT * INTO c FROM finanzas.cuenta_pagar WHERE id_cxp=NEW.id_cxp FOR UPDATE;
  IF c.id_oc IS DISTINCT FROM NEW.id_oc OR c.estado<>'pendiente' OR c.saldo_pendiente<>c.monto_total
    OR NEW.fuente->>'id_oc' IS DISTINCT FROM NEW.id_oc::text
    OR NEW.fuente->>'estado' IS DISTINCT FROM 'COMPLETADA'
    OR NEW.fuente->>'habilitada_pago' IS DISTINCT FROM 'true'
    OR NEW.fuente->>'moneda' IS DISTINCT FROM 'CLP'
    OR (NEW.fuente->>'monto_total')::numeric IS DISTINCT FROM c.monto_total
    OR c.monto_total<>trunc(c.monto_total)
    OR EXISTS(SELECT 1 FROM finanzas.operacion_financiera WHERE id_cxp=NEW.id_cxp)
    OR EXISTS(SELECT 1 FROM finanzas.factura_proveedor WHERE id_cxp=NEW.id_cxp) THEN
    RAISE EXCEPTION 'La OC REST requiere una obligación nueva, íntegra y sin historial anterior';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER validar_oc_rest BEFORE INSERT ON finanzas.orden_compra_importada
  FOR EACH ROW EXECUTE FUNCTION finanzas.validar_oc_importada();

CREATE FUNCTION finanzas.validar_operacion_oc_rest() RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE c finanzas.cuenta_pagar%ROWTYPE;
BEGIN
  IF NEW.id_cxp IS NULL OR NOT EXISTS(SELECT 1 FROM finanzas.orden_compra_importada WHERE id_cxp=NEW.id_cxp) THEN RETURN NEW; END IF;
  SELECT * INTO c FROM finanzas.cuenta_pagar WHERE id_cxp=NEW.id_cxp FOR UPDATE;
  IF NEW.monto<>c.monto_total THEN RAISE EXCEPTION 'Compras REST solo admite el pago completo de la OC'; END IF;
  IF TG_OP='INSERT' AND (c.estado<>'pendiente' OR c.saldo_pendiente<>c.monto_total) THEN
    RAISE EXCEPTION 'La obligación de Compras no admite un nuevo pago';
  END IF;
  IF NEW.estado IN ('pendiente','ejecutada') AND EXISTS(
    SELECT 1 FROM finanzas.operacion_financiera WHERE id_cxp=NEW.id_cxp
      AND id_operacion<>NEW.id_operacion AND estado IN ('pendiente','ejecutada')) THEN
    RAISE EXCEPTION 'La OC ya tiene una operación pendiente o ejecutada';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER validar_pago_completo_oc_rest BEFORE INSERT OR UPDATE ON finanzas.operacion_financiera
  FOR EACH ROW EXECUTE FUNCTION finanzas.validar_operacion_oc_rest();

CREATE FUNCTION finanzas.proteger_flujo_oc_rest() RETURNS TRIGGER LANGUAGE plpgsql AS $$ BEGIN
  IF EXISTS(SELECT 1 FROM finanzas.orden_compra_importada WHERE id_cxp=NEW.id_cxp) THEN
    IF TG_TABLE_NAME='factura_proveedor' THEN
      RAISE EXCEPTION 'La OC REST no se mezcla con el flujo histórico de facturas';
    ELSIF NEW.estado='parcial' THEN
      RAISE EXCEPTION 'La obligación de Compras REST no admite estado parcial';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER impedir_factura_oc_rest BEFORE INSERT ON finanzas.factura_proveedor
  FOR EACH ROW EXECUTE FUNCTION finanzas.proteger_flujo_oc_rest();
CREATE TRIGGER impedir_saldo_parcial_oc_rest BEFORE UPDATE ON finanzas.cuenta_pagar
  FOR EACH ROW EXECUTE FUNCTION finanzas.proteger_flujo_oc_rest();

COMMENT ON TABLE finanzas.orden_compra_importada IS 'Snapshot inmutable del contrato REST provisional. Una OC = una CxP, sin facturas ni pagos parciales. No acredita transferencia bancaria.';
COMMIT;
