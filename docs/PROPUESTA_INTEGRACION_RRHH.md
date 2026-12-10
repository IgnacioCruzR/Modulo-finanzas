# Integración RRHH → Finanzas: propuesta provisional

Fecha: 8 de diciembre de 2026. Estado: **definición de Finanzas, no acordada con RRHH**.

Actualización 9 de diciembre: se conserva esta propuesta como antecedente. La
implementación local en `back/Finanzas/v2/rrhh/` se adapta al formato real de RRHH
71a5c27 (consulta HTTP, liquidación sin versión y montos con dos decimales), con
migración 14 y pruebas aisladas. La entrega usa el contrato HTTP vigente de resultados de liquidaciones. La propuesta de sobre que sigue se conserva como antecedente. [Integración local y resultado enviado](INTEGRACION_RRHH_LOCAL.md#endpoints-y-resultado-enviado)

El objetivo es poder planificar y preparar pruebas sin depender de la disponibilidad
del otro equipo. Las decisiones siguientes son propuestas revisables; no describen
capacidades confirmadas de RRHH. No habilitan remuneraciones en la API actual.
Los tipos de intercambio se encuentran en
[`integracion-rrhh.contrato.ts`](../back/Finanzas/v2/contratos/integracion-rrhh.contrato.ts).

## 1. Responsabilidades y límites

- RRHH conserva empleados, contratos, liquidaciones, cálculo y versiones. Finanzas
  recibe el monto líquido definitivo y no calcula remuneraciones ni mantiene esos maestros.
- Solo Finanzas autoriza finalmente el egreso y modifica su caja. La confirmación
  del cálculo por RRHH no autoriza ni ejecuta el pago en Finanzas.
- Un servicio autenticado de RRHH podrá originar solicitudes y consultar sus
  resultados, sin permiso para decidir operaciones ni escribir movimientos.
- No se presume que RRHH administra el login común del ERP. Identidad central y
  permisos por módulo se acuerdan por separado de este contrato entre servicios.
- Primera versión: una liquidación individual por solicitud, monto completo y CLP.
  Sin pagos parciales, lotes atómicos, programación automática ni ejecución bancaria.

## 2. Decisiones provisionales para planificar

| Tema | Decisión propuesta |
|---|---|
| Unidad financiera | Una solicitud por liquidación de un empleado y contrato. Una nómina agrupa, pero no se aprueba como un único egreso. |
| Cálculo habilitado | RRHH declara `estado_calculo=definitivo`, responsable y fecha de confirmación. No se aceptan borradores. |
| Aprobación interna de RRHH | No se inventa un flujo. Deben confirmar qué acto y permiso habilitan la declaración de cálculo definitivo; no se implementará recepción productiva sin esa definición. |
| Fecha programada | Se puede recibir una fecha futura. La operación queda pendiente y solo se puede aprobar desde esa fecha, con calendario America/Santiago. Puede rechazarse antes. |
| Ejecución | Al aprobar en una fecha habilitada, autorización, ejecución local, egreso y saldos se registran atómicamente, como en el modelo central. No hay aprobación anticipada que dispare un pago posterior. |
| Fecha vencida | Se recibe una fecha pasada; queda pendiente y se muestra como atrasada. No se ejecuta automáticamente. |
| Caja | La recepción no reserva dinero. La aprobación revalida caja activa y saldo disponible. Sin fondos, falla la aprobación y la operación sigue pendiente, sin autorización ni movimiento. |
| Responsable de decidir | Jefatura de Finanzas. Provisionalmente el permiso lo cubre ADMIN de US10; CAJERO no decide. No se equipara automáticamente CAJERO con el Analista del ERP. |
| Separación de funciones | Propuesta: quien originó o registró la solicitud no puede aprobarla. Si se verifica que el responsable RRHH y el autorizador son la misma persona, se bloquea. Requiere identidad común o correspondencia verificable; no basta comparar IDs de bases diferentes. |
| Confirmación bancaria | Fuera del alcance. `ejecutada` significa egreso registrado localmente, no transferencia confirmada al empleado. |
| Solicitud aceptada | Persiste como pendiente o recupera el estado de una ya registrada. Recibir el evento no implica aprobación. |

## 3. Contrato de entrada propuesto

Sobre común: UUID `id_evento`, tipo `remuneracion.pago_solicitado`, versión de
contrato `1`, fecha ISO 8601 con zona y fuente `rrhh`.

Datos obligatorios: `id_solicitud_pago_rrhh`, `id_empleado`, `id_contrato`,
`id_liquidacion`, `version_liquidacion`, `periodo_remuneracion`, `monto_liquido`,
`moneda`, `fecha_programada_pago`, `estado_calculo` y `confirmacion_rrhh`.
`id_nomina` es opcional. `id_solicitud_anterior` se exige en un nuevo intento tras rechazo.

Propuesta compatible con las entradas actuales del módulo: IDs numéricos positivos
hasta Number.MAX_SAFE_INTEGER; referencia de solicitud de 1 a 64 caracteres
`[A-Za-z0-9._:-]`, iniciando con alfanumérico. El monto es entero positivo en CLP,
máximo 9.999.999.999.999; período YYYY-MM, fechas de calendario YYYY-MM-DD válidas.
La versión de liquidación es un entero positivo y no reemplaza la versión del contrato.
Campos desconocidos se rechazarán. Estas validaciones aún no están implementadas.

```json
{
  "id_evento": "6f1d2c9a-3b7e-4c11-9a0e-5d2f8b7c4e21",
  "tipo": "remuneracion.pago_solicitado",
  "version": 1,
  "fecha": "2026-12-08T10:00:00-03:00",
  "fuente": "rrhh",
  "datos": {
    "id_solicitud_pago_rrhh": "REM-2026-11-501-V1",
    "id_empleado": 42,
    "id_contrato": 73,
    "id_liquidacion": 501,
    "version_liquidacion": 1,
    "periodo_remuneracion": "2026-11",
    "monto_liquido": 850000,
    "moneda": "CLP",
    "fecha_programada_pago": "2026-12-10",
    "estado_calculo": "definitivo",
    "confirmacion_rrhh": {
      "id_responsable": 7,
      "fecha": "2026-12-08T09:55:00-03:00"
    }
  }
}
```

La fecha de confirmación no puede ser futura, salvo tolerancia de reloj de cinco
minutos, ni posterior a la emisión del evento más esa tolerancia. El período no
tiene que coincidir con el mes de pago. No se deduce la vigencia del contrato a
partir de la fecha actual: un contrato terminado puede tener remuneraciones adeudadas.
RRHH debe ofrecer evidencia verificable de que empleado, contrato, período,
liquidación, versión y monto corresponden entre sí; se acordará consulta de lectura
o evento autenticado como fuente autoritativa. No se dará por válida esa relación
solamente porque los campos tengan formato correcto.

## 4. Idempotencia y duplicidades

- Identidad del evento: `(rrhh, id_evento)`. Un reintento conserva UUID y contenido.
- Identidad de la solicitud: `(rrhh, id_solicitud_pago_rrhh)`. Varios eventos de la
  misma solicitud y con el mismo contenido recuperan el resultado sin reejecutar.
- Misma clave de evento o solicitud con contenido diferente: 409, sin sobrescritura.
- Barrera de negocio adicional: una liquidación no puede tener dos operaciones
  pendientes o ejecutadas, incluso con otras referencias o versiones. La
  comprobación se hace por liquidación con bloqueo y dentro de la transacción.
- Una liquidación ejecutada no admite otro pago en esta versión. Una liquidación
  complementaria necesita su propio ID y vínculo explícito con la anterior;
  su procesamiento queda fuera del primer alcance hasta acordarlo.
- Dos solicitudes concurrentes no pueden superar esas barreras. Se reutilizará
  US14, incorporando explícitamente el emisor RRHH y las reglas propias del origen.

No se deduplica por empleado y período: pueden existir documentos diferentes.
Tampoco por monto, empleado o UUID del evento solamente.

## 5. Correcciones, cancelaciones y nuevos intentos

Una solicitud aceptada es inmutable. Cambiar monto, contrato, fecha o versión
conservando su referencia produce conflicto.

Para corregir una pendiente, RRHH solicita su retiro y la jefatura de Finanzas
la rechaza con motivo explícito. Una cancelación externa no decide por sí misma
una operación financiera. Después puede enviarse una nueva solicitud con nueva
referencia y `id_solicitud_anterior` apuntando a la rechazada. Si cambian datos de
la liquidación, se exige una versión superior confirmada por RRHH. Si se repite
sin modificar el documento, puede conservarse su versión, siempre con nuevo ID
de solicitud y vínculo al rechazo. Deben preservarse empleado, contrato e identidad
de la liquidación, o tratarse como otro documento mediante un acuerdo explícito.

No se crean estados nuevos de cancelación ni se borran operaciones. El retiro se
tramita manualmente en esta versión; un evento automático de cancelación requerirá
un contrato adicional. Si la operación ya fue ejecutada, se informa el estado y
se remite a un procedimiento formal de corrección; no se revierte caja automáticamente.

## 6. Respuestas y eventos de Finanzas

La respuesta debe identificar solicitud, liquidación/versión, empleado, contrato,
operación, período, fecha programada y monto solicitado. Agrega estado de operación,
estado de autorización, identidad/decisión/fecha del autorizador y motivo de rechazo.

Para evitar afirmar una transferencia que no existe, se proponen campos separados:

| Campo | Regla |
|---|---|
| monto_egreso_registrado | `0.00` pendiente/rechazada; monto solicitado completo al ejecutar. |
| fecha_ejecucion_local / id_mov_fin | Null hasta ejecutar; identifican el registro local. |
| confirmacion_bancaria | `no_integrada`. |
| monto_efectivamente_pagado / fecha_pago_bancario | Null, porque no hay confirmación bancaria. |

Eventos de salida propuestos: `remuneracion.pago_registrado` (recepción pendiente),
`remuneracion.pago_rechazado` y `remuneracion.egreso_registrado` (ejecución local).
Cada evento llevará UUID, versión, fecha, fuente y correlación con la entrada.
Se escribirán en el Outbox junto con sus cambios financieros. Entrega al menos
una vez: RRHH deduplicará por UUID y no degradará un estado final a pendiente
cuando reciba mensajes retrasados. Un evento terminal contradictorio requiere
reconciliación, no aplicar ciegamente el último recibido.

Transporte propuesto: evento por POST HTTP y resultado por notificación Outbox,
con consulta de recuperación. Rutas reservadas como diseño, **no implementadas**:

```text
POST /api/finanzas/integracion/rrhh/remuneraciones
GET  /api/finanzas/integracion/rrhh/remuneraciones/:id_solicitud_pago_rrhh
```

201 indica solicitud creada; 200, repetición recuperada; 400, formato inválido;
401/403, autenticación/permisos; 404, referencia no encontrada; 409, conflicto
de contenido o negocio; 503, dependencia o configuración no disponible.
Una entrada inválida no se registra como aceptada. Un rechazo financiero es
una decisión persistida con resultado consultable, no un 4xx de recepción.
Ante pérdida de respuesta o 503, se reenvía el mismo evento con espera creciente.
Si no está claro si hubo recepción, se consulta por la referencia antes de emitir
otra solicitud. No se reintenta automáticamente un 409 cambiando identificadores.

## 7. Trabajo posterior en Finanzas

1. Acordar esta propuesta con RRHH y con el responsable de US10, especialmente
   identidad y permisos; no compartir credenciales humanas ADMIN entre servicios.
2. Diseñar migración aditiva para el origen `remuneracion`: tabla de referencias
   de liquidación/solicitud y FK desde operación. Ampliar CHECK de exactamente un
   origen y la función transaccional, sin reclasificar registros anteriores.
   No usar `id_reembolso` ni cuentas de proveedor para representar remuneraciones.
3. Ampliar los contratos, validaciones, autorización y bandeja para mostrar fecha
   y referencias laborales mínimas; no copiar datos personales o cálculo completo.
4. Incorporar RRHH al servicio de idempotencia y al Outbox con su identidad propia.
5. Probar primero en una base aislada: recepción futura sin egreso, aprobación
   anticipada bloqueada, aprobación desde la fecha, fondos insuficientes, rechazo,
   duplicados por evento y solicitud, doble solicitud por liquidación, versiones,
   concurrencia, reinicio, rollback, retiro/rechazo y preservación de históricos.

## 8. Lo que RRHH deberá confirmar

Formato y estabilidad de IDs; unidad individual y relación con nómina; significado
de versión; estados internos y responsable del cálculo definitivo; evidencia de
las relaciones laborales y monto; pagos complementarios; fecha y calendario;
correcciones y nuevos intentos; aceptación de la distinción egreso/pago bancario;
transporte, autenticación, URL de resultados y política de reintentos.

Hasta entonces se pueden preparar fixtures basados en este contrato y una rama
de implementación experimental. No hay endpoint operativo de remuneraciones,
migración aplicada, envío real ni compromiso contractual del equipo RRHH.
