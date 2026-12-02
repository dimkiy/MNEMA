import {readChain} from './read-chain.mjs';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {homedir} from 'node:os';
import {fork} from 'node:child_process';
import {once} from 'node:events';
import {hash} from './protocol.mjs';

const network='b9f5f1f3420aa45ddc51a6f326a8284c545c2b185b523754db47a9edeb7e3848';
const dir=path.join(homedir(),'.mnema-testnet',network);
const config=path.join(dir,'desktop-peer.txt');
const origin='http://127.0.0.1:7314';
const worker='http://127.0.0.1:7312', leader='http://127.0.0.1:7311';
const page=fs.readFileSync(new URL('./terminal.html',import.meta.url));
const setup=fs.readFileSync(new URL('./setup.html',import.meta.url));
let child, joining=false, startup=true, error='';
async function status(base){
  try {
    const r=await fetch(base+'/state',{signal:AbortSignal.timeout(800)});
    const s=await r.json();
    if(r.ok && s.network===network && s.role===(base===leader?'leader':'worker'))return s;
  } catch {}
}
async function join(address, timeout=12000){
  if(joining)throw Error('Подключение уже выполняется.');
  joining=true;
  try{
    if(await status(worker))return;
    const url=new URL(address);
    if(!['https:','http:'].includes(url.protocol)||!['/','/chain','/chain/'].includes(url.pathname)||url.search||url.hash||url.username||url.password)throw Error('Нужна ссылка на узел MNEMA.');
    const chain=await readChain(url.origin,timeout);
    if(hash(chain.genesis)!==network)throw Error('Узел относится к другой сети MNEMA. Проверьте приглашение и версию архива.');
    const proc=fork(new URL('./join.mjs',import.meta.url),[url.origin],{stdio:['ignore','pipe','pipe','ipc'],windowsHide:true});
    child=proc;
    proc.once('exit',()=>{if(child===proc)child=undefined;});
    let detail='';
    proc.stderr.on('data',chunk=>{detail=(detail+chunk).slice(-2000);});
    await Promise.race([once(proc.stdout,'data'),once(proc,'exit').then(()=>{throw Error(detail.includes('EADDRINUSE')?'Порт 7312 занят другим узлом.':'Узел не запустился. Проверьте, открыт ли уже кошелёк.');})]);
    if(!await status(worker)){proc.disconnect();throw Error('Узлу не удалось синхронизироваться.');}
    fs.writeFileSync(config+'.tmp',url.origin);fs.renameSync(config+'.tmp',config);
    error='';
  } finally {joining=false;}
}
async function initial(){
  try{if(!await status(worker)){
    const saved=fs.existsSync(config)?fs.readFileSync(config,'utf8'):null;
    const bundled=JSON.parse(fs.readFileSync(new URL('./peers.json',import.meta.url),'utf8'));
    const candidates=new Set([saved,...bundled].filter(Boolean));
    if(await status(leader))candidates.add(leader);
    for(const peer of (candidates.has(leader)?[leader,...[...candidates].filter(p=>p!==leader)]:candidates)){
      try{await join(peer,4000);return;}catch(e){error=e.message;}
    }
    if(candidates.size)error='Автоматическое подключение не удалось. '+error;
  }}catch(e){error=e.message;}finally{startup=false;}
}
const server=http.createServer(async(req,res)=>{
  function send(code,type,body){res.writeHead(code,{'Content-Type':type+'; charset=utf-8','Cache-Control':'no-store','X-Frame-Options':'DENY','X-Content-Type-Options':'nosniff'});res.end(body);}
  const json=(v,code=200)=>send(code,'application/json',JSON.stringify(v));
  try{
    if(req.headers.host!=='127.0.0.1:7314')return json({},403);
    if(req.method==='POST'&&(req.headers.origin!==origin||req.headers['content-type']!=='application/json'))return json({},403);
    const url=new URL(req.url,origin);
    const base=url.searchParams.get('role')==='leader'?leader:worker;
    if(req.method==='GET'){
      if(url.pathname==='/luna.css')return send(200,'text/css',fs.readFileSync(new URL('./luna.css',import.meta.url)));
      if(url.pathname==='/identity')return send(200,'text/plain','mnema-core-desktop-v1');
      if(url.pathname==='/')return send(200,'text/html',(await status(base))?page:setup);
      if(url.pathname==='/desktop')return json({ready:!!await status(base),issuer:!!await status(leader),joining:joining||startup,error});
      if(url.pathname==='/state'){const s=await status(base);return s?json(s):json({error:'Узел недоступен'},503);}
      if(url.pathname==='/models'){
        const r=await fetch('http://127.0.0.1:11434/api/tags',{signal:AbortSignal.timeout(2500)});
        return json((await r.json()).models.map(m=>m.name));
      }
    }
    if(req.method==='POST'){
      const chunks=[];let length=0;for await(const c of req){length+=c.length;if(length>96000)return json({},413);chunks.push(c);}const body=Buffer.concat(chunks).toString('utf8');
      if(url.pathname==='/exit'){json({ok:true});if(child?.connected)child.disconnect();server.close();server.closeIdleConnections();return;}
      if(url.pathname==='/connect'){await join(JSON.parse(body).peer);return json({ok:true});}
      if(url.pathname==='/action'&&await status(base)){
        const r=await fetch(base+'/action',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},body});
        return send(r.status,'application/json',await r.text());
      }
    }
    json({},404);
  }catch(e){json({error:e.message},400);}
});
server.listen(7314,'127.0.0.1',initial);
