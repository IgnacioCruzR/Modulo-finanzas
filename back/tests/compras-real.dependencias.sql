-- Solo PostgreSQL efímero del runner. Sustitutos mínimos, no módulos reales.
CREATE SCHEMA compras;
CREATE SCHEMA inventario;
CREATE TABLE inventario.inv_producto(id_producto integer PRIMARY KEY);
INSERT INTO inventario.inv_producto VALUES(1);
CREATE SCHEMA logistica;
CREATE TABLE logistica.log_recepcion(id integer PRIMARY KEY,id_oc integer,fecha_recepcion timestamp);
CREATE TABLE logistica.log_recepcion_detalle(recepcion_id integer,id_producto integer,cantidad_recibida integer,cantidad_danada integer);
CREATE TABLE logistica.test_log_rrhh_empleado(id_empleado integer PRIMARY KEY,nombre text);
INSERT INTO logistica.test_log_rrhh_empleado VALUES(501,'Comprador ficticio QA');
CREATE SCHEMA rrhh;
CREATE TABLE rrhh.rol(nombre text);
