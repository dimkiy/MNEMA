export async function readChain(origin, timeout){
  const signal=AbortSignal.timeout(timeout);
  let response;
  let text;
  try{
    response=await fetch(origin+'/chain',{redirect:'error',signal});
    if(response.ok)text=await response.text();
  }catch(e){
    const code=e.cause?.code;
    const reasons={
      ECONNREFUSED:'порт отклонил соединение',
      ECONNRESET:'соединение было сброшено',
      ENOTFOUND:'имя узла не найдено',
      EAI_AGAIN:'DNS временно недоступен',
      ENETUNREACH:'нет маршрута к сети',
      EHOSTUNREACH:'нет маршрута к узлу'
    };
    const timedOut=signal.aborted||['ETIMEDOUT','UND_ERR_CONNECT_TIMEOUT'].includes(code);
    const reason=timedOut?'время ожидания истекло':reasons[code]||code||'ошибка соединения';
    throw Error(origin+' — '+reason+'.');
  }
  if(!response.ok)throw Error(origin+' — сервер вернул HTTP '+response.status+'.');
  let chain;
  try{chain=JSON.parse(text);}catch{}
  if(!chain?.genesis||!Array.isArray(chain.blocks))throw Error(origin+' — по адресу нет реестра MNEMA.');
  return chain;
}
