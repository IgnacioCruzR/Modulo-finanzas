\set ON_ERROR_STOP on
\ir /sql/finanzas/01_schema.sql
\ir /sql/finanzas/02_operaciones.sql
\ir /sql/finanzas/04_cuotas.sql
\ir /sql/finanzas/06_modelo_central.sql
\ir /sql/finanzas/08_integracion_compras.sql
\ir /sql/finanzas/09_integracion_ecommerce.sql
\ir /sql/finanzas/10_notificaciones_cobro.sql
\ir /sql/finanzas/11_evento_inbox.sql
\ir /sql/finanzas/12_reembolsos_postventa.sql
\ir /sql/finanzas/13_idempotencia.sql
\ir /sql/finanzas/14_integracion_rrhh.sql
\ir /sql/finanzas/15_seguimientos_crm.sql
\ir /sql/finanzas/16_integracion_compras_rest.sql
\ir /sql/finanzas/17_outbox_reservas.sql
\ir /sql/finanzas/18_postventa_validacion.sql
\set finanzas_seed_demo false
\getenv finanzas_seed_demo FINANZAS_SEED_DEMO
\if :finanzas_seed_demo
\ir /sql/finanzas/07_seeders.sql
\endif
