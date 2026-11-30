(()=>{
const vendorUrl=new URL('vendor/exceljs.min.js',document.currentScript.src).href;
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
          pairs.push([kind==='kkt'?'kkt:'+number:number,value,name,cashModel.length===1?row.getCell(cashModel[0]).text.trim():'']);
        }
      });break;
    }
  }
  return {pairs,skipped,sheets,needsConfirmation:unmatched.length>0};
}
const input=document.getElementById('ofdFile'),status=document.getElementById('ofdStatus'),download=document.getElementById('ofdDownload');
let latest=null, pairs=new Map(), loader;
window.ofdLookup=(n,kind='fn')=>{if(!adminLinked)return null;const row=pairs.get(kind==='kkt'?'kkt:'+n:n);return typeof row==='string'?{inn:row}:row;};
const pairStatus=document.getElementById('pairStatus');
const panel=document.getElementById('ofdPanel');
const feedback=document.getElementById('pairFeedback');
let adminLinked=false;
const sync=async(path,body,signal)=>fetch('/api/ofd/'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal});
function setAccess(linked){
  adminLinked=linked;
  panel.hidden=!linked;
  if(linked)pairStatus.textContent='Бот подключён. Проверки ФН используют вашу таблицу из Telegram.';
}
const linkCode=/^#ofd=([a-f0-9]{24})$/.exec(location.hash)?.[1];
if(linkCode)history.replaceState(history.state,'',location.pathname+location.search);
const accessReady=(async()=>{
  try{
    if(linkCode){
      const paired=await sync('pair',{code:linkCode});
      if(!paired.ok)throw Error(paired.status===401?'Ссылка истекла или уже использована. Откройте новую ссылку из бота.':'Не удалось связаться с ботом.');
    }
    const res=await sync('lookup',{serial:'0000000000000000'});
    const linked=res.ok && (await res.json()).linked===true;
    setAccess(linked);
    if(linkCode && !linked)throw Error('Браузер не сохранил доступ. Откройте новую ссылку из бота в обычном браузере.');
    if(linkCode)panel.open=true;
  }catch(error){
    if(linkCode){feedback.hidden=false;feedback.textContent=error.message;}
  }
})();
window.telegramOfd=async(serial,signal,kind)=>{
  await accessReady;
  if(!adminLinked||signal?.aborted)return null;
  try{
    const res=await sync('lookup',{serial,kind},signal);
    if(res.status===401){setAccess(false);return null;}
    if(!res.ok)throw Error('Не удалось получить ИНН из Telegram.');
    const data=await res.json();
    return {inn:data.inn,name:data.name};
  }catch(e){if(!signal?.aborted)pairStatus.textContent=e.message;return null;}
};
function reader(){
  if(!loader)loader=new Promise((resolve,reject)=>{
    const script=document.createElement('script');script.src=vendorUrl;
    script.onload=resolve;script.onerror=()=>{loader=null;reject(Error('Не удалось загрузить модуль Excel.'));};document.head.append(script);
  });return loader;
}
window.loadRegistryExcel=reader;
const db=new Promise((resolve,reject)=>{
  const open=indexedDB.open('ofd-files',1);
  open.onupgradeneeded=()=>open.result.createObjectStore('imports');
  open.onsuccess=()=>resolve(open.result);open.onerror=()=>reject(open.error);
});
async function restore(){
  const store=(await db).transaction('imports').objectStore('imports');
  const req=store.get('current');
  await new Promise((resolve,reject)=>{req.onsuccess=resolve;req.onerror=reject;});
  if(req.result){latest=req.result.file;pairs=new Map(req.result.pairs);download.hidden=false;status.textContent='Сохранён файл '+latest.name+'.';}
}
const ready=restore().catch(()=>{status.textContent='Хранилище браузера недоступно.';});
input.onchange=async()=>{
  if(!adminLinked)return;
  const file=input.files[0];if(!file)return;
  input.disabled=true;
  try{
    await ready;
    if(!/\.xlsx$/i.test(file.name))throw Error('Выберите файл .xlsx.');
    await reader();const book=new ExcelJS.Workbook();await book.xlsx.load(await file.arrayBuffer());
    let result=parseOfd(book,false);
    if(result.needsConfirmation){
      if(!confirm('Колонка «ИНН» содержит ИНН клиента — пользователя кассы?'))return;
      result=parseOfd(book,true);
    }
    if(!result.pairs.length)throw Error('Не найдены пары ФН/ККТ и ИНН. Проверьте заголовки и текстовый формат 16-значных номеров.');
    const tx=(await db).transaction('imports','readwrite'),store=tx.objectStore('imports'),req=store.get('current');
    let merged;
    req.onsuccess=()=>{
      merged=new Map(req.result?.pairs||[]);
      for(const [fn,inn,name,model] of result.pairs){
        const old=merged.get(fn),oldInn=typeof old==='string'?old:old?.inn;
        merged.set(fn,oldInn&&oldInn!==inn?{inn:'Есть разные ИНН'}:{inn,name:name||old?.name,model:model||old?.model});
      }
      store.put({file,pairs:[...merged]},'current');
    };
    await new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});
    latest=file;pairs=merged;download.hidden=false;
    status.textContent='Сохранено сопоставлений ФН/ККТ и ИНН: '+result.pairs.length+'. Пропущено: '+result.skipped+'. Выполните проверку ФН или ККТ для просмотра.';
  }catch(e){status.textContent=e?.message||'Не удалось сохранить файл.';}
  finally{input.disabled=false;input.value='';}
};
download.onclick=()=>{if(!adminLinked||!latest)return;const url=URL.createObjectURL(latest),a=document.createElement('a');a.href=url;a.download=latest.name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};
})();
