-- Sprint 4: vistas de solo lectura para Power BI (conectar Power BI a estas vistas, no a las tablas).
-- No modifica tablas ni datos. Reversa: DROP VIEW IF EXISTS finanzas.vw_bi_* ;
BEGIN;

CREATE OR REPLACE VIEW finanzas.vw_bi_operaciones AS
SELECT o.id_operacion,
       CASE WHEN o.id_cxc IS NOT NULL THEN 'Cobro (Ventas)'
            WHEN o.id_cxp IS NOT NULL THEN 'Pago a proveedor (Compras)'
            WHEN o.id_reembolso IS NOT NULL THEN 'Reembolso (Postventa)'
            ELSE 'Remuneración (RRHH)' END                         AS origen,
       o.estado, o.metodo_pago, o.monto,
       o.fecha_solicitud, o.fecha_ejecucion,
       a.id_autorizador, a.decision, a.fecha_autorizacion,
       ROUND(EXTRACT(EPOCH FROM (a.fecha_autorizacion - o.fecha_solicitud))/3600.0, 2) AS horas_hasta_decision,
       m.tipo_flujo, m.fecha_movimiento,
       c.id_venta, p.id_oc
FROM finanzas.operacion_financiera o
LEFT JOIN finanzas.autorizacion_financiera a ON a.id_operacion = o.id_operacion
LEFT JOIN finanzas.movimiento_financiero  m ON m.id_operacion = o.id_operacion
LEFT JOIN finanzas.cuenta_cobrar c ON c.id_cxc = o.id_cxc
LEFT JOIN finanzas.cuenta_pagar  p ON p.id_cxp = o.id_cxp;

CREATE OR REPLACE VIEW finanzas.vw_bi_cartera AS
SELECT 'Por cobrar'::text AS tipo, id_cxc AS id_cuenta, id_venta AS id_origen, monto_total, saldo_pendiente,
       monto_total - saldo_pendiente AS monto_saldado, fecha_emision, fecha_vencimiento, estado,
       CASE WHEN saldo_pendiente > 0 AND fecha_vencimiento < CURRENT_DATE
            THEN CURRENT_DATE - fecha_vencimiento ELSE 0 END AS dias_vencido
FROM finanzas.cuenta_cobrar WHERE estado <> 'anulada'
UNION ALL
SELECT 'Por pagar', id_cxp, id_oc, monto_total, saldo_pendiente,
       monto_total - saldo_pendiente, fecha_emision, fecha_vencimiento, estado,
       CASE WHEN saldo_pendiente > 0 AND fecha_vencimiento < CURRENT_DATE
            THEN CURRENT_DATE - fecha_vencimiento ELSE 0 END
FROM finanzas.cuenta_pagar WHERE estado <> 'anulada';

CREATE OR REPLACE VIEW finanzas.vw_bi_flujo_mensual AS
SELECT date_trunc('month', fecha_movimiento AT TIME ZONE 'America/Santiago')::date AS mes,
       SUM(monto) FILTER (WHERE tipo_flujo = 'ingreso') AS ingresos,
       SUM(monto) FILTER (WHERE tipo_flujo = 'egreso')  AS egresos
FROM finanzas.movimiento_financiero GROUP BY 1;

-- KPIs estrategicos en una fila (los mismos que se definen como medidas DAX).
CREATE OR REPLACE VIEW finanzas.vw_bi_kpi_resumen AS
SELECT
  (SELECT saldo_actual FROM finanzas.v_saldo_caja WHERE id_cuenta = 1)                    AS saldo_caja,
  (SELECT COALESCE(SUM(monto),0) FROM finanzas.movimiento_financiero WHERE tipo_flujo='ingreso') AS ingresos,
  (SELECT COALESCE(SUM(monto),0) FROM finanzas.movimiento_financiero WHERE tipo_flujo='egreso')  AS egresos,
  ROUND(100.0 * (SELECT SUM(monto_total - saldo_pendiente) FROM finanzas.cuenta_cobrar WHERE estado<>'anulada')
        / NULLIF((SELECT SUM(monto_total) FROM finanzas.cuenta_cobrar WHERE estado<>'anulada'),0), 1) AS tasa_cobranza_pct,
  ROUND(100.0 * (SELECT COALESCE(SUM(saldo_pendiente),0) FROM finanzas.cuenta_cobrar
                 WHERE saldo_pendiente>0 AND fecha_vencimiento < CURRENT_DATE)
        / NULLIF((SELECT SUM(saldo_pendiente) FROM finanzas.cuenta_cobrar),0), 1)          AS cartera_vencida_pct,
  ROUND(100.0 * (SELECT COUNT(*) FROM finanzas.autorizacion_financiera WHERE decision='aprobada')
        / NULLIF((SELECT COUNT(*) FROM finanzas.autorizacion_financiera),0), 1)            AS tasa_aprobacion_pct,
  (SELECT ROUND(AVG(horas_hasta_decision),1) FROM finanzas.vw_bi_operaciones WHERE decision IS NOT NULL) AS horas_promedio_decision,
  (SELECT COUNT(*) FROM finanzas.operacion_financiera WHERE estado='pendiente')            AS operaciones_pendientes,
  (SELECT COALESCE(SUM(saldo_pendiente),0) FROM finanzas.cuenta_pagar WHERE saldo_pendiente>0) AS deuda_proveedores;
COMMIT;
