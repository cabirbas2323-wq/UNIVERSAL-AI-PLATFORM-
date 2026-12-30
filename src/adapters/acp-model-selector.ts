/** ACP v1 session selector metadata only. Not a claim about actual inference. */
const MAX_CONFIG_OPTIONS=128,MAX_SELECT_VALUES=256;
function record(value:unknown):value is Record<string,unknown>{
  return !!value&&typeof value==="object"&&!Array.isArray(value)&&
    (Object.getPrototypeOf(value)===Object.prototype||Object.getPrototypeOf(value)===null);
}
function bounded(value:unknown,max:number):value is string{
  return typeof value==="string"&&value.length>0&&value.length<=max&&value===value.trim()&&
    !/[\p{Cc}\p{Cs}\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(value);
}
/** Deliberately conservative subset of provider-defined IDs. Custom aliases
 * outside it stay unknown rather than reflecting paths, URLs or credentials. */
export function safeAcpModelSelectorId(value:unknown):value is string{
 return typeof value==="string"&&value.length<=96&&
   /^[A-Za-z][A-Za-z0-9]*(?:[._-][A-Za-z0-9]+)*$/.test(value)&&
   !/^(?:sk[-_]|pk[-_]|api[-_]?key|bearer|token[-_]|secret[-_]|password[-_]|uapg1_|uapd1_|AIza|gh[pousr]_|github_pat_|xox[baprs]-|eyJ|AKIA|ASIA|ya29)/i.test(value)&&
   !/^[A-Za-z0-9_-]{43}$/.test(value)&&!/[A-Za-z0-9]{24,}/.test(value);
}
/** One semantic model selector with one unique current option. Do not infer
 * from names, old models.currentModelId, mode/speed, or other metadata. */
export function projectAcpModelSelector(configOptions:unknown):string|null{
 try{
  if(!Array.isArray(configOptions)||configOptions.length>MAX_CONFIG_OPTIONS)return null;
  const ids=new Set<string>();let model:Record<string,unknown>|undefined;
  for(const row of configOptions){
    if(!record(row)||!bounded(row.id,128)||ids.has(row.id))return null;
    ids.add(row.id);
    if(row.category==="model"){if(model)return null;model=row;}
  }
  if(!model||model.type!=="select"||!bounded(model.name,256)||!safeAcpModelSelectorId(model.currentValue)||
     !Array.isArray(model.options)||!model.options.length||model.options.length>MAX_SELECT_VALUES)return null;
  const values=new Set<string>();
  const add=(option:unknown)=>{
    if(!record(option)||Object.hasOwn(option,"group")||!bounded(option.value,256)||!bounded(option.name,256)||
       values.size>=MAX_SELECT_VALUES||values.has(option.value))return false;
    values.add(option.value);return true;
  };
  const grouped=record(model.options[0])&&Object.hasOwn(model.options[0],"group");
  const groups=new Set<string>();
  for(const item of model.options){
    if(grouped){
      if(!record(item)||Object.hasOwn(item,"value")||!bounded(item.group,128)||groups.has(item.group)||
        !bounded(item.name,256)||!Array.isArray(item.options)||!item.options.length||item.options.length>MAX_SELECT_VALUES)return null;
      groups.add(item.group);
      for(const option of item.options)if(!add(option))return null;
    }else if(!add(item))return null;
  }
  return values.has(model.currentValue)?model.currentValue:null;
 }catch{return null;}
}
