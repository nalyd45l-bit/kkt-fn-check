'use strict';
(() => {
  const day = 86400000;
  function isoDay(value) {
    const match = /^(\d{4})-(\d{2})-(\d{2})(?:$|[ T])/.exec(value ?? '');
    if (!match) return null;
    const time = Date.parse(match.slice(1).join('-') + 'T00:00:00Z');
    return Number.isFinite(time) && new Date(time).toISOString().startsWith(match[0].slice(0,10)) ? time : null;
  }
  function formatDay(time) {
    return new Date(time).toISOString().slice(0, 10).split('-').reverse().join('.');
  }
  function date(value) {
    const time = isoDay(value);
    return time === null ? value : formatDay(time);
  }
  function remaining(days) {
    if (days === 0) return 'истекает сегодня';
    if (days < 0) return 'истекло ' + -days + ' дн. назад';
    return 'осталось ' + days + ' дн.';
  }
  function display(value) {
    if (value === true) return 'да';
    if (value === false) return 'нет';
    if (Array.isArray(value)) return value.join(', ') || '—';
    return value === '' || value == null ? '—' : String(value);
  }
  function cardModel(kind, serial, payload, now = new Date(), classic = false) {
    const kkt = kind === 'kkt';
    const tag = kkt ? 'ККТ' : 'ФН';
    const checked = payload?.checked_models;
    const failed = Number(payload?.failed_probes) || 0;
    const models = [];
    const alerts = [];
    const title = tag + ' ' + serial;
    if (!payload || payload.is_api_error || payload.error || typeof payload.found !== 'boolean') {
      return { title, retry: true, message: payload?.error || 'Не удалось завершить проверку в реестре.' };
    }
    if (!payload.found) {
      return failed ? {title, retry: true, message: 'Не удалось проверить полностью. Часть моделей не ответила.'} : {title, message: 'Не найдено в реестре.'};
    }
    const matches = kkt ? payload.results : [{data:payload.data}];
    if (!Array.isArray(matches) || !matches.length || matches.some(item => !item?.data || typeof item.data !== 'object')) {
      return {title, retry: true, message: 'Получены неполные данные.'};
    }
    if (failed) alerts.push(['warning', 'Не ответили модели (' + failed + '). Результат может быть неполным.']);
    const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
    for (const record of matches) {
      const d = record.data;
      const name = record.model_name || d.model?.name || 'Модель не указана';
      const status = classic && kkt ? (['Статус неизвестен','Не зарегистрирован','Используется','Исключена из реестра','Снят с учёта'][Number(d.statusCode)] || 'Статус неизвестен') : d.statusName || 'Без названия';
      const code = Number(d.statusCode);
      const tone = ({1:'good',2:'warning',3:'danger',4:'danger'})[code] || 'neutral';
      const main = [
        ['Код модели', record.model_code || d.model?.code],
        ['Производитель', d.producer?.name], ['ИНН', d.inn], ['Дата включения', date(d.dateInc)]
      ];
      const more = [['Код статуса',d.statusCode], ['Версии форматов ' + tag,kkt ? d.kktDocVers : d.fnDocVers]];
      const exclusion = [['Дата исключения',date(d.dateExc)], ['Номер исключения',d.numberExc]];
      if (kkt) {
        main.push(...exclusion.filter(([,value]) => value != null && value !== ''));
        more.push(['Версия номера',d.numberVers]);
      } else {
        more.push(['Номер включения',d.numberInc], ...exclusion);
      }
      more.push(['Дата экспертизы', date(d.dateExpert)], ['Номер экспертизы', d.numberExpert]);
      if (kkt) for (const field of ['avtDevice','internet','blank','hasFias']) more.push([field,d[field]]);
      const excise = [];
      const until = isoDay(d.dateLimitFp);
      if (!kkt && until !== null) {
        const days = (until-today)/day;
        main.push(['Срок действия ФН',formatDay(until)],['Остаток',remaining(days)]);
        if (days < 0) alerts.push(['danger','Срок действия ключа фискального признака истёк. Использование этого экземпляра ФН не допускается.']);
        if (days < -30) alerts.push(['warning','Срок истёк более 30 дней назад, ФН может быть снят.']);
        const pattern = /(?:Ин|Ав|Эв)(?:15|36)|(?:Из|Пр)15/;
        const match = (classic ? new RegExp(pattern,'i') : pattern).exec(name);
        if (match) {
          const adjusted = until - (match[0].endsWith('36') ? 700 : 60)*day;
          excise.push(['Срок для подакцизных',formatDay(adjusted)],['Остаток',remaining((adjusted-today)/day)]);
        }
      }
      const visible = classic ? main.filter(([label]) => !['ИНН','Дата включения','Номер исключения'].includes(label)) : main;
      models.push({name, status, tone, main:visible, more, excise});
    }
    const stats = kkt ? [['Проверено моделей',checked],['Пропущено моделей',failed]] : [];
    return {title, tag, serial, models, alerts, stats, classic};
  }
  function lines(card, details) {
    if (card.message) return [card.title,card.message];
    const out = [card.title, ...card.alerts.map(([,msg]) => msg)];
    const fields = entries => out.push(...entries.map(([label,value]) => label + ': ' + display(value)));
    for (const model of card.models) {
      out.push('',model.name + ' · ' + model.status);
      fields(model.main);
      if (model.excise.length) {
        out.push('Если используются подакцизные товары');
        fields(model.excise);
      }
    }
    if (details) {
      out.push('','Все поля');
      for (const model of card.models) {
        if (card.models.length > 1) out.push(model.name);
        fields(model.more);
      }
      fields(card.stats);
    }
    return out;
  }
  async function copyText(value) {
    try { await navigator.clipboard.writeText(value); return; } catch {}
    const buffer = document.createElement('textarea');
    const prev = document.activeElement;
    buffer.className = 'rc-clipboard';
    buffer.value = value;
    document.body.append(buffer);
    try {
      buffer.select();
      if (!document.execCommand('copy')) throw new Error();
    } finally { buffer.remove(); prev?.focus(); }
  }
  async function saveImage(card, node) {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    const style = getComputedStyle(node);
    const width = 720;
    const rows = [];
    const font = index => index ? '16px system-ui' : 'bold 22px system-ui';
    lines(card,false).forEach((line,i) => {
      ctx.font = font(i);
      let chunk = '';
      for (const char of line) {
        if (ctx.measureText(chunk + char).width > width - 64) {
          rows.push([chunk, i]); chunk = '';
        }
        chunk += char;
      }
      rows.push([chunk, i]);
    });
    canvas.width = width * 2;
    canvas.height = (64 + rows.length * 26) * 2;
    ctx.scale(2,2);
    ctx.fillStyle = style.backgroundColor;
    ctx.fillRect(0,0,width,canvas.height/2);
    ctx.fillStyle = style.color;
    rows.forEach(([line,i],n) => {
      ctx.font = font(i);
      ctx.fillText(line,32,50 + 26*n);
    });
    const blob = await new Promise(resolve => canvas.toBlob(resolve,'image/png'));
    if (!blob) throw new Error();
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = card.tag.toLowerCase() + '-' + card.serial + '.png';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1200);
  }
  function add(parent, tag, text, cls) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    parent.append(node);
    return node;
  }
  function grid(parent,pairs) {
    const list = add(parent,'dl',null,'rc-grid');
    for (const [label,value] of pairs) {
      const row = add(list,'div');
      add(row,'dt',label);
      add(row,'dd',display(value));
    }
  }
  function render(parent,kind,serial,data,retry) {
    const classic = document.body.classList.contains('classic');
    const card = cardModel(kind,serial,data,new Date(),classic);
    if(card.models && window.ofdLookup) {
      const client=data.telegramClient?.inn?data.telegramClient:window.ofdLookup(serial,kind);
      if(client?.inn)card.models[0].main.push(['ИНН клиента по ОФД',client.inn]);
      if(client?.name)card.models[0].main.push(['Организация по ОФД',client.name]);
    }
    if(kind==='fn' && card.models){
      const code=Number(data.data?.statusCode);
      const registered=code===2?'✅ Да':code===1?'❌ Нет':'ℹ️ Нет данных';
      card.models[0].main.unshift(['Зарегистрирован',registered]);
    }
    const node = add(parent,'article',null,'rc');
    add(node,'h3',card.title);
    if (card.message) {
      const msg = add(node,'p',card.message);
      if (card.retry) {
        msg.setAttribute('role','alert');
        if (retry) {
          const button = add(node,'button','Повторить');
          button.type = 'button';
          button.onclick = () => retry(serial);
        }
      }
      if (classic && !card.retry) attachExports(node, {...card, tag: kind === 'kkt' ? 'ККТ' : 'ФН', serial, classic});
      return node;
    }
    if (classic) add(node,'p',kind === 'kkt' ? 'Найдено: ' + card.models.length : 'Найден');
    for (const [tone,msg] of card.alerts) add(node,'p',msg,'rc-alert rc-' + tone);
    for (const model of card.models) {
      const block = add(node,'section',null,'rc-model');
      add(block,'h4',model.name);
      add(block,'span',model.status,'rc-status rc-' + model.tone);
      grid(block,model.main);
      if (model.excise.length) {
        add(block,'h5','Если используются подакцизные товары');
        grid(block,model.excise);
      }
    }
    if (!classic) renderDetails(node,card);
    attachExports(node,card);
    return node;
  }
  function renderDetails(node,card) {
    const details = add(node,'details',null,'rc-details');
    add(details,'summary','Все поля');
    for (const model of card.models) {
      if (card.models.length > 1) add(details,'h4',model.name);
      grid(details,model.more);
    }
    if (card.stats.length) grid(details,card.stats);
  }
  function attachExports(node,card) {
    const actions = add(node,'div',null,'rc-actions');
    const note = document.createElement('span');
    note.setAttribute('role','status');
    for (const [label,action,success] of [
      ['Копировать',() => copyText(lines(card,!card.classic).join('\n')),'Скопировано'],
      ['PNG',() => saveImage(card,node),'PNG сохранён']
    ]) {
      const button = add(actions,'button',label);
      button.type = 'button';
      button.onclick = async () => {
        try { await action(); note.textContent = success; }
        catch { note.textContent = 'Не удалось выполнить действие'; }
      };
    }
    actions.append(note);
    return node;
  }
  if (typeof window !== 'undefined') window.RegistryCards = {render, cardModel};
  if (typeof module !== 'undefined') module.exports = {cardModel, lines, render};
})();
