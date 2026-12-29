/** Offline smoke fixture copier, not a package installer or release builder.
 * Copy physical files first, then reconstruct only internal dependency aliases
 * in the disposable destination. No cpSync dereference, arbitrary source
 * expansion, package code execution or network. */
import { constants, copyFileSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, symlinkSync } from "node:fs";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";

const MAX_ENTRIES=100_000,MAX_BYTES=1024*1024*1024,MAX_DEPTH=128;
const categories=new Set(["SOURCE_SCOPE","DESTINATION_SCOPE","SOURCE_READ","DIRECTORY","FILE","LINK","LINK_SCOPE","LINK_CYCLE","VERIFY","LIMIT","SPECIAL_ENTRY","DEPENDENCY_MANIFEST","DEPENDENCY_ENTRY"]);
const errnos=new Set(["ENOENT","EACCES","EPERM","EBUSY","ENOTDIR","EISDIR","ENAMETOOLONG","EEXIST","EINVAL","ELOOP","ENOSPC","EXDEV","MODULE_NOT_FOUND","ERR_MODULE_NOT_FOUND","ERR_INVALID_PACKAGE_CONFIG"]);
function safeErrno(error){try{const code=error?.code;return errnos.has(code)?code:"OTHER";}catch{return "OTHER";}}
class PortableCopyError extends Error {
  constructor(category,error){super("portable fixture copy: "+(categories.has(category)?category:"OTHER")+(error===undefined?"":":"+safeErrno(error)));}
}
function fail(category,error){throw new PortableCopyError(category,error);}
function checked(category,action){try{return action();}catch(error){if(error instanceof PortableCopyError)throw error;return fail(category,error);}}
function inside(root,candidate) {
  const remainder=relative(root,candidate);
  return remainder===""||(!isAbsolute(remainder)&&remainder!==".."&&!remainder.startsWith(".."+sep));
}
function samePath(a,b){return relative(a,b)==="";}
function resolved(value,category){return checked(category,()=>realpathSync(value));}
function physicalFile(source,target,sourceSize){
  checked("FILE",()=>copyFileSync(source,target,constants.COPYFILE_EXCL));
  checked("VERIFY",()=>{const after=lstatSync(target);if(!after.isFile()||after.size!==sourceSize)fail("VERIFY");});
}

/** Destination must be a fresh child of an existing disposable directory.
 * The source root may resolve to a sibling inside its selected parent, but
 * traversal refuses every alias whose physical target escapes that root. */
export function copyPortableFixtureTree(source,destination){
  const physicalSourceParent=resolved(dirname(source),"SOURCE_READ");
  const physicalSource=resolved(source,"SOURCE_READ");
  if(!inside(physicalSourceParent,physicalSource)||samePath(physicalSourceParent,physicalSource))fail("SOURCE_SCOPE");
  const physicalDestinationParent=resolved(dirname(destination),"DESTINATION_SCOPE");
  const physicalDestination=join(physicalDestinationParent,basename(destination));
  if(inside(physicalSource,physicalDestination)||inside(physicalDestination,physicalSource))fail("DESTINATION_SCOPE");
  checked("DIRECTORY",()=>mkdirSync(physicalDestination));
  const destinationRoot=resolved(physicalDestination,"DESTINATION_SCOPE");
  if(!samePath(destinationRoot,physicalDestination))fail("DESTINATION_SCOPE");
  const aliases=[];
  let files=0,directories=1,entries=1,totalBytes=0,links=0;
  function count(bytes=0){
    entries++;totalBytes+=bytes;
    if(entries>MAX_ENTRIES||totalBytes>MAX_BYTES)fail("LIMIT");
  }
  function visit(folder,relativeFolder,depth){
    if(depth>MAX_DEPTH)fail("LIMIT");
    const names=checked("SOURCE_READ",()=>readdirSync(folder)).sort();
    for(const name of names){
      count();
      const logical=join(folder,name),rel=join(relativeFolder,name),target=join(destinationRoot,rel);
      const info=checked("SOURCE_READ",()=>lstatSync(logical));
      const physical=resolved(logical,"SOURCE_READ");
      if(!inside(physicalSource,physical))fail("LINK_SCOPE");
      // Junctions/reparse aliases can differ from ordinary path spelling on
      // Windows. Compare canonical physical path as well as lstat's type.
      if(info.isSymbolicLink()||!samePath(logical,physical)){
        const actual=checked("SOURCE_READ",()=>statSync(physical));
        if(!actual.isDirectory()&&!actual.isFile())fail("SPECIAL_ENTRY");
        if(actual.isDirectory()&&inside(physical,folder))fail("LINK_CYCLE");
        aliases.push({rel,physicalRel:relative(physicalSource,physical),directory:actual.isDirectory(),size:actual.size});
        links++;continue;
      }
      if(info.isDirectory()){
        checked("DIRECTORY",()=>mkdirSync(target));directories++;
        visit(physical,rel,depth+1);
      }else if(info.isFile()){
        totalBytes+=info.size;if(totalBytes>MAX_BYTES)fail("LIMIT");
        physicalFile(physical,target,info.size);files++;
      }else fail("SPECIAL_ENTRY");
    }
  }
  visit(physicalSource,"",0);
  // Preserve package-directory resolution through Bun's internal real path.
  // All alias targets now exist as copied physical entries; no link points
  // back to the installed source. Ordinary file links retain resolution
  // context too, except executable shims inside .bin (not used by launcher).
  for(const alias of aliases){
    const target=join(destinationRoot,alias.physicalRel),name=join(destinationRoot,alias.rel);
    const copiedTarget=resolved(target,"VERIFY");
    if(!inside(destinationRoot,copiedTarget)||!samePath(target,copiedTarget))fail("LINK_SCOPE");
    const shellShim=!alias.directory&&alias.rel.split(sep).includes(".bin");
    if(shellShim){
      totalBytes+=alias.size;if(totalBytes>MAX_BYTES)fail("LIMIT");
      physicalFile(copiedTarget,name,alias.size);
    }else{
      const kind=alias.directory?(process.platform==="win32"?"junction":"dir"):"file";
      const linkTarget=kind==="junction"?copiedTarget:relative(dirname(name),copiedTarget);
      checked("LINK",()=>symlinkSync(linkTarget,name,kind));
      const resolvedAlias=resolved(name,"VERIFY");
      if(!samePath(resolvedAlias,copiedTarget)||!inside(destinationRoot,resolvedAlias))fail("VERIFY");
    }
  }
  return Object.freeze({files,directories,links,bytes:totalBytes});
}

function digest(file){return createHash("sha256").update(readFileSync(file)).digest("hex");}
function inspectExpress(root){
  const physicalRoot=resolved(root,"DEPENDENCY_MANIFEST");
  const dependencies=resolved(join(root,"node_modules"),"DEPENDENCY_MANIFEST");
  const pkg=resolved(join(root,"node_modules","express"),"DEPENDENCY_MANIFEST");
  const manifest=resolved(join(root,"node_modules","express","package.json"),"DEPENDENCY_MANIFEST");
  if(!inside(physicalRoot,dependencies)||!inside(dependencies,pkg)||!inside(pkg,manifest))fail("DEPENDENCY_MANIFEST");
  checked("DEPENDENCY_MANIFEST",()=>{const s=statSync(manifest);if(!s.isFile()||s.size<=0)fail("DEPENDENCY_MANIFEST");});
  const manifestDigest=checked("DEPENDENCY_MANIFEST",()=>digest(manifest));
  const entry=checked("DEPENDENCY_ENTRY",()=>realpathSync(createRequire(join(root,"package.json")).resolve("express")));
  if(!inside(pkg,entry)||samePath(pkg,entry))fail("DEPENDENCY_ENTRY");
  return checked("DEPENDENCY_ENTRY",()=>{
    const s=statSync(entry);if(!s.isFile()||s.size<=0)fail("DEPENDENCY_ENTRY");
    return {manifestDigest,entryDigest:digest(entry),entryRelative:relative(pkg,entry)};
  });
}
/** Verify actual installed source package and copied manifest/entry bytes,
 * not a synthetic substitute. Require resolution is read-only; no import. */
export function verifyPortableExpress(sourceRoot,destinationRoot){
  const source=inspectExpress(sourceRoot),copied=inspectExpress(destinationRoot);
  if(source.manifestDigest!==copied.manifestDigest)fail("DEPENDENCY_MANIFEST");
  if(source.entryRelative!==copied.entryRelative||source.entryDigest!==copied.entryDigest)fail("DEPENDENCY_ENTRY");
}
