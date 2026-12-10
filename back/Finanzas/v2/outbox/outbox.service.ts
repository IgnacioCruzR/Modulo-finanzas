import { ConflictException, Injectable, Logger, NotFoundException, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import type { Destinatario, NotificacionPago } from '../contratos/integracion-compras.contrato';
import { esEntornoLocal } from '../entorno-local';
import { conErroresDb } from '../errores-db';
import { FiltrosEventosDto } from '../compras/compras.dto';
import { calcularEspera, clasificarRespuesta, construirNotificacion, construirResolucionPostventa, FilaEvento, firmarCuerpo, RUTA_RESOLUCION_POSTVENTA, urlWebhookValida } from './notificacion';
import { ErrorHttpRrhh, RrhhClient } from '../rrhh/rrhh.client';
import { ResultadoRrhhIncompatible } from '../rrhh/resultado-rrhh';

interface FilaReservada extends FilaEvento { intentos: number; reserva_token: string }
export interface ResumenPublicacion { entregados: number; reintentos: number; fallidos: number }

function entero(valor: unknown, defecto: number, min: number, max: number): number {
  const n = valor === undefined || valor === '' ? defecto : Number(valor);
  return Number.isInteger(n) && n >= min && n <= max ? n : defecto;
}

/**
 * Outbox transaccional. Los eventos los escriben disparadores diferidos de 08 en la
 * misma transacción que cambia la operación; este servicio solo los entrega:
 *  - pull: GET /api/finanzas/eventos (el consumidor guarda su cursor `secuencia`);
 *  - push: publicador periódico opcional hacia un webhook por destinatario.
 * Entrega al menos una vez; el receptor deduplica por id_evento.
 */
@Injectable()
export class OutboxService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('Outbox');
  private temporizador?: NodeJS.Timeout;
  private ejecutando = false;
  readonly intervaloMs: number;
  readonly lote: number;
  readonly maxIntentos: number;
  readonly timeoutMs: number;
  readonly esperaBaseMs: number;
  private readonly esperaMaxMs = 3_600_000;
  private readonly secreto?: string;
  private readonly tokenPostventa: string;
  private readonly destinos: Partial<Record<Destinatario, URL>> = {};

  constructor(private readonly db: DataSource, private readonly config: ConfigService,private readonly rrhh:RrhhClient) {
    this.intervaloMs = entero(config.get('OUTBOX_INTERVALO_MS'), 5000, 500, 600_000);
    this.lote = entero(config.get('OUTBOX_LOTE'), 20, 1, 200);
    this.maxIntentos = entero(config.get('OUTBOX_MAX_INTENTOS'), 10, 1, 100);
    this.timeoutMs = entero(config.get('OUTBOX_TIMEOUT_MS'), 5000, 1, 30_000);
    this.esperaBaseMs = entero(config.get('OUTBOX_ESPERA_BASE_MS'), 5000, 100, this.esperaMaxMs);
    this.secreto = config.get<string>('OUTBOX_SECRETO') || undefined;
    this.tokenPostventa = config.get<string>('FINANCE_CALLBACK_TOKEN') ?? '';
    for (const destino of ['compras', 'ventas', 'postventa', 'rrhh'] as const) {
      const valor = config.get<string>(`OUTBOX_${destino.toUpperCase()}_URL`);
      const url = urlWebhookValida(valor);
      if (valor && !url) this.logger.error(`OUTBOX_${destino.toUpperCase()}_URL inválida: se ignora.`);
      if (destino === 'postventa' && url) {
        if (!RUTA_RESOLUCION_POSTVENTA.test(url.pathname)) {
          this.logger.error('OUTBOX_POSTVENTA_URL debe usar la ruta de resolución con {id_reembolso}.');
          continue;
        }
        if (!this.tokenPostventa.trim()) {
          this.logger.warn('Callback de Postventa deshabilitado por falta de FINANCE_CALLBACK_TOKEN.');
          continue;
        }
      }
      if (url) this.destinos[destino] = url;
    }
    // El contrato REST de Compras consulta resultados; no tiene receptor de eventos.
    // Se conserva el Outbox histórico sin intentar publicarlo hacia Compras en este modo.
    if (config.get('COMPRAS_REST_ENABLED') === 'true') delete this.destinos.compras;
    if(this.rrhhNativo){
      const base=urlWebhookValida(config.get<string>('RRHH_BASE_URL'));
      if(base)this.destinos.rrhh=base;
      else delete this.destinos.rrhh;
    }
  }
  private get rrhhNativo(){return this.config.get('RRHH_RESULTADOS_ENABLED')==='true'&&this.rrhh.habilitado;}
  private get resolucionPostventa() {
    return RUTA_RESOLUCION_POSTVENTA.test(this.destinos.postventa?.pathname ?? '');
  }

  /** Estado del publicador para /salud. */
  get modoPublicador(): 'activo' | 'deshabilitado' | 'sin-destinos' | 'falta-secreto' {
    if (this.config.get('OUTBOX_PUBLICADOR_ENABLED') !== 'true') return 'deshabilitado';
    if (Object.keys(this.destinos).length === 0) return 'sin-destinos';
    // Fuera del entorno local, el receptor debe poder verificar la firma.
    const requiereFirma = Object.keys(this.destinos).some(d => d !== 'postventa' && (d !== 'rrhh' || !this.rrhhNativo));
    if (requiereFirma && !this.secreto && !esEntornoLocal(this.config)) return 'falta-secreto';
    return 'activo';
  }

  onApplicationBootstrap() {
    const modo = this.modoPublicador;
    if (modo === 'deshabilitado') return;
    if (modo !== 'activo') { this.logger.error(`Publicador Outbox no iniciado: ${modo}.`); return; }
    this.logger.log(`Publicador Outbox activo cada ${this.intervaloMs} ms hacia: ${Object.keys(this.destinos).join(', ')}.`);
    this.temporizador = setInterval(() => { void this.publicarPendientes().catch(() => this.logger.error('Ciclo de publicación fallido.')); }, this.intervaloMs);
    this.temporizador.unref();
  }

  onModuleDestroy() { if (this.temporizador) clearInterval(this.temporizador); }

  // ------------------------------------------------------------- pull
  listar(f: FiltrosEventosDto): Promise<{ eventos: NotificacionPago[]; ultima_secuencia: string | null }> {
    return conErroresDb(this.logger, async () => {
      const filas: FilaEvento[] = await this.db.query(
        `SELECT secuencia, id_evento, tipo_evento, version, agregado_tipo, agregado_id, destinatario, payload, fecha_creacion
         FROM finanzas.evento_outbox WHERE destinatario = $1 AND secuencia > $2 ORDER BY secuencia LIMIT $3`,
        [f.destinatario, f.desde_secuencia ?? 0, f.limite ?? 100]);
      const eventos = filas.map(construirNotificacion);
      return { eventos, ultima_secuencia: eventos.at(-1)?.secuencia ?? null };
    });
  }

  resumen() {
    return conErroresDb(this.logger, async () => ({
      publicador: this.modoPublicador,
      conteo: await this.db.query(
        `SELECT destinatario, estado, count(*)::int AS cantidad, min(fecha_creacion) AS mas_antiguo
         FROM finanzas.evento_outbox GROUP BY destinatario, estado ORDER BY destinatario, estado`),
    }));
  }

  /** Devuelve un evento fallido a la cola, con contador en cero. */
  reintentar(idEvento: string) {
    return conErroresDb(this.logger, async () => {
      const [fila] = await this.db.query(
        `WITH r AS (UPDATE finanzas.evento_outbox SET estado = 'pendiente', intentos = 0, proximo_intento = NOW(), ultimo_error = NULL
                    WHERE id_evento = $1 AND estado = 'fallido' RETURNING id_evento, estado)
         SELECT * FROM r`, [idEvento]);
      if (fila) return fila;
      const [existe] = await this.db.query('SELECT estado FROM finanzas.evento_outbox WHERE id_evento = $1', [idEvento]);
      if (!existe) throw new NotFoundException('Evento no encontrado.');
      throw new ConflictException(`Solo se reintenta un evento fallido; este está ${existe.estado}.`);
    });
  }

  // ------------------------------------------------------------- push
  /** Un ciclo de entrega. Público para pruebas y para un disparo manual. */
  async publicarPendientes(): Promise<ResumenPublicacion> {
    const resumen: ResumenPublicacion = { entregados: 0, reintentos: 0, fallidos: 0 };
    const destinatarios = Object.keys(this.destinos);
    if (this.ejecutando || destinatarios.length === 0) return resumen;
    this.ejecutando = true;
    try {
      const plazoWeb = Math.ceil(this.timeoutMs / 1000) + 5;
      // RRHH nativo puede iniciar sesión y repetir ambos POST al renovar un JWT.
      const timeoutRrhh = entero(this.config.get('INTEGRATION_TIMEOUT_MS'), 5000, 1, 30_000);
      const plazoRrhh = this.rrhhNativo ? Math.ceil(4 * timeoutRrhh / 1000) + 5 : plazoWeb;
      for (let i = 0; i < this.lote; i++) {
        const [fila]: FilaReservada[] = await this.db.query(
          `WITH candidato AS (
             SELECT e.secuencia FROM finanzas.evento_outbox e
             WHERE e.estado = 'pendiente' AND e.proximo_intento <= statement_timestamp()
               AND (e.reserva_vence_en IS NULL OR e.reserva_vence_en <= statement_timestamp())
               AND e.destinatario = ANY($1)
               AND (NOT $4::boolean OR e.destinatario <> 'postventa'
                 OR e.tipo_evento IN ('pago.ejecutado', 'pago.rechazado'))
               AND (e.destinatario <> 'rrhh' OR NOT EXISTS (
                 SELECT 1 FROM finanzas.evento_outbox anterior
                 WHERE anterior.destinatario = 'rrhh' AND anterior.agregado_tipo = e.agregado_tipo
                   AND anterior.agregado_id = e.agregado_id AND anterior.secuencia < e.secuencia
                   AND anterior.estado <> 'publicado'))
             ORDER BY e.secuencia LIMIT 1 FOR UPDATE OF e SKIP LOCKED
           ), reserva AS (
             UPDATE finanzas.evento_outbox e SET reserva_token = gen_random_uuid(),
               reserva_vence_en = clock_timestamp() + make_interval(secs =>
                 CASE WHEN e.destinatario = 'rrhh' THEN $3::int ELSE $2::int END)
             FROM candidato WHERE e.secuencia = candidato.secuencia
             RETURNING e.*
           ) SELECT * FROM reserva`,
          [destinatarios, plazoWeb, plazoRrhh, this.resolucionPostventa]);
        if (!fila) break;
        const resultado = await this.entregar(fila);
        if (resultado) resumen[resultado]++;
      }
      return resumen;
    } finally {
      this.ejecutando = false;
    }
  }

  private async entregar(fila: FilaReservada): Promise<keyof ResumenPublicacion | null> {
    const destino = this.destinos[fila.destinatario as Destinatario]!;
    const notificacion = construirNotificacion(fila);
    const esPostventa = fila.destinatario === 'postventa';
    const entrega = esPostventa
      ? construirResolucionPostventa(destino, notificacion)
      : { url: destino, datos: notificacion };

    let clase: ReturnType<typeof clasificarRespuesta>;
    let error: string;
    try {
      if (!entrega) {
        clase = 'definitivo';
        error = 'Resolución de Postventa incompatible con el contrato';
      } else if(fila.destinatario==='rrhh'&&this.rrhhNativo){
        await this.rrhh.enviarResultado(notificacion);
        clase='entregado';error='';
      }else{
        const cuerpo = JSON.stringify(entrega.datos);
        const cabeceras: Record<string, string> = {
          'Content-Type': 'application/json',
          'Idempotency-Key': notificacion.id_evento,
        };
        if (esPostventa) {
          cabeceras.FINANCE_CALLBACK_TOKEN = this.tokenPostventa;
        } else {
          cabeceras['X-Finanzas-Evento'] = notificacion.tipo;
          if (this.secreto) cabeceras['X-Finanzas-Firma'] = firmarCuerpo(cuerpo, this.secreto);
        }
        const r = await fetch(entrega.url, { method: 'POST', headers: cabeceras, body: cuerpo, redirect: 'error', signal: AbortSignal.timeout(this.timeoutMs) });
        void r.body?.cancel().catch(() => undefined);
        clase = clasificarRespuesta(r.status);
        error = `HTTP ${r.status}`;
      }
    } catch (e) {
      clase=e instanceof ErrorHttpRrhh?clasificarRespuesta(e.statusExterno):e instanceof ResultadoRrhhIncompatible?'definitivo':'reintentar';
      error=e instanceof ErrorHttpRrhh?`RRHH HTTP ${e.statusExterno}`:e instanceof ResultadoRrhhIncompatible?e.message
        :(e as Error)?.name === 'TimeoutError' ? 'Tiempo de espera agotado' : 'Destino no disponible';
    }

    const intentos = Number(fila.intentos) + 1;
    const final = clase === 'definitivo' || intentos >= this.maxIntentos;
    const estado = clase === 'entregado' ? 'publicado' : final ? 'fallido' : 'pendiente';
    const espera = Math.ceil(calcularEspera(intentos, this.esperaBaseMs, this.esperaMaxMs) / 1000);
    const [confirmada] = await this.db.query(
      `WITH reserva AS MATERIALIZED (
         SELECT secuencia, reserva_vence_en FROM finanzas.evento_outbox
         WHERE secuencia = $1 AND estado = 'pendiente' AND reserva_token = $2
         FOR UPDATE
       ), entrega AS (
         UPDATE finanzas.evento_outbox e SET estado = $3::varchar, intentos = e.intentos + 1, ultimo_error = $4,
           fecha_publicacion = CASE WHEN $3::varchar = 'publicado' THEN clock_timestamp() END,
           proximo_intento = CASE WHEN $3::varchar = 'publicado' THEN e.proximo_intento
             ELSE clock_timestamp() + make_interval(secs => $5) END,
           reserva_token = NULL, reserva_vence_en = NULL
         FROM reserva WHERE e.secuencia = reserva.secuencia AND reserva.reserva_vence_en > clock_timestamp()
         RETURNING e.secuencia
       ) SELECT secuencia FROM entrega`,
      [fila.secuencia, fila.reserva_token, estado, estado === 'publicado' ? null : error, espera]);
    if (!confirmada) return null;
    if (estado === 'fallido') this.logger.warn(`Evento ${notificacion.id_evento} marcado fallido tras ${intentos} intento(s): ${error}.`);
    return estado === 'publicado' ? 'entregados' : estado === 'fallido' ? 'fallidos' : 'reintentos';
  }
}
