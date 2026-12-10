BEGIN;
SET LOCAL lock_timeout = '10s';

ALTER TABLE finanzas.evento_outbox
  ADD COLUMN reserva_token UUID,
  ADD COLUMN reserva_vence_en TIMESTAMPTZ,
  ADD CONSTRAINT ck_evento_reserva CHECK (
    (reserva_token IS NULL AND reserva_vence_en IS NULL)
    OR (reserva_token IS NOT NULL AND reserva_vence_en IS NOT NULL AND estado = 'pendiente')
  );

CREATE UNIQUE INDEX ux_outbox_reserva_token ON finanzas.evento_outbox (reserva_token)
  WHERE reserva_token IS NOT NULL;

COMMIT;
