// Simula exclusivamente la propuesta de Compras. Nunca conecta una base ni otro módulo.
if(process.env.FINANZAS_TEST_ISOLATED!=='1')throw new Error('Solo entorno aislado.');
const http=require('node:http');
const plantilla={folio:'OC-QA',estado:'COMPLETADA',habilitada_pago:true,id_proveedor:2,rut_proveedor:'76086428-5',razon_social:'Proveedor ficticio QA',subtotal:100000,impuesto:19000,monto_total:119000,moneda:'CLP',fecha_emision:'2026-12-01T10:00:00-03:00',fecha_recepcion_real:'2026-12-05'};
const ordenes=new Map([14,15,16,17,18,19,20,21,22,23,99].map(id=>[id,{...plantilla,id_oc:id,folio:`OC-QA-${id}`} ]));
ordenes.get(18).subtotal=50000000;ordenes.get(18).impuesto=0;ordenes.get(18).monto_total=50000000;
let lista=[14,15],fallo=0;const llamadas=[];
const server=http.createServer(async(req,res)=>{
 res.setHeader('Content-Type','application/json');
 const enviar=(status,data)=>{res.statusCode=status;res.end(JSON.stringify(data));};
 const url=new URL(req.url,'http://mock');
 if(url.pathname==='/__qa'&&req.method==='GET')return enviar(200,{llamadas});
 if(url.pathname==='/__qa'&&req.method==='POST'){
  let raw='';for await(const chunk of req)raw+=chunk;
  const body=JSON.parse(raw||'{}');
  if(body.id&&body.cambios)Object.assign(ordenes.get(body.id),body.cambios);
  if(body.lista)lista=body.lista;if(body.fallo!==undefined)fallo=body.fallo;
  return enviar(200,{ok:true});
 }
 llamadas.push({metodo:req.method,ruta:req.url,clave_valida:req.headers['x-api-key']==='qa-compras-solo-local'});
 if(req.headers['x-api-key']!=='qa-compras-solo-local')return enviar(401,{error:'Clave inválida'});
 if(fallo)return enviar(fallo,{error:'Fallo simulado'});
 if(req.method!=='GET')return enviar(405,{error:'Solo consultas'});
 if(url.pathname==='/api/integracion/finanzas/ordenes'&&url.searchParams.get('habilitada')==='true'){
  return enviar(200,lista.map(id=>ordenes.get(id)).filter(r=>r.estado==='COMPLETADA'&&r.habilitada_pago));
 }
 const match=/^\/api\/integracion\/finanzas\/ordenes\/(\d+)$/.exec(url.pathname);
 if(!match||!ordenes.has(Number(match[1])))return enviar(404,{error:'No existe'});
 return enviar(200,ordenes.get(Number(match[1])));
});
server.listen(3100,'0.0.0.0',()=>console.log('Compras simuladas QA listas en puerto 3100.'));
