-- Vistas de reportería para Power BI (solo lectura). No modifican tablas del módulo.
-- Aplicar sobre la base local ya migrada. Se puede ejecutar más de una vez.
BEGIN;
CREATE SCHEMA IF NOT EXISTS bi;
DROP VIEW IF EXISTS bi.v_caja, bi.v_puente_caja, bi.v_movimientos, bi.v_obligaciones,
  bi.v_vencimientos, bi.v_operaciones, bi.v_operaciones_pendientes;

-- Saldo de la caja general.
CREATE VIEW bi.v_caja AS
SELECT id_cuenta, nombre AS cuenta, moneda, saldo_inicial, saldo_actual
FROM finanzas.v_saldo_caja;

-- Puente de caja: saldo inicial, más ingresos, menos egresos (para el gráfico de cascada).
CREATE VIEW bi.v_puente_caja AS
SELECT 1 AS orden, 'Saldo inicial'::text AS concepto, c.saldo_inicial AS monto
FROM finanzas.cuenta_financiera c WHERE c.id_cuenta = 1
UNION ALL
SELECT 2, 'Ingresos', COALESCE(SUM(m.monto), 0)
FROM finanzas.movimiento_financiero m WHERE m.id_cuenta = 1 AND m.tipo_flujo = 'ingreso'
UNION ALL
SELECT 3, 'Egresos', -COALESCE(SUM(m.monto), 0)
FROM finanzas.movimiento_financiero m WHERE m.id_cuenta = 1 AND m.tipo_flujo = 'egreso';

-- Movimientos de caja (ingresos y egresos ejecutados), en hora de Chile.
CREATE VIEW bi.v_movimientos AS
SELECT m.id_mov_fin, m.id_operacion, m.tipo_flujo, m.monto,
       CASE m.tipo_flujo WHEN 'ingreso' THEN m.monto ELSE -m.monto END AS monto_con_signo,
       (m.fecha_movimiento AT TIME ZONE 'America/Santiago') AS fecha_movimiento,
       (m.fecha_movimiento AT TIME ZONE 'America/Santiago')::date AS fecha
FROM finanzas.movimiento_financiero m;

-- Cuentas por cobrar y por pagar en una sola tabla.
CREATE VIEW bi.v_obligaciones AS
SELECT 'Por cobrar'::text AS tipo, 'Venta ' || id_venta AS referencia, monto_total, saldo_pendiente,
       monto_total - saldo_pendiente AS pagado, estado, fecha_emision, fecha_vencimiento
FROM finanzas.cuenta_cobrar
UNION ALL
SELECT 'Por pagar', 'OC ' || id_oc, monto_total, saldo_pendiente,
       monto_total - saldo_pendiente, estado, fecha_emision, fecha_vencimiento
FROM finanzas.cuenta_pagar;

-- Cuentas con vencimiento y saldo pendiente.
CREATE VIEW bi.v_vencimientos AS
SELECT tipo, referencia, fecha_vencimiento, estado, saldo_pendiente
FROM bi.v_obligaciones
WHERE fecha_vencimiento IS NOT NULL AND saldo_pendiente > 0;

-- Operaciones de pago con su origen y estado, en hora de Chile.
CREATE VIEW bi.v_operaciones AS
SELECT o.id_operacion,
       CASE WHEN o.id_cxc IS NOT NULL THEN 'Venta'
            WHEN o.id_cxp IS NOT NULL THEN 'Compra'
            WHEN o.id_remuneracion IS NOT NULL THEN 'Remuneración'
            ELSE 'Reembolso' END AS origen,
       COALESCE('Venta ' || c.id_venta, 'OC ' || p.id_oc, 'Reembolso ' || o.id_reembolso,
                'Remuneración ' || o.id_remuneracion) AS referencia,
       o.monto, o.metodo_pago, o.estado,
       (o.fecha_solicitud AT TIME ZONE 'America/Santiago') AS fecha_solicitud,
       (o.fecha_ejecucion AT TIME ZONE 'America/Santiago') AS fecha_ejecucion
FROM finanzas.operacion_financiera o
LEFT JOIN finanzas.cuenta_cobrar c USING (id_cxc)
LEFT JOIN finanzas.cuenta_pagar p USING (id_cxp);

-- Operaciones que esperan aprobación.
CREATE VIEW bi.v_operaciones_pendientes AS
SELECT id_operacion, origen, referencia, fecha_solicitud, monto
FROM bi.v_operaciones WHERE estado = 'pendiente';
COMMIT;
