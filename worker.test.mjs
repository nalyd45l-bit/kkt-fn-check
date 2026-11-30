import assert from 'node:assert/strict';
import { test, mock } from 'node:test';
import worker from './worker.mjs';

function check(path,body) {
  return worker.fetch(new Request('https://checker.example' + path, {
    method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(body)
  }));
}

test('serial validation preserves leading zeroes and blocks invalid input',async () => {
  const spy = mock.method(globalThis,'fetch',async () => { throw new Error('Unexpected upstream'); });
  try {
    const bad = await check('/api/check',{kind:'fn',serial:'12a'});
    assert.equal(bad.status,400);
    assert.equal(spy.mock.callCount(),0);
  } finally { spy.mock.restore(); }
});

test('successful FN response passes through with exact serial',async () => {
  const payload = {found:true,data:{model:{name:'Тест'},statusName:'Статус теста'}};
  const spy = mock.method(globalThis,'fetch',async (url,options) => {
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
  const spy = mock.method(globalThis,'fetch',async () => new Response(wire));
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
    const spy = mock.method(globalThis,'fetch',response);
    try { assert.equal((await check('/api/check',{kind,serial:'01'})).status,status); }
    finally { spy.mock.restore(); }
  }
});

test('direct FN model check preserves the FNS response text',async () => {
  const spy = mock.method(globalThis,'fetch',async (url) => {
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
