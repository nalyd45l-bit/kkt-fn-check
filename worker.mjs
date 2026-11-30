const assets = /* EMBED_PUBLIC */ {};
const base = 'https://check.horoalt.tech';
const fnRoute = '/api/check/fn';
const kktRoute = '/api/check/kkt/stream';
const classicRoute = '/api/check/kkt';
const aggregate = '/api/check';
const json = (data, status = 200) => Response.json(data, {status, headers:{'cache-control':'no-store'}});
function fail(message, status) {
  return json({error:message, message, status:status === 400 ? 'invalid' : 'error'}, status);
}

function result(kind, serial, payload, attempts) {
  if (!payload || typeof payload !== 'object') return fail('Неполный ответ источника.', 502);
  const common = {serial, attempts, details:payload};
  if (payload.is_api_error || (!payload.found && payload.failed_probes > 0)) {
    return json({...common, status:'unknown', message:'Источник не подтвердил результат.'});
  }
  if (payload.found === false) return json({...common,status:'not_found',message:'Экземпляр не найден в реестре.'});
  if (payload.found !== true) return fail('В ответе отсутствует признак результата.',502);
  if (kind === 'kkt') {
    if (!Array.isArray(payload.results) || !payload.results.length) return fail('В ответе отсутствуют карточки ККТ.',502);
    return json({...common,status:'found',message:'Найдено в реестре.'});
  }
  const item = payload.data;
  if (!item || typeof item !== 'object' || !Object.keys(item).length) return fail('В ответе отсутствует карточка ФН.',502);
  return json({...common,status:'found',message:item.statusName || 'Найдено в реестре.',model:item.model?.name || null});
}

function upstreamError(status) {
  if (status === 429) return fail('Слишком много запросов, подождите минуту.',429);
  if (status === 400) return fail('Источник отклонил номер.',400);
  return fail('Источник вернул HTTP ' + status + '.',502);
}

async function fromModel(serial, model, signal) {
  const url = new URL('https://kkt-online.nalog.ru/lkip.html');
  url.search = new URLSearchParams({query:'/fn/model/check',factory_number:serial,model_code:model});
  const upstream = await fetch(url,{headers:{'accept':'application/json','x-requested-with':'XMLHttpRequest'},signal,redirect:'manual'});
  if (!upstream.ok) return upstreamError(upstream.status);
  const details = await upstream.json();
  if (typeof details?.check_result !== 'string' || !details.check_result.trim()) return fail('Ответ ФНС не содержит текста результата.',502);
  return json({serial,model,status:'unknown',message:details.check_result,details});
}

async function* events(body) {
  if (!body) throw Error('Нет тела ответа.');
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const {done,value} = await reader.read();
      buffer += decoder.decode(value,{stream:!done});
      const lines = buffer.split('\n');
      buffer = done ? '' : lines.pop();
      if (buffer.length > 1024 * 1024) throw Error('Слишком большой ответ.');
      for (const line of lines) {
        if (!line.trim()) continue;
        if (line.length > 1024 * 1024) throw Error('Слишком большой ответ.');
        const event = JSON.parse(line);
        if (event.type === 'probe' && typeof event.model === 'string') yield event;
        else if (event.type === 'result' && event.payload) { yield event; return; }
        else throw Error('Неизвестное событие.');
      }
      if (done) throw Error('Неполный ответ.');
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function eventResponse(source,serial) {
  const encoder = new TextEncoder();
  return new Response(new ReadableStream({
    async pull(controller) {
      try {
        const {value,done} = await source.next();
        if (done) { controller.close(); return; }
        if (value.type === 'result' && !result('kkt',serial,value.payload,[]).ok) throw Error();
        controller.enqueue(encoder.encode(JSON.stringify(value)+'\n'));
      } catch {
        controller.enqueue(encoder.encode('{"type":"error","error":"Источник прервал проверку ККТ."}\n'));
        controller.close();
        await source.return();
      }
    },
    async cancel() { await source.return(); }
  }),{headers:{'content-type':'application/x-ndjson; charset=utf-8','cache-control':'no-store'}});
}

async function check(request, route) {
  if (request.method !== 'POST') return fail('Требуется POST.', 405);
  if (!request.headers.get('content-type')?.includes('application/json')) return fail('Требуется JSON.', 415);
  if (Number(request.headers.get('content-length')) > 4096) return fail('Слишком большой запрос.', 413);
  let input;
  try {
    const body = await request.text();
    if (body.length > 4096) return fail('Слишком большой запрос.',413);
    input = JSON.parse(body);
  } catch { return fail('Некорректный JSON.',400); }
  const kind = route === aggregate ? input?.kind : route === fnRoute ? 'fn' : 'kkt';
  const serial = route === aggregate ? input?.serial : input?.factory_number;
  if (!['fn','kkt'].includes(kind) || typeof serial !== 'string' || !/^[0-9]{1,50}$/.test(serial)) {
    return fail('Введите заводской номер цифрами, до 50 знаков.',400);
  }
  if (input.model != null) {
    if (route !== aggregate || kind !== 'fn' || typeof input.model !== 'string' || !/^[0-9]{4}$/.test(input.model)) {
      return fail('Код модели ФН должен содержать четыре цифры.',400);
    }
    return fromModel(serial,input.model,request.signal);
  }
  const upstream = await fetch(base + (route === classicRoute ? classicRoute : kind === 'fn' ? fnRoute : kktRoute), {
    method:'POST', headers:{'content-type':'application/json',accept:kind === 'fn'?'application/json':'application/x-ndjson, application/json'},
    body:JSON.stringify({factory_number:serial}), redirect:'manual',
  });
  if (!upstream.ok) {
    console.warn('Registry HTTP response', kind, upstream.status);
    return upstreamError(upstream.status);
  }
  if (kind === 'fn' || route === classicRoute) {
    const payload = await upstream.json();
    const normalized = result(kind,serial,payload,[]);
    return route === aggregate || !normalized.ok ? normalized : json(payload);
  }
  if (upstream.headers.get('content-type')?.includes('text/html')) return fail('Источник вернул страницу вместо результата.',502);
  const source = events(upstream.body);
  if (route === kktRoute) return eventResponse(source,serial);
  const attempts = [];
  for await (const event of source) {
    if (event.type === 'probe') attempts.push({model:event.model,hit:event.hit});
    if (event.type === 'result') return result(kind,serial,event.payload,attempts);
  }
  return fail('Источник прервал проверку ККТ.',502);
}

export default {
  async fetch(request) {
    const url = new URL(request.url);
    const route = url.pathname;
    if (route==='/api/ofd/pair'||route==='/api/ofd/lookup'){
      if(request.method!=='POST'||!request.headers.get('content-type')?.startsWith('application/json')||
         (request.headers.get('origin') && request.headers.get('origin')!==url.origin))return json({},403);
      const pair=route.endsWith('/pair');
      const key=(request.headers.get('cookie')||'').match(/(?:^|;\s*)__Host-ofd=([a-f0-9]{64})(?:;|$)/)?.[1];
      if(!pair&&!key)return json({linked:false});
      try{
        const body=await request.json();
        const res=await fetch('https://registry-telegram-production.up.railway.app/'+(pair?'pair':'lookup'),{
          method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(pair?{code:body.code}:{key,serial:body.serial,kind:body.kind}),redirect:'manual'
        });
        if(!res.ok)return json({linked:false},res.status===401?401:503);
        const data=await res.json();
        if(!pair)return json({linked:true,inn:data.inn,name:data.name});
        if(!/^[a-f0-9]{64}$/.test(data.key))return json({},502);
        return Response.json({linked:true},{headers:{'cache-control':'no-store','set-cookie':'__Host-ofd='+data.key+'; Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=7776000'}});
      }catch{return json({},503);}
    }
    if ([aggregate,fnRoute,kktRoute,classicRoute].includes(route)) {
      try { return await check(request,route); }
      catch (error) {
        console.error('Registry request failed', route, error.name, String(error.message).replace(/[0-9]{10,}/g, '[number]').slice(0,150));
        return fail('Нет связи с источником или получен некорректный ответ.',502);
      }
    }
    if (!['GET','HEAD'].includes(request.method)) return new Response(null,{status:405});
    let key = route === '/' ? '/index.html' : route;
    if (route === '/classic' || route === '/classic/') {
      key = assets['/classic/index.html'] ? '/classic/index.html' : assets['/classic.html'] ? '/classic.html' : '/index.html';
    }
    if (!Object.hasOwn(assets,key)) return new Response(null,{status:404});
    const [type,binary,body] = assets[key];
    return new Response(request.method === 'HEAD' ? null : binary ? Uint8Array.from(atob(body),c=>c.charCodeAt(0)) : body,
      {headers:{'content-type':type,'x-content-type-options':'nosniff'}});
  }
};
