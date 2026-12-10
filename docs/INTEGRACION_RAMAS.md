# Integración en avancesCU — 8 de diciembre de 2026

Se integra `origin/main` (`7ad9d3d`) sobre el avance propio `fae0c89`.
La rama `origin/feat/us10-autenticacion-jwt` (`a5c526d`) ya es ancestro de main;
la fusión incorpora también sus commits. Las otras ramas locales históricas
ya están contenidas en ese historial. Se actualizaron las referencias remotas
antes de comparar. No se publicaron cambios ni se modificaron otras ramas.

Respaldo local previo: `respaldo/avancesCU-antes-integracion-20261208`, en `fae0c89`.
Permite volver a consultar el trabajo anterior sin alterar la rama integrada.

## Resolución y adaptación

- Se resuelven los conflictos de `finanzas-v2.controller.ts` y
  `finanzas-v2.module.ts` conservando JWT/roles de US10 y el servicio de US14.
- El endpoint de recepciones de US14 pasa a JWT y rol ADMIN, como las demás
  integraciones. Se elimina la dependencia del administrador simulado retirado
  por US10.
- Se agrega login y cierre de sesión a la interfaz. Se publica `/api/auth/login`
  como alias de `/auth/login` para usar el proxy existente de Vite/Nginx.
  El cliente envía Bearer, conserva la sesión en sessionStorage y la elimina
  ante 401. La interfaz no muestra botones de decisión al rol CAJERO.
- Las pruebas se autentican por el login real, sin deshabilitar guards.
- Las cuentas conocidas de demostración solo se crean en una base local vacía.
  Compose base conserva valores de producción por defecto; el complemento local
  habilita la configuración de desarrollo. La tabla `usuario_seguridad` agregada
  por US10 no modifica las seis tablas centrales ni sus cinco FK.

## Verificación

Backend y frontend compilan. Las suites finales reportan cero fallos:

| Grupo | Pruebas aprobadas según Node |
|---|---:|
| JWT, roles y protección de US14 | 1 |
| Modelo financiero central e integraciones | 16 |
| Idempotencia y recuperación tras reinicio | 6 |
| Cliente de caja, fechas y sesión JWT | 8 |
| Escenario histórico y consulta desde cliente | 2 |
| Formulario de pago con autenticación | 6 |
| Contratos de integración | 23 |

Los conteos incluyen las pruebas contenedoras. La validación utiliza PostgreSQL 17
y APIs efímeras; los contenedores se eliminan al terminar y no se toca el volumen
de datos existente ni Neon.

## Acuerdos pendientes

US10 utiliza ADMIN y CAJERO; no equivale todavía al catálogo general del ERP de
jefatura, analista y asistente. Se conserva el comportamiento integrado sin
inventar una equivalencia. Identidad central, acceso por módulo, autenticación
entre servicios y remuneraciones requieren el acuerdo con RRHH. La integración
de esta rama no declara resueltos esos contratos ni certifica autenticación
productiva compartida entre los ocho módulos.

## Integración de main en avancesCU — 10 de diciembre de 2026

Se incorpora `origin/main` (`2c04646`) sobre `avancesCU` (`7765ba5`). El respaldo
previo es `respaldo/avancesCU-antes-main-20261210-7765ba5`. La fusión conserva
Compras REST con selección explícita de OC, diseño LesGo y consulta del perfil,
junto con CRM, autenticación de servicios e indicadores del dashboard de main.

Los conflictos del módulo Nest y el comando de pruebas se resolvieron incluyendo
ambos grupos de controladores, servicios y pruebas. La cabecera mantiene la marca
y el perfil e incorpora las notificaciones reales de CRM. El inicializador conserva
la separación de seeders del perfil de desarrollo y aplica ambas integraciones.

Se mantiene `15_seguimientos_crm.sql` de main. La migración de Compras REST pasa
a `16_integracion_compras_rest.sql`, actualizando código, scripts y documentación.
Este cambio renombra el archivo; conserva las tablas, funciones y reglas de Compras.
No se ejecutó una migración ni se modificaron datos de Neon durante la fusión.

Para la configuración actual, el Compose central usa API **3002** y frontend
**8083** para Finanzas, API **3008** para RRHH y API **3007** para Compras.
El Compose de Finanzas publica el frontend en **8083** por defecto. Las pruebas
pueden usar otros puertos para evitar conflictos con servicios en ejecución.
[Guía de arranque](../database/local/USO_LOCAL.md)

Validación de la combinación:

| Verificación | Resultado |
|---|---|
| Compilación backend/frontend y 55 pruebas de contratos de ambas ramas | Aprobada |
| Modelo central, JWT, eventos, Postventa, CRM, concurrencia y reinicios | Aprobada |
| Compras REST: pagos completos, rechazo, idempotencia y atomicidad | Aprobada |
| Compras real: dos backends en redes y bases separadas, 3 OC entre 120 | Aprobada |
| Visual: seis indicadores, selector de período, perfil y notificaciones CRM | Aprobada |
| Visual de remuneraciones con backend real de RRHH y datos ficticios | Aprobada |
| Sintaxis Compose integrado y desarrollo con archivo de ejemplo | Aprobada |

Los logs están en `artifacts/merge-20261210/`; la evidencia visual combinada de
Compras en `artifacts/compras-rest-8f8a96c7/`, la de Compras real en
`artifacts/compras-reales-50f2460b/` y la de RRHH en `artifacts/rrhh-visual-f61ab6ec/`.
Son artefactos locales ignorados por Git. Los contenedores de esta verificación
usan datos ficticios y se eliminan al terminar; no cambian otros repositorios.
