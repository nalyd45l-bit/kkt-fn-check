import assert from 'node:assert/strict';
import { test, mock } from 'node:test';
import worker from './worker.mjs';

function check(path,body) {
  return worker.fetch(new Request('https://checker.example' + path, {
    method:'POST', headers:{'content-type':'application/json',cookie:'__Host-site-access=0123456789abcdef'}, body:JSON.stringify(body)
  }));
}

test('serial validation preserves leading zeroes and blocks invalid input',async () => {
  const spy = mock.method(globalThis,'fetch',async () => Response.json({valid:true}));
  try {
    const bad = await check('/api/check',{kind:'fn',serial:'12a'});
    assert.equal(bad.status,400);
    assert.equal(spy.mock.callCount(),1);
  } finally { spy.mock.restore(); }
});

test('successful FN response passes through with exact serial',async () => {
  const payload = {found:true,data:{model:{name:'Тест'},statusName:'Статус теста'}};
  const spy = mock.method(globalThis,'fetch',async (url,options) => {
    if(String(url).endsWith('/access/verify'))return Response.json({valid:true});
    assert.equal(url,'https://check.horoalt.tech/api/check/fn');
    assert.deepEqual(JSON.parse(options.body),{factory_number:'0001'});
    return Response.json(payload);
  });
  try {
    const native = await check('/api/check/fn',{factory_number:'0001'});
    assert.deepEqual(await native.json(),payload);
    const unified = await check('/api/check',{kind:'fn',serial:'0001'});
    assert.deepEqual((await unified.json()).details,payload);
  } finally { spy.mock.restore(); }
});

test('KKT preserves streaming probe events and flags inconclusive searches',async () => {
  const wire = [
    {type:'probe',model:'Тест',hit:false},
    {type:'result',payload:{found:false,failed_probes:1}}
  ].map(entry=>JSON.stringify(entry)+'\n').join('');
  const spy = mock.method(globalThis,'fetch',async (url) => String(url).endsWith('/access/verify') ? Response.json({valid:true}) : new Response(wire));
  try {
    const native = await check('/api/check/kkt/stream',{factory_number:'0001'});
    assert.equal(await native.text(),wire);
    const unified = await check('/api/check',{kind:'kkt',serial:'0001'});
    const answer = await unified.json();
    assert.equal(answer.status,'unknown');
    assert.deepEqual(answer.attempts,[{model:'Тест',hit:false}]);
  } finally { spy.mock.restore(); }
});

test('rate limit, non-JSON and broken streams are errors',async () => {
  const samples = [
    ['fn',() => new Response(null,{status:429}),429],
    ['fn',() => new Response('<html>'),502],
    ['kkt',() => new Response('{"type":"probe"}\n'),502]
  ];
  for (const [kind,response,status] of samples) {
    const spy = mock.method(globalThis,'fetch',url=>String(url).endsWith('/access/verify') ? Response.json({valid:true}) : response());
    try { assert.equal((await check('/api/check',{kind,serial:'01'})).status,status); }
    finally { spy.mock.restore(); }
  }
});

test('direct FN model check preserves the FNS response text',async () => {
  const spy = mock.method(globalThis,'fetch',async (url) => {
    if(String(url).endsWith('/access/verify'))return Response.json({valid:true});
    assert.equal(url.origin,'https://kkt-online.nalog.ru');
    assert.equal(url.searchParams.get('model_code'),'0031');
    assert.equal(url.searchParams.get('factory_number'),'0001');
    return Response.json({check_result:'Текст источника',check_status:1});
  });
  try {
    const answer = await (await check('/api/check',{kind:'fn',serial:'0001',model:'0031'})).json();
    assert.equal(answer.status,'unknown');
    assert.equal(answer.message,'Текст источника');
  } finally { spy.mock.restore(); }
});

test('password gate blocks API and serves login; accepted password sets a short lived cookie',async()=>{
  const spy=mock.method(globalThis,'fetch',async(url,options)=>{
    assert.equal(url,'https://registry-telegram-production.up.railway.app/access/verify');
    return Response.json({valid:JSON.parse(options.body).password==='0123456789abcdef'});
  });
  try{
    const blocked=await worker.fetch(new Request('https://checker.example/api/check/fn',{method:'POST'}));
    assert.equal(blocked.status,401);
    const page=await worker.fetch(new Request('https://checker.example/'));
    assert.equal(page.status,302);
    assert.equal(page.headers.get('location'),'https://nalyd45l-bit.github.io/kkt-fn-check/');
    const login=await worker.fetch(new Request('https://checker.example/access/login',{method:'POST',body:'password=0123456789abcdef'}));
    assert.equal(login.status,303);
    assert.match(login.headers.get('set-cookie'),/HttpOnly; Secure/);
    assert.ok(/Max-Age=\d+/.test(login.headers.get('set-cookie')));
  }finally{spy.mock.restore();}
});

test('GitHub Pages can verify a password and receive a protected FN response',async()=>{
  const origin='https://nalyd45l-bit.github.io';
  const payload={found:true,data:{model:{name:'Тест'},statusName:'Доступна регистрация'}};
  const spy=mock.method(globalThis,'fetch',async(url,options)=>{
    if(url==='https://registry-telegram-production.up.railway.app/access/verify')
      return Response.json({valid:JSON.parse(options.body).password==='0123456789abcdef'});
    assert.equal(url,'https://check.horoalt.tech/api/check/fn');
    return Response.json(payload);
  });
  try{
    const preflight=await worker.fetch(new Request('https://checker.example/api/check/fn',{method:'OPTIONS',headers:{origin,'access-control-request-method':'POST'}}));
    assert.equal(preflight.status,204);
    assert.equal(preflight.headers.get('access-control-allow-origin'),origin);
    const verified=await worker.fetch(new Request('https://checker.example/access/verify',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify({password:'0123456789abcdef'})}));
    assert.deepEqual(await verified.json(),{valid:true});
    const result=await worker.fetch(new Request('https://checker.example/api/check/fn',{method:'POST',headers:{origin,authorization:'Bearer 0123456789abcdef','content-type':'application/json'},body:JSON.stringify({factory_number:'7384440900749465'})}));
    assert.equal(result.headers.get('access-control-allow-origin'),origin);
    assert.deepEqual(await result.json(),payload);
  }finally{spy.mock.restore();}
});
