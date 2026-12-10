-- Exclusivo del PostgreSQL efímero creado por scripts/Test-Rrhh.ps1.
INSERT INTO rrhh.rol(nombre) VALUES('JEFE_FINANZAS'),('ANALISTA_FINANZAS');
INSERT INTO rrhh.empleado(id_empleado,rut,nombre,apellido,fecha_ingreso) VALUES
  (42,'11111111-1','Jefatura','Prueba','2026-01-01'),
  (50,'22222222-2','Empleado','Prueba','2026-01-01');
INSERT INTO rrhh.usuario(id_empleado,password_hash) VALUES(42,'solo-fixture-no-login');
INSERT INTO rrhh.empleado_rol(id_empleado,id_rol) SELECT 42,id_rol FROM rrhh.rol WHERE nombre='JEFE_FINANZAS';
INSERT INTO rrhh.contrato(id_contrato,id_empleado,fecha_inicio,tipo_contrato,sueldo_base) VALUES(75,50,'2026-01-01','Indefinido',1000000);
INSERT INTO rrhh.liquidacion(id_liquidacion,id_empleado,id_contrato,periodo,monto_liquido,fecha_programada_pago,estado_aprobacion) VALUES
 (501,50,75,'2026-11-01',850000.50,'2026-01-01','aprobada'),
 (502,50,75,'2026-10-01',100,'2026-01-01','pendiente'),
 (503,50,75,'2026-12-01',100,'2999-01-01','aprobada'),
 (504,50,75,'2026-09-01',50000000,'2026-01-01','aprobada'),
 (505,50,75,'2026-08-01',100,'2026-01-01','aprobada'),
 (506,50,75,'2026-07-01',100,'2026-01-01','aprobada');
