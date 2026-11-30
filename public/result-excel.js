window.saveRegistryExcel=async function(entries){
  await window.loadRegistryExcel();
  const records=[];
  for(const {kind,serial,data,message} of entries){
    const card=data?RegistryCards.cardModel(kind,serial,data):{message};
    const client=data?.telegramClient?.inn?data.telegramClient:window.ofdLookup(serial,kind);
    const common={'Тип':kind==='fn'?'ФН':'ККТ','Заводской номер':serial};
    for(const model of card.models||[null]){
      const record={...common,'Статус проверки':model?.status||card.message,'ИНН клиента по ОФД':client?.inn??null,
        'На кого зарегистрирована касса (по ОФД)':client?.name??null,'Модель':model?.name??null};
      if(model){
        const code=Number(new Map(model.more).get('Код статуса'));
        if(kind==='fn')record['Зарегистрирован']=code===2?'Да':code===1?'Нет':'Нет данных';
        for(const [label,value] of [...model.main,...model.more,...card.stats]){
          record[label==='ИНН'?'ИНН в карточке реестра':label]=Array.isArray(value)?value.join(', '):value??null;
        }
        for(const [label,value] of model.excise)record[label==='Остаток'?'Остаток для подакцизных':label]=value;
        if(card.alerts.length)record['Предупреждения']=card.alerts.map(([,text])=>text).join('\n');
      }
      records.push(record);
    }
  }
  const workbook=new ExcelJS.Workbook();
  const sheet=workbook.addWorksheet('Проверка',{views:[{state:'frozen',ySplit:1}]});
  const labels=[...new Set(records.flatMap(Object.keys))];
  sheet.columns=labels.map(header=>({header,width:Math.max(22,header.length+4)}));
  sheet.addRows(records.map(record=>labels.map(label=>record[label]??null)));
  sheet.getRow(1).font={bold:true};
  sheet.autoFilter={from:{row:1,column:1},to:{row:sheet.rowCount,column:labels.length}};
  const url=URL.createObjectURL(new Blob([await workbook.xlsx.writeBuffer()],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}));
  const link=document.createElement('a');link.href=url;link.download='Проверка-ФН-ККТ.xlsx';link.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
};
