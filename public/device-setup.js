import {createBrowserDeviceProofVault} from "/peer-sdk/device-proof-vault.js";
import {requestApprovedDeviceGrant,DeviceGrantClientError,requestDeviceEnrollmentInvite,DeviceEnrollmentInviteClientError} from "/peer-sdk/device-grant-client.js";
const $=id=>document.getElementById(id);
const vault=createBrowserDeviceProofVault();
let selected=null,identity=null,generation=0,controller=null,busy=false,grant=null,timer;
const uncertainEnrollment=new Set();
const status=text=>{$("device-status").textContent=text;};
function canonical(raw){
 try{const u=new URL(raw);return raw.length<=253&&u.protocol==="https:"&&u.origin===raw&&!u.username&&!u.password?raw:null;}catch{return null;}
}
function clearCode(){
 clearTimeout(timer);timer=undefined;grant=null;$("short-grant").value="";$("short-grant").type="password";$("show-grant").textContent="Kodu göster";
 $("grant-result").hidden=true;$("grant-expiry").textContent="";
}
function render(){
 const active=identity!==null&&selected!==null;
 $("public-device").hidden=!active;$("bind-device").hidden=!active||identity.deviceId!==null;
 $("grant-device").hidden=!active||identity.deviceId===null;$("forget-device").hidden=!active;
 $("public-identity").value=active?JSON.stringify({origin:identity.origin,spki:identity.spki,fingerprint:identity.fingerprint,deviceId:identity.deviceId}):"";
 $("bound-id").textContent=active&&identity.deviceId?"Yerel eşleşme: "+identity.deviceId+" (sunucu onayı imzalı istekle doğrulanır)":"";
 for(const id of ["read-device","create-device","bind-approved","redeem-invite","request-grant","forget-local"])$(id).disabled=busy;
 if(!active||identity.deviceId!==null||!$("approval-confirm").checked||!/^[a-f0-9]{32}$/.test($("approved-id").value))$("bind-approved").disabled=true;
 if(!active||identity.deviceId!==null||!$("enrollment-confirm").checked||
   !/^uapi1_[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test($("enrollment-invite").value)||
   uncertainEnrollment.has(selected))$("redeem-invite").disabled=true;
 $("enrollment-invite").disabled=busy;$("enrollment-confirm").disabled=busy;
 if(!active||identity.deviceId===null)$("request-grant").disabled=true;
 if(!active||!$("forget-confirm").checked)$("forget-local").disabled=true;
 $("copy-public").disabled=!active||identity.deviceId!==null||busy;
 $("copy-grant").disabled=!grant||busy;$("show-grant").disabled=!grant||busy;$("clear-grant").disabled=!grant;
}
function invalidate(){
 generation++;controller?.abort();controller=null;busy=false;selected=null;identity=null;clearCode();
 $("approved-id").value="";$("approval-confirm").checked=false;
 $("enrollment-invite").value="";$("enrollment-confirm").checked=false;$("forget-confirm").checked=false;$("public-copy-status").textContent="";render();
}
function pick(){
 const value=canonical($("device-origin").value);
 if(!value){status("Tam, geçerli, HTTPS signaling origin gerekir. Ağ isteği yapılmadı.");return null;}
 if(selected!==value){invalidate();selected=value;}
 return value;
}
async function run(work,failed){
 const origin=pick();if(busy||!origin)return;
 busy=true;const stamp=++generation;const abort=new AbortController();controller=abort;render();
 const current=()=>stamp===generation&&selected===origin&&!abort.signal.aborted;
 try{await work(origin,abort.signal,current);}
 catch(error){if(current())status(failed(error));}
 finally{if(stamp===generation){busy=false;controller=null;render();}}
}
$("device-origin").addEventListener("input",()=>{invalidate();status("Origin değişti. Yeniden yerel kaydı okuyun; ağ isteği gönderilmedi.");});
$("read-device").addEventListener("click",()=>void run(async(origin,_signal,current)=>{
 const result=await vault.read(origin);if(!current())return;identity=result;clearCode();
 status(identity?"Yerel kayıt okundu. Bu sonuç sunucu onayı değildir.":"Bu origin için yerel kayıt yok.");
},()=>"Yerel cihaz kaydı okunamadı."));
$("create-device").addEventListener("click",()=>void run(async(origin,_signal,current)=>{
 const before=await vault.read(origin);if(!current())return;
 if(before){identity=before;status("Bu origin için zaten anahtar var; mevcut kayıt değiştirilmedi.");return;}
 const result=await vault.create(origin);if(!current())return;identity=result;status("Yerel anahtar oluşturuldu. Yalnız açık bilgiyi güvenilir operatöre iletin.");
},()=>"Yerel anahtar oluşturulamadı; mevcut kayıt üzerine yazılmadı."));
$("enrollment-confirm").addEventListener("change",render);$("enrollment-invite").addEventListener("input",render);
$("approval-confirm").addEventListener("change",render);$("approved-id").addEventListener("input",render);$("forget-confirm").addEventListener("change",render);
$("bind-approved").addEventListener("click",()=>void run(async(origin,_signal,current)=>{
 if(!identity||identity.origin!==origin||identity.deviceId!==null||!$("approval-confirm").checked)throw Error("scope");
 const fp=identity.fingerprint,id=$("approved-id").value;
 const result=await vault.bind(origin,fp,id);if(!current())return;
 identity=result;$("approved-id").value="";$("approval-confirm").checked=false;
 $("enrollment-invite").value="";$("enrollment-confirm").checked=false;uncertainEnrollment.delete(origin);
 status("Cihaz kimliği yerel kayda eşleştirildi; henüz sunucu yetkisi doğrulanmadı.");
},()=>"Yerel eşleştirme reddedildi veya doğrulanamadı."));
$("redeem-invite").addEventListener("click",()=>void run(async(origin,signal,current)=>{
 if(!identity||identity.origin!==origin||identity.deviceId!==null||!$("enrollment-confirm").checked||uncertainEnrollment.has(origin))throw Error("scope");
 if (uncertainEnrollment.size>=16)throw Error("scope");
 const invitation=$("enrollment-invite").value, fingerprint=identity.fingerprint;
 $("enrollment-invite").value="";$("enrollment-confirm").checked=false;render();
 if(!/^uapi1_[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(invitation))throw Error("scope");
 // Fence before dispatch; a cancelled/lost response may still enroll the
 // key on the Worker. No automatic or repeated redemption in this page.
 uncertainEnrollment.add(origin);
 status("Parmak izinize bağlı davet doğrulanıyor…");
 let remote;
 try{remote=await requestDeviceEnrollmentInvite({origin,invitation,fingerprint,vault,signal});}
 catch(error){
   if(current()&&error instanceof DeviceEnrollmentInviteClientError&&error.reason!=="redeem_unverified")
     uncertainEnrollment.delete(origin);
   throw error;
 }
 if(!current())return;
 try{
   const bound=await vault.bind(origin,fingerprint,remote.deviceId);
   if(!current())return;
   identity=bound;uncertainEnrollment.delete(origin);
   status("Cihaz daveti sunucuda doğrulandı ve yerel anahtarla eşleştirildi. Henüz oda açılmadı; kısa kodu ayrıca isteyebilirsiniz.");
 }catch{if(current())status("Davet tüketilmiş olabilir ancak yerel eşleştirme doğrulanamadı. Operatörle cihaz kaydını kontrol edin; yeniden göndermeyin.");}
},error=>{
 if(error instanceof DeviceEnrollmentInviteClientError&&error.reason==="redeem_unverified")
   return "Cihaz daveti sonucu doğrulanamadı. Davet tekrar gönderilmedi; operatörle cihaz kaydını doğrulayın.";
 return "Davet doğrulanamadı veya yerel anahtar uygun değil. Kod gönderilmediyse işlemi yeniden değerlendirin.";
}));
$("request-grant").addEventListener("click",()=>void run(async(origin,signal,current)=>{
 if(!identity||identity.origin!==origin||!identity.deviceId)throw Error("scope");
 const info={origin,deviceId:identity.deviceId,fingerprint:identity.fingerprint};
 clearCode();status("İmzalı kısa oda kodu isteniyor…");
 const result=await requestApprovedDeviceGrant({...info,vault,signal});if(!current())return;
 grant=result;$("short-grant").value=result.grant;$("grant-result").hidden=false;
 $("grant-expiry").textContent="Son kullanım zamanı: "+new Date(result.expiresAt).toLocaleTimeString("tr");
 timer=setTimeout(()=>{if(grant===result){clearCode();render();status("Kısa kodun süresi doldu.");}},Math.max(0,result.expiresAt-Date.now()));
 status("Sunucudan kısa, tek kullanımlık oda kodu doğrulandı. Henüz oda açılmadı.");
},error=>{
 if(error instanceof DeviceGrantClientError&&error.reason==="grant_unverified")return "Kod isteği doğrulanamadı. Otomatik tekrar yok; olası kısa kod süre sonuna kadar bekleyin.";
 if(error instanceof DeviceGrantClientError&&error.reason==="challenge_unverified")return "Challenge doğrulanamadı. Kod istenmedi; olası challenge için 60 saniye bekleyin.";
 return "Cihaz yetkisi doğrulanamadı. Staging özelliği kapalı, origin/kimlik yanlış veya izin yok olabilir.";
}));
$("forget-local").addEventListener("click",()=>void run(async(origin,_signal,current)=>{
 if(!identity||identity.origin!==origin||!$("forget-confirm").checked)throw Error("scope");
 clearCode();const removed=await vault.forget(origin,identity.fingerprint);if(!current())return;
 identity=null;$("forget-confirm").checked=false;status(removed?"Yerel anahtar silindi. Sunucu tarafı otomatik iptal edilmedi; operatör ayrıca iptal etmelidir.":"Yerel kayıt artık yok; sunucu iptali doğrulanmadı.");
},()=>"Yerel silme doğrulanamadı; sunucu iptali yapılmadı."));
async function copy(id,report){
 const stamp=generation,value=$(id).value;
 try{await navigator.clipboard.writeText(value);if(stamp===generation)$(report).textContent="Panoya kopyalandı. Paylaşılan pano geçmişine dikkat edin.";}
 catch{if(stamp===generation){$(id).select();$(report).textContent="Pano kullanılamadı; yalnız seçili alanı elle kopyalayın.";}}
}
$("copy-public").addEventListener("click",()=>{if(identity&&identity.deviceId===null)void copy("public-identity","public-copy-status");});
$("copy-grant").addEventListener("click",()=>{if(grant&&grant.expiresAt>Date.now())void copy("short-grant","device-status");});
$("show-grant").addEventListener("click",()=>{if(!grant||grant.expiresAt<=Date.now())return;const show=$("short-grant").type==="password";$("short-grant").type=show?"text":"password";$("show-grant").textContent=show?"Kodu gizle":"Kodu göster";});
$("clear-grant").addEventListener("click",()=>{clearCode();render();status("Ekrandaki kısa kod temizlendi. Sunucu izni iptal edilmiş sayılmaz.");});
$("theme").addEventListener("click",()=>{const light=document.documentElement.classList.toggle("light");$("theme").textContent=light?"Koyu tema":"Açık tema";});
window.addEventListener("pagehide",invalidate);render();
