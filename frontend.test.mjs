import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import test from 'node:test';
const code = await readFile(new URL('public/app.js', import.meta.url),'utf8');
class Element {
  children=[]; value=''; textContent=''; hidden=false; events={}; dataset={};
  addEventListener(name, fn) { this.events[name]=fn; }
  replaceChildren(...nodes) { this.children=nodes; }
  append(node) { this.children.push(node); node.parent=this; }
  get firstChild(){ return this.children[0]; }
  remove(){ this.parent.children.shift(); }
  focus() {}
}
function page(fetch) {
  const ids = new Map();
  function id(key) { if(!ids.has(key)) ids.set(key,new Element()); return ids.get(key); }
  const elements={kind:{value:'kkt'},mode:{value:'one'}};
  const form=id('lookup');
  form.elements=elements;
  const rendered=[];
  const document={documentElement:new Element(),getElementById:id,querySelectorAll:()=>[],createElement:()=>new Element()};
  runInNewContext(code,{document,window:{matchMedia:()=>({matches:false,addEventListener(){}})},location:{pathname:'/'},
    fetch,localStorage:{getItem(){}},AbortController, TextDecoder,RegistryCards:{render(...args){rendered.push(args);}}});
  return {id,rendered, change(key,value){elements[key].value=value; form.events.change({target:{name:key}});},
    submit:()=>form.onsubmit({preventDefault(){}})};
}
test('single validation and separate device drafts',async()=>{
  const ui=page(()=>assert.fail('unexpected network'));
  await ui.submit();
  assert.equal(ui.id('error').textContent,'Введите номер.');
  ui.id('serial').value='00123';
  ui.change('kind','fn');assert.equal(ui.id('serial').value,'');
  ui.change('kind','kkt');assert.equal(ui.id('serial').value,'00123');
});
test('batch preserves leading zeroes and order, deduplicates, rejects invalid tokens locally',async()=>{
  const inputs=[];
  const ui=page(async(path,opts)=>{
    assert.equal(path,'/api/check/fn');
    inputs.push(JSON.parse(opts.body).factory_number);
    return Response.json({found:false});
  });
  ui.change('kind','fn');ui.change('mode','many');ui.id('numbers').value='0000000000000001, 0000000000000002;0000000000000001 abc';
  await ui.submit();
  assert.deepEqual(inputs,['0000000000000001','0000000000000002']);assert.equal(ui.id('rows').children.length,3);
  assert.equal(ui.id('progress').textContent,'Обработано · 3 из 3');
});
test('KKT accepts fragmented UTF-8 NDJSON and unterminated final line',async()=>{
  const text=Array.from({length:8},(_,i)=>JSON.stringify({type:'probe',model:'Модель '+i})).join('\n')+'\n'+JSON.stringify({type:'result',payload:{found:false}});
  const bytes=new TextEncoder().encode(text);
  const stream=new ReadableStream({start(c){for(let i=0;i<bytes.length;i+=7)c.enqueue(bytes.slice(i,i+7));c.close();}});
  const ui=page(async()=>new Response(stream,{headers:{'content-type':'application/x-ndjson'}}));
  ui.id('serial').value='001';await ui.submit();
  assert.equal(ui.rendered.length,1);assert.equal(ui.rendered[0][3].found,false);
});
test('rate limit stops a batch and preserves the retry action',async()=>{
  let calls=0;const ui=page(async()=>{calls++; return new Response('{}',{status:429});});
  ui.change('kind','fn');ui.change('mode','many');ui.id('numbers').value='0000000000000001 0000000000000002 0000000000000003';
  await ui.submit();assert.equal(calls,1);
  assert.match(ui.id('rows').children[0].children[0].children[1].textContent,/минуту/);
  assert.equal(typeof ui.id('rows').children[0].children[0].children[2].onclick,'function');
});

test('short FN is rejected before sending a request',async()=>{
  const ui=page(()=>assert.fail('unexpected network'));
  ui.change('kind','fn'); ui.id('serial').value='0'.repeat(15);
  await ui.submit(); assert.match(ui.id('error').textContent,/16 цифр.*15/);
});

test('bulk lookup reaches the last serial after a failed row',async()=>{
  let calls=0;
  const ui=page(async()=>++calls===1 ? new Response('{}',{status:502}) : Response.json({found:false}));
  ui.change('kind','fn'); ui.change('mode','many');
  ui.id('numbers').value=Array.from({length:54},(_,i)=>String(i).padStart(16,'0')).join(' ');
  await ui.submit();
  assert.equal(calls,54);
  assert.equal(ui.rendered.length,53);
});
