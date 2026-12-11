import { ConflictException, ForbiddenException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export interface OrdenCompraRest {
  id_oc: number; folio: string; estado: 'COMPLETADA'; habilitada_pago: true;
  id_proveedor: number; rut_proveedor: string; razon_social: string;
  subtotal: number; impuesto: number; monto_total: number; moneda: 'CLP';
  fecha_emision: string; fecha_recepcion_real: string;
}
export interface OrdenCompraConsulta {
  id_oc: number;
  folio: string;
  estado: string;
  razon_social: string;
  monto_total: number;
  fecha_recepcion_real: string | null;
}
const incompatible = () => new ServiceUnavailableException('Compras devolvió datos incompatibles con el contrato REST de OC completadas.');
const entero = (v: unknown, min = 1): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= 9999999999999;
const ID_OC = /^[1-9]\d{0,12}$/;
/** Lista explícita de OC; vacía significa ninguna, nunca todo el histórico. */
export function seleccionOrdenesCompras(valor: unknown): ReadonlySet<string> {
  if (valor === undefined || valor === '') return new Set();
  if (typeof valor !== 'string') throw new ServiceUnavailableException('La selección de OC de Compras es inválida.');
  const ids = valor.split(',').map(id => id.trim());
  if (ids.length > 5000 || ids.some(id => !ID_OC.test(id) || !entero(Number(id)))) {
    throw new ServiceUnavailableException('COMPRAS_REST_OC_PERMITIDAS debe contener IDs positivos separados por comas.');
  }
  return new Set(ids);
}
export function primerIdOrdenesCompras(valor: unknown): number | undefined {
  if (valor === undefined || valor === '') return undefined;
  if (typeof valor !== 'string' || !ID_OC.test(valor)) {
    throw new ServiceUnavailableException('COMPRAS_REST_OC_ID_DESDE debe ser un ID de OC positivo.');
  }
  return Number(valor);
}

export function ordenEnSeleccion(id: number, permitidas: ReadonlySet<string>, primerId?: number): boolean {
  return permitidas.has(String(id)) || (primerId !== undefined && id >= primerId);
}
const texto = (v: unknown, max: number): v is string => typeof v === 'string' && !!v.trim() && v.length <= max;
function fecha(v: unknown): v is string {
  return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
    && Number.isFinite(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v;
}
function fechaHora(v: unknown): v is string {
  return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(v)
    && fecha(v.slice(0, 10)) && Number.isFinite(Date.parse(v));
}
export function corteOrdenesCompras(valor: unknown): string | undefined {
  if (valor === undefined || valor === '') return undefined;
  if (!fechaHora(valor)) throw new ServiceUnavailableException('COMPRAS_REST_OC_COMPLETADAS_DESDE debe ser una fecha y hora ISO con zona.');
  return new Date(valor).toISOString();
}
function completadaDesde(orden: Record<string, unknown>, desde: string): boolean {
  if (orden.fecha_completada === null) return false;
  if (!fechaHora(orden.fecha_completada)) throw incompatible();
  return Date.parse(orden.fecha_completada) >= Date.parse(desde);
}
/** No redondea montos ni deduce habilitación: exige ambas señales del contrato. */
export function validarOrdenCompraRest(valor: unknown): OrdenCompraRest {
  if (!valor || typeof valor !== 'object' || Array.isArray(valor)) throw incompatible();
  const r = valor as Record<string, unknown>;
  if (!entero(r.id_oc) || !entero(r.id_proveedor) || !texto(r.folio, 100)
    || !texto(r.rut_proveedor, 30) || !texto(r.razon_social, 255)
    || !entero(r.subtotal, 0) || !entero(r.impuesto, 0) || !entero(r.monto_total)
    || r.subtotal + r.impuesto !== r.monto_total || r.moneda !== 'CLP'
    || typeof r.estado !== 'string' || typeof r.habilitada_pago !== 'boolean'
    || !fecha(r.fecha_recepcion_real) || !fechaHora(r.fecha_emision)) throw incompatible();
  if (r.estado !== 'COMPLETADA' || r.habilitada_pago !== true) {
    throw new ConflictException('La OC no está COMPLETADA y habilitada para pago.');
  }
  return {
    id_oc: r.id_oc, folio: r.folio, estado: 'COMPLETADA', habilitada_pago: true,
    id_proveedor: r.id_proveedor, rut_proveedor: r.rut_proveedor, razon_social: r.razon_social,
    subtotal: r.subtotal, impuesto: r.impuesto, monto_total: r.monto_total, moneda: 'CLP',
    fecha_emision: r.fecha_emision, fecha_recepcion_real: r.fecha_recepcion_real,
  };
}

@Injectable()
export class OrdenesComprasRestClient {
  constructor(private readonly config: ConfigService) {}
  get habilitado() { return this.config.get('COMPRAS_REST_ENABLED') === 'true'; }
  private async obtener(ruta: string, pagina?: number, desde?: string, soloHabilitadas = true): Promise<unknown> {
    if (!this.habilitado) throw new ServiceUnavailableException('Integración REST de Compras deshabilitada.');
    const base = this.config.get<string>('COMPRAS_REST_BASE_URL');
    const clave = this.config.get<string>('COMPRAS_REST_API_KEY');
    const timeout = Number(this.config.get('COMPRAS_REST_TIMEOUT_MS') ?? 5000);
    const url = base && URL.canParse(base) ? new URL(base) : null;
    if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash
      || !clave || /[\r\n]/.test(clave) || !Number.isInteger(timeout) || timeout < 1 || timeout > 30000) {
      throw new ServiceUnavailableException('Falta configurar correctamente la URL, clave o tiempo de espera de Compras.');
    }
    url.pathname = url.pathname.replace(/\/+$/, '') + '/api/integracion/finanzas/ordenes' + ruta;
    if (pagina !== undefined) {
      if (soloHabilitadas) url.searchParams.set('habilitada', 'true');
      if (desde !== undefined) url.searchParams.set('completada_desde', desde);
      // La primera consulta respeta la URL propuesta sin parámetros adicionales.
      if (pagina > 1) url.searchParams.set('page', String(pagina));
    }
    let respuesta: Response;
    try {
      respuesta = await fetch(url, { headers: { Accept: 'application/json', 'X-Api-Key': clave },
        redirect: 'error', signal: AbortSignal.timeout(timeout) });
    } catch { throw new ServiceUnavailableException('No se pudo consultar Compras.'); }
    if (respuesta.status === 404) { void respuesta.body?.cancel(); throw new NotFoundException('OC inexistente o no disponible en Compras.'); }
    if (!respuesta.ok || respuesta.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      void respuesta.body?.cancel(); throw new ServiceUnavailableException('Compras no pudo entregar la OC; revisa disponibilidad y credenciales.');
    }
    return respuesta.json().catch(() => { throw incompatible(); });
  }
  async orden(id: string, desde?: string) {
    if (!/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id))) throw incompatible();
    const origen = await this.obtener('/' + encodeURIComponent(id));
    if (!esOrden(origen) || String(origen.id_oc) !== id) throw incompatible();
    if (desde !== undefined && !completadaDesde(origen, desde)) {
      throw new ForbiddenException('La OC no se completó dentro del período de importación de Finanzas.');
    }
    return validarOrdenCompraRest(origen);
  }
  async listar(permitidas?: ReadonlySet<string>, desde?: string, primerId?: number): Promise<OrdenCompraRest[]> {
    const ordenes = await this.listarElementos(desde);
    const seleccionadas = permitidas === undefined ? ordenes : ordenes.filter(orden => ordenEnSeleccion(orden.id_oc, permitidas, primerId));
    return seleccionadas.map(validarOrdenCompraRest);
  }
  async listarIdsDesde(desde: string): Promise<string[]> {
    return (await this.listarElementos(desde)).map(orden => String(orden.id_oc));
  }
  async listarIdsSeleccionadas(permitidas: ReadonlySet<string>, primerId: number): Promise<string[]> {
    const ordenes = await this.listarElementos();
    return ordenes.filter(orden => ordenEnSeleccion(orden.id_oc, permitidas, primerId)).map(orden => String(orden.id_oc));
  }
  async listarCatalogo(): Promise<OrdenCompraConsulta[]> {
    const ordenes = await this.listarElementos(undefined, false);
    return ordenes.map(({ id_oc, folio, estado, razon_social, monto_total, fecha_recepcion_real }) => {
      if (!texto(folio, 100) || !texto(estado, 50) || !texto(razon_social, 255)
        || typeof monto_total !== 'number' || !Number.isFinite(monto_total) || monto_total < 0
        || (fecha_recepcion_real !== null && !fecha(fecha_recepcion_real))) throw incompatible();
      return { id_oc, folio, estado, razon_social, monto_total, fecha_recepcion_real };
    }).sort((a, b) => b.id_oc - a.id_oc);
  }
  private async listarElementos(desde?: string, soloHabilitadas = true): Promise<OrdenOrigen[]> {
    const ordenes: OrdenOrigen[] = [];
    const ids = new Set<number>();
    let totalEsperado: number | undefined;
    let tamanoEsperado: number | undefined;
    let leidos = 0;
    for (let pagina = 1; pagina <= 50; pagina++) {
      const respuesta = await this.obtener('', pagina, desde, soloHabilitadas);
      const directa = Array.isArray(respuesta);
      const sobre = respuesta as { items?: unknown; total?: unknown; page?: unknown; pageSize?: unknown } | null;
      const items = directa ? respuesta : sobre?.items;
      if (!Array.isArray(items) || items.length > 5000 || (!directa && (!sobre || !entero(sobre.total, 0)
        || sobre.total > 5000 || sobre.page !== pagina || !entero(sobre.pageSize) || sobre.pageSize > 100
        || items.length > sobre.pageSize))) throw incompatible();
      if (!directa) {
        const total = sobre!.total as number, tamano = sobre!.pageSize as number;
        if ((totalEsperado !== undefined && total !== totalEsperado) || (tamanoEsperado !== undefined && tamano !== tamanoEsperado)) throw incompatible();
        totalEsperado = total; tamanoEsperado = tamano;
      } else if (pagina !== 1) throw incompatible();
      for (const item of items) {
        if (!esOrden(item)) throw incompatible();
        if (ids.has(item.id_oc)) throw incompatible();
        ids.add(item.id_oc);
        if (desde === undefined || completadaDesde(item, desde)) ordenes.push(item);
      }
      leidos += items.length;
      if (directa || leidos === totalEsperado) return ordenes;
      if (items.length !== tamanoEsperado || leidos > totalEsperado!) throw incompatible();
    }
    throw new ServiceUnavailableException('El listado de Compras supera el límite de páginas de este MVP.');
  }
}

type OrdenOrigen = Record<string, unknown> & { id_oc: number };
function esOrden(valor: unknown): valor is OrdenOrigen {
  return !!valor && typeof valor === 'object' && 'id_oc' in valor && entero(valor.id_oc);
}
