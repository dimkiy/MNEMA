import { createHash, createPublicKey, sign, verify } from 'node:crypto';

export const SUPPLY = 1_000_000;
export const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const address = key => key.export({ type:'spki', format:'der' }).toString('base64url');
export function check(ok, message) { if (!ok) throw Error(message); }
export function signed(body, key) {
  return { body, signature:sign(null, Buffer.from(JSON.stringify(body)), key).toString('base64url') };
}
function valid(pub, envelope) {
  const key = createPublicKey({key:Buffer.from(pub,'base64url'),format:'der',type:'spki'});
  return key.asymmetricKeyType === 'ed25519' && address(key) === pub &&
    verify(null, Buffer.from(JSON.stringify(envelope.body)), key, Buffer.from(envelope.signature,'base64url'));
}
function field(value, max) { return typeof value === 'string' && value.trim().length > 0 && value.length <= max; }

export function replay(genesis, blocks) {
  const network = hash(genesis);
  check(genesis.version===1 && genesis.owner!==genesis.fund, 'Неверный genesis');
  const balances = new Map([[genesis.owner,500_000],[genesis.fund,500_000]]);
  const tasks = new Map(), seen = new Set();
  let tip = network;
  for (const block of blocks) {
    check(valid(genesis.owner,block) && block.body.previous===tip,'Неверная подпись или история блока');
    const tx=block.body.tx, {actor,op,id,network:chain}=tx.body;
    check(chain===network && valid(actor,tx),'Неверная подпись операции или сеть');
    const txid=hash(tx);
    check(!seen.has(txid),'Операция уже включена');
    seen.add(txid);
    check(typeof id==='string' && /^[0-9a-f-]{36}$/.test(id),'Неверный идентификатор');
    const t=tasks.get(id);
    if (op==='create') {
      const {question,criterion,reward,ttl}=tx.body;
      check(!t && field(question,500) && field(criterion,1000),'Проверьте вопрос и критерий');
      check(Number.isSafeInteger(reward)&&reward>0&&reward<=(balances.get(actor)||0),'Недостаточно средств или неверная награда');
      check(Number.isSafeInteger(ttl)&&ttl>=2&&ttl<=100000,'Неверный срок в блоках');
      tasks.set(id,{id,owner:actor,question,criterion,reward,status:'open',expires:block.body.height+ttl});
      balances.set(actor,balances.get(actor)-reward);
    } else {
      check(t,'Задание отсутствует');
      if(op==='cancel'){
        check(t.owner===actor && ['open','claimed','answered'].includes(t.status) && (t.status==='open'||block.body.height>=t.expires),'Возврат пока недоступен');
        balances.set(actor,(balances.get(actor)||0)+t.reward); t.status='cancelled';
      }else{
        check(block.body.height<t.expires,'Срок истёк');
        if(op==='claim'){check(t.status==='open' && actor!==t.owner,'Задание недоступно'); t.worker=actor;t.status='claimed';}
        else if(op==='answer'){check(t.status==='claimed'&&actor===t.worker&&field(tx.body.answer,16000),'Недопустимый ответ');t.answer=tx.body.answer;t.status='answered';}
        else if(op==='approve'){check(t.status==='answered'&&actor===t.owner,'Подтверждение недоступно');balances.set(t.worker,(balances.get(t.worker)||0)+t.reward);t.status='paid';}
        else throw Error('Неизвестная операция');
      }
    }
    tip=hash(block);
  }
  return {tip,tasks:[...tasks.values()],balances:Object.fromEntries(balances),seen};
}
export function validate(genesis, blocks) {
  check(Array.isArray(blocks)&&blocks.every((b,i)=>b.body.height===i+1),'Неверная высота блока');
  return replay(genesis,blocks);
}
