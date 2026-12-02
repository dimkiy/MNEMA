import {spawn} from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import assert from 'node:assert/strict';
import path from 'node:path';
import {once} from 'node:events';
const data=fs.mkdtempSync(path.resolve('work','network-test-')), children=[];
const entry=path.resolve('app/node.mjs');
const mock=http.createServer(async(req,res)=>{let body='';for await(const part of req)body+=part;
res.setHeader('Content-Type','application/json');
if(req.url==='/api/tags')return res.end(JSON.stringify({models:[{name:'fixture:latest'}]}));
assert.ok(JSON.parse(body).prompt.includes('контроль'));res.end(JSON.stringify({response:'Тестовый ответ адаптера'}));});
await new Promise(r=>mock.listen(0,'127.0.0.1',r));
async function node(args){const p=spawn(process.execPath,[entry,...args],{stdio:['ignore','pipe','inherit']});children.push(p);
const line=await Promise.race([once(p.stdout,'data').then(([b])=>JSON.parse(b)),once(p,'exit').then(()=>{throw Error('startup failed')})]);return line;}
async function action(port,v){const r=await fetch('http://127.0.0.1:'+port+'/action',{method:'POST',headers:{Origin:'http://127.0.0.1:'+port,'Content-Type':'application/json'},body:JSON.stringify(v)});return [r.status,await r.json()];}
const state=p=>fetch('http://127.0.0.1:'+p+'/state').then(r=>r.json());
try{
const leadArgs=['--data',path.join(data,'a'),'--port','17331'];
const lead=await node(leadArgs);const worker=await node(['--role','worker','--data',path.join(data,'b'),'--port','17332','--peer',lead.url,'--network',lead.network,'--model','fixture','--ollama','http://127.0.0.1:'+mock.address().port]);
const issue=(source,reward)=>action(17331,{op:'create',source,reward,ttl:100,question:'контроль',criterion:'проверить ответ'});
const [status,{id}]=await issue('fund',120);assert.equal(status,200);
const other=await issue('wallet',11);assert.equal(other[0],200);
const visitor=await node(['--role','worker','--data',path.join(data,'visitor'),'--port','17333','--peer',lead.url,'--network',lead.network]);
const snapshot=await state(17333);
assert.notEqual(visitor.pub,worker.pub);
assert.ok(snapshot.tasks.some(t=>t.id===id&&t.question==='контроль'&&t.criterion==='проверить ответ'&&t.reward===120));
assert.equal((await action(17332,{op:'work',id:other[1].id}))[0],200);
assert.equal((await state(17331)).tasks.find(t=>t.id===id).status,'open');
assert.equal((await action(17333,{op:'work',id:other[1].id,model:'fixture'}))[0],400);
assert.equal((await issue('fund',600000))[0],400);assert.equal((await action(17332,{op:'work',id}))[0],200);
assert.equal((await action(17331,{op:'approve',id}))[0],400);
assert.equal((await action(17331,{op:'approve',source:'fund',id}))[0],200);
assert.equal((await action(17331,{op:'approve',source:'fund',id}))[0],200);
const cancel=await issue('wallet',9);assert.equal((await action(17331,{op:'cancel',id:cancel[1].id}))[0],200);
await new Promise(r=>setTimeout(r,3100));const a=await state(17331),b=await state(17332);assert.equal(a.tip,b.tip);assert.deepEqual(a.balances,b.balances);assert.equal(a.balances[worker.pub],120);assert.equal(Object.values(a.balances).reduce((n,v)=>n+v,0)+a.tasks.filter(t=>!["paid","cancelled"].includes(t.status)).reduce((n,t)=>n+t.reward,0),1000000);
const chain=await fetch(lead.url+'/chain').then(r=>r.json());const tx=structuredClone(chain.blocks[0].body.tx);
const submit=v=>fetch(lead.url+'/submit',{method:'POST',body:JSON.stringify(v)});
assert.equal((await submit(tx)).status,200);assert.equal((await state(17331)).height,a.height);tx.body.reward=1;assert.equal((await submit(tx)).status,400);
const {hash}=await import('../app/protocol.mjs');
const prefix=2,base=hash(chain.blocks[prefix-1]);
const delta=await fetch(lead.url+'/chain',{headers:{'MNEMA-Height':String(prefix),'If-None-Match':JSON.stringify(base)}}).then(r=>r.json());
assert.equal(delta.base,base);
assert.deepEqual(delta.blocks,chain.blocks.slice(prefix));
const fallback=await fetch(lead.url+'/chain',{headers:{'MNEMA-Height':String(prefix),'If-None-Match':'"unknown"'}}).then(r=>r.json());
assert.deepEqual(fallback,chain);
const cached=await fetch(lead.url+'/chain',{headers:{'If-None-Match':'"'+a.tip+'"'}});
assert.equal(cached.status,304);
const posted=await action(17332,{op:'create',source:'wallet',reward:20,ttl:100,question:'Задание участника',criterion:'контроль'});
assert.equal(posted[0],200);
assert.equal((await action(17332,{op:'cancel',id:posted[1].id}))[0],200);
assert.equal((await action(17332,{op:'create',source:'fund',reward:1,ttl:100,question:'тест',criterion:'тест'}))[0],400);
// Recreate the durable state after an accepted answer whose acknowledgement was lost.
fs.writeFileSync(path.join(data,'b','pending-answer.json'),JSON.stringify({id,answer:'Тестовый ответ адаптера'}));
const height=(await state(17331)).height;
assert.equal((await action(17332,{op:'work'}))[0],200);
assert.equal((await state(17331)).height,height);
assert.equal(JSON.parse(fs.readFileSync(path.join(data,'b','pending-answer.json'))),null);
console.log('PASS signed ledger, conserved supply, idempotent payments, conditional sync, participant funding, restricted fund, lost acknowledgement recovery.');
}finally{children.forEach(p=>p.kill());mock.close();}

