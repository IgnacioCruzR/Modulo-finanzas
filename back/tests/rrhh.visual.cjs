// Prueba de interfaz en Chromium aislado; únicamente la base efímera del script.
const {chromium}=require('playwright');
const {Client}=require('pg');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
if(process.env.FINANZAS_VISUAL_ISOLATED!=='1')throw new Error('Solo entorno visual efímero.');
const db=new Client({host:'db',database:'erp_local',user:'erp_user',password:'qa-local'});
async function esperar(check){
  for(let i=0;i<80;i++){if(await check())return;await new Promise(r=>setTimeout(r,100));}
  throw new Error('No llegó la confirmación esperada de RRHH.');
}
(async()=>{
  await db.connect();
  const browser=await chromium.launch({headless:true});
  const context=await browser.newContext({viewport:{width:1440,height:1050},locale:'es-CL',timezoneId:'America/Santiago'});
  const page=await context.newPage();page.setDefaultTimeout(20000);
  const errores=[];page.on('pageerror',e=>errores.push(e.message));
  const capturar=nombre=>page.screenshot({path:'/artifacts/'+nombre,fullPage:true});
  try{
    await page.goto('http://front/');
    await page.getByRole('heading',{name:'Iniciar sesión'}).waitFor();
    await capturar('01-login.png');
    await page.getByLabel('Usuario o correo').fill('admin');
    await page.getByLabel('Contraseña',{exact:true}).fill('Admin123!');
    await page.getByRole('button',{name:'Ingresar',exact:true}).click();
    await page.getByRole('button',{name:'Gestión de caja',exact:true}).click();
    const marca=await page.locator('.brand').boundingBox();
    const acciones=await page.locator('.header-actions').boundingBox();
    const botones=await page.locator('.header-nav-link').all();
    for(const boton of botones){const caja=await boton.boundingBox();assert.ok(caja.x>=marca.x+marca.width&&caja.x+caja.width<=acciones.x,'La navegación no debe superponerse con la marca o las acciones.');}
    const importar=page.getByRole('button',{name:'Importar liquidaciones aprobadas de RRHH',exact:true});
    await importar.click();
    await page.getByText('RRHH: 5 solicitudes nuevas. Sin duplicar las ya registradas.',{exact:true}).waitFor();
    const pendiente=id=>page.locator('.requests-panel tbody tr').filter({hasText:`liquidación ${id}`});
    await pendiente(501).getByRole('button',{name:'Revisar',exact:true}).waitFor();
    await capturar('02-importadas.png');
    const saldoInicial=(await db.query('SELECT saldo_actual FROM finanzas.v_saldo_caja')).rows[0].saldo_actual;
    await pendiente(501).getByRole('button',{name:'Revisar',exact:true}).click();
    await page.getByRole('button',{name:'Autorizar movimiento',exact:true}).click();
    await page.getByRole('heading',{name:'Aprobar y ejecutar operación'}).waitFor();
    await capturar('03-confirmar-egreso.png');
    await page.getByRole('button',{name:'Aprobar y ejecutar',exact:true}).click();
    await page.getByText(/Operación \d+ ejecutada\. La caja fue actualizada\./).waitFor();
    await esperar(async()=>(await db.query('SELECT estado_autorizacion_financiera FROM rrhh.liquidacion WHERE id_liquidacion=501')).rows[0].estado_autorizacion_financiera==='autorizada');
    await pendiente(505).getByRole('button',{name:'Revisar',exact:true}).click();
    await page.getByRole('button',{name:'Rechazar solicitud',exact:true}).click();
    await page.getByLabel(/Motivo del rechazo/).fill('Prueba visual: documentación pendiente');
    await page.getByRole('button',{name:'Confirmar rechazo',exact:true}).click();
    await page.getByText(/Operación \d+ rechazada\. No se modificó la caja\./).waitFor();
    await esperar(async()=>(await db.query('SELECT estado_autorizacion_financiera FROM rrhh.liquidacion WHERE id_liquidacion=505')).rows[0].estado_autorizacion_financiera==='rechazada');
    await importar.click();
    await page.getByText('RRHH: 0 solicitudes nuevas. Sin duplicar las ya registradas.',{exact:true}).waitFor();
    assert.equal((await db.query('SELECT count(*)::int n FROM finanzas.operacion_financiera')).rows[0].n,5);
    assert.equal((await db.query('SELECT count(*)::int n FROM finanzas.movimiento_financiero')).rows[0].n,1);
    const saldoFinal=(await db.query('SELECT saldo_actual FROM finanzas.v_saldo_caja')).rows[0].saldo_actual;
    assert.equal(Number(saldoInicial)-Number(saldoFinal),850000.50);
    await page.reload();
    await page.getByRole('button',{name:'Gestión de caja',exact:true}).click();
    const historial=page.locator('.movement-history tbody tr');
    await historial.filter({hasText:'liquidación 501'}).getByText('Autorizado',{exact:true}).waitFor();
    await historial.filter({hasText:'liquidación 505'}).getByText('Rechazado',{exact:true}).waitFor();
    await capturar('04-resultados-finanzas.png');
    await page.locator('.movement-history').screenshot({path:'/artifacts/05-historial.png'});
    const rrhh=(await db.query(`SELECT id_liquidacion,estado_aprobacion,estado_autorizacion_financiera,
      monto_pagado,id_operacion_financiera,id_movimiento_financiero,motivo_rechazo
      FROM rrhh.liquidacion WHERE id_liquidacion IN(501,505) ORDER BY id_liquidacion`)).rows;
    assert.equal(rrhh[0].monto_pagado,'850000.50');assert.ok(rrhh[0].id_movimiento_financiero);
    assert.equal(rrhh[1].id_movimiento_financiero,null);
    assert.equal(rrhh[1].motivo_rechazo,'Prueba visual: documentación pendiente');
    assert.ok(rrhh.every(r=>r.estado_aprobacion==='aprobada'));
    assert.deepEqual(errores,[]);
    await fs.writeFile('/artifacts/verificacion.json',JSON.stringify({resultado:'APROBADO',entorno:'aislado-datos-ficticios',
      pasos:['login','importación desde pantalla','aprobación','rechazo','reimportación sin duplicados','persistencia tras recargar','RRHH recibe ambos resultados'],
      saldoInicial,saldoFinal,operaciones:5,movimientos:1,resultadosRecibidosRrhh:rrhh,erroresNavegador:errores},null,2));
    await page.getByRole('button',{name:'Cerrar sesión',exact:true}).click();
    await page.getByRole('heading',{name:'Iniciar sesión'}).waitFor();
    console.log('PRUEBA VISUAL APROBADA: login, importación, aprobación, rechazo, no duplicación y resultados guardados en RRHH.');
  }catch(error){await capturar('error.png').catch(()=>{});console.error('URL:',page.url());console.error((await page.locator('body').innerText()).slice(0,10000));throw error;}
  finally{await browser.close();await db.end();}
})().catch(e=>{console.error(e);process.exitCode=1;});
