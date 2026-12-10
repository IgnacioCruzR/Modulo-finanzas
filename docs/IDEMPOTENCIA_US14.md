# US14.1 y US14.3 — Persistencia e idempotencia financiera

## Alcance y contrato local

US14.1 define el registro persistente de recepciones y referencias. US14.3 implementa
`IdempotenciaService` y lo incorpora a los tres ingresos externos existentes:
factura validada de Compras, solicitud de pago de Compras y cobro confirmado de
E-Commerce. No implementa un bus de eventos, autenticación productiva, nóminas,
cuotas ni transferencias bancarias. Postventa puede utilizar el servicio común;
esta entrega no agrega un endpoint de recepción de reembolsos.

Dependencias documentales: US13 y SCRUM-28. Sus documentos no están incluidos en
este repositorio. El contrato de esta entrega conserva las claves de las APIs
existentes; debe contrastarse con dichas dependencias y confirmarse con los
equipos emisores antes de la integración real.

| Ingreso | Emisor | Tipo | Clave del evento | Clave del negocio |
|---|---|---|---|---|
| Factura validada | compras | factura.validada | `factura:{id_factura_compras}` | `{rut_normalizado}:{tipo_dte}:{folio}` |
| Solicitud de pago | compras | pago.solicitado | `solicitud:{referencia_externa}` | `referencia_externa` |
| Cobro confirmado | ecommerce | cobro.confirmado | `id_evento` | `id_pago` |

Compras no envía un sobre con UUID de evento. Se conserva su contrato y se deriva
la clave con un prefijo, sin exigir nuevos campos. Una solicitud de Compras con
otra referencia puede ser otro abono legítimo: no se deduplica por factura y monto.
Si Compras necesita distinguir varios eventos sobre un mismo pago, debe acordarse
un identificador estable del pago separado del identificador del evento.

La identidad del evento es `(emisor, clave_evento)`. La del negocio es
`(emisor, tipo, clave_negocio)`. Un UUID de otro emisor no colisiona. Cambiar el tipo
reutilizando la misma clave de evento sí produce conflicto.

## US14.1: persistencia

`database/local/sql/13_idempotencia.sql` se aplica después de la migración 12. Agrega
objetos al esquema `finanzas`. No modifica tablas, estados ni movimientos existentes.

| Tabla | Responsabilidad y restricciones |
|---|---|
| procesamiento_externo | Un resultado por clave de negocio. Contenido JSONB, SHA-256, resultado inicial JSONB, fecha y FK opcionales a cuenta por cobrar/pagar, operación y factura. UNIQUE de emisor/tipo/clave. Debe identificar una operación o factura. |
| evento_recibido | Cada evento aceptado, con contenido JSONB, SHA-256, fecha y vínculo al procesamiento. UNIQUE de emisor/clave. FK compuesta impide mezclar emisor o tipo con otro procesamiento. |

Ambas tablas son inmutables mediante triggers. Varios eventos pueden apuntar al
mismo procesamiento. El movimiento se recupera por `id_operacion`, cuyo vínculo
con `movimiento_financiero` ya es único: una transferencia pendiente puede recibir
su movimiento más adelante sin reescribir el registro de recepción.

El resultado inicial es una copia inmutable del resultado financiero al aceptar
el evento. No es una segunda fuente de verdad del estado actual. Este se obtiene
de `operacion_financiera` y las tablas centrales.

La reversa `13_idempotencia.down.sql` solo permite eliminar las tablas vacías.
Si hay recepciones o procesamientos, aborta para conservar la trazabilidad.
La instalación nueva con `compose.yaml` incluye 13; sobre un volumen
existente se debe aplicar manualmente tras respaldo. Esta entrega solo se aplica
y prueba en contenedores efímeros, no en Neon ni en volúmenes existentes.

## US14.3: servicio transaccional

`IdempotenciaService.procesar(entrada, ejecutar, recuperar)`:

1. Serializa el contenido ordenando las propiedades de los objetos; el orden de
   arrays y los valores se conservan. Usa los valores validados/transformados por
   los DTO existentes, sin eliminar campos relevantes.
2. Abre una transacción PostgreSQL y toma un advisory lock por emisor/evento.
3. Si el evento ya existe, compara tipo, clave de negocio, huella y contenido.
   Si difiere, responde 409. Si coincide, recupera el resultado sin ejecutar.
4. Toma un advisory lock por emisor/tipo/negocio, antes de bloquear caja o filas
   financieras. Los locks duran hasta COMMIT/ROLLBACK y funcionan entre procesos.
5. Si existe el negocio, exige el mismo contenido y registra el nuevo evento
   como otra recepción del resultado existente. Si cambia el contenido, responde 409.
6. Si no existe, ejecuta el callback usando exclusivamente el `EntityManager`
   recibido, y guarda resultado, referencias y recepción en la misma transacción.
7. Confirma todo junto. Un fallo del callback o de un trigger diferido al confirmar
   revierte los efectos y los registros de idempotencia. El reintento puede comenzar
   de nuevo. Las secuencias pueden tener saltos después de un rollback.

Las restricciones UNIQUE son el respaldo persistente de los locks. El servicio
no conserva caché ni estados de procesamiento en memoria, y no deja registros
permanentes de "en proceso" que necesiten un desbloqueo manual tras una caída.
No se realizan efectos remotos en el callback: las notificaciones quedan en el
Outbox local, como en el flujo existente. Las validaciones externas son de lectura.

Una repetición responde 200; una creación responde 201. Los endpoints existentes
siguen devolviendo el estado financiero actual, incluso si la operación ya fue
decidida después de su recepción. La copia inicial se consulta por separado.

Dos eventos distintos del mismo `id_pago` y con los mismos datos generan un solo
procesamiento, obligación, operación e ingreso. Si cambia `id_pago` también,
las reglas existentes impiden otro cobro vigente para la misma venta. No se asume
que importes iguales representan el mismo pago. La misma factura tributaria
con otro `id_factura_compras` produce 409, sin duplicar la obligación.

## Consulta y operación

`GET /api/finanzas/eventos-recibidos/:emisor/:clave` devuelve clave de negocio,
resultado inicial, fechas, identificadores financieros, estado actual e
`id_mov_fin` si existe. Ejemplos:

```text
GET /api/finanzas/eventos-recibidos/compras/solicitud:SP-2026-0001
GET /api/finanzas/eventos-recibidos/ecommerce/6f1d2c9a-3b7e-4c11-9a0e-5d2f8b7c4e21
```

URL-encodear la clave al construir el cliente. Evento no encontrado: 404;
El servidor devuelve `409` por conflictos y `503` si falta la migración 13. El endpoint requiere JWT y rol `ADMIN`.
`GET /salud` informa `idempotencia: persistente` o `migracion-13-pendiente`.
El endpoint `/eventos` sigue siendo el Outbox de salida, no las recepciones.

## Historial anterior a 11

No se inventan sobres ni resultados iniciales para eventos históricos cuyo cuerpo
completo nunca se almacenó. En el primer reenvío, se aplican las comprobaciones de
compatibilidad ya existentes y se vincula la recepción al registro previo sin
reejecutarlo. Se captura el resultado disponible en ese momento. La comparación
completa de contenido se garantiza a partir de esa primera recepción registrada.
Una referencia histórica nunca reenviada seguirá consultándose mediante las APIs
anteriores; el endpoint de recepciones devolverá 404 para ella.

## Validación aislada

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/Test-ModeloCentral.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/Test-FormularioPago.ps1
```

La suite comprueba la ida, reversa e ida de la migración 13, preservación del historial y
saldo previos, seis recepciones simultáneas por factura y solicitud, seis eventos
simultáneos para un cobro con un solo ingreso, conflictos de contenido y referencias,
consulta e inmutabilidad, rollback después de crear autorización/movimiento,
fallo al confirmar por trigger diferido y posterior reintento. Reinicia realmente
el contenedor NestJS y reenvía factura, solicitud y cobro para comprobar persistencia
y recuperación de resultados. También ejecuta las pruebas previas del modelo,
concurrencia, clientes y seeders repetibles. No usa el volumen del proyecto.

Verificación ejecutada el 8 de diciembre de 2026 con Node 22 y PostgreSQL 17:

| Grupo | Resultado del ejecutor Node |
|---|---|
| Modelo central e integraciones | 16 aprobadas, 0 fallos |
| US14: duplicidad, concurrencia, conflictos, rollback e inmutabilidad | 5 aprobadas, 0 fallos |
| US14: reenvíos después del reinicio real de NestJS | 1 aprobada, 0 fallos |
| Cliente de caja y fechas locales | 7 aprobadas, 0 fallos |
| Escenario histórico y consulta desde el cliente | 2 aprobadas, 0 fallos |
| Formulario de pago | 6 aprobadas, 0 fallos |
| Contratos de referencias externas, Compras y E-Commerce | 23 aprobadas, 0 fallos |

Los conteos incluyen las pruebas contenedoras que reporta `node --test`.
Backend y frontend compilaron; ida/reversa/ida de 11 y seeders repetibles también
finalizaron correctamente. Estas comprobaciones certifican el entorno efímero,
no el estado de una instalación existente ni acuerdos con sistemas externos.
