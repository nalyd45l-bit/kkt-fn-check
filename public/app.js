'use strict';
const byId = id => document.getElementById(id);
const form = byId('lookup');
const exportedResults=new WeakMap();
const media = window.matchMedia('(prefers-color-scheme: dark)');
const classic = location.pathname.replace(/\/$/, '') === '/classic';
const preferenceKey = classic ? 'classic-theme' : 'theme';
let preference = classic ? 'light' : 'system';
try { preference = localStorage.getItem(preferenceKey) || preference; } catch {}
function applyTheme(next) {
  if (next) {
    preference = next;
    try { localStorage.setItem(preferenceKey, next); } catch {}
  }
  const dark = preference === 'dark' || (preference === 'system' && media.matches);
  document.documentElement.dataset.dark = String(dark);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
}
applyTheme();
media.addEventListener('change', () => applyTheme());
for (const radio of document.querySelectorAll('[name=theme]')) {
  radio.checked = radio.value === preference;
  radio.onchange = () => applyTheme(radio.value);
}
if (classic) {
  document.body.classList.add('classic');
  const toggle = document.createElement('button');
  toggle.type = 'button';
  function labelTheme() {
    toggle.textContent = document.documentElement.dataset.dark === 'true' ? 'Светлая тема' : 'Тёмная тема';
  }
  toggle.onclick = () => {
    applyTheme(document.documentElement.dataset.dark === 'true' ? 'light' : 'dark');
    labelTheme();
  };
  byId('themes').replaceWith(toggle);
  labelTheme();
}
let current = null;
const kind = () => form.elements.kind.value;
const batch = () => kind() === 'fn' && form.elements.mode.value === 'many';
let activeView = 'kkt';
const snapshots = new Map();
function resetView() {
  const oldField = byId(activeView === 'many' ? 'numbers' : 'serial');
  snapshots.set(activeView, {
    value:oldField.value, error:byId('error').textContent,
    progress:current ? '' : byId('progress').textContent, rows:Array.from(byId('rows').children)
  });
  activeView = batch() ? 'many' : kind();
  const saved = snapshots.get(activeView);

  current?.abort();
  current = null;
  byId(batch() ? 'numbers' : 'serial').value = saved?.value || '';
  byId('device').textContent = kind() === 'fn' ? 'ФН' : 'ККТ';
  byId('hint').textContent = kind() === 'fn' ? 'Заводской номер ФН содержит 16 цифр.' : 'Только цифры.';
  byId('mode').hidden = kind() !== 'fn';
  byId('single').hidden = batch();
  byId('bulk').hidden = !batch();
  byId('results').hidden = !saved?.rows.length;
  byId('stop').hidden = true;
  byId('models').replaceChildren();
  byId('progress').textContent = saved?.progress || '';
  byId('submit').disabled = false;
  byId('rows').replaceChildren(...(saved?.rows || []));
  byId('error').textContent = saved?.error || '';
  byId(batch() ? 'numbers' : 'serial').focus();
}
form.addEventListener('change', event => {
  if (['kind','mode'].includes(event.target.name)) resetView();
});
function append(parent, tag, value) {
  const el = document.createElement(tag);
  el.textContent = value;
  parent.append(el);
  return el;
}
async function check(serial, deviceKind, signal) {
  const response = await fetch(deviceKind === 'fn' ? '/api/check/fn' : classic ? '/api/check/kkt' : '/api/check/kkt/stream', {
    method:'POST', headers:{'Content-Type':'application/json'},
    body:JSON.stringify({factory_number:serial}), signal
  });
  if (!response.ok) {
    let message = 'Ответ сервера ' + response.status + '. Попробуйте позже.';
    if (response.status === 400) message = (await response.json()).error || 'Некорректный номер.';
    if (response.status >= 500) message = 'Не удалось получить ответ реестра. Можно повторить проверку этого номера.';
    if (response.status === 429) message = 'Слишком много запросов. Подождите минуту.';
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }
  if (deviceKind === 'fn' || response.headers.get('content-type')?.includes('application/json')) {
    const data=await response.json();
    if(window.telegramOfd)data.telegramClient=await window.telegramOfd(serial,signal,deviceKind);
    return data;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let payload;
  function event(line) {
    if (!line.trim()) return;
    const item = JSON.parse(line);
    if (item.type === 'error') throw new Error('Ошибка проверки. Попробуйте позже.');
    if (item.type === 'result') payload = item.payload;
    if (item.type === 'probe' && !signal.aborted) {
      const log = byId('models');
      append(log, 'li', item.model + (item.hit ? ' · совпадение' : ''));
      if (log.children.length > 5) log.firstChild.remove();
    }
  }
  try {
    for (;;) {
      const {done, value} = await reader.read();
      buffer += decoder.decode(value, {stream:!done});
      const lines = buffer.split('\n');
      buffer = lines.pop();
      lines.forEach(event);
      if (done) break;
    }
    event(buffer);
    if (!payload) throw new Error('Поток прерван до получения результата.');
    if(window.telegramOfd)payload.telegramClient=await window.telegramOfd(serial,signal,deviceKind);
    return payload;
  } finally {
    reader.releaseLock();
  }
}
async function checkWithProgress(serial, deviceKind, signal) {
  if (!classic) {
    if (deviceKind === 'fn') byId('models').textContent = 'Запрос к реестру…';
    return check(serial, deviceKind, signal);
  }
  const bar = document.createElement('progress');
  bar.max = 100;
  bar.value = deviceKind === 'fn' ? 30 : 0;
  bar.setAttribute('aria-label', 'Ожидание ответа');
  byId('models').replaceChildren(bar);
  const interval = setInterval(() => { bar.value = Math.min(85, bar.value + 4); }, 700);
  try {
    const response = await check(serial, deviceKind, signal);
    bar.value = 100;
    return response;
  } finally {
    clearInterval(interval);
  }
}
form.oninput = () => { byId('error').textContent = ''; };
byId('stop').onclick = () => current?.abort();
form.onsubmit = async event => {
  event.preventDefault();
  if (current) return;
  const field = byId(batch() ? 'numbers' : 'serial');
  const raw = field.value.trim();
  const serials = batch() ? [...new Set(raw.split(/[\s,;]+/).filter(Boolean))] : [raw];
  if (!raw || !serials.length || (!batch() && !/^\d+$/.test(raw))) {
    byId('error').textContent = raw ? 'Введите заводской номер цифрами.' : 'Введите номер.';
    field.focus();
    return;
  }
  if (!batch() && kind() === 'fn' && raw.length !== 16) {
    byId('error').textContent = 'В номере ФН должно быть 16 цифр. Введено ' + raw.length + '.';
    field.focus();
    return;
  }
  byId('error').textContent = '';
  const run = new AbortController();
  current = run;
  const deviceKind = kind();
  byId('rows').replaceChildren();
  byId('results').hidden = byId('stop').hidden = false;
  byId('submit').disabled = true;
  let done = 0;
  try {
    for (const serial of serials) {
      if (run.signal.aborted) break;
      byId('progress').textContent = 'Проверка ' + (done + 1) + ' из ' + serials.length + ' · ' + serial;
      let result;
      if (!/^\d{1,50}$/.test(serial)) {
        result = {status:'invalid', message:'Неверный формат номера. Введите от 1 до 50 цифр.'};
      } else if (deviceKind === 'fn' && serial.length !== 16) {
        result = {status:'invalid', message:'В номере ФН должно быть 16 цифр. Введено ' + serial.length + '.'};
      } else {
        try {
          const data = await checkWithProgress(serial, deviceKind, run.signal);
          result = {data, status:data.is_api_error ? 'error' : 'ok'};
        } catch (err) {
          if (run.signal.aborted) break;
          result = {status:'error', rateLimited:err.status === 429, message: err instanceof TypeError ? 'Нет связи с сервером.' : err.message};
        }
      }
      if (current !== run || run.signal.aborted) break;
      byId('models').replaceChildren();
      const holder = append(byId('rows'), 'div', '');
      async function retry() {
        if (current) return;
        const request = new AbortController();
        current = request;
        byId('submit').disabled = true;
        byId('stop').hidden = false;
        holder.textContent = 'Повторная проверка ' + serial + '…';
        try {
          const data = await checkWithProgress(serial, deviceKind, request.signal);
          if (request.signal.aborted) return;
          holder.replaceChildren();
          exportedResults.set(holder,{kind:deviceKind,serial,data});
          RegistryCards.render(holder, deviceKind, serial, data, retry);
        } catch (err) {
          if (!request.signal.aborted) renderFailure(err.message);
        } finally {
          if (current === request) {
            byId('models').replaceChildren();
            byId('submit').disabled = false;
            byId('stop').hidden = true;
            current = null;
            if (request.signal.aborted) renderFailure('Остановлено.');
          }
        }
      }
      function renderFailure(message) {
        holder.replaceChildren();
        const card = append(holder, 'article', '');
        append(card, 'h3', serial);
        append(card, 'p', message);
        if (result.status !== 'invalid') {
          const btn = append(card, 'button', 'Повторить');
          btn.type = 'button';
          btn.onclick = retry;

        }
      }
      exportedResults.set(holder,{kind:deviceKind,serial,...result});
      if (result.data) RegistryCards.render(holder, deviceKind, serial, result.data, retry);
      else renderFailure(result.message);
      done++;
      if (result.rateLimited && serials.length > done) {
        byId('error').textContent = 'Достигнут лимит запросов. Повторите оставшиеся номера через минуту. Обработано: ' + done + ' из ' + serials.length + '.';
        break;
      }
    }
  } finally {
    if (current === run) {
      byId('progress').textContent = (run.signal.aborted ? 'Остановлено' : 'Обработано') + ' · ' + done + ' из ' + serials.length;
      byId('submit').disabled = false;
      byId('stop').hidden = true;
      current = null;
    }
  }
};

byId('exportExcel').onclick=async()=>{
  const entries=Array.from(byId('rows').children,node=>exportedResults.get(node)).filter(Boolean);
  if(!entries.length)return;
  const button=byId('exportExcel');button.disabled=true;
  try{await window.saveRegistryExcel(entries);}
  catch{byId('excelStatus').textContent='Не удалось создать Excel. Попробуйте ещё раз.';}
  finally{button.disabled=false;}
};
