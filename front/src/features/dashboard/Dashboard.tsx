/// <reference lib="es2023.intl" />
import { useEffect, useState } from 'react';
import { FinanceLayout, type FinancePage } from '../../shared/layout/FinanceLayout';
import { api } from '../../shared/services/api/client';
import './Dashboard.css';

type Importe = `${number}`;
type MesFinanciero = { mes: string; ingresos: Importe; egresos: Importe };
type Resumen = {
  ingresos: Importe;
  egresos: Importe;
  flujo_neto: Importe;
  meses: MesFinanciero[];
  saldo_actual: Importe | null;
  por_cobrar: Importe;
  por_pagar: Importe;
  operaciones_pendientes: number;
};
type Estado = { tipo: 'cargando' } | { tipo: 'listo'; resumen: Resumen } | { tipo: 'error'; mensaje: string };

const periodos = ['3', '6', '12'] as const;
const numero = new Intl.NumberFormat('es-CL');
const moneda = new Intl.NumberFormat('es-CL', {
  style: 'currency', currency: 'CLP', currencyDisplay: 'narrowSymbol', maximumFractionDigits: 2,
});
const monedaCompacta = new Intl.NumberFormat('es-CL', {
  style: 'currency', currency: 'CLP', currencyDisplay: 'narrowSymbol', notation: 'compact', maximumFractionDigits: 1,
});
const mesCorto = new Intl.DateTimeFormat('es-CL', { month: 'short', timeZone: 'UTC' });
const mesCompleto = new Intl.DateTimeFormat('es-CL', { month: 'long', year: 'numeric', timeZone: 'UTC' });

const chart = {
  left: 90,
  right: 780,
  top: 28,
  bottom: 246,
};

function fechaMes(mes: string) {
  return new Date(`${mes}-01T00:00:00Z`);
}

function MonthlyChart({ meses }: { meses: MesFinanciero[] }) {
  const mayor = Math.max(...meses.flatMap(({ ingresos, egresos }) => [Number(ingresos), Number(egresos)]));
  const pasoMinimo = Math.max(1, mayor / 4);
  const escala = 10 ** Math.floor(Math.log10(pasoMinimo));
  const paso = ([1, 2, 2.5, 5].find((factor) => factor * escala >= pasoMinimo) ?? 10) * escala;
  const y = (valor: number) => chart.bottom - (valor / (paso * 4)) * (chart.bottom - chart.top);
  const groupWidth = (chart.right - chart.left) / meses.length;
  const puntos = meses.map((item, index) => ({
    ...item,
    x: chart.left + groupWidth * (index + 0.5),
    ingresoY: y(Number(item.ingresos)),
    egresoY: y(Number(item.egresos)),
    descripcion: `${mesCompleto.format(fechaMes(item.mes))}. Ingresos ${moneda.format(item.ingresos)}. Egresos ${moneda.format(item.egresos)}.`,
  }));

  return (
    <section className="chart-card" aria-labelledby="chart-title">
      <div className="chart-heading">
        <h2 id="chart-title">Ingresos y egresos mensuales</h2>
      </div>
      {mayor === 0 && <p className="dashboard-notice">No hay movimientos ejecutados en este período.</p>}
      <div className="chart-scroll">
        <svg
          className="monthly-chart"
          viewBox="0 0 930 280"
          preserveAspectRatio="none"
          role="img"
          aria-labelledby="chart-title chart-description"
        >
          <desc id="chart-description">{puntos.map(({ descripcion }) => descripcion).join(' ')}</desc>
          {[0, 1, 2, 3, 4].map((tick) => {
            const value = tick * paso;
            const tickY = y(value);
            return (
              <g key={tick}>
                <line x1={chart.left} y1={tickY} x2={chart.right} y2={tickY} className="chart-grid" />
                <text x={chart.left - 9} y={tickY + 4} className="chart-axis-label" textAnchor="end">
                  {monedaCompacta.format(value)}
                </text>
              </g>
            );
          })}
          {puntos.map(({ mes, x, ingresoY, egresoY, descripcion }) => (
            <g key={mes}>
              <title>{descripcion}</title>
              <rect
                x={x - 23}
                y={ingresoY}
                width="22"
                height={chart.bottom - ingresoY}
                rx="3"
                className="chart-bar-income"
              />
              <rect
                x={x + 1}
                y={egresoY}
                width="22"
                height={chart.bottom - egresoY}
                rx="3"
                className="chart-bar-expense"
              />
              <text x={x} y={chart.bottom + 23} className="chart-month-label" textAnchor="middle">
                {mesCorto.format(fechaMes(mes)).replace(/\.$/, '')}
              </text>
            </g>
          ))}
          <polyline points={puntos.map(({ x, ingresoY }) => `${x - 12},${ingresoY}`).join(' ')} className="chart-line-income" />
          <polyline points={puntos.map(({ x, egresoY }) => `${x + 12},${egresoY}`).join(' ')} className="chart-line-expense" />
          <g className="chart-legend">
            <line x1="800" y1="128" x2="822" y2="128" className="chart-line-income" />
            <text x="830" y="133">Ingresos</text>
            <line x1="800" y1="154" x2="822" y2="154" className="chart-line-expense" />
            <text x="830" y="159">Egresos</text>
          </g>
        </svg>
      </div>
    </section>
  );
}

function Dashboard({ onNavigate }: { onNavigate: (page: FinancePage) => void }) {
  const [estado, setEstado] = useState<Estado>({ tipo: 'cargando' });
  const [periodo, setPeriodo] = useState<(typeof periodos)[number]>('12');
  const [intento, setIntento] = useState(0);

  useEffect(() => {
    const solicitud = new AbortController();
    api<Resumen>(`/dashboard?meses=${periodo}`, { signal: solicitud.signal }).then((resumen) => {
      if (!Array.isArray(resumen?.meses) || resumen.meses.length !== Number(periodo)) {
        throw new Error('La API no devolvió el resumen financiero esperado.');
      }
      if (!solicitud.signal.aborted) setEstado({ tipo: 'listo', resumen });
    }).catch((error: unknown) => {
      if (solicitud.signal.aborted) return;
      setEstado({ tipo: 'error', mensaje: error instanceof Error ? error.message : 'Intenta cargar el resumen otra vez.' });
    });
    return () => solicitud.abort();
  }, [intento, periodo]);

  return (
    <FinanceLayout activePage="Dashboard" onNavigate={onNavigate} footerNote="Movimientos de caja · CLP" layoutClassName="dashboard-page">
      <main className="dashboard-content">
        <div className="page-heading">
          <div>
            <p className="page-eyebrow">LESGO · MÓDULO FINANCIERO</p>
            <h1>Panel de Control Financiero</h1>
          </div>
          <select className="period-badge" aria-label="Período del flujo de caja" value={periodo} onChange={(event) => {
            const seleccionado = periodos.find((valor) => valor === event.target.value);
            if (seleccionado === undefined) return;
            setEstado({ tipo: 'cargando' });
            setPeriodo(seleccionado);
          }}>
            {periodos.map((meses) => <option key={meses} value={meses}>Últimos {meses} meses</option>)}
          </select>
        </div>
        {estado.tipo === 'cargando' && <p className="dashboard-notice" role="status">Cargando resumen financiero…</p>}
        {estado.tipo === 'error' && (
          <section className="chart-card dashboard-load-error" aria-labelledby="dashboard-error-title">
            <h2 id="dashboard-error-title">No se pudo cargar el resumen</h2>
            <p role="alert">{estado.mensaje}</p>
            <button type="button" onClick={() => {
              setEstado({ tipo: 'cargando' });
              setIntento((anterior) => anterior + 1);
            }}>Reintentar</button>
          </section>
        )}
        {estado.tipo === 'listo' && <>
          <section className="metrics-grid" aria-label="Flujo de caja del período">
            <article className="metric-card">
              <h2>Ingresos totales</h2>
              <p className="metric-value">{moneda.format(estado.resumen.ingresos)}</p>
            </article>
            <article className="metric-card">
              <h2>Egresos totales</h2>
              <p className="metric-value">{moneda.format(estado.resumen.egresos)}</p>
            </article>
            <article className="metric-card">
              <h2>Flujo neto de caja</h2>
              <p className="metric-value">{moneda.format(estado.resumen.flujo_neto)}</p>
            </article>
          </section>
          <section className="metrics-grid" aria-label="Situación financiera actual">
            <article className="metric-card">
              <h2>Saldo actual de caja</h2>
              <p className="metric-value">
                {estado.resumen.saldo_actual === null ? 'Caja sin configurar' : moneda.format(estado.resumen.saldo_actual)}
              </p>
            </article>
            <article className="metric-card">
              <h2>Obligaciones pendientes</h2>
              <dl className="metric-balances">
                <div><dt>Por cobrar</dt><dd>{moneda.format(estado.resumen.por_cobrar)}</dd></div>
                <div><dt>Por pagar</dt><dd>{moneda.format(estado.resumen.por_pagar)}</dd></div>
              </dl>
            </article>
            <article className="metric-card">
              <h2>Operaciones pendientes</h2>
              <p className="metric-value">{numero.format(estado.resumen.operaciones_pendientes)}</p>
            </article>
          </section>
          <MonthlyChart meses={estado.resumen.meses} />
        </>}
      </main>
    </FinanceLayout>
  );
}

export default Dashboard;
