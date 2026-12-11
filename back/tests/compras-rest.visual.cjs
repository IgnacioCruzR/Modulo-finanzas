const {chromium}=require('playwright');const {Client}=require('pg');const assert=require('node:assert/strict');const fs=require('node:fs/promises');
if(process.env.FINANZAS_TEST_ISOLATED!=='1')throw new Error('Solo entorno aislado con Compras simuladas.');
(async()=>{
 const db=new Client({host:'db',database:'erp_local',user:'erp_user',password:'qa-local'});await db.connect();
 const browser=await chromium.launch({headless:true});const page=await browser.newPage({viewport:{width:1440,height:1050},locale:'es-CL',timezoneId:'America/Santiago'});
 const errores=[];page.on('pageerror',e=>errores.push(e.message));page.setDefaultTimeout(15000);
 try{
  const control=await fetch('http://compras:3100/__qa',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({lista:[19,23]})});assert.equal(control.status,200);
  await page.goto('http://front');await page.getByLabel('Usuario o correo').fill('admin');await page.getByLabel('Contraseña',{exact:true}).fill('Admin123!');await page.getByRole('button',{name:'Ingresar',exact:true}).click();
  await page.getByRole('button',{name:'Gestión de caja',exact:true}).click();
  const importar=page.getByRole('button',{name:'Importar OC completadas de Compras',exact:true});await importar.click();
  await page.getByText('Compras: 2 solicitudes nuevas. Sin duplicar las ya registradas.',{exact:true}).waitFor();
  await page.screenshot({path:'/artifacts/01-oc-importadas.png',fullPage:true});
  const fila=id=>page.locator('.requests-panel tbody tr').filter({hasText:'OC-QA-'+id});
  await fila(19).getByRole('button',{name:'Revisar',exact:true}).click();
  // El método no se presume al importar: la jefatura lo elige en el flujo normal.
  await page.getByRole('button',{name:'Autorizar movimiento',exact:true}).click();
  await page.getByLabel(/Método para ejecutar/).selectOption('transferencia');
  await page.getByRole('button',{name:'Aprobar y ejecutar',exact:true}).click();
  await page.getByText(/Operación \d+ ejecutada\. La caja fue actualizada\./).waitFor();
  await fila(23).getByRole('button',{name:'Revisar',exact:true}).click();
  await page.getByRole('button',{name:'Rechazar solicitud',exact:true}).click();
  await page.getByLabel(/Motivo del rechazo/).fill('Prueba visual de Compras: antecedentes pendientes');
  await page.getByRole('button',{name:'Confirmar rechazo',exact:true}).click();
  await page.getByText(/Operación \d+ rechazada\. No se modificó la caja\./).waitFor();
  await importar.click();await page.getByText('Compras: 0 solicitudes nuevas. Sin duplicar las ya registradas.',{exact:true}).waitFor();
  await page.screenshot({path:'/artifacts/02-oc-resultados.png',fullPage:true});
  await page.setViewportSize({width:390,height:844});await page.screenshot({path:'/artifacts/03-oc-movil.png',fullPage:true});
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  const registros=(await db.query(`SELECT i.id_oc::text,c.estado AS estado_deuda,o.estado AS estado_pago,o.metodo_pago,a.observacion,m.monto::text AS monto_registrado
    FROM finanzas.orden_compra_importada i JOIN finanzas.cuenta_pagar c USING(id_cxp)
    JOIN finanzas.operacion_financiera o ON o.id_cxp=c.id_cxp
    LEFT JOIN finanzas.autorizacion_financiera a USING(id_operacion)
    LEFT JOIN finanzas.movimiento_financiero m USING(id_operacion) WHERE i.id_oc IN(19,23) ORDER BY i.id_oc`)).rows;
  assert.equal(registros[0].estado_deuda,'pagada');assert.equal(registros[0].monto_registrado,'119000.00');
  assert.equal(registros[0].metodo_pago,'transferencia');
  assert.equal(registros[1].estado_deuda,'pendiente');assert.equal(registros[1].estado_pago,'rechazada');assert.equal(registros[1].monto_registrado,null);assert.deepEqual(errores,[]);
  // Regresión de la fusión: indicadores de main, marca/perfil y notificaciones CRM.
  await page.setViewportSize({width:1440,height:1050});
  await page.getByRole('button',{name:'Registrar pago',exact:true}).click();
  await page.getByText('Pago a proveedor',{exact:true}).click();
  const selector=page.getByLabel(/Cuenta por pagar/);
  const reintento=selector.locator('option').filter({hasText:/OC #23\b/});
  await reintento.waitFor({state:'attached'});
  assert.equal(await selector.locator('option').filter({hasText:/OC #(19|22)\b/}).count(),0);
  const idReintento=await reintento.getAttribute('value');
  await selector.selectOption({value:idReintento});
  assert.equal(await selector.inputValue(),idReintento);
  assert.match(await page.locator('#pr-amount-hint').textContent(),/Pago total requerido/);
  await page.getByText('Sin fecha',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Dashboard',exact:true}).click();
  await page.getByRole('heading',{name:'Saldo actual de caja',exact:true}).waitFor();
  assert.equal(await page.locator('.metric-card').count(),6);
  await page.getByLabel('Período del flujo de caja').selectOption('6');
  await page.waitForFunction(()=>document.querySelectorAll('.chart-month-label').length===6);
  await page.screenshot({path:'/artifacts/04-dashboard-integrado.png',fullPage:true});
  await page.getByRole('button',{name:'Mi Perfil',exact:true}).click();
  const perfil=page.getByRole('dialog',{name:'Mi perfil',exact:true});await perfil.waitFor();
  assert.equal(await perfil.locator('dd').first().textContent(),'admin');
  await page.screenshot({path:'/artifacts/05-perfil-integrado.png',fullPage:true});
  await page.keyboard.press('Escape');await perfil.waitFor({state:'hidden'});
  await page.getByRole('button',{name:'Notificaciones',exact:true}).click();
  await page.getByText('No hay seguimientos de CRM.',{exact:true}).waitFor();
  await page.screenshot({path:'/artifacts/06-notificaciones-crm.png',fullPage:true});
  await page.getByRole('button',{name:'Notificaciones',exact:true}).click();
  await page.setViewportSize({width:390,height:844});
  await page.screenshot({path:'/artifacts/07-dashboard-movil.png',fullPage:true});
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  assert.deepEqual(errores,[]);
  await fs.writeFile('/artifacts/visual.json',JSON.stringify({resultado:'APROBADO',compras:'simuladas',registros,erroresNavegador:errores},null,2));
  console.log('Visual aprobada: importar, elegir método, aprobar, rechazar y reimportar sin duplicados; escritorio y móvil.');
 }finally{await browser.close();await db.end();}
})().catch(e=>{console.error(e);process.exitCode=1});
