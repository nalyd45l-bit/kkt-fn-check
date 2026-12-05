// Railway runs the bundled file. The web and Telegram clients share the registry handler and card model.
import sharp from 'sharp';
import opentype from 'opentype.js';
import {gunzipSync} from 'node:zlib';
import {randomBytes,createHash,createHmac,timingSafeEqual} from 'node:crypto';
import ExcelJS from 'exceljs';
import { Database } from 'bun:sqlite';
import { monitorOfdResponse } from './ofd-monitor.mjs';
const token = process.env.TELEGRAM_BOT_TOKEN;
const site = 'https://nalyd45l-bit.github.io/kkt-fn-check/';
const accessSecret=process.env.SITE_ACCESS_SECRET;
const accessWindow=2*60*60*1000;
function sitePassword(now=Date.now()){
  if(!accessSecret)throw Error('SITE_ACCESS_SECRET is required');
  return createHmac('sha256',accessSecret).update('site-access:'+Math.floor(now/accessWindow)).digest('hex').slice(0,16);
}
function validSitePassword(value){
  if(typeof value!=='string'||!/^[a-f0-9]{16}$/.test(value)||!accessSecret)return false;
  return timingSafeEqual(Buffer.from(value),Buffer.from(sitePassword()));
}
function siteAccessText(){
  const expires=new Date((Math.floor(Date.now()/accessWindow)+1)*accessWindow);
  return 'Пароль для сайта: <code>'+sitePassword()+'</code>\nДействует до '+new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Samara',day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'}).format(expires)+' (Самара). После этого бот выдаст новый пароль.';
}
const sessions = new Map();
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function telegram(method, payload) {
  const multipart = payload instanceof FormData;
  const response = await fetch('https://api.telegram.org/bot' + token + '/' + method, {
    method:'POST', headers:multipart ? {} : {'Content-Type':'application/json'},
    body:multipart ? payload : JSON.stringify(payload), signal:AbortSignal.timeout(50000)
  });
  const result = await response.json();
  if (!result.ok) {
    if (result.error_code === 429 && result.parameters?.retry_after) {
      await sleep(result.parameters.retry_after * 1000);
      return telegram(method,payload);
    }
    throw Error('Telegram ' + method + ' ' + result.error_code);
  }
  return result.result;
}
const adminId=process.env.TELEGRAM_ADMIN_ID?.trim();
const isAdmin=id=>!!adminId && String(id)===adminId;
const userKeyboard={keyboard:[['Проверить ФН','Проверить ККТ'],['Список ФН','Остановить'],['Открыть сайт']],resize_keyboard:true};
const adminKeyboard = {keyboard:[['Проверить ФН','Проверить ККТ'],['Список ФН','Остановить'],['Загрузить Excel ОФД'],['Связать с сайтом','Открыть сайт'],['Аналитика','Архив ОФД']],resize_keyboard:true};
const send = (chat,text,extra={}) => telegram('sendMessage',{chat_id:chat,text,...extra});
const help = 'Выберите проверку или отправьте номер ФН. Список можно вставить через пробел, запятую или перенос строки. Для кассы используйте /kkt номер.';
function wrapLines(lines, limit) {
  return lines.flatMap(line => {
    const rows = [''];
    for (const word of line.split(/\s+/)) {
      const i = rows.length-1;
      if (rows[i] && rows[i].length+word.length+1>limit) rows.push(word);
      else rows[i] += (rows[i]?' ':'')+word;
    }
    return rows;
  });
}
const escapeMarkup=value=>value.replace(/[&<>]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]));
function styledLine(line,index){
  const value=escapeMarkup(line);
  if(index===0||['Все поля','Если используются подакцизные товары','Итог по ФН','Данные реестра','Подакцизные товары'].includes(line))return '<b>'+value+'</b>';
  const key=/^(Статус|Дата включения в реестр|Модель|Код модели|Производитель|Зарегистрирован|Срок действия ФН|Остаток|Срок для подакцизных|ИНН клиента по ОФД|Организация по ОФД|ОФД): (.*)$/.exec(value);
  return key?'<b>'+key[1]+':</b> '+key[2]:value;
}
async function textParts(chat, lines, extra={}) {
  let chunk='';
  const format={parse_mode:'HTML'};
  for (const [index,line] of wrapLines(lines,600).entries()) {
    const formatted=styledLine(line,index);
    if (chunk.length+formatted.length>3800) {await send(chat,chunk,format);chunk='';}
    chunk += formatted+'\n';
  }
  if (chunk.trim()) return send(chat,chunk,{...format,...extra});
}
const embeddedFont=/* EMBED_CARD_FONT */ null;
let pngFont;
async function renderCardPng(title, rows, page) {
  if(!pngFont){
    const font=Uint8Array.from(gunzipSync(Buffer.from(embeddedFont,'base64')));
    pngFont=opentype.parse(font.buffer);
  }
  const height=148+rows.length*31;
  const text=(label,y,size,color)=>pngFont.getPath(label,54,y,size).toSVG(1).replace('<path ','<path fill="'+color+'" ');
  const svg='<svg xmlns="http://www.w3.org/2000/svg" width="1100" height="'+height+'"><rect width="100%" height="100%" rx="28" fill="#eff6fc"/><path d="M28 0H1072Q1100 0 1100 28V100H0V28Q0 0 28 0" fill="#183451"/><circle cx="1030" cy="50" r="15" fill="#72ded0"/>'+
    text(title+(page>1?' / '+page:''),62,32,'#ffffff')+
    rows.map((line,i)=>text(line,135+i*31,22,line.includes('ОФД')?'#126863':'#243e56')).join('')+'</svg>';
  return sharp(Buffer.from(svg)).png().toBuffer();
}
async function cardPng(chat,card){
  const [, ...details]=cardText(card,true);
  const rows=wrapLines([...details,...(card.summary||[])],70);
  for(let start=0;start<rows.length;start+=60){
    const page=1+start/60;
    const png=await renderCardPng(card.title,rows.slice(start,start+60),page);
    const form=new FormData();
    form.set('chat_id',String(chat));
    form.set('document',new Blob([png],{type:'image/png'}),card.serial+'-'+page+'.png');
    await telegram('sendDocument',form);
    analyticsEvent('png');
  }
}
const db = new Database('/data/ofd.sqlite',{create:true});
db.exec(`PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS uploads(id INTEGER PRIMARY KEY, chat TEXT NOT NULL, filename TEXT NOT NULL, body BLOB NOT NULL, filekey TEXT NOT NULL, UNIQUE(chat,filekey));
CREATE TABLE IF NOT EXISTS ofd_pairs(chat TEXT NOT NULL, serial TEXT NOT NULL, inn TEXT NOT NULL, PRIMARY KEY(chat,serial,inn));`);
db.exec('CREATE INDEX IF NOT EXISTS ix_ofd_pairs_chat_inn ON ofd_pairs(chat,inn,serial)');
db.exec('CREATE TABLE IF NOT EXISTS web_links(hash TEXT PRIMARY KEY,chat TEXT NOT NULL,kind TEXT NOT NULL,expires INTEGER NOT NULL)');
db.exec(`CREATE TABLE IF NOT EXISTS analytics_users(chat TEXT PRIMARY KEY, first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS analytics_daily(day TEXT NOT NULL, event TEXT NOT NULL, total INTEGER NOT NULL, PRIMARY KEY(day,event));`);
db.exec('CREATE TABLE IF NOT EXISTS bot_members(chat TEXT PRIMARY KEY, available INTEGER NOT NULL, updated_at INTEGER NOT NULL)');
function analyticsEvent(event,total=1){
  const day=new Date().toISOString().slice(0,10);
  db.query('INSERT INTO analytics_daily VALUES(?,?,?) ON CONFLICT(day,event) DO UPDATE SET total=total+excluded.total').run(day,event,total);
}
function analyticsReport(){
  const now=Date.now();
  const users=db.query('SELECT count(*) AS total,count(CASE WHEN last_seen>=? THEN 1 END) AS week,count(CASE WHEN first_seen>=? THEN 1 END) AS fresh FROM analytics_users').get(now-7*86400000,now-7*86400000);
  const members=db.query('SELECT count(*) AS total,sum(available) AS available FROM bot_members').get();
  const cutoff=new Date(now-6*86400000).toISOString().slice(0,10);
  const totals=new Map(db.query('SELECT event,sum(total) AS total,sum(CASE WHEN day>=? THEN total ELSE 0 END) AS week FROM analytics_daily GROUP BY event').all(cutoff).map(row=>[row.event,row]));
  const line=(key,label)=>label+': '+(totals.get(key)?.total||0)+' / '+(totals.get(key)?.week||0);
  const uploads=db.query('SELECT count(*) AS total FROM uploads WHERE chat=?').get(adminId).total;
  const pairs=db.query('SELECT count(DISTINCT serial) AS total FROM ofd_pairs WHERE chat=?').get(adminId).total;
  return ['<b>Аналитика бота</b>','', '<b>Пользователей бота: '+users.total+'</b>','Доступен бот (по последним событиям): '+(members.available||0),'Заблокировали бота: '+(members.total-(members.available||0)),'Активны за 7 дней: '+users.week,'Новые за 7 дней: '+users.fresh,'','<b>За всё время / за 7 календарных дней (UTC)</b>',
    line('fn','Проверок ФН'),line('kkt','Проверок ККТ'),line('found','Найдено'),line('missing','Не найдено'),line('error','Сбоев реестра'),
    line('invalid','Неверных номеров'),line('bulk','Запусков массовой проверки'),line('excel','Отправлено Excel'),line('png','Отправлено PNG'),line('site','Запросов ссылки на сайт'),
    '', '<b>ОФД</b>','Сохранено файлов: '+uploads,'Номеров в базе: '+pairs,'','Учитываются пользователи, обращавшиеся к боту с начала сбора статистики. Доступность и блокировки учитываются с момента включения их отслеживания; история до этого неизвестна.'].join('\n');
}
const weekMs=7*86400000;
db.exec('CREATE TABLE IF NOT EXISTS ofd_reminders(chat TEXT PRIMARY KEY, due INTEGER NOT NULL)');
db.query('INSERT OR IGNORE INTO ofd_reminders(chat,due) SELECT DISTINCT chat,? FROM uploads').run(Date.now()+weekMs);
async function remindOfd(){
  const now=Date.now();
  const due=db.query('SELECT chat,due FROM ofd_reminders WHERE due<=? AND chat=? ORDER BY due LIMIT 10').all(now,adminId||'');
  for(const row of due){
    const lease=Date.now()+600000;
    const claim=db.query('UPDATE ofd_reminders SET due=? WHERE chat=? AND due=?');
    if(!claim.run(lease,row.chat,row.due).changes)continue;
    try{
      await send(row.chat,'Пора обновить Excel ОФД. Пришлите свежую выгрузку, когда будет удобно. Сохранённый файл продолжает работать.');
      claim.run(Date.now()+weekMs,row.chat,lease);
    }catch(error){
      claim.run(Date.now()+(String(error.message).endsWith(' 403')?weekMs:3600000),row.chat,lease);
    }
  }
}
const hashKey=value=>createHash('sha256').update(value).digest('hex');
function issueKey(chat,kind,ttl){
  const value=randomBytes(kind==='code'?12:32).toString('hex');
  db.query('DELETE FROM web_links WHERE expires<=?').run(Date.now());
  db.query('INSERT INTO web_links VALUES(?,?,?,?)').run(hashKey(value),String(chat),kind,Date.now()+ttl);
  return value;
}
function syncApi(path,body){
  if(path==='/pair'){
    if(!/^[a-f0-9]{24}$/.test(body.code||''))return Response.json({}, {status:401});
    const pair=db.transaction(()=>{
      const row=db.query("DELETE FROM web_links WHERE hash=? AND kind='code' AND expires>? RETURNING chat").get(hashKey(body.code),Date.now());
      return row && isAdmin(row.chat)?issueKey(row.chat,'session',90*86400000):null;
    });
    const key=pair();return Response.json(key?{key}:{},{status:key?200:401});
  }
  if(!/^[a-f0-9]{64}$/.test(body.key||''))return Response.json({},{status:401});
  const row=db.query("SELECT chat FROM web_links WHERE hash=? AND kind='session' AND expires>?").get(hashKey(body.key),Date.now());
  if(!row || !isAdmin(row.chat))return Response.json({},{status:401});
  const kind=body.kind==='kkt'?'kkt':'fn';
  if(path==='/lookup' && (kind==='kkt'?/^\d{1,50}$/:/^\d{16}$/).test(body.serial)){
    const [inn,name]=clientFields(row.chat,kind,body.serial);
    return Response.json({inn,name,model:db.query('SELECT model FROM ofd_models WHERE chat=? AND serial=?').get(String(adminId),ofdSerial(kind,body.serial))?.model||null});
  }
  return Response.json({},{status:400});
}
Bun.serve({port:8080,maxRequestBodySize:2048,async fetch(request){
  const path=new URL(request.url).pathname;
  if(path==='/monitor/ofd/search')return monitorOfdResponse(request,db,adminId,process.env.OFD_MONITOR_SHARED_SECRET);
  const origin=request.headers.get('origin');
  const cors=origin==='https://nalyd45l-bit.github.io'?{'access-control-allow-origin':origin,'access-control-allow-methods':'POST, OPTIONS','access-control-allow-headers':'Content-Type, Authorization','vary':'Origin','cache-control':'no-store'}:{};
  const reply=(response)=>{const headers=new Headers(response.headers);for(const [key,value] of Object.entries(cors))headers.set(key,value);return new Response(response.body,{status:response.status,headers});};
  if(request.method==='OPTIONS'&&origin==='https://nalyd45l-bit.github.io'&&['/access/verify','/api/check/fn','/api/check/kkt','/api/check/kkt/stream','/api/ofd/pair','/api/ofd/lookup'].includes(path))return new Response(null,{status:204,headers:cors});
  if(path==='/access/verify'&&request.method==='POST'){
    try {return reply(Response.json({valid:validSitePassword((await request.json()).password)}));}
    catch{return reply(Response.json({valid:false}));}
  }
  if(path.startsWith('/api/')){
    const password=request.headers.get('authorization')?.replace(/^Bearer /,'');
    if(!validSitePassword(password))return reply(Response.json({error:'Пароль истёк. Получите новый в боте.'},{status:401}));
    if(['/api/check/fn','/api/check/kkt','/api/check/kkt/stream'].includes(path)){
      try{return reply(await check(request,path));}catch{return reply(Response.json({error:'Источник временно недоступен.'},{status:502}));}
    }
    if(['/api/ofd/pair','/api/ofd/lookup'].includes(path)&&request.method==='POST'){
      try{return reply(syncApi(path.endsWith('/pair')?'/pair':'/lookup',await request.json()));}
      catch{return reply(Response.json({},{status:400}));}
    }
    return reply(Response.json({},{status:404}));
  }
  if(request.method!=='POST'||!['/pair','/lookup'].includes(path))return new Response(null,{status:404});
  try{return syncApi(path,await request.json());}catch{return new Response(null,{status:400});}
}});
db.exec('CREATE TABLE IF NOT EXISTS ofd_names(chat TEXT, serial TEXT, inn TEXT, name TEXT NOT NULL, PRIMARY KEY(chat,serial,inn))');
db.exec('CREATE TABLE IF NOT EXISTS ofd_models(chat TEXT, serial TEXT, model TEXT, PRIMARY KEY(chat,serial))');
function ofdName(chat,serial,inn){
  if(!inn)return null;
  return db.query('SELECT name FROM ofd_names WHERE chat=? AND serial=? AND inn=?').get(String(chat),serial,inn)?.name||null;
}
function ofdInn(chat, serial) {
  const rows=db.query('SELECT inn FROM ofd_pairs WHERE chat=? AND serial=? LIMIT 2').all(String(chat),serial);
  return rows.length===1 ? rows[0].inn : rows.length>1 ? 'Есть разные ИНН' : null;
}
function ofdSerial(kind,serial){return kind==='kkt'?'kkt:'+serial:serial;}
function clientFields(chat,kind,serial){
  const key=ofdSerial(kind,serial);
  const inn=ofdInn(chat,key);
  return [inn,ofdName(chat,key,inn)];
}
function clientLines(chat,kind,serial){
  if(!isAdmin(chat))return [];
  const [inn,name]=clientFields(chat,kind,serial);
  if(!inn){
    const imported=db.query('SELECT 1 FROM ofd_pairs WHERE chat=? LIMIT 1').get(String(chat));
    const uploaded=db.query('SELECT 1 FROM uploads WHERE chat=? LIMIT 1').get(String(chat));
    const pending=sessions.get(chat)?.pendingOfd;
    if(imported)return ['ОФД: точного совпадения по номеру '+(kind==='kkt'?'ККТ':'ФН')+' нет.'];
    if(pending)return ['ОФД: импорт ждёт подтверждения колонки «ИНН». Отправьте /ofdconfirm.'];
    if(uploaded)return ['ОФД: файл сохранён, но пары с ИНН не распознаны. Проверьте заголовки и текстовый формат номеров ФН.'];
    return ['ОФД: загрузите Excel с номерами и ИНН клиентов.'];
  }
  const model=db.query('SELECT model FROM ofd_models WHERE chat=? AND serial=?').get(String(chat),ofdSerial(kind,serial))?.model;
  return [...(model?['Модель кассы по ОФД: '+model]:[]),'ИНН клиента по ОФД: '+inn,'Организация по ОФД: '+(name||'нет данных')];
}
function parseOfd(book, allowPlain) {
  const pairs=[], unmatched=[], normalize=s=>s.toLowerCase().replace(/ё/g,'е').replace(/[^а-яa-z0-9]/g,'');
  let skipped=0, sheets=0;
  for(const sheet of book.worksheets) {
    if(sheet.state!=='visible' && sheet.state) continue;
    for(let n=1;n<=Math.min(40,sheet.rowCount);n++) {
      const columns=new Map();
      sheet.getRow(n).eachCell((c,i)=>columns.set(i,normalize(c.text)));
      const matches=re=>[...columns].filter(([,v])=>re.test(v)).map(([i])=>i);
      const serial=matches(/^(фн|номерфн|знфн|заводскойномерфн|серийныйномерфн|номерфискальногонакопителя|fnserialnumber)$/);
      const kkt=matches(/^(ккт|знккт|знкассы|номеркассы|заводскойномер(ккт|кассы)|серийныйномер(ккт|кассы)|kktserialnumber)$/);
      const cashModel=matches(/^(моделькассы|модельккт)$/);
      if(!kkt.length && cashModel.length===1)kkt.push(...matches(/^заводскойномер$/));
      if(serial.length!==1 && kkt.length!==1) continue;
      let inn=matches(/^(иннклиента|инноплательщика|иннпользователя(ккт)?|иннвладельца(кассы|ккт)?|иннорганизации|иннюл|иннип)$/);
      if(!inn.length && matches(/^инн$/).length===1) {
        if(!allowPlain){unmatched.push(sheet.name);break;}
        inn=matches(/^инн$/);
      }
      if(inn.length!==1) continue;
      const names=matches(/^(организация|клиент|наименованиеорганизации|наименованиеклиента|наименованиепользователя|юридическоелицо|названиеорганизации)$/);
      sheets++;
      sheet.eachRow((row,i)=>{
        if(i<=n) return;
        const value=row.getCell(inn[0]).text.trim();
        const name=names.length===1?row.getCell(names[0]).text.trim().slice(0,300):'';
        for(const [kind,indices] of [['fn',serial],['kkt',kkt]]){
          if(indices.length!==1)continue;
          const cell=row.getCell(indices[0]);
          const number=cell.text.trim();
          if(!number)continue;
          // Numeric cells longer than 15 digits may have been rounded by Excel.
          const exact=typeof cell.value==='string'||(Number.isSafeInteger(cell.value)&&number.length<=15);
          const valid=kind==='fn'?/^\d{16}$/.test(number):/^\d{1,50}$/.test(number);
          if(!exact||!valid||!/^(\d{10}|\d{12})$/.test(value)){skipped++;continue;}
          pairs.push([ofdSerial(kind,number),value,name,cashModel.length===1?row.getCell(cashModel[0]).text.trim():'']);
        }
      });break;
    }
  }
  return {pairs,skipped,sheets,needsConfirmation:unmatched.length>0};
}
async function diagnoseOfd(chat,serial){
  const chatKey=String(chat);
  if(ofdInn(chat,serial))return send(chat,clientLines(chat,'fn',serial).join('\n'));
  const files=db.query('SELECT id,filename FROM uploads WHERE chat=? ORDER BY id DESC').all(chatKey);
  if(!files.length)return send(chat,'В архиве пока нет файлов ОФД. Если импорт ждёт подтверждения, отправьте /ofdconfirm.');
  let unreadable=0;
  let rounded=false;
  for(const file of files){
    const saved=db.query('SELECT body FROM uploads WHERE chat=? AND id=?').get(chatKey,file.id);
    const book=new ExcelJS.Workbook();
    try{await book.xlsx.load(Buffer.from(saved.body));}catch{unreadable++;continue;}
    const accepted=parseOfd(book,true).pairs.some(([number])=>number===serial);
    if(accepted)return send(chat,'Точный ФН есть в книге '+file.filename+' и проходит проверку формата. В индексе его нет. Загрузите эту книгу повторно и подтвердите колонку «ИНН», если бот попросит.');
    let exact=null;
    for(const sheet of book.worksheets){
      sheet.eachRow(row=>row.eachCell(cell=>{
        if(cell.text.trim()===serial&&!exact)exact={sheet:sheet.name,address:cell.address,numeric:typeof cell.value==='number',hidden:sheet.state==='hidden'||sheet.state==='veryHidden'};
        if(typeof cell.value==='number'&&cell.text.trim()===serial.slice(0,15)+'0')rounded=true;
      }));
    }
    if(exact){
      const reason=exact.numeric?'ФН записан как число. Возьмите исходные 16 цифр до округления и сохраните их как текст.':exact.hidden?'Строка находится на скрытом листе. Сделайте лист видимым и загрузите книгу повторно.':'Строка не прошла импорт. Проверьте заголовки и наличие ИНН из 10 или 12 цифр в той же строке.';
      return send(chat,'ФН найден в книге '+file.filename+', лист «'+exact.sheet+'», ячейка '+exact.address+'. '+reason);
    }
  }
  const result='Точного номера нет в прочитанных книгах ОФД. Проверено файлов: '+(files.length-unreadable)+'.';
  return send(chat,[result,rounded?'Есть похожая числовая ячейка с округлённой последней цифрой. По ней нельзя достоверно установить клиента.':'',unreadable?'Не удалось прочитать файлов: '+unreadable+'.':''].filter(Boolean).join('\n'));
}
async function importOfd(chat,state,doc,confirmed=false) {
  if(doc.file_size>20*1024*1024)return send(chat,'Telegram позволяет боту скачать файл до 20 МБ. Разделите книгу на несколько .xlsx, сохранив заголовки на каждом листе.');
  let meta;
  try{meta=await telegram('getFile',{file_id:doc.file_id});}
  catch(error){
    if(error.message==='Telegram getFile 400')return send(chat,'Telegram не предоставил файл для скачивания. Проверьте, что размер книги не превышает 20 МБ, и отправьте её ещё раз.');
    throw error;
  }
  const response=await fetch('https://api.telegram.org/file/bot'+token+'/'+meta.file_path,{signal:AbortSignal.timeout(90000)});
  if(!response.ok)return send(chat,'Не удалось скачать файл.');
  const bytes=Buffer.from(await response.arrayBuffer());
  const book=new ExcelJS.Workbook();
  try{await book.xlsx.load(bytes);}catch{return send(chat,'Не удалось открыть книгу .xlsx.');}
  const parsed=parseOfd(book,confirmed);
  if(parsed.needsConfirmation){
    state.pendingOfd=doc;
    return send(chat,'В таблице колонка «ИНН» без уточнения. Если это ИНН клиента — пользователя кассы, подтвердите командой /ofdconfirm. Иначе переименуйте нужную колонку в «ИНН клиента» и загрузите файл снова.');
  }
  const id=String(chat);
  const save=db.transaction(()=>{
    db.query('INSERT OR IGNORE INTO uploads(chat,filename,body,filekey) VALUES(?,?,?,?)').run(id,doc.file_name,bytes,doc.file_unique_id);
    const add=db.query('INSERT OR IGNORE INTO ofd_pairs(chat,serial,inn) VALUES(?,?,?)');
    const addName=db.query('INSERT INTO ofd_names VALUES(?,?,?,?) ON CONFLICT(chat,serial,inn) DO UPDATE SET name=excluded.name');
    for(const [serial,inn,name,model] of parsed.pairs){
      if(model)db.query('INSERT INTO ofd_models VALUES(?,?,?) ON CONFLICT(chat,serial) DO UPDATE SET model=excluded.model').run(id,serial,model);
      add.run(id,serial,inn);
      if(name)addName.run(id,serial,inn,name);
    }
    db.query('INSERT INTO ofd_reminders(chat,due) VALUES(?,?) ON CONFLICT(chat) DO UPDATE SET due=excluded.due').run(id,Date.now()+weekMs);
  });
  save();
  return send(chat,'Файл сохранён. Совпадений ФН или ККТ с ИНН: '+parsed.pairs.length+'. Пропущено строк: '+parsed.skipped+'.'+(!parsed.pairs.length?' Для сопоставления нужны колонки «Номер ФН» и «ИНН клиента». Номер ФН должен быть записан текстом.':'')+' Через 7 дней напомню обновить файл. Скачать последнюю книгу: /ofdfile');
}
async function ofdArchive(chat,before){
  const files=db.query('SELECT id,filename,length(body) AS bytes FROM uploads WHERE chat=? AND id<? ORDER BY id DESC LIMIT 11').all(String(chat),before);
  if(!files.length)return send(chat,'Сохранённых файлов ОФД пока нет.');
  const visible=files.slice(0,10);
  const lines=visible.map(file=>file.id+' · '+file.filename.slice(0,120)+' · '+Math.ceil(file.bytes/1024)+' КБ');
  return send(chat,['Архив ОФД','Скачать файл: /ofdfile номер',...lines,
    ...(files.length>10?['Следующая страница: /ofdarchive '+visible.at(-1).id]:[])].join('\n'));
}
async function lastOfd(chat,id){
  const last=id
    ?db.query('SELECT filename,body FROM uploads WHERE chat=? AND id=?').get(String(chat),id)
    :db.query('SELECT filename,body FROM uploads WHERE chat=? ORDER BY id DESC LIMIT 1').get(String(chat));
  if(!last)return send(chat,'Сохранённых файлов ОФД пока нет.');
  const form=new FormData();form.set('chat_id',String(chat));form.set('document',new Blob([last.body]),last.filename);
  return telegram('sendDocument',form);
}
function incompleteRow(serial, status) {
  return [serial, status, 'нет данных', null, null];
}
function exportModels(card) {
  if(!card.models) return [{'Статус проверки':card.message}];
  return card.models.map(model=>{
    const columns={'Модель':model.name,'Статус проверки':model.status};
    const add=(name,value)=>{
      columns[name]=Array.isArray(value)?value.join(', '):typeof value==='boolean'?(value?'да':'нет'):value??null;
    };
    for(const [name,value] of [...model.main,...model.more,...card.stats]) add(name,value);
    for(const [name,value] of model.excise) add(name==='Остаток'?'Остаток для подакцизных':name,value);
    if(card.alerts.length) columns['Предупреждения']=card.alerts.map(([,text])=>text).join('\n');
    return columns;
  });
}
async function sendExcel(chat, records, kind) {
  const rows=records.map(record=>record.row);
  const book=new ExcelJS.Workbook();
  const tag=kind==='fn'?'ФН':'ККТ';
  const sheet=book.addWorksheet('Проверка '+tag,{views:[{state:'frozen',ySplit:1}]});
  if(kind==='fn'){
  sheet.columns=[
    {header:'Номер ФН',width:23},{header:'Статус проверки',width:55},
    {header:'Зарегистрирован',width:21},{header:'ИНН в карточке реестра',width:28},
    {header:'Остаток срока, дней',width:24},{header:'ИНН клиента по ОФД',width:30},{header:'На кого зарегистрирована касса (по ОФД)',width:44}
  ];
  sheet.addRows(rows.map(row=>{
    const inn=isAdmin(chat)?ofdInn(chat,row[0]):null;
    return [...row,inn,ofdName(chat,row[0],inn)];
  }));
  for (const column of [1,4,6]) sheet.getColumn(column).numFmt='@';
  sheet.getColumn(5).numFmt='0';
  } else {
    sheet.columns=[{header:'Номер ККТ',width:24},{header:'Результат',width:52},{header:'Моделей найдено',width:20},{header:'ИНН клиента по ОФД',width:28},{header:'На кого зарегистрирована касса (по ОФД)',width:44}];
    for(const {row,card} of records) sheet.addRow([row[0],card.message||'Найдено в реестре',card.models?.length??null,...(isAdmin(chat)?clientFields(chat,kind,row[0]):[null,null])]);
  }
  const detail=book.addWorksheet('Все поля',{views:[{state:'frozen',ySplit:1,xSplit:1}]});
  const serialHeader='Номер '+tag;
  const entries=records.flatMap(({row,card})=>exportModels(card).map(fields=>(()=>{
    const [inn,name]=isAdmin(chat)?clientFields(chat,kind,row[0]):[null,null];
    return {[serialHeader]:row[0],...fields,'ИНН клиента по ОФД':inn,'На кого зарегистрирована касса (по ОФД)':name};
  })()));
  const labels=[...new Set(entries.flatMap(entry=>Object.keys(entry)))];
  detail.columns=labels.map(header=>({header,width:header==='Модель'||header==='Производитель'?60:Math.max(22,header.length+4)}));
  for(const entry of entries) detail.addRow(labels.map(label=>entry[label]??null));
  detail.getRow(1).font={bold:true};
  detail.autoFilter={from:{row:1,column:1},to:{row:detail.rowCount,column:labels.length}};
  const header=sheet.getRow(1);
  header.height=26;
  header.eachCell(cell=>{
    cell.font={bold:true,color:{argb:'FFFFFFFF'}};
    cell.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FF284669'}};
  });
  sheet.autoFilter={from:{row:1,column:1},to:{row:sheet.rowCount,column:sheet.columnCount}};
  const form=new FormData();
  form.set('chat_id',String(chat));
  form.set('document',new Blob([await book.xlsx.writeBuffer()],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}),
    (kind==='fn'?'FN':'KKT')+'-'+(rows.length===1 && /^\d{1,50}$/.test(rows[0][0])?rows[0][0]:'list')+'.xlsx');
  await telegram('sendDocument',form);
  analyticsEvent('excel');
}
async function lookup(kind,serial,attempt=0) {
  const route=kind==='fn'?fnRoute:aggregate;
  const req=new Request('https://local.invalid'+route,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(kind==='fn'?{factory_number:serial}:{kind,serial})});
  let response;
  try{response=await check(req,route);}catch(error){
    if(kind!=='fn'||attempt>=2)throw error;
    await sleep(2000*(attempt+1));
    return lookup(kind,serial,attempt+1);
  }
  if(kind==='fn' && attempt<2 && (response.status===429||response.status>=500)){
    const retry=Number(response.headers.get('retry-after'))||0;
    await sleep(Math.max(response.status===429?60000:2500*(attempt+1),retry*1000));
    return lookup(kind,serial,attempt+1);
  }
  if(!response.ok) throw Error('Реестр временно недоступен ('+response.status+').');
  const data=await response.json();
  const payload=kind==='fn'?data:data.details;
  const card=makeCard(kind,serial,payload);
  if (kind==='fn') {
    const model=card.models?.[0];
    const code=Number(payload.data?.statusCode);
    const registered=model && code===2 ? 'да' : model && code===1 ? 'нет' : 'нет данных';
    const fields=new Map(model?.main || []);
    const remainingText=fields.get('Остаток') || '';
    const magnitude=remainingText.match(/\d+/);
    const days=remainingText==='истекает сегодня' ? 0 : magnitude ? Number(magnitude[0])*(remainingText.startsWith('истекло') ? -1 : 1) : null;
    card.excelRow=[serial, model?.status || card.message, registered, fields.get('ИНН') ? String(fields.get('ИНН')) : null, days];
    card.summary=['Итог по ФН','Зарегистрирован: '+registered,
      'ИНН в карточке реестра: '+(fields.get('ИНН') || 'нет данных'),
      'Срок ФН: '+(fields.get('Остаток') || 'нет данных')];
  }
  return card;
}
function overview(card){
  if(!card.models)return cardText(card,false);
  const lines=[card.title];
  if(card.excelRow){
    const registered=card.excelRow[2];
    const mark=registered==='да'?'✅':registered==='нет'?'❌':'ℹ️';
    lines.push('Найден в реестре');
    lines.push(registered==='нет данных' ? 'Регистрация: ответ реестра не подтверждает «да» или «нет»' : mark+' Зарегистрирован: '+registered);
  }
  for(const model of card.models){
    const name=card.tag==='ФН'?(model.name.match(/«([^»]+)»\s*$/)?.[1]||model.name):model.name;
    lines.push('','Статус: '+model.status);
    const fields=new Map(model.main);
    if(fields.has('Срок действия ФН'))lines.push('Срок действия ФН: '+fields.get('Срок действия ФН'));
    else if(card.tag==='ФН')lines.push('Срок действия ФН: нет данных');
    lines.push('','Данные реестра','Модель: '+name);
    if(fields.get('Остаток'))lines.push('Остаток срока ФН: '+fields.get('Остаток'));
    for(const label of ['Код модели','Производитель','Дата включения','Дата исключения']){
      if(fields.get(label)!=null)lines.push((label==='Дата включения'?'Дата включения в реестр':label)+': '+fields.get(label));
    }
    if(model.excise.length)lines.push('','Подакцизные товары',...model.excise.map(([label,value])=>label+': '+value));
  }
  return [...lines,...card.alerts.map(([,message])=>message)];
}
async function show(chat,kind,serial) {
  let card;
  try {card=await lookup(kind,serial);} catch {card={title:serial,message:'Не удалось получить ответ реестра.',retry:true};}
  analyticsEvent(kind);
  analyticsEvent(card.retry?'error':card.models?'found':'missing');
  const buttons=card.models ? [[{text:'Все поля',callback_data:'details '+kind+' '+serial},{text:'Скачать PNG',callback_data:'png '+kind+' '+serial}]] : [];
  buttons.push([{text:'Повторить',callback_data:'retry '+kind+' '+serial}]);
  const visible=overview(card);
  const client=clientLines(chat,kind,serial);
  if(client.length)visible.splice(1,0,...client);
  const sent=await textParts(chat,visible,{reply_markup:{inline_keyboard:buttons}});
  if(card.models){
    const state=sessions.get(chat);
    state.cards ??=new Map();
    state.cards.set(sent.message_id,card);
    if(state.cards.size>512)state.cards.delete(state.cards.keys().next().value);
  }
  return {row:card.excelRow || incompleteRow(serial,card.message),card};
}
async function handle(update) {
  const membership=update.my_chat_member;
  if(membership?.chat?.type==='private'){
    const available=['member','administrator','creator'].includes(membership.new_chat_member.status)?1:0;
    db.query('INSERT INTO bot_members VALUES(?,?,?) ON CONFLICT(chat) DO UPDATE SET available=excluded.available,updated_at=excluded.updated_at').run(String(membership.chat.id),available,Date.now());
    return;
  }
  const cb=update.callback_query;
  const message=cb?.message || update.message;
  if (message?.chat?.type!=='private') return;
  const chat=message.chat.id;
  const now=Date.now();
  db.query('INSERT INTO analytics_users VALUES(?,?,?) ON CONFLICT(chat) DO UPDATE SET last_seen=excluded.last_seen').run(String(chat),now,now);
  db.query('INSERT INTO bot_members VALUES(?,1,?) ON CONFLICT(chat) DO UPDATE SET available=1,updated_at=excluded.updated_at').run(String(chat),now);
  const keyboard=isAdmin(chat)?adminKeyboard:userKeyboard;
  if (!sessions.has(chat)) sessions.set(chat,{kind:'fn'});
  const state=sessions.get(chat);
  if(cb) {
    await telegram('answerCallbackQuery',{callback_query_id:cb.id});
    const match=/^(retry|details|png) (fn|kkt) (\d{1,50})$/.exec(cb.data||'');
    if(!match) return;
    const [,action,kind,serial]=match;
    if(action==='retry') {
      const row=await show(chat,kind,serial);
      await sendExcel(chat,[row],kind);
      return;
    }
    const snapshot=state.cards?.get(message.message_id);
    const card=snapshot?{...snapshot,summary:[...(snapshot.summary||[])]}:await lookup(kind,serial);
    const client=clientLines(chat,kind,serial);
    if(action==='png' && card.models){
      try{return await cardPng(chat,{...card,summary:[...client,...(card.summary||[])]});}
      catch(error){
        console.error('PNG export failed',error.name, /^Telegram sendDocument \d+$/.test(error.message)?error.message:'render or transport');
        return send(chat,'Не удалось подготовить PNG. Полная карточка доступна через «Все поля».');
      }
    }
    const [title,...details]=cardText(card,true);
    const fields=details.map(line=>line.replace(/^ИНН: /,'ИНН в карточке реестра: '));
    return textParts(chat,[title,...client,...fields,...(card.summary||[])]);

  }
  const text=message.text?.trim()||'';
  if(text==='/analytics'||text==='Аналитика'){
    return isAdmin(chat)?send(chat,analyticsReport(),{parse_mode:'HTML',reply_markup:keyboard}):send(chat,'Эта операция недоступна.',{reply_markup:keyboard});
  }
  if(text==='/myid')return send(chat,'Ваш Telegram ID: '+chat,{reply_markup:keyboard});
  const diagnosis=/^\/ofdwhy\s+(\d{16})$/.exec(text);
  if(diagnosis)return isAdmin(chat)?diagnoseOfd(chat,diagnosis[1]):send(chat,'Эта операция недоступна.');
  const ofdStatus=/^\/ofdstatus(?:\s+(\d{16}))?$/.exec(text);
  if(ofdStatus && isAdmin(chat)){
    const last=db.query('SELECT filename FROM uploads WHERE chat=? ORDER BY id DESC LIMIT 1').get(String(chat));
    const count=db.query('SELECT count(DISTINCT serial) AS total FROM ofd_pairs WHERE chat=? AND length(serial)=16').get(String(chat)).total;
    const lines=[last?'Последний файл ОФД: '+last.filename:'Сохранённых файлов ОФД нет.','Номеров ФН с ИНН в базе: '+count];
    if(state.pendingOfd)lines.push('Импорт нового файла ждёт команды /ofdconfirm.');
    if(ofdStatus[1])lines.push(...clientLines(chat,'fn',ofdStatus[1]));
    return send(chat,lines.join('\n'));
  }
  const ofdAction=['/link','/unlink','/ofd','/ofdfile','/ofdconfirm','Связать с сайтом','Загрузить Excel ОФД'].includes(text) || /\.xlsx$/i.test(message.document?.file_name||'');
  if(ofdAction && !isAdmin(chat))return send(chat,'Эта операция недоступна.',{reply_markup:keyboard});
  if(text==='/link'||text==='Связать с сайтом'){
    db.query("DELETE FROM web_links WHERE chat=? AND kind='code'").run(String(chat));
    const code=issueKey(chat,'code',600000);
    return send(chat,'Откройте сайт по кнопке, чтобы связать его с этим чатом. Ссылка действует 10 минут. Код для ручного ввода: '+code,
      {reply_markup:{inline_keyboard:[[{text:'Открыть сайт и связать',url:site+'/#ofd='+code}]]}});
  }
  if(text==='/unlink'){
    db.query('DELETE FROM web_links WHERE chat=?').run(String(chat));
    return send(chat,'Доступ сайта к данным этого чата отключён.');
  }
  const archive=/^\/ofdarchive(?:\s+([1-9]\d{0,14}))?$/.exec(text);
  if(archive || text==='Архив ОФД')return isAdmin(chat)?ofdArchive(chat,Number(archive?.[1]||Number.MAX_SAFE_INTEGER)):send(chat,'Эта операция недоступна.');
  const fileRequest=/^\/ofdfile(?:\s+([1-9]\d{0,14}))?$/.exec(text);
  if(fileRequest)return isAdmin(chat)?lastOfd(chat,Number(fileRequest[1]||0)):send(chat,'Эта операция недоступна.');
  if(text==='/ofdconfirm') {
    const doc=state.pendingOfd;
    if(!doc)return send(chat,'Нет файла для подтверждения.');
    delete state.pendingOfd;
    return importOfd(chat,state,doc,true);
  }
  if(message.document && /\.xlsx$/i.test(message.document.file_name||'')){
    delete state.pendingOfd;
    return importOfd(chat,state,message.document);
  }
  if(text==='/ofd'||text==='Загрузить Excel ОФД')return send(chat,'Отправьте книгу .xlsx с колонками «Номер ФН» и «ИНН клиента». ФН запишите текстом. Бот сохранит файл для следующих проверок в этом чате.');
  if(message.document || text==='/receipt' || text==='ИНН по чеку')return send(chat,help,{reply_markup:keyboard});
  if (['/stop','Остановить'].includes(text)) {
    if(state.job) state.job.cancelled=true;
    return send(chat,state.job?'Останавливаю очередь.':'Активной очереди нет.');
  }
  if (['/start','/help'].includes(text)) return send(chat,help,{reply_markup:keyboard});
  if(text==='/site'||text==='Открыть сайт'){
    analyticsEvent('site');
    return send(chat,'Проверка ФН и ККТ на сайте.\n'+siteAccessText(),{parse_mode:'HTML',reply_markup:{inline_keyboard:[[{text:'Перейти на сайт',url:site}]]}});
  }
  if(state.job) return send(chat,'Идёт проверка. Для остановки нажмите «Остановить».');
  const modes={'Проверить ФН':'fn','Проверить ККТ':'kkt','Список ФН':'bulk'};
  const command=/^\/(fn|kkt|bulk)(?:\s+([\s\S]*))?$/.exec(text);
  const mode=modes[text]||command?.[1];
  if(mode) state.kind=mode;
  const raw=mode ? command?.[2] : text;
  if(!raw) return send(chat,state.kind==='kkt'?'Введите заводской номер ККТ.':state.kind==='bulk'?'Вставьте список 16-значных номеров ФН.':'Введите 16-значный номер ФН.',{reply_markup:keyboard});
  const kind=state.kind==='kkt'?'kkt':'fn';
  const serials=[...new Set(raw.split(/[\s,;]+/).filter(Boolean))];
  if(serials.length>1)analyticsEvent('bulk');
  const job={cancelled:false};state.job=job;
  try {
    await send(chat,'Проверка · '+serials.length,{reply_markup:keyboard});
    const rows=[];
    let count=0;
    for(const serial of serials) {
      if(job.cancelled) break;
      if(!(kind==='fn'?/^\d{16}$/:/^\d{1,50}$/).test(serial)) {
        analyticsEvent('invalid');
        await send(chat,serial.slice(0,80)+' — неверный формат номера.');
        rows.push({row:incompleteRow(serial,'Неверный формат номера'),card:{message:'Неверный формат номера'}});
      } else {
        try{
          rows.push(await show(chat,kind,serial));
        }catch(error){
          const message='Не удалось отправить карточку в Telegram.';
          rows.push({row:incompleteRow(serial,message),card:{message}});
          console.warn('Could not deliver registry card',error.name);
        }
      }
      count++;
      if(kind==='fn' && serials.length>1 && count<serials.length && !job.cancelled)await sleep(1200);
    }
    if(rows.length) await sendExcel(chat,rows,kind);
    if(serials.length>1||job.cancelled) await send(chat,'Обработано '+count+' из '+serials.length+'.');
  } finally {delete state.job;}
}
if(!token) throw Error('Set TELEGRAM_BOT_TOKEN');
let offset=0;
let nextReminderCheck=0;
for (;;) {
  try {
    if(Date.now()>=nextReminderCheck){
      nextReminderCheck=Date.now()+60000;
      await remindOfd();
    }
    const updates=await telegram('getUpdates',{offset,timeout:25,allowed_updates:['message','callback_query','my_chat_member']});
    for(const update of updates) {
      handle(update).catch(()=>{const chat=(update.message||update.callback_query?.message)?.chat;if(chat?.type==='private') send(chat.id,'Проверка прервана. Повторите запрос.').catch(()=>{});});
      offset=update.update_id+1;
    }
  } catch {await sleep(3000);}
}
