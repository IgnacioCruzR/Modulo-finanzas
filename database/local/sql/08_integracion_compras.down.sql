-- Reversa de 08_integracion_compras.sql. Solo para entornos de desarrollo o
-- para deshacer una aplicación recién hecha: se niega a ejecutar si ya existen
-- facturas o solicitudes registradas, o eventos sin publicar. Respaldar antes.
-- Las operaciones, autorizaciones, movimientos y la caja no se tocan.
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$ BEGIN
  IF to_regclass('finanzas.factura_proveedor') IS NULL THEN
    RAISE EXCEPTION '08_integracion_compras.sql no está aplicada';
  END IF;
  IF EXISTS (SELECT 1 FROM finanzas.factura_proveedor) OR EXISTS (SELECT 1 FROM finanzas.solicitud_pago) THEN
    RAISE EXCEPTION 'Hay facturas o solicitudes registradas: respaldar y acordar su tratamiento antes de revertir';
  END IF;
  IF EXISTS (SELECT 1 FROM finanzas.evento_outbox WHERE estado <> 'publicado') THEN
    RAISE EXCEPTION 'Hay eventos sin publicar en el Outbox: publicarlos o respaldarlos antes de revertir';
  END IF;
END $$;

DROP TRIGGER outbox_operacion_decidida ON finanzas.operacion_financiera;
DROP TRIGGER outbox_operacion_solicitada ON finanzas.operacion_financiera;
DROP FUNCTION finanzas.registrar_evento_operacion();
DROP FUNCTION finanzas.datos_resultado_pago(BIGINT, TEXT);
DROP TABLE finanzas.evento_outbox;
DROP FUNCTION finanzas.proteger_outbox();
DROP TABLE finanzas.solicitud_pago;
DROP FUNCTION finanzas.validar_solicitud_pago();
DROP TABLE finanzas.factura_proveedor;
DROP FUNCTION finanzas.validar_factura_proveedor();
DROP FUNCTION finanzas.registro_inmutable();
ALTER TABLE finanzas.cuenta_pagar DROP CONSTRAINT uq_cxp_id_oc;
COMMIT;
