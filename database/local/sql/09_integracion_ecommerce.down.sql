-- Reversa de 09_integracion_ecommerce.sql. Solo para entornos de desarrollo o
-- para deshacer una aplicación recién hecha: se niega a ejecutar si ya existen
-- cobros registrados. Respaldar antes. Las operaciones, solicitudes, autorizaciones,
-- movimientos, el Outbox y la caja no se tocan.
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$ BEGIN
  IF to_regclass('finanzas.cobro_ecommerce') IS NULL THEN
    RAISE EXCEPTION '09_integracion_ecommerce.sql no está aplicada';
  END IF;
  IF EXISTS (SELECT 1 FROM finanzas.cobro_ecommerce) THEN
    RAISE EXCEPTION 'Hay cobros de E-Commerce registrados: respaldar y acordar su tratamiento antes de revertir';
  END IF;
END $$;

DROP TRIGGER proteger_cobro ON finanzas.cobro_ecommerce;
DROP TRIGGER validar_cobro ON finanzas.cobro_ecommerce;
DROP TABLE finanzas.cobro_ecommerce;
DROP FUNCTION finanzas.validar_cobro_ecommerce();
COMMIT;
