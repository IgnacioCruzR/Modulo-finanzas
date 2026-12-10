-- Exclusivamente para el PostgreSQL efimero de Test-CierreErp.ps1.
-- Datos QA, no adaptadores de referencia ni sesiones simuladas.
CREATE EXTENSION IF NOT EXISTS pgcrypto;
INSERT INTO rrhh.rol(nombre) VALUES ('Administrador'),('CRM_EJECUTIVO') ON CONFLICT DO NOTHING;
INSERT INTO rrhh.empleado(id_empleado,rut,nombre,apellido,email,fecha_ingreso) VALUES
 (42,'11111111-1','QA Jefatura','US16','qa-jefe@example.test','2026-01-01'),
 (43,'22222222-2','QA Analista','US16','qa-analista@example.test','2026-01-01'),
 (50,'33333333-3','QA Empleado','US16','qa-empleado@example.test','2026-01-01');
INSERT INTO rrhh.usuario(id_empleado,password_hash) SELECT id_empleado,crypt('QaOnly123!',gen_salt('bf',8)) FROM rrhh.empleado;
INSERT INTO rrhh.empleado_rol SELECT 42,id_rol FROM rrhh.rol WHERE nombre IN ('JEFE_FINANZAS','Administrador','CRM_EJECUTIVO');
INSERT INTO rrhh.empleado_rol SELECT 43,id_rol FROM rrhh.rol WHERE nombre='ANALISTA_FINANZAS';
INSERT INTO rrhh.contrato(id_contrato,id_empleado,fecha_inicio,tipo_contrato,sueldo_base) VALUES(75,50,'2026-01-01','Indefinido',1000000);
INSERT INTO rrhh.liquidacion(id_liquidacion,id_empleado,id_contrato,periodo,monto_liquido,fecha_programada_pago,estado_aprobacion) VALUES
 (501,50,75,'2026-11-01',850000,'2026-01-01','aprobada'),
 (505,50,75,'2026-10-01',100,'2026-01-01','aprobada'),
 (506,50,75,'2026-09-01',100,'2026-01-01','aprobada');
