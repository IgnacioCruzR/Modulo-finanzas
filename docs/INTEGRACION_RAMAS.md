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
