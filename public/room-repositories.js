/* Local room-shared GitHub link metadata. No repository fetch, authentication,
 * clone, redirect, file access or automatic navigation. */
(() => {
  "use strict";
  const roles=new Set(["owner","editor","viewer"]), kinds=new Set(["repo","fork"]);
  const linkId=v=>typeof v==="string"&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
  const safeId=v=>typeof v==="string"&&/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(v);
  const obj=v=>v!==null&&typeof v==="object"&&!Array.isArray(v);
  const only=(v,keys)=>obj(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
  const iso=v=>typeof v==="string"&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
  function canonical(v){
    if(typeof v!=="string"||v.length>159)return null;
    const m=/^https:\/\/github\.com\/([A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?)\/([A-Za-z0-9_.-]{1,100})$/.exec(v);
    if(!m||m[0]!==v||m[1].includes("--")||m[2]==="."||m[2]===".."||/\.git$/i.test(m[2]))return null;
    return "https://github.com/"+m[1].toLowerCase()+"/"+m[2].toLowerCase();
  }
  function goodLink(v,roomId){
    return only(v,["linkId","roomId","url","kind","createdAt","verified"])&&linkId(v.linkId)&&v.roomId===roomId&&typeof v.url==="string"&&canonical(v.url)===v.url&&kinds.has(v.kind)&&iso(v.createdAt)&&v.verified===false;
  }
  function catalog(v,roomId){
    if(!only(v,["links"])||!Array.isArray(v.links)||v.links.length>32||!v.links.every(x=>goodLink(x,roomId))||
       new Set(v.links.map(x=>x.url)).size!==v.links.length||new Set(v.links.map(x=>x.linkId)).size!==v.links.length)throw Error("Invalid room repository catalog");
    return v.links.map(x=>({...x}));
  }
  const same=(a,b)=>a&&b&&["linkId","roomId","url","kind","createdAt","verified"].every(k=>a[k]===b[k]);
  const kindText=k=>k==="fork"?"Fork (beyan)":"Repo (beyan)";
  const el=(tag,value="",cls="")=>{const n=document.createElement(tag);n.textContent=value;if(cls)n.className=cls;return n;};
  const button=(label,fn,cls="")=>{const n=el("button",label,cls);n.type="button";n.addEventListener("click",fn);return n;};
  const field=(label,control)=>{const n=el("label",label);n.append(control);return n;};
  const uncertain=new Set(); // page-only; no link IDs/URLs persisted
  function markUnknown(key){uncertain.add(key);if(uncertain.size>32)uncertain.delete(uncertain.values().next().value);}

  function open({api,scope,initialKind="repo",containsCredential=()=>false}){
    const start=scope();
    if(!start||!safeId(start.roomId)||!safeId(start.workspaceId)||!safeId(start.actorId)||!roles.has(start.role)||!roles.has(start.workspaceRole)||typeof start.stamp!=="string"||document.querySelector("dialog[open]"))return;
    const roomId=start.roomId,base="/api/rooms/"+encodeURIComponent(roomId)+"/repositories";
    const key=JSON.stringify([start.actorId,roomId,start.stamp]);
    const owner=start.role==="owner"&&["owner","editor"].includes(start.workspaceRole);
    const opener=document.activeElement;
    const menuOpener=opener?.closest?.("details.menu")?.querySelector("summary");
    const modal=el("dialog","","admin room-repository-admin");modal.setAttribute("aria-label","Oda repo ve fork bağlantıları");
    const heading=el("h2","Oda repo ve fork bağlantıları");
    const roomName=typeof start.roomName==="string"?start.roomName.slice(0,128).replace(/[\p{Cc}\p{Cf}]/gu,"�"):"Seçilen oda";
    const info=el("p", "Oda: "+roomName+". Bu kayıt yalnız seçilen yerel odanın mevcut üyelerine görünür. GitHub hesabına bağlanmaz, repo açmaz veya kod çekmez.","small");
    const feedback=el("p","Bağlantılar yükleniyor…","notice");feedback.setAttribute("role","status");feedback.setAttribute("aria-live","polite");feedback.setAttribute("aria-atomic","true");
    const list=el("section","","stack");list.setAttribute("aria-label","Odadaki repo ve fork kayıtları");
    const search=el("input");search.type="search";search.maxLength=160;search.autocomplete="off";search.setAttribute("aria-label","Repo ve fork kayıtlarında ara");search.placeholder="Adres içinde ara";
    const kindFilter=el("select");kindFilter.setAttribute("aria-label","Repo veya fork türüne göre filtrele");
    kindFilter.append(new Option("Tüm türler","all"),new Option("Repo","repo"),new Option("Fork","fork"));
    const resultCount=el("p","","small");resultCount.setAttribute("role","status");resultCount.setAttribute("aria-live","polite");
    const pageInfo=el("span","","small");
    let pageIndex=0;
    const pagePrev=button("Önceki kayıtlar",()=>{if(pageIndex>0){pageIndex--;render();}});
    const pageNext=button("Sonraki kayıtlar",()=>{pageIndex++;render();});
    const pageNav=el("div","","line");pageNav.append(pagePrev,pageInfo,pageNext);
    const catalogTools=el("div","","resource-catalog-controls");catalogTools.append(field("Repo veya fork ara",search),field("Tür",kindFilter),resultCount,pageNav);
    catalogTools.hidden=true;
    const form=el("fieldset","","stack");form.hidden=!owner;form.append(el("legend","Odaya bağlantı ekle"));
    const url=el("input");url.type="url";url.maxLength=159;url.autocomplete="off";url.spellcheck=false;url.placeholder="https://github.com/kullanici/depo";
    const kind=el("select");kind.append(new Option("Repo (beyan)","repo"),new Option("Fork (beyan)","fork"));kind.value=kinds.has(initialKind)?initialKind:"repo";
    const add=button("Bağlantıyı incele",prepareAdd,"primary");
    form.append(field("GitHub depo adresi",url),field("Bağlantı türü",kind),el("p","Token, özel dosya yolu veya sorgu parametresi eklemeyin.","small"),add);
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
      url.disabled=kind.disabled=add.disabled=locked||!owner;
      search.disabled=kindFilter.disabled=pagePrev.disabled=pageNext.disabled=locked;
      refreshBtn.disabled=closed||invalidated||reading||writing;closeBtn.disabled=writing&&!invalidated;
      if(confirmBtn)confirmBtn.disabled=locked||!owner;if(cancelBtn)cancelBtn.disabled=writing;
      for(const n of list.querySelectorAll("button"))n.disabled=locked||!owner;
    }
    function render(){
      if(!check())return;
      list.replaceChildren();
      catalogTools.hidden=!loaded;
      if(!loaded){updateControls();return;}
      const query=search.value.trim().toLocaleLowerCase("tr");
      const matching=links.filter(link=>(kindFilter.value==="all"||link.kind===kindFilter.value)&&
        (!query||link.url.toLocaleLowerCase("tr").includes(query)));
      const pageSize=10;
      pageIndex=Math.max(0,Math.min(pageIndex,Math.ceil(matching.length/pageSize)-1));
      const shown=matching.slice(pageIndex*pageSize,(pageIndex+1)*pageSize);
      resultCount.textContent=links.length?links.length+" kayıt · "+matching.length+" eşleşme":"Henüz repo veya fork kaydı yok.";
      pageInfo.textContent=matching.length?(pageIndex*pageSize+1)+"–"+Math.min((pageIndex+1)*pageSize,matching.length)+" / "+matching.length:"0 eşleşme";
      pagePrev.disabled=reading||writing||pageIndex===0;pageNext.disabled=reading||writing||(pageIndex+1)*pageSize>=matching.length;
      if(!links.length)list.append(el("p","Henüz bağlantı kaydı yok. Yetkiniz varsa bu penceredeki formdan açık onayla ekleyin.","small"));
      else if(!matching.length)list.append(el("p","Bu aramada eşleşen kayıt yok. Arama metnini veya tür filtresini değiştirin.","small"));
      for(const link of shown){
        const row=el("div","","repository-link-row");
        const text=el("div","","stack");
        const value=el("span",link.url,"repository-url");value.tabIndex=0;
        text.append(el("strong",kindText(link.kind)+" · doğrulanmadı"),value);
        row.append(text);
        if(owner)row.append(button("Bağlantıyı kaldır",()=>prepareRemove(link),"danger"));
        list.append(row);
      }
      updateControls();
    }
    search.addEventListener("input",()=>{pageIndex=0;render();});
    kindFilter.addEventListener("change",()=>{pageIndex=0;render();});
    async function request(method,path,body){
      if(!check())throw Error("Stale scope");
      const current=new AbortController();controller=current;
      const timer=setTimeout(()=>current.abort(),8_000);
      try{
        const result=await api(method,path,body,{signal:current.signal});
        if(!check())throw Error("Stale scope");
        return result;
      }finally{clearTimeout(timer);if(controller===current)controller=null;}
    }
    async function verifyAuthority(){
      try{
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
      if(result.some(x=>containsCredential(x.url)))throw Error("Private credential echo");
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
      confirmation.append(el("p",message),el("p",intent.url,"repository-url"));
      confirmBtn=button(intent.mode==="add"?"Odayla paylaşmayı onayla":"Bağlantıyı kaldırmayı onayla",()=>void commit(intent),intent.mode==="add"?"primary":"danger");
      cancelBtn=button("Vazgeç",()=>{clearConfirm();announce("İşlem iptal edildi; değişiklik gönderilmedi.");add.focus({preventScroll:true});});
      confirmation.append(confirmBtn,cancelBtn);confirmation.hidden=false;confirmBtn.focus();
    }
    function prepareAdd(){
      if(!check()||!loaded||!owner||reading||writing)return;
      const normalized=canonical(url.value);
      if(!normalized||containsCredential(normalized)||!kinds.has(kind.value)){clearConfirm();announce("Yalnızca https://github.com/kullanici/depo biçimindeki temiz GitHub adresi kabul edilir.");return;}
      present(Object.freeze({mode:"add",url:normalized,kind:kind.value}),kindText(kind.value)+": bu adres odanın üyeleriyle metadata olarak paylaşılacak. Kod veya dosya paylaşılmaz.");
    }
    function prepareRemove(link){
      if(!links.some(x=>same(x,link)))return;
      present(Object.freeze({mode:"remove",url:link.url,link:{...link}}),"Yalnızca seçilen kayıt kaldırılacak; gerçek GitHub deposu veya başka kullanıcının dosyası değişmez.");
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
            message=existing.kind===intent.kind?"Bu bağlantı zaten kayıtlı; yeni istek gönderilmedi.":"Bu adres farklı türde kayıtlı; önce mevcut kaydı ayrı onayla kaldırın.";
            return;
          }
          if(uncertain.has(key))throw Error("Previous unknown");
          dispatched=true;
          const reply=await request("POST",base,{url:intent.url,kind:intent.kind});
          if(!only(reply,["link","created"])||typeof reply.created!=="boolean"||!goodLink(reply.link,roomId)||reply.link.url!==intent.url||reply.link.kind!==intent.kind)throw Error("Unverified create");
          const after=await readCatalog();
          if(!after.some(x=>same(x,reply.link)))throw Error("Missing readback");
          links=after;loaded=true;message=reply.created?"Bağlantı eklendi ve yeniden okumayla doğrulandı.":"Bağlantı kayıtlı; yeniden okumayla doğrulandı.";
          url.value="";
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
    url.addEventListener("input",()=>{if(prepared)clearConfirm();});kind.addEventListener("change",()=>{if(prepared)clearConfirm();});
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
  globalThis.UapRoomRepositories=Object.freeze({open});
})();
