import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {monitorOfdResponse} from './ofd-monitor.mjs';
const secret = 'a'.repeat(64);

function fixture(){
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE ofd_pairs(chat TEXT,serial TEXT,inn TEXT,PRIMARY KEY(chat,serial,inn));
    CREATE TABLE ofd_names(chat TEXT,serial TEXT,inn TEXT,name TEXT,PRIMARY KEY(chat,serial,inn));
    CREATE TABLE ofd_models(chat TEXT,serial TEXT,model TEXT,PRIMARY KEY(chat,serial));
    INSERT INTO ofd_pairs VALUES ('owner','kkt:00123','7700000000'),
      ('owner','0000000000000123','7700000000'),
      ('owner','kkt:099','7700000000'),('owner','kkt:099','7800000000'),
      ('other','kkt:00123','9900000000');
    INSERT INTO ofd_names VALUES ('owner','kkt:00123','7700000000','Example'),
      ('other','kkt:00123','9900000000','Other tenant');
    INSERT INTO ofd_models VALUES ('owner','kkt:00123','АТОЛ'),('owner','kkt:099','conflicted');
  `);
  return {db, adapter:{query: sql=>db.prepare(sql)}};
}
function request(body, token=secret,method='POST'){
  return new Request('https://example.test/monitor/ofd/search',{method,headers:{
    authorization:'Bearer '+token,'content-type':'application/json'},...(method==='POST'?{body:JSON.stringify(body)}:{})});
}

test('exact INN, serial, leading zeroes, tenant and historical conflicts',async()=>{
  const {db,adapter}=fixture();
  try{
    const byInn=await monitorOfdResponse(request({inn:'7700000000'}),adapter,'owner',secret);
    assert.equal(byInn.status,200);
    const matches=(await byInn.json()).matches;
    assert.equal(matches.length,3);
    assert.deepEqual(matches.find(x=>x.serial==='00123'),{kind:'kkt',serial:'00123',inn:'7700000000',ambiguous:false,name:'Example',model:'АТОЛ'});
    assert.equal(matches.find(x=>x.serial==='099').ambiguous,true);
    assert.equal(matches.find(x=>x.serial==='099').model,null);
    const serial=await monitorOfdResponse(request({serial:'00123'}),adapter,'owner',secret);
    assert.equal((await serial.json()).matches.length,1);
    const missed=await monitorOfdResponse(request({serial:'123'}),adapter,'owner',secret);
    assert.deepEqual((await missed.json()).matches,[]);
    const conflict=await monitorOfdResponse(request({serial:'099'}),adapter,'owner',secret);
    assert.equal((await conflict.json()).matches.length,2);
  }finally{db.close();}
});
test('reject unauthenticated, disabled, invalid and broad searches',async()=>{
  const {db,adapter}=fixture();
  try{
    assert.equal((await monitorOfdResponse(request({inn:'7700000000'},'b'.repeat(64)),adapter,'owner',secret)).status,401);
    assert.equal((await monitorOfdResponse(request({inn:'7700000000'}),adapter,'owner','')).status,503);
    assert.equal((await monitorOfdResponse(request({inn:7700000000}),adapter,'owner',secret)).status,400);
    assert.equal((await monitorOfdResponse(request({inn:'7700000000',serial:'00123'}),adapter,'owner',secret)).status,400);
    assert.equal((await monitorOfdResponse(request({},secret,'GET'),adapter,'owner',secret)).status,405);
  }finally{db.close();}
});
