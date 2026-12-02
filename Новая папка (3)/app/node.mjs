import {createServer} from 'node:net';
import {once} from 'node:events';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { randomUUID, generateKeyPairSync, createPrivateKey, createPublicKey } from 'node:crypto';
import { address, hash, signed, validate, SUPPLY, check } from './protocol.mjs';

const args=process.argv.slice(2), option=(name,fallback)=>args.includes(name)?args[args.indexOf(name)+1]:fallback;
const dir=path.resolve(option('--data','mnema-data')), role=option('--role','leader');
check(['leader','worker'].includes(role),'Неверная роль');
const leader=role==='leader', port=Number(option('--port',leader?7311:7312)), host=option('--bind','127.0.0.1');
const peer=option('--peer','http://127.0.0.1:7311'), pin=option('--network','');
const modelUrl=option('--ollama','http://127.0.0.1:11434'), model=option('--model','');
fs.mkdirSync(dir,{recursive:true});
const lock=path.join(dir,'running.lock');
if(process.platform==='win32'){
  // Windows releases the pipe automatically when the process exits, including after a crash.
  const guard=createServer(socket=>socket.destroy());
  const pipe='\\\\.\\pipe\\mnema-wallet-'+hash(fs.realpathSync.native(dir).toLowerCase());
  guard.listen(pipe);
  await once(guard,'listening').catch(()=>{throw Error('Этот кошелёк уже открыт в другом процессе.');});
  guard.unref();
  if(fs.existsSync(lock)){
    const pid=Number(fs.readFileSync(lock,'utf8'));
    check(Number.isSafeInteger(pid)&&pid>0,'Проверьте файл running.lock');
    try{process.kill(pid,0);throw Error('Кошелёк занят. Завершите прежний узел.');}
    catch(e){if(e.code!=='ESRCH')throw e;}
    fs.unlinkSync(lock);
  }
}
fs.writeFileSync(lock,String(process.pid),{flag:'wx'});
process.on('exit',()=>fs.rmSync(lock,{force:true}));
for(const signal of ['SIGINT','SIGTERM']) process.on(signal,()=>process.exit());
function save(name,data){
  const dest=path.join(dir,name);
  fs.writeFileSync(dest+'.tmp',JSON.stringify(data),{mode:0o600,flush:true});
  fs.renameSync(dest+'.tmp',dest);
}
function read(name){const dest=path.join(dir,name);return fs.existsSync(dest)?JSON.parse(fs.readFileSync(dest,'utf8')):null;}
function identity(name){
  let pem=read(name);
  if(!pem){pem=generateKeyPairSync('ed25519').privateKey.export({format:'pem',type:'pkcs8'});save(name,pem);}
  const key=createPrivateKey(pem);return {key,pub:address(createPublicKey(key))};
}
const wallet=identity('wallet.json'), fund=leader?identity('research.json'):null;
let db=read('chain.json'), state, syncError='', modelStatus=model?'Готов к запуску':'Модель не выбрана',busy=false;
if(leader&&!db){db={genesis:{version:1,owner:wallet.pub,fund:fund.pub},blocks:[]};save('chain.json',db);}
if(!leader)check(/^[0-9a-f]{64}$/.test(pin),'Укажите --network с отпечатком первого узла');
if(db){check(leader?db.genesis.owner===wallet.pub&&db.genesis.fund===fund.pub:hash(db.genesis)===pin,'Чужая сеть');state=validate(db.genesis,db.blocks);}
async function json(url,init={}){const r=await fetch(url,{signal:AbortSignal.timeout(15000),...init});const data=await r.json();check(r.ok,data.error||'Ошибка сервера');return data;}
let syncing;
function sync(){
  if(!syncing)syncing=refreshChain().finally(()=>{syncing=undefined;});
  return syncing;
}
async function refreshChain(){
  if(leader)return;
  const response=await fetch(peer+'/chain',{headers:state?{'If-None-Match':JSON.stringify(state.tip),'MNEMA-Height':String(db.blocks.length)}:{},signal:AbortSignal.timeout(15000)});
  if(response.status===304&&state){syncError='';return;}
  check(response.ok,'Узел заказчика недоступен');
  const payload=await response.json();
  let incoming=payload;
  if(payload.base!==undefined){
    check(db && payload.base===state.tip && Array.isArray(payload.blocks),'Обновление относится к другой истории');
    incoming={genesis:db.genesis,blocks:db.blocks.concat(payload.blocks)};
  }
  check(hash(incoming.genesis)===pin,'Отпечаток сети не совпадает');
  const next=validate(incoming.genesis,incoming.blocks);
  if(db){const n=db.blocks.length;
    check(incoming.blocks.length>=n,'История удалённого узла короче локальной');
    check(!n||hash(incoming.blocks[n-1])===state.tip,'Конфликт с сохранённой историей');
  }
  if(!state||state.tip!==next.tip){save('chain.json',incoming);db=incoming;state=next;}
  syncError='';
}
function commit(tx){
  if(state.seen.has(hash(tx)))return {id:tx.body.id};
  const block=signed({height:db.blocks.length+1,previous:state.tip,tx},wallet.key);
  const blocks=[...db.blocks,block],next=validate(db.genesis,blocks);
  save('chain.json',{genesis:db.genesis,blocks});db={genesis:db.genesis,blocks};state=next;return {id:tx.body.id};
}
async function act(op,data={},source=wallet){
  check(db,'Узел ещё не синхронизирован');
  const body={...data,id:data.id||randomUUID(),op,network:hash(db.genesis),actor:source.pub};
  const tx=signed(body,source.key);
  if(leader)return commit(tx);
  const result=await json(peer+'/submit',{method:'POST',body:JSON.stringify(tx)});await sync();return result;
}
async function work(selectedModel=model,selectedId){
  check(!leader&&!busy,'Исполнитель занят или недоступен');busy=true;
  try{
    await sync();
    const pending=read('pending-answer.json');
    if(pending){
      check(!selectedId||selectedId===pending.id,'Сначала отправьте сохранённый ответ кнопкой «Выполнить задание»');
      const previous=state.tasks.find(t=>t.id===pending.id);
      if(previous?.status==='claimed'&&previous.worker===wallet.pub&&previous.expires>db.blocks.length+1){
        await act('answer',pending);
        save('pending-answer.json',null);
        modelStatus='Сохранённый ответ передан на проверку';
        return;
      }
      save('pending-answer.json',null);
      if(previous?.worker===wallet.pub&&previous.answer===pending.answer){
        modelStatus='Ответ уже получен сетью';return;
      }
    }
    check(typeof selectedModel==='string'&&selectedModel.trim(),'Введите имя модели из ollama list');
    const candidates=state.tasks.filter(t=>(selectedId===undefined||t.id===selectedId)&&t.expires>db.blocks.length+1);
    const task=candidates.find(t=>t.worker===wallet.pub&&t.status==='claimed')||
      candidates.find(t=>t.status==='open'&&t.owner!==wallet.pub);
    check(task,'Нет доступного задания');
    const url=new URL('/api/generate',modelUrl);
    const models=await json(new URL('/api/tags',modelUrl)).catch(()=>{throw Error('Нет связи с Ollama. Запустите Ollama на компьютере исполнителя.');});
    check(models.models?.some(m=>m.name===selectedModel||m.name===selectedModel+':latest'),'Модель отсутствует в Ollama');
    if(task.status==='open')await act('claim',{id:task.id});
    modelStatus='Генерация ответа';
    const answer=await json(url,{method:'POST',headers:{'Content-Type':'application/json'},signal:AbortSignal.timeout(300000),body:JSON.stringify({model:selectedModel,stream:false,prompt:task.question+'\nКритерий проверки: '+task.criterion})});
    check(typeof answer.response==='string'&&answer.response.trim(),'Модель вернула пустой ответ');
    const result={id:task.id,answer:answer.response.trim()};
    check(result.answer.length<=16000,'Ответ превышает предел протокола в 16000 символов');
    save('pending-answer.json',result);
    await act('answer',result);
    save('pending-answer.json',null);
    modelStatus='Ответ передан на проверку';
  }catch(e){modelStatus=e.message;throw e;}finally{busy=false;}
}
const ui=fs.readFileSync(new URL('./network.html',import.meta.url));
async function input(req){let chunks=[],len=0;for await(const part of req){len+=part.length;check(len<=96000,'Слишком большой запрос');chunks.push(part);}return JSON.parse(Buffer.concat(chunks));}
const server=http.createServer(async(req,res)=>{
 const send=(code,v)=>res.writeHead(code,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'}).end(JSON.stringify(v));
 try{
   if(req.url==='/chain'&&req.method==='GET'&&db){
     const tag='"'+state.tip+'"';
     res.setHeader('ETag',tag);
     if(req.headers['if-none-match']===tag)return res.writeHead(304).end();
     const height=Number(req.headers['mnema-height']);
     if(Number.isSafeInteger(height)&&height>=0&&height<db.blocks.length){
       const base=height===0?hash(db.genesis):hash(db.blocks[height-1]);
       if(req.headers['if-none-match']===JSON.stringify(base))return send(200,{base,blocks:db.blocks.slice(height)});
     }
     return send(200,db);
   }
   if(req.url==='/submit'&&req.method==='POST'&&leader)return send(200,commit(await input(req)));
   const local=['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress)&&['localhost:'+port,'127.0.0.1:'+port].includes(req.headers.host);
   check(local,'Панель кошелька доступна только с этого компьютера');
   if(req.url==='/'&&req.method==='GET')return res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','X-Frame-Options':'DENY'}).end(ui);
   if(req.url==='/state'&&req.method==='GET')return send(200,{role,model,modelStatus,busy,pub:wallet.pub,fund:fund?.pub,network:db&&hash(db.genesis),height:db?.blocks.length,tip:state?.tip,supply:SUPPLY,tasks:state?.tasks||[],balances:state?.balances||{},syncError});
   check(req.method==='POST'&&req.url==='/action'&&req.headers.origin==='http://'+req.headers.host&&req.headers['content-type']==='application/json','Недоступная операция');
   const v=await input(req);
   if(v.op==='work'){await work(v.model||model,v.id);return send(200,{ok:true});}
   check(['create','cancel','approve'].includes(v.op)&&(v.source!=='fund'||leader),'Операция недоступна');
   const source=v.source==='fund'?fund:wallet;
   return send(200,await act(v.op,v.op==='create'?{question:v.question,criterion:v.criterion,reward:v.reward,ttl:v.ttl}:{id:v.id},source));
 }catch(e){send(400,{error:e.message});}
});
if(!leader){try{await sync();}catch(e){syncError=e.message;}setInterval(()=>sync().catch(e=>syncError=e.message),2500).unref();}
server.listen(port,host,()=>console.log(JSON.stringify({role,url:'http://127.0.0.1:'+port,network:db&&hash(db.genesis),pub:wallet.pub})));
