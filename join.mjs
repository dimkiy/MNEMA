import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const network='b9f5f1f3420aa45ddc51a6f326a8284c545c2b185b523754db47a9edeb7e3848';
const prompt=createInterface({input:stdin,output:stdout});
let peer;
try {
  peer=new URL(process.argv[2] || await prompt.question('Вставьте ссылку-приглашение MNEMA: '));
  if (!['http:','https:'].includes(peer.protocol)||peer.username||peer.password||!['/','/chain','/chain/'].includes(peer.pathname)||peer.search||peer.hash) throw Error('Нужен адрес узла без пути.');
} finally { prompt.close(); }
const node=fileURLToPath(new URL('./node.mjs',import.meta.url));
process.argv=[process.execPath,node,'--role','worker','--data',path.join(homedir(),'.mnema-testnet',network),'--network',network,'--peer',peer.origin];
await import('./node.mjs');
if(process.connected)process.once('disconnect',()=>process.exit());
