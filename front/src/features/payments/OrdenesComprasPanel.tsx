import { useEffect, useState } from 'react';
import { api } from '../../shared/services/api/client';

interface OrdenCompra {
  id_oc: number;
  folio: string;
  estado: string;
  razon_social: string;
  monto_total: number;
  fecha_recepcion_real: string | null;
}

const TAMANO_PAGINA = 20;
const moneda = new Intl.NumberFormat('es-CL', { style: 'currency', currency: 'CLP', maximumFractionDigits: 2 });
const fecha = new Intl.DateTimeFormat('es-CL');

function nombreEstado(estado: string) {
  return estado[0].toUpperCase() + estado.slice(1).toLowerCase().replaceAll('_', ' ');
}

export function OrdenesComprasPanel() {
  const [ordenes, setOrdenes] = useState<OrdenCompra[] | null>(null);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const [busqueda, setBusqueda] = useState('');
  const [estado, setEstado] = useState('');
  const [pagina, setPagina] = useState(1);

  useEffect(() => {
    const solicitud = new AbortController();
    const { signal } = solicitud;
    api<OrdenCompra[]>('/integracion/compras/ordenes/catalogo', { signal }).then(resultado => {
      if (!signal.aborted) setOrdenes(resultado);
    }).catch((fallo: Error) => {
      if (!signal.aborted) setError(fallo.message);
    });
    return () => solicitud.abort();
  }, [revision]);

  function actualizar() {
    setOrdenes(null);
    setError('');
    setPagina(1);
    setRevision(actual => actual + 1);
  }

  const termino = busqueda.trim().toLocaleLowerCase('es-CL');
  const estados = [...new Set(ordenes?.map(orden => orden.estado))].sort();
  const filtroEstado = estados.includes(estado) ? estado : '';
  const filtradas = ordenes?.filter(orden => (!filtroEstado || orden.estado === filtroEstado)
    && [orden.folio, orden.razon_social, String(orden.id_oc)].some(campo => campo.toLocaleLowerCase('es-CL').includes(termino))) ?? [];
  const totalPaginas = Math.ceil(filtradas.length / TAMANO_PAGINA);
  const visibles = filtradas.slice((pagina - 1) * TAMANO_PAGINA, pagina * TAMANO_PAGINA);

  return (
    <section id="ordenes-de-compras" className="cash-panel" aria-labelledby="ordenes-de-compras-titulo">
      <header className="cash-panel-heading">
        <div>
          <h2 id="ordenes-de-compras-titulo">Órdenes de Compras</h2>
          {ordenes && <p role="status">{filtradas.length} de {ordenes.length} órdenes</p>}
        </div>
        <button type="button" className="cash-button secondary" disabled={!ordenes && !error} onClick={actualizar}>Actualizar</button>
      </header>
      {error && <p role="alert">{error}</p>}
      {!ordenes && !error && <p role="status">Consultando órdenes de Compras…</p>}
      {ordenes && <>
        <div className="cash-purchase-filters">
          <label className="cash-filter-field">Buscar orden
            <input type="search" placeholder="Folio, ID o proveedor" value={busqueda}
              onChange={event => { setBusqueda(event.target.value); setPagina(1); }} />
          </label>
          <div className="cash-filter-field">
            <label htmlFor="ordenes-compras-estado">Estado</label>
            <select id="ordenes-compras-estado" value={filtroEstado} onChange={event => { setEstado(event.target.value); setPagina(1); }}>
              <option value="">Todos</option>
              {estados.map(valor => <option key={valor} value={valor}>{nombreEstado(valor)}</option>)}
            </select>
          </div>
        </div>
        {visibles.length ? <div className="cash-table-wrap">
          <table className="cash-table cash-purchase-table">
            <thead><tr><th scope="col">Folio</th><th scope="col">Proveedor</th><th scope="col">Estado</th><th scope="col">Recepción</th><th scope="col">Total</th></tr></thead>
            <tbody>{visibles.map(orden => <tr key={orden.id_oc}>
              <td><strong>{orden.folio}</strong></td>
              <td>{orden.razon_social}</td>
              <td>{nombreEstado(orden.estado)}</td>
              <td>{orden.fecha_recepcion_real ? fecha.format(new Date(`${orden.fecha_recepcion_real}T12:00:00`)) : '—'}</td>
              <td className="cash-amount">{moneda.format(orden.monto_total)}</td>
            </tr>)}</tbody>
          </table>
        </div> : <p>No hay órdenes para esta consulta.</p>}
        {totalPaginas > 1 && <nav className="cash-purchase-pagination" aria-label="Páginas de órdenes de Compras">
          <button type="button" className="cash-button secondary" onClick={() => setPagina(pagina - 1)} disabled={pagina === 1}>Anterior</button>
          <span aria-live="polite">Página {pagina} de {totalPaginas}</span>
          <button type="button" className="cash-button secondary" onClick={() => setPagina(pagina + 1)} disabled={pagina === totalPaginas}>Siguiente</button>
        </nav>}
      </>}
    </section>
  );
}
