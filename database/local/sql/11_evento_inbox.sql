BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE TABLE finanzas.evento_inbox (
  fuente             VARCHAR(20) NOT NULL,
  id_evento          UUID NOT NULL,
  tipo               VARCHAR(40) NOT NULL,
  version            INTEGER NOT NULL CHECK (version > 0),
  referencia_externa VARCHAR(64) NOT NULL,
  huella             BYTEA NOT NULL CHECK (octet_length(huella) = 32),
  fecha_recepcion    TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (fuente, id_evento)
);

COMMENT ON TABLE finanzas.evento_inbox IS 'Recepciones ERP confirmadas en la misma transacción que su resultado financiero.';

COMMIT;
