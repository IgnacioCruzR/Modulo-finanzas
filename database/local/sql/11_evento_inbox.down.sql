BEGIN;
SET LOCAL lock_timeout = '10s';
LOCK TABLE finanzas.evento_inbox IN ACCESS EXCLUSIVE MODE;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM finanzas.evento_inbox) THEN
    RAISE EXCEPTION 'El Inbox contiene recepciones confirmadas y no se puede revertir sin perder la deduplicación';
  END IF;
END $$;

DROP TABLE finanzas.evento_inbox;
COMMIT;
