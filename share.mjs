import http from 'node:http';
import { networkInterfaces } from 'node:os';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';

// Only these protocol messages can cross the tunnel, even with forged Host/Origin.
export function gateway(leader) {
  return http.createServer(async (req, res) => {
    const submit = req.method === 'POST' && req.url === '/submit';
    if (!submit && !(req.method === 'GET' && req.url === '/chain')) {
      res.writeHead(404).end();
      return;
    }
    try {
      const chunks = [];
      let size = 0;
      if (submit) for await (const chunk of req) {
        size += chunk.length;
        if (size > 96000) { res.writeHead(413).end(); return; }
        chunks.push(chunk);
      }
      const headers = {};
      if (!submit && req.headers['if-none-match']) headers['If-None-Match'] = req.headers['if-none-match'];
      if (!submit && req.headers['mnema-height']) headers['MNEMA-Height'] = req.headers['mnema-height'];
      const reply = await fetch(new URL(req.url, leader), {
        method: req.method, headers, body: submit ? Buffer.concat(chunks) : undefined,
        signal: AbortSignal.timeout(15000), redirect: 'error'
      });
      const body = Buffer.from(await reply.arrayBuffer());
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Cache-Control', 'no-store');
      if (reply.headers.has('etag')) res.setHeader('ETag', reply.headers.get('etag'));
      res.writeHead(reply.status).end(body);
    } catch { res.writeHead(502).end(); }
  });
}

async function share() {
  const leader = 'http://127.0.0.1:7311';
  const state = await fetch(leader + '/state', {signal: AbortSignal.timeout(3000)}).then(r => r.json());
  if (state.role !== 'leader') throw Error('Сначала запустите ведущий узел MNEMA на порту 7311.');
  const server = gateway(leader);
  if (process.argv.includes('--public-gateway')) {
    server.listen(7316, '127.0.0.1');
    await once(server, 'listening');
    console.log('Шлюз MNEMA готов. Адрес сервиса для Cloudflare Tunnel: http://127.0.0.1:7316');
    return;
  }
  if (process.argv.includes('--lan')) {
    const hosts=Object.values(networkInterfaces()).flat().filter(n =>
      n.family==='IPv4' && !n.internal && /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(n.address));
    const host=hosts.find(n=>n.address===process.argv[process.argv.indexOf('--lan')+1]) ??
      (hosts.length===1 ? hosts[0] : undefined);
    if(!host)throw Error('Укажите адрес домашнего интерфейса после --lan: '+hosts.map(n=>n.address).join(', '));
    server.listen(7315,host.address);
    await once(server,'listening');
    console.log('Вставьте на втором компьютере в MNEMA Core: http://'+host.address+':7315');
    return;
  }
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    console.log('Проверяем доступность приглашения через интернет…');
    const tunnel = spawn('cloudflared', ['tunnel', '--protocol', 'http2', '--url', 'http://127.0.0.1:' + server.address().port], {stdio:['ignore','pipe','pipe']});
    const checks = new AbortController();
    let checking = false;
    async function verify(address) {
      while (!checks.signal.aborted) {
        try {
          const reply = await fetch(address + '/chain', {
            redirect: 'error', signal: AbortSignal.any([checks.signal, AbortSignal.timeout(8000)])
          });
          if (!reply.ok) {
            await reply.body?.cancel();
            throw Error('HTTP ' + reply.status);
          }
          await reply.json();
          console.log('Проверено через интернет. Ссылка для друга: ' + address);
          return;
        } catch (error) {
          if (checks.signal.aborted) return;
          console.log('Приглашение пока недоступно (' + error.message + '). Повтор через 15 секунд.');
          await delay(15000, undefined, {signal: checks.signal}).catch(() => {});
        }
      }
    }
    for (const stream of [tunnel.stdout, tunnel.stderr]) {
      createInterface({input: stream}).on('line', line => {
        const address = line.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com\b/i)?.[0];
        if (!address) console.log(line);
        else if (!checking) {
          checking = true;
          void verify(address);
        }
      });
    }
    const stop = () => tunnel.kill();
    process.once('exit', stop);
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    try {
      const [code] = await once(tunnel, 'exit');
      if (code) process.exitCode = code;
    } finally {
      checks.abort();
      process.off('exit', stop);
      process.off('SIGINT', stop);
      process.off('SIGTERM', stop);
    }
  } finally { server.close(); server.closeAllConnections(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  share().catch(error => {
    console.error(error.code === 'ENOENT' ? 'Установите cloudflared и повторите запуск.' : error.message);
    process.exitCode = 1;
  });
