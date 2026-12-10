BEGIN;
SET LOCAL lock_timeout = '10s';

-- Adición sobre el Inbox de la migración 11.
COMMENT ON TABLE finanzas.evento_inbox IS 'Recepciones ERP confirmadas en la misma transacción que su resultado financiero o administrativo.';

CREATE TABLE finanzas.seguimiento_crm (
  id_seguimiento_crm BIGINT PRIMARY KEY CHECK (id_seguimiento_crm > 0),
  id_evento UUID NOT NULL,
  fecha_evento TIMESTAMPTZ NOT NULL,
  datos JSONB NOT NULL CHECK (jsonb_typeof(datos) = 'object'),
  fecha_recepcion TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE finanzas.seguimiento_crm_lectura (
  id_seguimiento_crm BIGINT NOT NULL REFERENCES finanzas.seguimiento_crm(id_seguimiento_crm),
  id_usuario BIGINT NOT NULL CHECK (id_usuario > 0),
  leido_en TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (id_seguimiento_crm, id_usuario)
);

COMMIT;
