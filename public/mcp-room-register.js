/* Explicit owner-only local MCP process registration and removal. No installer,
 * secret values, automatic tool grants, arbitrary output or background retries. */
(() => {
  'use strict';
  const uncertain=new Map(); // page memory only, never arguments or credentials
  const bound=64;
  const states=new Set(['connecting','connected','failed','stopped']);
  const labels={connecting:'Bağlanıyor',connected:'Bağlı',failed:'Hata',stopped:'Durduruldu'};
  const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
  const identifier=v=>typeof v==='string'&&v.length<=128&&v.length>0&&v.trim()===v&&!/[\p{Cc}\p{Cf}/\\]/u.test(v)&&v!=='.'&&v!=='..';
  const serverId=v=>typeof v==='string'&&/^mcp_[a-f0-9]{32}$/.test(v);
  const printable=(v,n)=>typeof v==='string'&&v.length>0&&v.length<=n&&v.trim()===v&&!/[\p{Cc}\p{Cf}]/u.test(v);
  const nativeCommand=v=>printable(v,400)&&(/^[A-Za-z]:[\\/][^\\/]/.test(v)||/^\/[^/]/.test(v))&&
    !v.split(/[\\/]/).some(part=>part==='..')&&!/["']/u.test(v)&&!/\.(cmd|bat)$/i.test(v);
  const node=(tag,text='',cls='')=>{const el=document.createElement(tag);el.textContent=text;if(cls)el.className=cls;return el;};
  const btn=(label,fn,cls='')=>{const el=node('button',label,cls);el.type='button';el.addEventListener('click',fn);return el;};
  const field=(label,el)=>{const n=node('label',label);n.append(el);return n;};
  const stateName=s=>labels[s]||'Bilinmiyor';
  const segment=s=>encodeURIComponent(s);
  function open({api,scope,containsCredential=()=>false}) {
    const start=scope();
    if(!start||start.role!=='owner'||!['owner','editor'].includes(start.workspaceRole)||!identifier(start.roomId)||!identifier(start.actorId)||typeof start.stamp!=='string'||document.querySelector('dialog[open]'))return;
    const key=JSON.stringify([start.actorId,start.roomId]), base='/api/rooms/'+segment(start.roomId)+'/mcp/servers';
    const modal=node('dialog','','admin mcp-room-register');modal.setAttribute('aria-label','Yerel MCP eklentisi');
    const heading=node('h2','Yerel MCP eklentisi');
    const description=node('p','Yalnız güvenilir, bu bilgisayarda önceden kurulmuş MCP stdio programlarını ekleyin. Bu işlem yerel süreç başlatır; OS erişimlerini sınırlandıran bir sandbox değildir. Hiçbir AI araç izni otomatik verilmez. Eklenti adı oda üyeleriyle paylaşılır; komut ve argümanlar bu yerel operatör akışına aittir.','notice');
    const status=node('p','Kayıtlar yükleniyor…','notice');status.setAttribute('role','status');status.setAttribute('aria-live','polite');
    const list=node('select');list.id='mcp-register-list';
    const name=node('input');name.id='mcp-register-name';name.maxLength=80;name.autocomplete='off';name.placeholder='Örn. Yerel proje dosyaları';
    const command=node('input');command.id='mcp-register-command';command.maxLength=400;command.autocomplete='off';command.placeholder='Node.exe veya yerel programın mutlak yolu';
    const args=node('textarea');args.id='mcp-register-args';args.rows=3;args.maxLength=16000;args.value='[]';args.spellcheck=false;args.autocomplete='off';
    const argsHint=node('small','Argümanları JSON dizi olarak girin; örn. ["C:/yerel/arac/dist/index.js"]. Kabuk komutu, .cmd/.bat veya gizli anahtar girmeyin. Bu ilk arayüz ekstra ortam değişkeni devretmez.');argsHint.id='mcp-register-args-hint';args.setAttribute('aria-describedby',argsHint.id);
    const consent=node('input');consent.type='checkbox';consent.id='mcp-register-consent';
    const confirmation=node('label','','mcp-register-consent');confirmation.append(consent,node('span','Bu program ve argümanları tanıyorum; kendi yerel OS hesabımla süreç başlatılmasını onaylıyorum.'));
    const create=btn('Bağla ve başlat',()=>void register(),'primary');
    const remove=btn('Seçili sunucuyu durdur ve kaldır',()=>void removeSelected(),'danger');
    const refresh=btn('Kayıtları yenile',()=>void reload(true));
    const close=btn('Kapat',()=>modal.close(),'dismiss');
    const formHint=node('p','','small');formHint.setAttribute('role','status');formHint.id='mcp-register-form-hint';
    const form=node('fieldset');form.append(node('legend','Kurulu yerel sunucu'),field('Eklenti adı',name),field('Mutlak çalıştırılabilir dosya yolu',command),field('Argümanlar (JSON dizisi)',args),argsHint,confirmation,formHint,create);
    const management=node('fieldset');const actions=node('div','','mcp-register-actions');actions.append(remove,refresh);management.append(node('legend','Bu odadaki kayıtlar'),field('Sunucu ve durum',list),actions);
    const header=node('div','','mcp-register-header');header.append(heading,close);modal.append(header,description,status,management,form);
    let currentRows=[],loaded=false,running=false,writing=false,retired=false,serial=0;
    const current=()=>{const s=scope();return modal.open&&!retired&&s&&['stamp','roomId','actorId','role','workspaceRole'].every(k=>s[k]===start[k]);};
    const check=ticket=>{if(!current()||ticket!==serial)throw Error('scope');};
    const setStatus=value=>{status.textContent=value;};
    const forgetFields=()=>{name.value='';command.value='';args.value='[]';consent.checked=false;};
    const parse=()=>{
      try{
        if(!printable(name.value,80)||!nativeCommand(command.value)||!consent.checked)return null;
        const a=JSON.parse(args.value);
        if(!Array.isArray(a)||a.length>64||a.some(v=>typeof v!=='string'||v.length>4096||/[\p{Cc}\p{Cf}]/u.test(v))||new TextEncoder().encode(JSON.stringify(a)).length>16000)return null;
        if([name.value,command.value,...a].some(containsCredential))return null;
        return {name:name.value,command:command.value,args:a,envKeys:[]};
      }catch{return null;}
    };
    const project=raw=>{
      if(!object(raw)||!Array.isArray(raw.servers)||raw.servers.length>12)throw Error('catalog');
      const ids=new Set();return raw.servers.map(s=>{
        if(!object(s)||!serverId(s.serverId)||ids.has(s.serverId)||s.roomId!==start.roomId||!printable(s.name,80)||!states.has(s.state)||containsCredential(s.name)||containsCredential(s.serverId))throw Error('catalog');
        ids.add(s.serverId);return {serverId:s.serverId,name:s.name,state:s.state};
      });
    };
    const request=async(ticket,method,path,body,timeout=15000)=>{check(ticket);const value=await api(method,path,body,{signal:AbortSignal.timeout(timeout)});check(ticket);return value;};
    const read=async ticket=>project(await request(ticket,'GET',base));
    const render=rows=>{
      const selected=list.value;currentRows=rows;list.replaceChildren(new Option('Sunucu seçin',''));
      for(const row of rows)list.add(new Option(row.name+' · '+stateName(row.state),row.serverId));
      if(rows.some(row=>row.serverId===selected))list.value=selected;
    };
    const lock=()=>{
      const possible=current()&&!running&&loaded&&!uncertain.has(key)&&(uncertain.size<bound);
      const candidate=parse();
      name.disabled=command.disabled=args.disabled=consent.disabled=!possible;
      const duplicate=Boolean(candidate && currentRows.some(r=>r.name===candidate.name));
      create.disabled=!possible||!candidate||duplicate||currentRows.length>=12;
      formHint.textContent=!possible?'Önce güncel oda kayıtlarının doğrulanması gerekir.':duplicate?'Aynı adlı kayıt zaten var; yeni bir ad seçin.':currentRows.length>=12?'Oda kayıt sınırı dolu.':!candidate?'Geçerli ad, mutlak yerel program yolu, JSON argüman dizisi ve açık onay gerekir.':'Hazır. Bağla ve başlat düğmesi yerel süreci başlatır.';
      list.disabled=!current()||running||!loaded||!currentRows.length;
      remove.disabled=!possible||!currentRows.some(row=>row.serverId===list.value&&row.state!=='connecting');
      refresh.disabled=!current()||running;close.disabled=writing;
    };
    const retire=()=>{retired=true;loaded=false;forgetFields();render([]);setStatus('Oda veya kimlik değişti; işlem sonucu güncel kapsamda doğrulanamadı. Kapatıp yenileyin.');};
    const work=async(job,write=false)=>{
      if(running||!current())return;
      running=true;writing=write;const ticket=++serial;lock();
      try{await job(ticket);}catch{if(modal.open){if(!current())retire();else{loaded=false;setStatus(uncertain.has(key)?'İşlem sonucu doğrulanamadı. Otomatik tekrar yok. Kayıtları yenileyerek durumu inceleyin.':'Yerel kayıtlar doğrulanamadı. Kapatıp oda yetkilerini yenileyin.');}}}
      finally{running=false;writing=false;if(modal.open)lock();}
    };
    async function reload(explicit){
      await work(async ticket=>{
        const rows=await read(ticket);render(rows);loaded=true;const pending=uncertain.get(key);
        if(pending&&explicit){
          if(pending.kind==='add'){
            const matching=rows.filter(row=>row.name===pending.name&&!pending.before.includes(row.serverId));
            if(matching.length===1&&matching[0].state!=='connecting'){
              uncertain.delete(key);list.value=matching[0].serverId;setStatus('Önceki ekleme isteğine karşılık gelen yerel kayıt bulundu; yeniden gönderilmedi. Sunucu durumunu inceleyin.');return;
            }
          }else if(pending.kind==='remove'&&!rows.some(row=>row.serverId===pending.id)){
            uncertain.delete(key);setStatus('Seçili kayıt artık listede yok. Kaldırma yeniden gönderilmedi.');return;
          }
        }
        setStatus(pending?'Önceki işlemin sonucu henüz doğrulanamadı. Yeniden göndermeyin; gerekirse diğer yerel çalışmalarınızı tamamladıktan sonra UAP sürecini güvenli biçimde kapatıp açın.':rows.length+' yerel kayıt. Hiçbir araç çağrısı yapılmadı.');
      });
    }
    async function register(){
      const config=parse();if(!config||create.disabled)return;
      await work(async ticket=>{
        const before=await read(ticket);render(before);loaded=true;
        if(before.length>=12||before.some(row=>row.name===config.name)){setStatus('Bu ada sahip kayıt var veya oda kayıt sınırı dolu. Farklı bir ad seçin.');return;}
        // Capture exact intended effect before POST. Never retry automatically.
        uncertain.set(key,{kind:'add',name:config.name,before:before.map(row=>row.serverId)});
        forgetFields();setStatus('Yerel MCP süreci başlatılıyor; bağlantı ve listedeki kayıt doğrulanıyor…');
        const reply=await request(ticket,'POST',base,config,120000);
        const s=reply?.server;
        if(!object(s)||!serverId(s.serverId)||s.roomId!==start.roomId||s.name!==config.name||s.state!=='connected'||before.some(row=>row.serverId===s.serverId))throw Error('response');
        const rows=await read(ticket);render(rows);loaded=true;
        if(!rows.some(row=>row.serverId===s.serverId&&row.name===config.name&&row.state==='connected'))throw Error('readback');
        uncertain.delete(key);list.value=s.serverId;setStatus('MCP bağlantısı ve oda kaydı doğrulandı. Araç izni verilmedi.');
      },true);
    }
    async function removeSelected(){
      const selected=currentRows.find(row=>row.serverId===list.value);if(!selected||remove.disabled)return;
      if(!window.confirm(selected.name+' adlı yerel MCP sunucusu durdurulsun ve bu odadan kaldırılsın mı? Devam eden araç işlemleri kesilebilir.'))return;
      await work(async ticket=>{
        const before=await read(ticket);render(before);loaded=true;
        if(!before.some(row=>row.serverId===selected.serverId&&row.name===selected.name&&row.state===selected.state)){setStatus('Sunucu durumu veya kapsamı değişti; kaldırma gönderilmedi. Yeniden inceleyin.');return;}
        uncertain.set(key,{kind:'remove',id:selected.serverId});setStatus('Seçili süreç durduruluyor; kayıt yokluğu doğrulanıyor…');
        const reply=await request(ticket,'DELETE',base+'/'+segment(selected.serverId),undefined,120000);
        if(!object(reply)||reply.removed!==true)throw Error('response');
        const rows=await read(ticket);render(rows);loaded=true;
        if(rows.some(row=>row.serverId===selected.serverId))throw Error('readback');
        uncertain.delete(key);setStatus('Seçili yerel MCP kaydı kaldırıldı ve yokluğu doğrulandı.');
      },true);
    }
    for(const input of [name,command,args])input.addEventListener('input',()=>{consent.checked=false;lock();});
    consent.addEventListener('change',lock);list.addEventListener('change',lock);
    modal.addEventListener('cancel',event=>{if(writing)event.preventDefault();});
    modal.addEventListener('close',()=>{++serial;forgetFields();render([]);modal.remove();});
    document.body.append(modal);modal.showModal();close.focus({preventScroll:true});modal.scrollTop=0;lock();void reload(false);
  }
  globalThis.UapMcpRoomRegister=Object.freeze({open});
})();
