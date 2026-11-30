const {test} = require('node:test');
const assert = require('node:assert/strict');
const {cardModel,lines} = require('./public/cards.js');
const day = new Date(2026,10,26,12);
const fn = (fields) => cardModel('fn','0000',{found:true,data:fields},day);
test('FN expiration boundaries, excise date and complete text', () => {
  for (const [date,remaining,warnings] of [['2026-11-26','истекает сегодня',0],['2026-11-27','осталось 1 дн.',0],['2026-10-26','истекло 31 дн. назад',2]]) {
    const card = fn({model:{name:'Ин15'},dateLimitFp:date,statusName:'Используется',statusCode:2,numberInc:'000123'});
    assert.deepEqual(card.models[0].main.at(-1),['Остаток',remaining]);
    assert.equal(card.alerts.length,warnings);
    assert.ok(lines(card,true).includes('Номер включения: 000123'));
    assert.ok(!lines(card,false).includes('Номер включения: 000123'));
  }
  assert.deepEqual(fn({model:{name:'Ин15'},dateLimitFp:'2026-11-26'}).models[0].excise[0],['Срок для подакцизных','27.09.2026']);
  assert.deepEqual(fn({model:{name:'Из36'},dateLimitFp:'2026-11-26'}).models[0].excise,[]);
});
test('empty, incomplete, api failure and invalid structure stay distinct', () => {
  for (const p of [{found:false,failed_probes:5},{is_api_error:true},{found:true,results:[]},{}]) assert.equal(cardModel('kkt','0000',p).retry,true);
  assert.equal(cardModel('kkt','0000',{found:false}).message,'Не найдено в реестре.');
});
test('multi-model KKT flags, source stats and classic mapping', () => {
  const data = {found:true,checked_models:6,failed_probes:1,results:[{model_name:'A',data:{statusName:'Получен',statusCode:1,hasFias:false}},{model_name:'B',data:{statusCode:2}}]};
  const result = cardModel('kkt','012',data,day);
  assert.equal(result.models.length,2);
  assert.equal(result.alerts.length,1);
  assert.ok(lines(result,true).includes('hasFias: нет'));
  assert.equal(result.stats[0][1],6);
  assert.equal(result.models[0].status,'Получен');
  assert.equal(cardModel('kkt','012',data,day,true).models[0].status,'Не зарегистрирован');
});
