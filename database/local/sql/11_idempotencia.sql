-- US14.1: recepción (inbox), distinta del Outbox de notificaciones.
-- Aditiva sobre 10. No reconstruye eventos ni altera registros históricos.
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $$ BEGIN
  IF to_regclass('finanzas.cobro_ecommerce') IS NULL
    OR NOT COALESCE(position('cobro_ecommerce' IN pg_get_functiondef(to_regprocedure('finanzas.datos_resultado_pago(bigint,text)'))) > 0, false) THEN
    RAISE EXCEPTION 'Aplicar las migraciones 06 a 10 antes de 11';
  END IF;
END $$;

CREATE TABLE finanzas.procesamiento_externo (
  id_procesamiento BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  emisor VARCHAR(30) NOT NULL CHECK (emisor IN ('compras','ecommerce','postventa')),
  tipo VARCHAR(80) NOT NULL CHECK (length(tipo)>0),
  clave_negocio VARCHAR(200) NOT NULL CHECK (length(clave_negocio)>0),
  contenido JSONB NOT NULL CHECK (jsonb_typeof(contenido)='object'),
  huella CHAR(64) NOT NULL CHECK (huella ~ '^[0-9a-f]{64}$'),
  resultado JSONB NOT NULL CHECK (jsonb_typeof(resultado)='object'),
  id_cxc BIGINT REFERENCES finanzas.cuenta_cobrar(id_cxc),
  id_cxp BIGINT REFERENCES finanzas.cuenta_pagar(id_cxp),
  id_operacion BIGINT REFERENCES finanzas.operacion_financiera(id_operacion),
  id_factura BIGINT REFERENCES finanzas.factura_proveedor(id_factura),
  fecha_procesamiento TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_procesamiento_negocio UNIQUE (emisor,tipo,clave_negocio),
  CONSTRAINT ck_procesamiento_cuenta CHECK (num_nonnulls(id_cxc,id_cxp)<=1),
  CONSTRAINT ck_procesamiento_efecto CHECK (num_nonnulls(id_operacion,id_factura)>0),
  CONSTRAINT uq_procesamiento_emisor UNIQUE (id_procesamiento,emisor,tipo)
);
CREATE INDEX ix_procesamiento_operacion ON finanzas.procesamiento_externo(id_operacion);

CREATE TABLE finanzas.evento_recibido (
  id_recepcion BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  emisor VARCHAR(30) NOT NULL,
  tipo VARCHAR(80) NOT NULL,
  clave_evento VARCHAR(200) NOT NULL CHECK (length(clave_evento)>0),
  contenido JSONB NOT NULL CHECK (jsonb_typeof(contenido)='object'),
  huella CHAR(64) NOT NULL CHECK (huella ~ '^[0-9a-f]{64}$'),
  id_procesamiento BIGINT NOT NULL,
  fecha_recepcion TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_evento_recibido UNIQUE (emisor,clave_evento),
  CONSTRAINT evento_procesamiento_fkey FOREIGN KEY (id_procesamiento,emisor,tipo)
    REFERENCES finanzas.procesamiento_externo(id_procesamiento,emisor,tipo)
);
CREATE INDEX ix_recepcion_procesamiento ON finanzas.evento_recibido(id_procesamiento);
CREATE TRIGGER proteger_procesamiento BEFORE UPDATE OR DELETE ON finanzas.procesamiento_externo
  FOR EACH ROW EXECUTE FUNCTION finanzas.registro_inmutable();
CREATE TRIGGER proteger_recepcion BEFORE UPDATE OR DELETE ON finanzas.evento_recibido
  FOR EACH ROW EXECUTE FUNCTION finanzas.registro_inmutable();
COMMENT ON TABLE finanzas.evento_recibido IS 'Solo eventos aceptados y confirmados junto con sus efectos. Rechazos y transacciones fallidas no se registran.';
COMMENT ON TABLE finanzas.procesamiento_externo IS 'Resultado inicial inmutable; el estado financiero actual se consulta por id_operacion. No contiene estados financieros nuevos.';
COMMIT;
