import {setTimeout as delay} from 'node:timers/promises';
const base = 'http://127.0.0.1:7314';
const reset = e => ['ECONNRESET','UND_ERR_SOCKET'].includes(e.cause?.code);
async function request(route, options={}) {
  return fetch(base+route,{signal:AbortSignal.timeout(2000),...options,headers:{Connection:'close',...options.headers}});
}
async function identity() {
  for(let attempt=0;;attempt++){
    try{return await (await request('/identity')).text();}
    catch(e){
      if(e.cause?.code==='ECONNREFUSED')return null;
      if(!reset(e)||attempt>=3)throw e;
      await delay(150);
    }
  }
}
async function restart(){
  const id=await identity();
  if(id===null)return;
  if(id!=='mnema-core-desktop-v1')throw Error('Порт 7314 занят другой программой.');
  try{
    const state=await request('/state');
    if(state.ok&&(await state.json()).busy)throw Error('Дождитесь завершения задания.');
  }catch(e){if(await identity()===null)return;throw e;}
  if(process.argv.includes('--check'))return;
  try{
    const r=await request('/exit',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},body:'{}'});
    if(!r.ok)throw Error('Не удалось завершить старую версию.');
  }catch(e){if(!reset(e)&&e.cause?.code!=='ECONNREFUSED')throw e;}
  for(let i=0;i<30;i++){
    if(await identity()===null)return;
    await delay(200);
  }
  throw Error('Старая версия ещё работает.');
}
restart().catch(e=>{console.error('Перезапуск MNEMA: '+(e.cause?.code||e.message));process.exitCode=1;});
