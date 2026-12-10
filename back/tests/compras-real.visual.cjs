const {chromium}=require('playwright');const assert=require('node:assert/strict');const fs=require('node:fs/promises');
if(process.env.FINANZAS_TEST_ISOLATED!=='1')throw new Error('Solo Docker QA.');
(async()=>{
 const browser=await chromium.launch({headless:true});const page=await browser.newPage({viewport:{width:1440,height:1050},locale:'es-CL',timezoneId:'America/Santiago'});page.setDefaultTimeout(15000);
 const errores=[];page.on('pageerror',e=>errores.push(e.message));
 try{
  await page.goto('http://frontend');await page.getByLabel('Usuario o correo').fill('admin');await page.getByLabel('Contraseña',{exact:true}).fill('Admin123!');await page.getByRole('button',{name:'Ingresar',exact:true}).click();
  await page.getByRole('button',{name:'Gestión de caja',exact:true}).click();
  const importar=page.getByRole('button',{name:'Importar OC completadas de Compras',exact:true});await importar.click();
  await page.getByText('Compras: 0 solicitudes nuevas. Sin duplicar las ya registradas.',{exact:true}).waitFor();
  assert.equal(await page.locator('.requests-panel tbody tr').count(),3);
  await page.screenshot({path:'/artifacts/01-tres-oc-reales.png',fullPage:true});
  const fila=id=>page.locator('.requests-panel tbody tr').filter({hasText:'OC-QA-'+id});
  await fila(201).getByRole('button',{name:'Revisar',exact:true}).click();await page.getByRole('button',{name:'Autorizar movimiento',exact:true}).click();
  await page.getByLabel(/Método para ejecutar/).selectOption('transferencia');await page.getByRole('button',{name:'Aprobar y ejecutar',exact:true}).click();
  await page.getByText(/Operación \d+ ejecutada\. La caja fue actualizada\./).waitFor();
  await fila(202).getByRole('button',{name:'Revisar',exact:true}).click();await page.getByRole('button',{name:'Rechazar solicitud',exact:true}).click();
  await page.getByLabel(/Motivo del rechazo/).fill('Prueba con Compras real: antecedentes pendientes');await page.getByRole('button',{name:'Confirmar rechazo',exact:true}).click();
  await page.getByText(/Operación \d+ rechazada\. No se modificó la caja\./).waitFor();
  await importar.click();await page.getByText('Compras: 0 solicitudes nuevas. Sin duplicar las ya registradas.',{exact:true}).waitFor();
  assert.equal(await page.locator('.requests-panel tbody tr').count(),1);
  const history=page.locator('.movement-history tbody tr');await history.filter({hasText:'OC-QA-201'}).getByText('Autorizado',{exact:true}).waitFor();await history.filter({hasText:'OC-QA-202'}).getByText('Rechazado',{exact:true}).waitFor();
  await page.screenshot({path:'/artifacts/02-resultados-compras-reales.png',fullPage:true});
  await page.setViewportSize({width:390,height:844});await page.screenshot({path:'/artifacts/03-compras-reales-movil.png',fullPage:true});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  assert.deepEqual(errores,[]);await fs.writeFile('/artifacts/visual.json',JSON.stringify({resultado:'APROBADO',compras:'backend real, datos ficticios',seleccion:[201,202,203],aprobada:201,rechazada:202,pendiente:203,erroresNavegador:errores},null,2));
  console.log('Visual con Compras real aprobada: tres OC seleccionadas, un pago, un rechazo y una pendiente.');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
