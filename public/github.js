// GitHub Pages hosts the interface; the Railway service performs protected checks.
(()=>{
  const backend='https://kkt-fn-registry-check-53bea9.jocundblock16.chatgpt.site';
  const nativeFetch=window.fetch.bind(window);
  const passwordKey='site-password';
  const pairKey='ofd-session';
  const gate=document.getElementById('siteGate');
  const app=document.getElementById('siteApp');
  const error=document.getElementById('loginError');
  let started=false;
  function lock(message=''){
    sessionStorage.removeItem(passwordKey);
    app.hidden=true;gate.hidden=false;error.textContent=message;
  }
  async function verify(password){
    if(!/^[a-f0-9]{16}$/.test(password))return false;
    const res=await nativeFetch(backend+'/access/verify',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({password})});
    return res.ok&&(await res.json()).valid===true;
  }
  window.fetch=async(input,init={})=>{
    const path=new URL(typeof input==='string'?input:input.url,location.href).pathname;
    if(!path.startsWith('/api/'))return nativeFetch(input,init);
    const password=sessionStorage.getItem(passwordKey);
    if(!password){lock('Получите актуальный пароль в боте.');return new Response(JSON.stringify({error:'Требуется пароль.'}),{status:401,headers:{'content-type':'application/json'}});}
    const headers=new Headers(init.headers||((input instanceof Request)&&input.headers)||{});
    headers.set('authorization','Bearer '+password);
    let body=init.body;
    if(path==='/api/ofd/lookup')body=JSON.stringify({...JSON.parse(body),key:localStorage.getItem(pairKey)});
    const res=await nativeFetch(backend+path,{...init,body,headers,credentials:'omit'});
    if(res.status===401&&path!=='/api/ofd/lookup'&&path!=='/api/ofd/pair')lock('Пароль истёк. Получите новый в боте.');
    if(path==='/api/ofd/pair'&&res.ok){
      const data=await res.clone().json();if(data.key)localStorage.setItem(pairKey,data.key);
    }
    if(path==='/api/ofd/lookup'){
      if(!res.ok)return res;
      const data=await res.json();
      return Response.json({...data,linked:true},{status:res.status});
    }
    return res;
  };
  async function unlock(password){
    try{
      if(!await verify(password)){lock('Неверный или истёкший пароль.');return;}
      sessionStorage.setItem(passwordKey,password);
      gate.hidden=true;app.hidden=false;
      if(!started){
        started=true;
        for(const name of ['cards.js','ofd.js','result-excel.js','app.js']){
          await new Promise((resolve,reject)=>{
            const script=document.createElement('script');script.src='public/'+name;
            script.onload=resolve;script.onerror=reject;document.head.append(script);
          });
        }
      }
    }catch{lock('Сервер проверки недоступен. Повторите позже.');}
  }
  document.getElementById('passwordForm').addEventListener('submit',event=>{
    event.preventDefault();unlock(document.getElementById('password').value.trim());
  });
  const saved=sessionStorage.getItem(passwordKey);
  if(saved)unlock(saved);else lock();
})();
