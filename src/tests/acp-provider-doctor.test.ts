import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { getProviderCommand } from "../adapters/acp.js";

const scriptUrl=new URL("../../scripts/acp-provider-doctor.mjs",import.meta.url);
const script=fileURLToPath(scriptUrl);
type DoctorProvider={providerId:string;basename:string;status:string;candidates:string;invalidCandidateSeen:boolean;searchLimited:boolean};
type DoctorReport={source:string;verified:boolean;launchChecked:boolean;authenticationChecked:boolean;acpReadinessChecked:boolean;results:DoctorProvider[]};
type DoctorOptions={platform:string;pathValue?:string;alternatePathValue?:string;pathExt?:string;inspect?:(candidate:string,platform:string)=>string};
const {PROVIDERS,scanProviderCandidates,inspectExecutableCandidate}=await import(scriptUrl.href) as {
  PROVIDERS:readonly {providerId:string;basename:string}[];scanProviderCandidates:(options:DoctorOptions)=>DoctorReport;
  inspectExecutableCandidate:(candidate:string,platform:string)=>string;
};
const platform=process.platform==="win32"?"windows":"posix",ext=platform==="windows"?".cmd":"";
const nativeOptions=(pathValue:string):DoctorOptions=>({platform,pathValue,pathExt:".CMD;.EXE"});
const find=(report:DoctorReport,id:string)=>report.results.find(x=>x.providerId===id)!;
function folder(){return mkdtempSync(join(tmpdir(),"uap doctor private space "));}
function executable(path:string,body="not a real provider; never execute") {writeFileSync(path,body);chmodSync(path,0o755);}
function clean(root:string){rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:50});}

test("doctor fixed candidate names match allowlisted ACP launcher profiles and never claim readiness",()=>{
  assert.deepEqual(PROVIDERS.map(({providerId,basename})=>[providerId,basename]),["codex","claude","gemini","antigravity"].map(id=>[id,getProviderCommand(id).executable]));
  const result=scanProviderCandidates({platform:"posix",pathValue:"/synthetic",inspect:()=>"missing"});
  assert.deepEqual([result.verified,result.launchChecked,result.authenticationChecked,result.acpReadinessChecked],[false,false,false,false]);
  assert.equal(result.results.every(x=>x.status==="not_found"),true);
});

test("metadata checks regular executable candidate, invalid file/directory, and missing candidate in actual temp PATH with spaces",()=>{
  const root=folder();try{
    executable(join(root,"codex-acp"+ext));
    if(platform==="posix"){writeFileSync(join(root,"claude-agent-acp"),"not executable");chmodSync(join(root,"claude-agent-acp"),0o644);}
    else mkdirSync(join(root,"claude-agent-acp.cmd"));
    const result=scanProviderCandidates(nativeOptions(root));
    assert.equal(find(result,"codex").status,"candidate_present");
    assert.equal(find(result,"claude").status,"invalid_candidate");
    assert.equal(find(result,"gemini").status,"not_found");
    assert.ok(!JSON.stringify(result).includes(root));
  }finally{clean(root);}
});

test("duplicate text directories are deduplicated; distinct providers or invalid shadow candidates are ambiguous",()=>{
  const root=folder();try{
    const a=join(root,"first path"),b=join(root,"second path");mkdirSync(a);mkdirSync(b);
    executable(join(a,"codex-acp"+ext));executable(join(b,"codex-acp"+ext));
    assert.equal(find(scanProviderCandidates(nativeOptions(a+delimiter+a)),"codex").status,"candidate_present");
    const both=find(scanProviderCandidates(nativeOptions(a+delimiter+b)),"codex");assert.equal(both.status,"ambiguous");assert.equal(both.candidates,"multiple");
    mkdirSync(join(a,"gemini"+ext));executable(join(b,"gemini"+ext));
    const shadow=find(scanProviderCandidates(nativeOptions(a+delimiter+b)),"gemini");assert.equal(shadow.status,"ambiguous");assert.equal(shadow.invalidCandidateSeen,true);
  }finally{clean(root);}
});

test("relative, empty, oversized, drive-relative, network/device and conflicting PATH entries never become probe targets",()=>{
  const observed:string[]=[];const inspect=(candidate:string)=>{observed.push(candidate);return "missing";};
  const posix=scanProviderCandidates({platform:"posix",pathValue:":relative://server/share:/untrusted/../other:/trusted local",inspect});
  assert.deepEqual(observed.splice(0),["/trusted local/codex-acp","/trusted local/claude-agent-acp","/trusted local/gemini","/trusted local/agy"]);
  assert.ok(posix.results.every(x=>x.status==="indeterminate"));
  const windows=scanProviderCandidates({platform:"windows",pathValue:';C:relative;\\\\server\\share;\\\\?\\C:\\secret;C:\\NUL\\x;"C:\\Trusted path";C:\\Directory:ads;C:\\Unsafe\\..\\Other',pathExt:".CMD",inspect});
  assert.deepEqual(observed.splice(0),["C:\\Trusted path\\codex-acp.cmd","C:\\Trusted path\\claude-agent-acp.cmd","C:\\Trusted path\\gemini.cmd","C:\\Trusted path\\agy.cmd"]);
  assert.ok(windows.results.every(x=>x.status==="indeterminate"));
  const conflicting=scanProviderCandidates({platform:"windows",pathValue:"C:\\one",alternatePathValue:"C:\\two",pathExt:".CMD",inspect});
  assert.ok(conflicting.results.every(x=>x.status==="indeterminate"));assert.deepEqual(observed,[]);
  assert.ok(scanProviderCandidates({platform:"posix",pathValue:"/"+"x".repeat(33000),inspect}).results.every(x=>x.status==="indeterminate"));assert.deepEqual(observed,[]);
});

test("Windows PATHEXT simulation uses only conventional safe extensions in order, supports spaces and .cmd shims",()=>{
  const candidates:string[]=[];
  const result=scanProviderCandidates({platform:"windows",alternatePathValue:'"C:\\Program Files\\Synthetic";C:\\Program Files\\Synthetic',pathExt:".CMD;.EXE;.PS1;.cmd;.BAT",inspect:candidate=>{candidates.push(candidate);return candidate.endsWith("codex-acp.cmd")||candidate.endsWith("gemini.exe")||candidate.endsWith("agy.exe")?"candidate":"missing";}});
  assert.equal(find(result,"codex").status,"candidate_present");assert.equal(find(result,"gemini").status,"candidate_present");assert.equal(find(result,"claude").status,"not_found");
  assert.deepEqual(candidates.slice(0,3),["C:\\Program Files\\Synthetic\\codex-acp.cmd","C:\\Program Files\\Synthetic\\codex-acp.exe","C:\\Program Files\\Synthetic\\codex-acp.bat"]);
  assert.equal(find(result,"antigravity").status,"candidate_present");assert.equal(candidates.length,12);assert.ok(candidates.every(x=>!x.endsWith(".ps1")));
  const unusable=scanProviderCandidates({platform:"windows",pathValue:"C:\\fixture",pathExt:".JS;.PS1",inspect:()=>{throw Error("must not inspect");}});
  assert.ok(unusable.results.every(x=>x.status==="indeterminate"));
});

test("metadata exceptions and unrecognized statuses are sanitized and bounded",()=>{
  let probes=0;const secret="private metadata failure";
  const report=scanProviderCandidates({platform:"posix",pathValue:Array.from({length:150},(_,i)=>`/fixture${i}`).join(":"),inspect:()=>{probes++;throw new Error(secret);}});
  assert.equal(probes,128*4);assert.ok(report.results.every(x=>x.status==="indeterminate"));assert.doesNotMatch(JSON.stringify(report),/private metadata failure|fixture/);
  assert.ok(scanProviderCandidates({platform:"posix",pathValue:"/fixture",inspect:()=>"arbitrary"}).results.every(x=>x.status==="indeterminate"));
});

test("POSIX local npm-like symbolic link candidate is bounded; broken link and cycles cannot claim launchability",()=>{
  if(platform==="windows"){
    // Windows symlink creation may require privileges; exercise lexical rejection without them.
    assert.equal(inspectExecutableCandidate("\\\\server\\share\\codex-acp.cmd","windows"),"indeterminate");return;
  }
  const root=folder();try{
    const target=join(root,"target script");executable(target);symlinkSync("target script",join(root,"codex-acp"));
    symlinkSync("missing",join(root,"claude-agent-acp"));symlinkSync("gemini",join(root,"gemini"));
    const report=scanProviderCandidates(nativeOptions(root));
    assert.equal(find(report,"codex").status,"candidate_present");assert.equal(find(report,"claude").status,"invalid_candidate");assert.equal(find(report,"gemini").status,"indeterminate");
    assert.equal(report.launchChecked,false);
  }finally{clean(root);}
});

test("CLI is explicitly opt-in, safe to copy, and never runs fixture provider or reveals paths, credentials or arguments",()=>{
  const root=folder();try{
    const marker=join(root,"would-execute.marker");
    executable(join(root,"codex-acp"+ext),platform==="windows"?`@echo executed>"${marker}"\r\n`:`#!/bin/sh\nprintf executed > '${marker}'\n`);
    const env={PATH:root,PATHEXT:".CMD;.EXE",OPENAI_API_KEY:"synthetic-private-token",SystemRoot:process.env.SystemRoot};
    const denied=spawnSync(process.execPath,[script,"synthetic-private-argument"],{env,encoding:"utf8",timeout:5000});
    assert.equal(denied.status,2);assert.doesNotMatch(denied.stderr,/synthetic-private-argument/);assert.equal(existsSync(marker),false);
    const result=spawnSync(process.execPath,[script,"--trusted-local-path","--json"],{env,encoding:"utf8",timeout:5000});
    assert.equal(result.status,0);assert.equal(result.stderr,"");
    const report=JSON.parse(result.stdout) as DoctorReport;
    assert.equal(find(report,"codex").status,"candidate_present");assert.equal(report.verified,false);assert.equal(report.authenticationChecked,false);
    assert.ok(!result.stdout.includes(root));assert.doesNotMatch(result.stdout,/synthetic-private-token|would-execute/);assert.equal(existsSync(marker),false);
  }finally{clean(root);}
});
