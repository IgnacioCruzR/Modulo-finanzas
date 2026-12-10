-- Datos iniciales artificiales, exclusivamente en PostgreSQL efímero, sin seed real.
SET search_path TO compras,public;
INSERT INTO compras_proveedor(id_proveedor,rut_nit,razon_social) OVERRIDING SYSTEM VALUE
VALUES(1,'76086428-5','Proveedor ficticio de integración');
INSERT INTO compras_sc(id_solicitud,id_empleado,motivo,estado,folio,id_gestor,fecha_resolucion)
OVERRIDING SYSTEM VALUE VALUES(1,501,'Fixture QA aislado','APROBADA','SC-QA-00001',501,'2026-12-01 12:00:00');
INSERT INTO compras_sc_detalle(id_sc_detalle,id_solicitud,id_producto,cantidad)
OVERRIDING SYSTEM VALUE SELECT g,1,1,CASE WHEN g=202 THEN 2 ELSE 1 END FROM generate_series(100,219) g;
INSERT INTO compras_oc(id_oc,id_proveedor,id_empleado,fecha_emision,fecha_entrega_esperada,
  subtotal,impuesto,total,estado,folio,fecha_recepcion_real)
OVERRIDING SYSTEM VALUE
SELECT g,1,501,'2026-12-01 13:00:00','2026-12-05',
  CASE WHEN g=202 THEN 200000 WHEN g=100 THEN 100000.50 ELSE 100000 END,
  CASE WHEN g=202 THEN 38000 ELSE 19000 END,
  CASE WHEN g=202 THEN 238000 WHEN g=100 THEN 119000.50 ELSE 119000 END,
  'COMPLETADA','OC-QA-'||g,CASE WHEN g=101 THEN NULL ELSE '2026-12-05'::date END
FROM generate_series(100,219) g;
INSERT INTO compras_detalle(id_detalle,id_oc,id_sc_detalle,id_producto,cantidad,precio_unitario)
OVERRIDING SYSTEM VALUE SELECT g,g,g,1,CASE WHEN g=202 THEN 2 ELSE 1 END,
  CASE WHEN g=100 THEN 100000.50 ELSE 100000 END FROM generate_series(100,219) g;
INSERT INTO compras_oc(id_oc,id_proveedor,id_empleado,estado,folio) OVERRIDING SYSTEM VALUE
VALUES(220,1,501,'BORRADOR','OC-QA-220');
INSERT INTO compras_oc(id_oc,id_proveedor,id_empleado,fecha_emision,fecha_entrega_esperada,total,estado,folio)
OVERRIDING SYSTEM VALUE VALUES
(221,1,501,'2026-12-01 13:00:00','2026-12-05',119000,'EMITIDA','OC-QA-221'),
(222,1,501,'2026-12-01 13:00:00','2026-12-05',119000,'CON_PROBLEMAS','OC-QA-222'),
(223,1,501,'2026-12-01 13:00:00','2026-12-05',119000,'CANCELADA','OC-QA-223');
-- El backend real solo puede leer esta base durante la demostración.
CREATE ROLE compras_api_lectura LOGIN PASSWORD 'qa-local-lectura';
GRANT CONNECT ON DATABASE erp_local TO compras_api_lectura;
GRANT USAGE ON SCHEMA compras,inventario,logistica,rrhh TO compras_api_lectura;
GRANT SELECT ON ALL TABLES IN SCHEMA compras,inventario,logistica,rrhh TO compras_api_lectura;
ALTER ROLE compras_api_lectura SET default_transaction_read_only=on;
