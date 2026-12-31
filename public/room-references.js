/* Explicit room reference metadata only. No DNS check, URL fetch, automatic
 * navigation, credentials, file access or implicit agent permissions. */
(() => {
  "use strict";
  const roles=new Set(["owner","editor","viewer"]);
  const linkId=v=>typeof v==="string"&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
  const safeId=v=>typeof v==="string"&&/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(v);
  const obj=v=>v!==null&&typeof v==="object"&&!Array.isArray(v);
  const only=(v,keys)=>obj(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
  const iso=v=>typeof v==="string"&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
  const reservedTlds=new Set(["localhost","local","localdomain","internal","lan","home","corp","test","invalid","example","onion","arpa","alt","intranet","private"]);
  const reservedDomains=["nip.io","sslip.io","xip.io","lvh.me","localtest.me"];
  function canonical(v){
    if(typeof v!=="string"||v.length>1024)return null;
    const m=/^https:\/\/([A-Za-z0-9.-]+)(\/[A-Za-z0-9._~/-]*)?$/.exec(v);
    if(!m||m[0]!==v)return null;
    const host=m[1].toLowerCase(),parts=host.split("."),tld=parts.at(-1),path=m[2]||"/";
    if(host.length>253||parts.length<2||parts.some(p=>! /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(p)||p.startsWith("xn--")||p==="localhost")||
        !/^[a-z]{2,63}$/.test(tld)||reservedTlds.has(tld)||reservedDomains.some(x=>host===x||host.endsWith("."+x))||
        path.includes("//")||path.split("/").some(p=>p==="."||p===".."))return null;
    return "https://"+host+path;
  }
  function canonicalTitle(v){
    if(typeof v!=="string"||v.length>240||/[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(v))return null;
    const title=v.normalize("NFC").trim();
    if(!title||[...title].length>120||new TextEncoder().encode(title).length>480)return null;
    return title;
  }
  function goodLink(v,roomId){
    return only(v,["linkId","roomId","url","title","createdAt","verified"])&&linkId(v.linkId)&&v.roomId===roomId&&
        typeof v.url==="string"&&typeof v.title==="string"&&canonical(v.url)===v.url&&canonicalTitle(v.title)===v.title&&iso(v.createdAt)&&v.verified===false;
  }
  function catalog(v,roomId){
    if(!only(v,["links"])||!Array.isArray(v.links)||v.links.length>32||!v.links.every(x=>goodLink(x,roomId))||
       new Set(v.links.map(x=>x.url)).size!==v.links.length||new Set(v.links.map(x=>x.linkId)).size!==v.links.length)throw Error("Invalid room reference catalog");
    return v.links.map(x=>({...x}));
  }
  const same=(a,b)=>a&&b&&["linkId","roomId","url","title","createdAt","verified"].every(k=>a[k]===b[k]);
  const el=(tag,value="",cls="")=>{const n=document.createElement(tag);n.textContent=value;if(cls)n.className=cls;return n;};
  const button=(label,fn,cls="")=>{const n=el("button",label,cls);n.type="button";n.addEventListener("click",fn);return n;};
  const field=(label,control)=>{const n=el("label",label);n.append(control);return n;};
  const uncertain=new Set(); // page-only; no link IDs/URLs persisted
  function markUnknown(key){uncertain.add(key);if(uncertain.size>32)uncertain.delete(uncertain.values().next().value);}

  function open({api,scope,containsCredential=()=>false}){
    const start=scope();
    if(!start||!safeId(start.roomId)||!safeId(start.workspaceId)||!safeId(start.actorId)||!roles.has(start.role)||!roles.has(start.workspaceRole)||typeof start.stamp!=="string"||document.querySelector("dialog[open]"))return;
    const roomId=start.roomId,base="/api/rooms/"+encodeURIComponent(roomId)+"/references";
    const key=JSON.stringify([start.actorId,roomId,start.stamp]);
    const owner=start.role==="owner"&&["owner","editor"].includes(start.workspaceRole);
    const opener=document.activeElement;
    const menuOpener=opener?.closest?.("details.menu")?.querySelector("summary");
    const modal=el("dialog","","admin room-repository-admin room-reference-admin");modal.setAttribute("aria-label","Oda kaynak bağlantıları");
    const heading=el("h2","Oda kaynak bağlantıları");
    const roomName=typeof start.roomName==="string"?start.roomName.slice(0,128).replace(/[\p{Cc}\p{Cf}]/gu,"�"):"Seçilen oda";
    const info=el("p", "Oda: "+roomName+". Başlık ve adres seçilen odanın mevcut üyelerine görünür. Herkese açık olması amaçlanan HTTPS kaynaklarını ekleyin. Adreslerin erişilebilirliği veya DNS konumu doğrulanmaz; içerik indirilmez, sayfa açılmaz, AI erişim izni verilmez.","small");
    const feedback=el("p","Bağlantılar yükleniyor…","notice");feedback.setAttribute("role","status");feedback.setAttribute("aria-live","polite");feedback.setAttribute("aria-atomic","true");
    const list=el("section","","stack");list.setAttribute("aria-label","Odadaki kaynak bağlantıları");
    const search=el("input");search.type="search";search.maxLength=160;search.autocomplete="off";search.setAttribute("aria-label","Kaynak bağlantılarında ara");search.placeholder="Başlık veya adres içinde ara";
    const resultCount=el("p","","small");resultCount.setAttribute("role","status");resultCount.setAttribute("aria-live","polite");
    const pageInfo=el("span","","small");let pageIndex=0;
    const pagePrev=button("Önceki kayıtlar",()=>{if(pageIndex>0){pageIndex--;render();}});
    const pageNext=button("Sonraki kayıtlar",()=>{pageIndex++;render();});
    const pageNav=el("div","","line");pageNav.append(pagePrev,pageInfo,pageNext);
    const catalogTools=el("div","","resource-catalog-controls");catalogTools.append(field("Kaynak ara",search),resultCount,pageNav);
    catalogTools.hidden=true;
    const form=el("fieldset","","stack");form.hidden=!owner;form.append(el("legend","Odaya kaynak bağlantısı ekle"));
    const url=el("input");url.type="url";url.maxLength=1024;url.autocomplete="off";url.spellcheck=false;url.placeholder="https://developer.mozilla.org/";
    const title=el("input");title.type="text";title.maxLength=240;title.autocomplete="off";title.placeholder="Örnek: API belgeleri";
    const add=button("Bağlantıyı incele",prepareAdd,"primary");
    form.append(field("Kaynak başlığı",title),field("HTTPS kaynak adresi",url),el("p","Başlıkta/adreste parola, token, gizli proje yolu, hesap verisi veya özel davet anahtarı bulunmamalı. Sorgu ve fragment kabul edilmez.","small"),add);
    const confirmation=el("section","","stack");confirmation.hidden=true;confirmation.setAttribute("aria-label","Açık işlem onayı");
    const refreshBtn=button("Yeniden oku",()=>void refresh(true));
    const closeBtn=button("Kapat",()=>modal.close(),"dismiss");
    const controls=el("div","","line");controls.append(refreshBtn,closeBtn);
    modal.append(heading,info,feedback,catalogTools,list,form,confirmation,controls);

    let links=[],prepared=null,loaded=false,writing=false,reading=false,closed=false,invalidated=false,controller=null;
    let confirmBtn=null,cancelBtn=null;
    const scopeOk=()=>{const now=scope();return !closed&&!invalidated&&now&&now.stamp===start.stamp&&now.roomId===roomId&&now.workspaceId===start.workspaceId&&now.actorId===start.actorId&&now.role===start.role&&now.workspaceRole===start.workspaceRole;};
    function announce(message){feedback.textContent=message;}
    function clearConfirm(){prepared=null;confirmBtn=null;cancelBtn=null;confirmation.replaceChildren();confirmation.hidden=true;}
    function stale(){
      if(invalidated||closed)return;
      invalidated=true;controller?.abort();links=[];loaded=false;clearConfirm();list.replaceChildren();form.hidden=true;
      announce("Oda, kimlik veya yetki değişti ya da doğrulanamadı. Bu katalog kapatıldı; doğru odayı yeniden açın.");updateControls();
    }
    function check(){if(scopeOk())return true;stale();return false;}
    function updateControls(){
      const locked=closed||invalidated||reading||writing||!loaded;
      url.disabled=title.disabled=add.disabled=locked||!owner;
      search.disabled=pagePrev.disabled=pageNext.disabled=locked;
      refreshBtn.disabled=closed||invalidated||reading||writing;closeBtn.disabled=writing&&!invalidated;
      if(confirmBtn)confirmBtn.disabled=locked||!owner;if(cancelBtn)cancelBtn.disabled=writing;
      for(const n of list.querySelectorAll("button"))n.disabled=locked||(!owner&&n.dataset.copy!=="true");
    }
    function render(){
      if(!check())return;
      list.replaceChildren();
      catalogTools.hidden=!loaded;
      if(!loaded){updateControls();return;}
      const query=search.value.trim().toLocaleLowerCase("tr");
      const matching=links.filter(link=>!query||link.title.toLocaleLowerCase("tr").includes(query)||link.url.toLocaleLowerCase("tr").includes(query));
      const pageSize=10;
      pageIndex=Math.max(0,Math.min(pageIndex,Math.ceil(matching.length/pageSize)-1));
      const shown=matching.slice(pageIndex*pageSize,(pageIndex+1)*pageSize);
      resultCount.textContent=links.length?links.length+" kayıt · "+matching.length+" eşleşme":"Henüz kaynak bağlantısı yok.";
      pageInfo.textContent=matching.length?(pageIndex*pageSize+1)+"–"+Math.min((pageIndex+1)*pageSize,matching.length)+" / "+matching.length:"0 eşleşme";
      pagePrev.disabled=reading||writing||pageIndex===0;pageNext.disabled=reading||writing||(pageIndex+1)*pageSize>=matching.length;
      if(!links.length)list.append(el("p","Henüz kaynak bağlantısı yok. Yetkiniz varsa herkese açık olması amaçlanan HTTPS kaydını açık onayla ekleyin.","small"));
      else if(!matching.length)list.append(el("p","Bu aramada eşleşen kayıt yok. Arama metnini değiştirin.","small"));
      for(const link of shown){
        const row=el("div","","repository-link-row");
        const text=el("div","","stack");
        const value=el("span",link.url,"repository-url");value.tabIndex=0;
        text.append(el("strong",link.title),el("small","Adres doğrulanmadı · yalnızca metin"),value);
        row.append(text);
        const actions=el("div","","stack");
        const copy=button("Adresi kopyala",()=>void copyAddress(link));copy.dataset.copy="true";actions.append(copy);
        if(owner)actions.append(button("Bağlantıyı kaldır",()=>prepareRemove(link),"danger"));
        row.append(actions);
        list.append(row);
      }
      updateControls();
    }
    search.addEventListener("input",()=>{pageIndex=0;render();});
    async function copyAddress(link){
      // Explicit click only; never read the clipboard or open the URL.
      if(!check()||!loaded||writing||reading||!links.some(x=>same(x,link)))return;
      if(!navigator.clipboard?.writeText){announce("Adres seçilebilir metin olarak gösteriliyor; elle kopyalayın.");return;}
      try{
        await navigator.clipboard.writeText(link.url);
        if(check())announce("Adres panoya kopyalandı; dış sayfa açılmadı.");
      }catch{if(check())announce("Pano izin vermedi. Adresi seçip elle kopyalayın.");}
    }
    async function request(method,path,body){
      if(!check())throw Error("Stale scope");
      const current=new AbortController();controller=current;
      const timer=setTimeout(()=>current.abort(),8_000);
      try{
        const result=await api(method,path,body,{signal:current.signal,...(path===base||path.startsWith(base+"/")?{expectedActorId:start.actorId}:{}),...(method==="GET"||method==="DELETE"?{expectedStatus:200}:{})});
        if(!check())throw Error("Stale scope");
        return result;
      }finally{clearTimeout(timer);if(controller===current)controller=null;}
    }
    async function verifyAuthority(){
      try{
        const identity=await request("GET","/api/identity");
        if(!only(identity,["actorId","mode"])||identity.actorId!==start.actorId||!["local-bearer","development-header"].includes(identity.mode))throw Error("Identity changed");
        const workspaceReply=await request("GET","/api/workspaces");
        if(!only(workspaceReply,["workspaces"])||!Array.isArray(workspaceReply.workspaces)||workspaceReply.workspaces.length>256)throw Error("Invalid workspace authority");
        const matches=workspaceReply.workspaces.filter(x=>obj(x)&&x.workspaceId===start.workspaceId);
        if(matches.length!==1||!roles.has(matches[0].selfRole)||matches[0].selfRole!==start.workspaceRole)throw Error("Workspace authority changed");
        const roomReply=await request("GET","/api/workspaces/"+encodeURIComponent(start.workspaceId)+"/rooms");
        if(!only(roomReply,["rooms"])||!Array.isArray(roomReply.rooms)||roomReply.rooms.length>256)throw Error("Invalid room authority");
        const roomMatches=roomReply.rooms.filter(x=>obj(x)&&x.roomId===roomId);
        if(roomMatches.length!==1||!roles.has(roomMatches[0].selfRole)||roomMatches[0].selfRole!==start.role)throw Error("Room authority changed");
      }catch(error){stale();throw error;}
      return true;
    }
    async function readCatalog(){
      await verifyAuthority();
      const result=catalog(await request("GET",base),roomId);
      if(result.some(x=>containsCredential(x.url)||containsCredential(x.title)))throw Error("Private credential echo");
      await verifyAuthority();
      return result;
    }
    async function refresh(explicit){
      if(reading||writing||!check())return;reading=true;loaded=false;clearConfirm();links=[];render();
      announce("Oda bağlantıları okunuyor…");
      try{
        links=await readCatalog();loaded=true;
        const prior=uncertain.delete(key);
        announce(prior?"Önceki işlem doğrulanamamıştı. Şu anki kayıtlar yeniden okundu; yeni işlem için ayrı onay gerekir.":links.length+" bağlantı kaydı doğrulandı.");
      }catch{if(check())announce("Bağlantılar doğrulanamadı. Yeniden okumadan değişiklik yapılamaz.");}
      finally{reading=false;if(check())render();}
    }
    function present(intent,message){
      if(!check()||!loaded||!owner||writing||reading)return;
      prepared=intent;confirmation.replaceChildren();
      confirmation.append(el("p",message),el("strong",intent.title||intent.link?.title||""),el("p",intent.url,"repository-url"));
      confirmBtn=button(intent.mode==="add"?"Odayla paylaşmayı onayla":"Bağlantıyı kaldırmayı onayla",()=>void commit(intent),intent.mode==="add"?"primary":"danger");
      cancelBtn=button("Vazgeç",()=>{clearConfirm();announce("İşlem iptal edildi; değişiklik gönderilmedi.");add.focus({preventScroll:true});});
      confirmation.append(confirmBtn,cancelBtn);confirmation.hidden=false;confirmBtn.focus();
    }
    function prepareAdd(){
      if(!check()||!loaded||!owner||reading||writing)return;
      const normalized=canonical(url.value),name=canonicalTitle(title.value);
      if(!normalized||!name||containsCredential(normalized)||containsCredential(name)){clearConfirm();announce("Temiz HTTPS adresi ve geçerli kaynak başlığı gerekir. Gizli anahtar, özel ağ adresi, sorgu ve fragment eklemeyin.");return;}
      present(Object.freeze({mode:"add",url:normalized,title:name}),"Bu başlık ve adres mevcut oda üyelerine görünür olacak. Kaynak içeriği aktarılmayacak.");
    }
    function prepareRemove(link){
      if(!links.some(x=>same(x,link)))return;
      present(Object.freeze({mode:"remove",url:link.url,link:{...link}}),"Yalnızca seçilen kayıt kaldırılacak; dış web sayfası veya başka kullanıcının dosyası değişmez.");
    }
    async function commit(intent){
      if(prepared!==intent||!owner||!loaded||writing||reading||!check())return;
      // First re-read exact current metadata. No write from stale UI, and
      // no duplicate POST/DELETE after an uncertain previous request.
      writing=true;updateControls();
      let dispatched=false;let message="";
      try{
        const current=await readCatalog();
        if(!check())return;
        if(intent.mode==="add"){
          const existing=current.find(x=>x.url===intent.url);
          if(existing){
            links=current;loaded=true;
            message=existing.title===intent.title?"Bu bağlantı zaten kayıtlı; yeni istek gönderilmedi.":"Bu adres farklı başlıkla kayıtlı; önce mevcut kaydı ayrı onayla kaldırın.";
            return;
          }
          if(uncertain.has(key))throw Error("Previous unknown");
          dispatched=true;
          const reply=await request("POST",base,{url:intent.url,title:intent.title});
          if(!only(reply,["link","created"])||typeof reply.created!=="boolean"||!goodLink(reply.link,roomId)||reply.link.url!==intent.url||reply.link.title!==intent.title)throw Error("Unverified create");
          const after=await readCatalog();
          if(!after.some(x=>same(x,reply.link)))throw Error("Missing readback");
          links=after;loaded=true;message=reply.created?"Bağlantı eklendi ve yeniden okumayla doğrulandı.":"Bağlantı kayıtlı; yeniden okumayla doğrulandı.";
          url.value="";title.value="";
        }else{
          const exact=current.find(x=>x.linkId===intent.link.linkId);
          if(!exact){
            links=current;loaded=true;message="Seçilen kayıt artık yok; yeni kaldırma isteği gönderilmedi.";return;
          }
          if(!same(exact,intent.link)||uncertain.has(key))throw Error("Stale remove");
          dispatched=true;
          const reply=await request("DELETE",base+"/"+encodeURIComponent(intent.link.linkId));
          if(!only(reply,["removed","linkId"])||typeof reply.removed!=="boolean"||reply.linkId!==intent.link.linkId)throw Error("Unverified delete");
          const after=await readCatalog();
          if(after.some(x=>x.linkId===intent.link.linkId))throw Error("Missing readback");
          links=after;loaded=true;message=reply.removed?"Seçilen bağlantının kaldırıldığı doğrulandı.":"Seçilen kayıt artık yok; yeniden okumayla doğrulandı.";
        }
      }catch{
        if(dispatched)markUnknown(key);
        loaded=false;links=[];
        message=dispatched?"İşlem sonucu doğrulanamadı; otomatik tekrar yapılmadı. Yeniden oku.":"Güncel kayıt veya yetki doğrulanamadı; değişiklik gönderilmedi. Yeniden oku.";
      }finally{
        writing=false;
        if(check()){clearConfirm();render();if(message)announce(message);refreshBtn.focus({preventScroll:true});}
        else updateControls();
      }
    }
    url.addEventListener("input",()=>{if(prepared)clearConfirm();});title.addEventListener("input",()=>{if(prepared)clearConfirm();});
    modal.addEventListener("cancel",e=>{if(writing&&!invalidated)e.preventDefault();});
    const guard=()=>{if(!scopeOk())stale();};
    document.addEventListener("change",guard);document.addEventListener("input",guard);
    const observer=new MutationObserver(guard);
    for(const id of ["identity-detail","room","workspace","screen"]) {const n=document.getElementById(id);if(n)observer.observe(n,{childList:true,subtree:id==="screen"});}
    modal.addEventListener("close",()=>{
      closed=true;controller?.abort();observer.disconnect();document.removeEventListener("change",guard);document.removeEventListener("input",guard);
      modal.remove();
      const target=opener?.isConnected&&opener.getClientRects().length&&!opener.matches(":disabled")?opener:menuOpener?.isConnected&&menuOpener.getClientRects().length?menuOpener:document.getElementById("screen");
      if(target&&(!document.activeElement||document.activeElement===document.body||document.activeElement===document.documentElement))target.focus({preventScroll:true});
    });
    document.body.append(modal);modal.showModal();closeBtn.focus();void refresh(false);
  }
  globalThis.UapRoomReferences=Object.freeze({open});
})();
