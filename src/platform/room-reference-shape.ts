/** Pure shared syntactic validation. No URL request, DNS, or public-status attestation. */
export const ROOM_REFERENCE_LIMIT=32;
export const GLOBAL_REFERENCE_LIMIT=256;
export const MAX_REFERENCE_URL=1024;
export const MAX_REFERENCE_TITLE_BYTES=480;
const deniedSuffix=new Set(["localhost","local","localdomain","internal","lan","home","corp","test","invalid","example","onion","arpa","alt","intranet","private"]);
const deniedDomains=["nip.io","sslip.io","xip.io","lvh.me","localtest.me"];
const linkId=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export function validReferenceId(value:unknown):value is string {
  return typeof value==="string"&&value.length===36&&linkId.test(value);
}
export function canonicalPublicReferenceUrl(raw:unknown):string|null{
  if(typeof raw!=="string"||raw.length>MAX_REFERENCE_URL)return null;
  const match=/^https:\/\/([A-Za-z0-9.-]+)(\/[A-Za-z0-9._~/-]*)?$/.exec(raw);
  if(!match||match[0]!==raw)return null;
  const host=match[1].toLowerCase(),labels=host.split("."),tld=labels.at(-1)!;
  if(host.length>253||labels.length<2||!(/^[a-z]{2,63}$/).test(tld)||deniedSuffix.has(tld)||
     labels.some(label=>!(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/).test(label)||label.startsWith("xn--")||label==="localhost")||
     deniedDomains.some(domain=>host===domain||host.endsWith("."+domain)))return null;
  const path=match[2]??"/";
  if(path.includes("//")||path.split("/").some(segment=>segment==="."||segment===".."))return null;
  const result="https://"+host+path;
  return result.length<=MAX_REFERENCE_URL?result:null;
}
export function canonicalReferenceTitle(value:unknown):string|null{
  if(typeof value!=="string"||value.length>240)return null;
  const clean=value.normalize("NFC").trim();
  if(!clean||Array.from(clean).length>120||new TextEncoder().encode(clean).length>MAX_REFERENCE_TITLE_BYTES||
     /[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(value))return null;
  return clean;
}
export function canonicalReferenceDate(value:unknown):value is string{
  if(typeof value!=="string"||value.length!==24)return false;
  const t=Date.parse(value);return Number.isFinite(t)&&new Date(t).toISOString()===value;
}
