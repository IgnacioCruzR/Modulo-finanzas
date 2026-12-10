# Autenticación de servicios para recepción ERP y CRM

Finanzas reconoce el módulo a partir de su `X-Api-Key`. La clave otorga acceso al receptor y a los contratos de entrada de ese módulo. La fuente declarada en el cuerpo debe coincidir con la identidad obtenida de la clave.

| Variable privada en Finanzas | Fuente | Receptor | Tipos y versiones permitidos |
| --- | --- | --- | --- |
| `ERP_API_KEY_COMPRAS` | `compras` | `POST /api/finanzas/integracion/eventos` | `factura.validada` v1, `pago.solicitado` v1 |
| `COMPRAS_RESULTADOS_API_KEY` | `compras` | `GET /api/finanzas/integracion/compras/ordenes/:id_oc` | Estado financiero por OC, solo lectura |
| `ERP_API_KEY_ECOMMERCE` | `ecommerce` | `POST /api/finanzas/integracion/eventos` | `cobro.confirmado` v1 |
| `ERP_API_KEY_POSTVENTA` | `postventa` | `POST /api/finanzas/integracion/eventos` | `reembolso.solicitado` v1 |
| `ERP_API_KEY_CRM` | `crm` | `POST /api/finanzas/integracion/crm/seguimientos` | `seguimiento.creado`, versión externa `"1.0"` |

## Configuración local

Genera una clave distinta por módulo. Ejecuta este comando una vez por cada clave que necesites.

```powershell
node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex'))"
```

Guarda cada valor en el archivo de entorno privado de Finanzas y comparte con cada módulo únicamente su propia clave para que la use como `X-Api-Key`. Las claves admiten entre 32 y 128 caracteres de `A-Z`, `a-z`, `0-9`, guion o guion bajo. Una variable vacía deja inhabilitada la credencial de ese módulo. Si se repite una clave en dos variables, esa clave se rechaza.

El script de inicio genera claves distintas en `.env.integracion` si el archivo todavía no existe. El perfil de desarrollo lee `.env.presentacion`. Si ejecutas la API directamente, usa tu `.env` privado. Vuelve a ejecutar el inicio de Compose para aplicar los cambios. [Arranque local](../database/local/USO_LOCAL.md#integración-local-en-un-mismo-pc) · [Eventos ERP](GUIA_INTEGRACION_EVENTOS_ERP.md) · [CRM](CONTRATO_INTEGRACION_CRM.md)

## Permisos y respuestas

- Una clave inválida, malformada o asignada a más de un módulo devuelve `401`, incluso si el pedido también trae un JWT válido.
- Un módulo autenticado que intente usar otro receptor o representar otra fuente recibe `403`. En el receptor ERP, un tipo o versión fuera de sus permisos también recibe `403`. CRM valida su contrato externo y responde `400` si sus campos son incompatibles.
- Las decisiones financieras y las demás rutas de usuario siguen usando JWT y roles. En cobros con tarjeta, la regla existente de Finanzas verifica por separado al autorizador de sistema.
- El GET de resultado por OC admite el JWT de un `ADMIN` o la clave exclusiva de lectura de Compras. [Contrato de consulta](INTEGRACION_COMPRAS_REST.md#consulta-de-resultado-desde-compras)
- El modo simulado requiere JWT de usuario `ADMIN`, `MOCK_AUTH_ENABLED=true`, `APP_ENV=local` o `test`, y PostgreSQL local con `DB_NAME=erp_local`. Usa `MOCK_AUTH_ENABLED=false` para probar la autenticación de módulos.

## Sesión de usuario con RRHH

El portal LESGO abre Finanzas con `#token`. El frontend guarda el JWT en la sesión del navegador, retira el fragmento inmediatamente y envía `Authorization: Bearer` a `GET /api/auth/me`. Revalida la sesión al volver a la pestaña y al recibir un rechazo de acceso. Si la sesión vence, elimina el token y ofrece volver al portal para iniciar sesión.

Finanzas verifica HS256 con el `JWT_SECRET` compartido con RRHH y una vigencia máxima de ocho horas. Exige `source: "db"` y un `sub` entero positivo igual a `employeeId`. RRHH confirma el acceso y la identidad y provee los roles vigentes para la decisión de permisos. `Administrador` y `JEFE_FINANZAS` reciben `ADMIN`. Guarda el secreto compartido en la configuración privada.

## Verificación local de SCRUM-88

Validación del 10 de diciembre de 2026 sobre `integracion/cierre-erp` en `0081ba9`. Las pruebas usaron dos PostgreSQL de QA y credenciales efímeras. Para comprobar la sesión del perfil integrado, Finanzas consultó un proveedor HTTP de RRHH de prueba que verificaba la firma y vigencia de los JWT y devolvía la identidad y el rol.

| Verificación | Resultado |
| --- | --- |
| JWT y decisiones de usuario | La prueba de login existente pasó. La aprobación quedó reservada a `ADMIN` y registró exactamente una autorización y un movimiento. En el perfil integrado, `ANALISTA_FINANZAS` pudo consultar y recibió `403` al decidir. `JEFE_FINANZAS` registró un rechazo con su identidad. Los JWT inválidos o vencidos recibieron `401`. [Prueba JWT](../back/tests/auth.integration.cjs) · [Pruebas de RRHH](../back/tests/rrhh.test.cjs) |
| API Keys y aislamiento | Pasaron los 13 casos del receptor. En el perfil integrado, las cuatro claves por sí solas recibieron `401` al decidir. Se rechazaron el cruce de canales y la suplantación de fuente, tipo y versión. CRM autenticó su clave y deduplicó un reenvío. [Pruebas del receptor](../back/tests/eventos-receptor.test.cjs) |
| Mocks, fixtures y caja | La base integrada inició sin usuarios de demostración ni operaciones semilla. El perfil mantuvo `INTEGRATION_MODE=http` y `MOCK_AUTH_ENABLED=false` ante valores opuestos del entorno. Un JWT administrador no habilitó la recepción simulada y una referencia de fixture recibió `503`. Tras las solicitudes denegadas, la comparación en PostgreSQL confirmó el mismo saldo, obligaciones, operaciones, autorizaciones, movimientos, Inbox y Outbox. |

**Dependencias externas pendientes.** Validar el acceso desde el portal RRHH con empleados y permisos reales. Coordinar las claves privadas y confirmar rutas y datos maestros con cada módulo antes de las pruebas entre equipos. Compras mantiene la consulta REST acordada. E-Commerce debe confirmar su recepción de resultados. [Contratos de salida](CONTRATOS_SALIDA_ERP.md)
