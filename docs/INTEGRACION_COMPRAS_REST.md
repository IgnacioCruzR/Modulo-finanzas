# Compras → Finanzas: MVP REST

Compras implementó los endpoints y la autenticación en `7cb8cab`. Finanzas incluye
pruebas del contrato simulado y un runner que ejecuta el backend real de Compras
desde una copia sin modificar su repositorio. Todos los datos de esas pruebas son
ficticios y las bases son locales; no se habilita el entorno compartido de Neon.

## Flujo

1. Finanzas consulta las OC con `estado=COMPLETADA` y `habilitada_pago=true`.
   El alcance se configura con una lista de IDs, un ID mínimo o una fecha de activación.
2. Por cada OC nueva crea una cuenta por pagar por el total y una operación pendiente,
   sin factura ni movimiento de caja. Los tres registros y la recepción persistente
   de US14 se confirman en la misma transacción.
3. La jefatura revisa la solicitud en Gestión de caja, elige el método de pago y decide.
4. Antes de aprobar se consulta nuevamente la OC y se compara con la fuente guardada.
   Una OC modificada, cancelada, no habilitada o no disponible impide ejecutar el pago.
5. Aprobar registra el egreso completo y deja la deuda pagada. Rechazar conserva la
   deuda pendiente y guarda el motivo en `autorizacion_financiera.observacion`.

El egreso registrado es local; no acredita una transferencia bancaria externa.
Finanzas autoriza el pago, no aprueba ni modifica la OC.

## Configuración y persistencia

La integración y la consulta periódica están deshabilitadas por defecto.
Configura el alcance y las credenciales en el archivo privado de cada entorno.

| Variable | Uso |
|---|---|
| `COMPRAS_REST_ENABLED` | Habilita el cliente y el botón de importación. |
| `COMPRAS_REST_OC_COMPLETADAS_DESDE` | Fecha y hora ISO 8601 con zona. Detecta las OC que pasan a Completada a partir de ese instante, según el historial de Compras. Si tiene valor, define el alcance de todas las importaciones. |
| `COMPRAS_REST_OC_PERMITIDAS` | IDs explícitos separados por comas para seleccionar órdenes cuando la fecha de activación está vacía. |
| `COMPRAS_REST_OC_ID_DESDE` | ID interno mínimo, inclusive. Se combina con los IDs explícitos cuando la fecha de activación está vacía. |
| `COMPRAS_REST_BASE_URL` | Origen de su backend, sin `/api`, por ejemplo `http://host.docker.internal:3003`. El puerto es ilustrativo, por acordar. |
| `COMPRAS_REST_API_KEY` | Clave privada de Compras; solo se envía en el header `X-Api-Key`. |
| `COMPRAS_RESULTADOS_API_KEY` | Clave privada que Finanzas entrega a Compras para consultar el resultado financiero por OC. |
| `COMPRAS_REST_TIMEOUT_MS` | Tiempo máximo por consulta; 5000 ms por defecto. |
| `COMPRAS_REST_SYNC_ENABLED` | Activa la importación periódica, sin aprobar pagos. |
| `COMPRAS_REST_SYNC_INTERVALO_MS` | Intervalo configurable; 60000 ms por defecto, mínimo 5000. |

El estado de la integración informa `seleccion_configurada`, `oc_permitidas`,
`oc_id_desde` y `oc_completadas_desde`. Configurar el alcance habilita el botón de importación
y permite sincronizar las órdenes seleccionadas. Una importación individual fuera de alcance devuelve
403. En el modo por fecha, cada sincronización verifica las nuevas candidatas
por separado y conserva como pendientes las operaciones que se crean correctamente.

Este alcance limita nuevas importaciones; quitar un ID no borra ni anula una deuda
ya aceptada. Sus pagos pendientes siguen requiriendo la revalidación de la fuente.
El modo por fecha también incluye órdenes emitidas antes de la activación que
se completen después. La selección por fecha requiere el backend de Compras
que admite `completada_desde` y publica `fecha_completada` del historial.
La API de Compras que solo admite `habilitada` funciona con la selección por ID.
El ID mínimo se filtra en Finanzas. Una OC de ID anterior que se complete después
solo entra si su ID está en la lista explícita. La sincronización por rango omite
las órdenes ya importadas y crea solicitudes pendientes para las nuevas.

La migración **16_integracion_compras_rest.sql** debe revisarse y ejecutarse primero
en un entorno aislado. Agrega `finanzas.orden_compra_importada`, con la fuente
inmutable y una FK interna a la cuenta por pagar. No crea FK hacia Compras ni
reinterpreta obligaciones anteriores. La cuenta central conserva `UNIQUE(id_oc)`.

El Compose de presentación ejecuta la migración 16 al inicializar una base nueva.
Aplica la migración por separado para actualizar un volumen que ya contiene datos.

La importación usa la clave persistente `oc-rest:<id_oc>` y el tipo `oc.completada.rest`.
Es una identidad local para las consultas repetidas, no un evento enviado por Compras.
Reintentos, consultas concurrentes y reinicios recuperan el registro existente.
Si cambia el contenido, se informa conflicto; no se sobrescribe la fuente ni la deuda.

Los pagos completos y una sola operación pendiente/ejecutada se exigen también en
PostgreSQL para estas cuentas. Los procesos históricos y otros módulos conservan
sus reglas. Una OC ya registrada por el flujo anterior requiere conciliación formal;
la importación no la adopta ni cambia su historial.

## API

Finanzas consulta a Compras:

- `GET /api/integracion/finanzas/ordenes` para consultar todas las órdenes que expone Compras. Su API excluye los borradores.
- `GET /api/integracion/finanzas/ordenes?habilitada=true`
- `GET /api/integracion/finanzas/ordenes?habilitada=true&completada_desde=<fecha ISO con zona>`
- `GET /api/integracion/finanzas/ordenes/:id_oc`

Se exige el JSON propuesto: IDs numéricos, proveedor, folio, montos enteros CLP,
`subtotal + impuesto = monto_total`, fecha de emisión con zona y recepción real.
No se redondean importes ni se infiere la habilitación a partir del estado.
Las redirecciones no se siguen para evitar reenviar la clave a otro destino.

El listado admite un array o un sobre `{items,total,page,pageSize}`. En el segundo
caso recorre `page=2`, etc., conservando el tamaño predeterminado del servidor.
Detecta IDs repetidos, páginas incompletas y cambios del total durante el recorrido.
Límites del MVP: 5000 OC y 50 páginas. Confirmar con Compras el formato definitivo.

Rutas de Finanzas y sus credenciales:

| Ruta | Credencial | Función |
|---|---|---|
| `GET /api/finanzas/integracion/compras/estado` | JWT ADMIN | Configuración y disponibilidad de la migración. |
| `GET /api/finanzas/integracion/compras/ordenes` | JWT ADMIN | Consultar las OC externas seleccionadas y habilitadas sin importarlas. |
| `GET /api/finanzas/integracion/compras/ordenes/catalogo` | JWT ADMIN | Consultar todas las OC expuestas por Compras, con folio, proveedor, estado, total y recepción. La consulta es de solo lectura. |
| `POST /api/finanzas/integracion/compras/sincronizar` | JWT ADMIN | Importar las OC seleccionadas y habilitadas, con resultado por OC. |
| `POST /api/finanzas/integracion/compras/ordenes/:id_oc/importar` | JWT ADMIN | Importar una OC. Devuelve `201` si es nueva, `200` si ya se registró o `409` ante conflicto. |
| `GET /api/finanzas/integracion/compras/ordenes/:id_oc` | `X-Api-Key` de consulta de Compras o JWT ADMIN | Resultado financiero actual. |

### Consulta de resultado desde Compras

Genera una clave de 32 a 128 caracteres alfanuméricos, guiones o guiones bajos y
guárdala como `COMPRAS_RESULTADOS_API_KEY` en el `.env` privado de Finanzas o en
`.env.integracion` si usas Compose. El script de inicio la genera al crear un
`.env.integracion` nuevo. Comparte la clave por un canal privado y vuelve a
iniciar la API para aplicar altas o rotaciones.

Compras envía la clave en `X-Api-Key` al GET por `id_oc`. Usa una clave distinta a
`COMPRAS_REST_API_KEY`, que Finanzas envía a Compras para consultar la OC, y a
`ERP_API_KEY_COMPRAS`, que identifica a Compras en el receptor de eventos.
La clave de resultado se limita a esta consulta. Las importaciones, decisiones
y demás escrituras financieras conservan sus credenciales existentes. Los
usuarios `ADMIN` pueden consultar con `Authorization: Bearer <JWT>`, incluida
la sesión de RRHH cuando Finanzas esté integrado. Si la solicitud incluye
`X-Api-Key`, Finanzas valida esa clave aunque también llegue un JWT.

El resultado incluye `id_oc`, `id_cxp`, `id_operacion`, `obligacion` (estado, total y
saldo) y `pago` (estado de la última operación, motivo de rechazo, movimiento,
monto registrado y fecha de ejecución). Los IDs financieros y montos se devuelven
como cadenas, igual que el resto de Finanzas.

| HTTP | Resultado |
|---|---|
| `200` | Estado financiero vigente de la OC. |
| `400` | Identificador de OC inválido. |
| `401` | Credencial ausente, inválida o clave de entrada duplicada en la configuración. |
| `403` | Clave válida de otro alcance o usuario sin rol `ADMIN`. |
| `404` | La OC todavía no se importó por REST. |
| `503` | Falta aplicar la migración 16. |

Con `COMPRAS_REST_ENABLED=true` no se publican webhooks hacia Compras, aunque exista
`OUTBOX_COMPRAS_URL`. El Outbox permanece como historial local y los otros destinos
conservan su funcionamiento. Al desactivar este modo se recupera el publicador
histórico; revisar su configuración y los eventos acumulados antes de hacerlo.

## Después de un rechazo

Una nueva sincronización devuelve el mismo resultado rechazado; no abre otra solicitud.
Finanzas puede iniciar explícitamente otro intento con `POST /api/finanzas/operaciones`,
el mismo `id_cxp` y el total íntegro. Se exige que no exista otra operación pendiente
ni ejecutada y se revalida la OC. La operación rechazada y su autorización permanecen.
La consulta por OC muestra el intento más reciente; el anterior sigue consultable por ID.

## Pruebas reproducibles

Desde la raíz, con Docker Desktop iniciado:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/Test-ComprasRest.ps1
# Añade recorrido Chromium, aprobación/rechazo desde pantalla y capturas:
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/Test-ComprasRest.ps1 -Visual
```

El script usa PostgreSQL efímero, API real de Finanzas y Compras simuladas en una red
interna sin puertos publicados. No usa el repositorio de Compras ni sus credenciales.
Comprueba migración sin alterar historial previo, autenticación, concurrencia, pagos
completos, rechazo, reintento manual, falta de caja, cambios de fuente, atomicidad ante
fallos y recuperación tras reiniciar. Limpia sus contenedores al finalizar y guarda
el registro y los resultados en `artifacts/compras-rest-<id>/`.

### Ambos backends reales en Docker

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/Test-ComprasReales.ps1
# Conservar la demostración al terminar correctamente:
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/Test-ComprasReales.ps1 -Mantener
```

Este runner copia solo código/configuración de compilación del backend de Compras,
sin `.env`, Git ni dependencias locales. Ejecuta sus pruebas unitarias y crea dos
proyectos Compose con redes y PostgreSQL distintos. Finanzas consulta Compras por
`http://host.docker.internal:3181`, sin acceso a sus tablas. La cuenta del backend
de Compras tiene únicamente SELECT y transacciones de solo lectura; su sincronizador
de recepciones queda desactivado. Las dependencias de Inventario, Logística y RRHH
son tablas mínimas ficticias; no se declara probada su integración real.

Se cargan 120 OC COMPLETADA ficticias y otras OC en estados no pagables. Solo
`201,202,203` están permitidas. Se prueban autenticación, exclusión de BORRADOR,
importaciones concurrentes, selección del histórico, aprobación/rechazo visual,
ausencia de duplicados tras reiniciar y bloqueo del pago si Compras está caído.
Se compara una huella de todas las tablas de Compras antes/después para verificar
que el flujo financiero no cambie sus datos.

Evidencia y archivos Compose: `artifacts/compras-reales-<id>/`. Con `-Mantener`:

| Servicio de prueba | Dirección |
|---|---|
| Frontend Finanzas | `http://localhost:8180` (`admin` / `Admin123!`) |
| API Finanzas | `http://localhost:3002` |
| API/Swagger Compras | `http://localhost:3181/api/docs` |

La OC 201 queda pagada por $119.000, la 202 rechazada con deuda pendiente por
$238.000 y la 203 pendiente por $119.000. Son datos artificiales. La clave usada
también es ficticia y se configura solo en los Compose generados, no es la clave
compartida por el equipo. Puertos 3002, 3181 y 8180 deben estar libres. Si están
ocupados, el runner admite `-PuertoApiFinanzas`, `-PuertoApiCompras` y
`-PuertoFrontend` para pruebas aisladas, sin detener las demos existentes.

El Compose central de los líderes asigna a Finanzas API **3002** y frontend **8083**,
y a Compras API **3007**. Los puertos 3181/8180 de este runner son exclusivos de QA.

Para detener una demostración conservada, usar los nombres de proyecto y rutas
registrados en su `resultado.json`:

```powershell
docker compose --env-file <carpeta>/qa.env -p <proyectoFinanzas> -f <composeFinanzas> down
docker compose --env-file <carpeta>/qa.env -p <proyectoCompras> -f <composeCompras> down
```

Las bases usan `tmpfs`: al detenerlas se pierden sus datos ficticios. No detener
otros proyectos ni reutilizar estos comandos sobre entornos con datos reales.

## Pendientes con Compras

- Los dos endpoints, el listado como array y `X-Api-Key` están implementados.
  Acordar URL/puerto y configuración para el entorno habitual antes de habilitarlo.
- Garantizar que `habilitada_pago=true` implica un **monto definitivo pagable**, también
  cuando una OC se resuelve manualmente con faltantes. Su versión revisada conserva
  el total original al resolver como COMPLETADA; no asumir que siempre llegó todo.
- Resolver la diferencia entre CLP enteros del contrato y decimales admitidos hoy.
- Compartir la clave de consulta y verificar que el cliente de Compras la use contra el GET por OC.
- Validar ambos servicios reales en Docker local antes de habilitar datos reales.

No se corrigen estos pendientes inventando montos, modificando OC o borrando historial.
