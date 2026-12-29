/** Actual Git CLI creates only an owned disposable synthetic repo; the
 * inspector itself never spawns Git or reads configuration/working files. */
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtempSync,realpathSync,rmSync,mkdirSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {inspectLocalGitReadiness} from "../dist/local-git/readiness.js";
if(process.platform!=="linux")throw Error("Explicit Linux local Git metadata fixture only.");
const root=realpathSync(mkdtempSync(join(tmpdir(),"uap-real-git-fixture-"))),project=join(root,"synthetic-repo");
mkdirSync(project);
const env={PATH:process.env.PATH,HOME:root,GIT_CONFIG_NOSYSTEM:"1",GIT_CONFIG_GLOBAL:"/dev/null",GIT_TERMINAL_PROMPT:"0"};
function git(...args){
 const r=spawnSync("git",["-c","core.hooksPath=/dev/null","-c","user.name=UAP fixture","-c","user.email=fixture@example.invalid",...args],{cwd:project,env,encoding:"utf8",timeout:10000});
 assert.equal(r.status,0,"synthetic git fixture command failed");return r.stdout.trim();
}
try{
 git("init","--initial-branch=main");git("commit","--allow-empty","--no-gpg-sign","-m","synthetic fixture");
 const id=git("rev-parse","HEAD");git("tag","-a","fixture-v1","-m","synthetic tag");git("pack-refs","--all");
 const opt={workspaceRoot:root,projectDirectory:"synthetic-repo"};
 const redacted=inspectLocalGitReadiness(opt);
 assert.equal(redacted.status,"verified");assert.deepEqual(redacted.head,{kind:"branch",objectId:null});
 const read=inspectLocalGitReadiness({...opt,includeBranch:true});
 assert.equal(read.status,"verified");assert.deepEqual(read.head,{kind:"branch",ref:"refs/heads/main",objectId:id});
 assert.ok(!JSON.stringify(read).includes("fixture-v1"));
 git("checkout","--detach","HEAD");
 const detached=inspectLocalGitReadiness(opt);
 assert.equal(detached.status,"verified");assert.deepEqual(detached.head,{kind:"detached",objectId:id});
 console.log("PASS actual disposable local Git repository: redacted branch by default, packed branch alongside annotated tag, exact detached object ID; metadata only, no user data or network");
}finally{rmSync(root,{recursive:true,force:true});}
