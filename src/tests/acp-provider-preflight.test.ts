import assert from "node:assert/strict";
import { accessSync, constants, lstatSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import {
  createAcpProviderPreflight, type AcpCandidateMetadata, type AcpProviderPreflightHost,
  type AcpPreflightCandidate, type AcpPreflightProviderId, type AcpPreflightRequest,
} from "../sdk/index.js";
import { getProviderCommand, supportedProviderIds } from "../adapters/acp.js";
import { PlatformError } from "../platform/models.js";

const status = (code: number) => (error: unknown) => error instanceof PlatformError && error.statusCode === code;
const configuration = (overrides: Partial<AcpProviderPreflightHost> = {}): AcpProviderPreflightHost => ({
  metadataBoundary: "host-attested-local-allowlist",
  platform: "posix",
  authorize: () => true,
  inspectCandidate: () => "not_found",
  ...overrides,
});

test("host-owned preflight never probes implicitly; fixed provider basenames and guidance match launcher", () => {
  const seen: AcpPreflightCandidate[] = [];
  const authorization: string[] = [];
  const host = configuration({
    authorize: id => { authorization.push(id); return true; },
    inspectCandidate: candidate => { seen.push(candidate); return "not_found"; },
  });
  const preflight = createAcpProviderPreflight(host);
  assert.deepEqual(seen,[]);
  assert.deepEqual(authorization,[]);
  assert.deepEqual(Object.keys(preflight),["check"]);
  assert.ok(Object.isFrozen(preflight));
  const ids = supportedProviderIds() as AcpPreflightProviderId[];
  assert.deepEqual(ids,["antigravity","claude","codex","gemini"]);
  for (const providerId of ids) {
    const profile = getProviderCommand(providerId);
    const before: number = seen.length;
    const result = preflight.check({providerId});
    assert.deepEqual(seen.slice(before),[{providerId,basename:profile.executable}]);
    assert.ok(Object.isFrozen(seen.at(-1)));
    assert.deepEqual(result,{
      source:"host-attested-local-candidate-metadata", providerId, candidateStatus:"not_found",
      verified:false, launchChecked:false, authenticationChecked:false, installGuidance:profile.installHint,
    });
    assert.ok(Object.isFrozen(result));
  }
  assert.equal(authorization.length,8);
  // Mutating the initial configuration cannot change the captured host.
  (host as any).inspectCandidate = () => { throw Error("must not be called"); };
  const result = preflight.check({providerId:"codex"});
  assert.equal(result.candidateStatus,"not_found");
});

test("Antigravity is a separate fixed optional command, not a Gemini alias or argument input",()=>{
  const agy=getProviderCommand("antigravity");
  assert.equal(agy.executable,"agy");
  assert.deepEqual(agy.args,["acp"]);
  assert.match(agy.installHint,/usage terms permit this integration/);
  assert.deepEqual(getProviderCommand("gemini").args,["--acp"]);
  for(const id of ["agy", "agy acp", "antigravity --dangerous", "./agy", "antigravity;echo"]) {
    assert.throws(()=>getProviderCommand(id),status(400));
  }
  // The caller receives a detached copy of args rather than mutable registry state.
  (agy.args as string[]).push("unsupported");
  assert.deepEqual(getProviderCommand("antigravity").args,["acp"]);
});

test("explicit host metadata fixture uses real bounded lstat/access without executing or reading candidate contents", () => {
  // Only our own synthetic directory and names are inspected. This fixture
  // supplies the host local-boundary attestation, not the SDK itself.
  const dir = mkdtempSync(join(tmpdir(),"uap-provider-preflight-owned-"));
  try {
    // Deliberately not executable program content, despite allowed mode.
    writeFileSync(join(dir,"codex-acp"),"fixture only; not a provider", {mode:0o700});
    writeFileSync(join(dir,"claude-agent-acp.cmd"),"fixture only; not a provider", {mode:0o700});
    mkdirSync(join(dir,"gemini"));
    const calls: string[] = [];
    const inspectCandidate = ({basename}:AcpPreflightCandidate):AcpCandidateMetadata => {
      calls.push(basename);
      try {
        const file=join(dir,basename);
        const metadata=lstatSync(file);
        if(!metadata.isFile()||metadata.isSymbolicLink())return "indeterminate";
        accessSync(file,constants.X_OK);
        return "present";
      } catch(error) {
        return (error as NodeJS.ErrnoException).code==="ENOENT" ? "not_found":"indeterminate";
      }
    };
    const posix=createAcpProviderPreflight(configuration({inspectCandidate}));
    const windows=createAcpProviderPreflight(configuration({platform:"windows",inspectCandidate}));
    const present=posix.check({providerId:"codex"});
    assert.equal(present.candidateStatus,"candidate_present");
    assert.equal(present.verified,false);
    assert.equal(present.launchChecked,false);
    assert.equal(present.authenticationChecked,false);
    assert.equal(posix.check({providerId:"claude"}).candidateStatus,"not_found");
    assert.equal(posix.check({providerId:"gemini"}).candidateStatus,"indeterminate");
    assert.equal(windows.check({providerId:"claude"}).candidateStatus,"candidate_present");
    assert.deepEqual(calls,[
      "codex-acp","claude-agent-acp","gemini",
      "claude-agent-acp.com","claude-agent-acp.exe","claude-agent-acp.bat","claude-agent-acp.cmd",
    ]);
    assert.doesNotMatch(JSON.stringify(present),/uap-provider-preflight-owned|fixture only/);
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

test("preflight is confined to current host operator capability; denied or revoked access never returns metadata", () => {
  let role:"owner"|"editor"|"viewer"="viewer";
  let inspections=0;
  const preflight=createAcpProviderPreflight(configuration({
    platform:"windows",
    authorize:()=>role==="owner",
    inspectCandidate:()=>{inspections++;return "present";},
  }));
  assert.throws(()=>preflight.check({providerId:"codex"}),status(403));
  role="editor";
  assert.throws(()=>preflight.check({providerId:"codex"}),status(403));
  assert.equal(inspections,0);
  role="owner";
  assert.equal(preflight.check({providerId:"codex"}).candidateStatus,"candidate_present");
  assert.equal(inspections,1);

  const revoked=createAcpProviderPreflight(configuration({
    authorize:()=>role==="owner",
    inspectCandidate:()=>{role="viewer";return "present";},
  }));
  assert.throws(()=>revoked.check({providerId:"codex"}),status(403));
  const bad=createAcpProviderPreflight(configuration({
    authorize:()=>{throw Error("private /host/path secret-account");},
    inspectCandidate:()=>{throw Error("should never be called");},
  }));
  assert.throws(()=>bad.check({providerId:"gemini"}),error=>status(403)(error)&&
    !String(error).includes("secret-account")&&!String(error).includes("/host/path"));
  const truthy=createAcpProviderPreflight(configuration({authorize:(()=>1) as unknown as AcpProviderPreflightHost["authorize"]}));
  assert.throws(()=>truthy.check({providerId:"claude"}),status(403));
});

test("bounded conventional candidate order and uncertainty are explicit, errors and raw host returns never leak", () => {
  const seen: string[]=[];
  const windows=createAcpProviderPreflight(configuration({
    platform:"windows",
    inspectCandidate:({basename})=>{
      seen.push(basename);
      if(basename.endsWith(".com"))throw Error("private /some/path TOKEN");
      if(basename.endsWith(".exe"))return {secret:"private"} as unknown as AcpCandidateMetadata;
      return "not_found";
    },
  }));
  const uncertain=windows.check({providerId:"gemini"});
  assert.equal(uncertain.candidateStatus,"indeterminate");
  assert.deepEqual(seen,["gemini.com","gemini.exe","gemini.bat","gemini.cmd"]);
  assert.doesNotMatch(JSON.stringify(uncertain),/TOKEN|\/some\/path|private/);
  seen.length=0;
  const present=createAcpProviderPreflight(configuration({
    platform:"windows",
    inspectCandidate:({basename})=>{seen.push(basename);return basename.endsWith(".exe")?"present":"indeterminate";},
  }));
  assert.equal(present.check({providerId:"codex"}).candidateStatus,"candidate_present");
  assert.deepEqual(seen,["codex-acp.com","codex-acp.exe"]);
  seen.length=0;
  assert.equal(present.check({providerId:"antigravity"}).candidateStatus,"candidate_present");
  assert.deepEqual(seen,["agy.com","agy.exe"]);
  const absent=createAcpProviderPreflight(configuration({platform:"windows"}));
  assert.equal(absent.check({providerId:"claude"}).candidateStatus,"not_found");
  let touched=0;
  const thenable=Object.defineProperty({},"then",{get(){touched++;throw Error("not data");}});
  const malformed=createAcpProviderPreflight(configuration({inspectCandidate:()=>thenable as AcpCandidateMetadata}));
  assert.equal(malformed.check({providerId:"gemini"}).candidateStatus,"indeterminate");
  assert.equal(touched,0);
});

test("request/config only accept exact own-data fields; malformed IDs, arbitrary paths, identities, getters and proxies rejected before inspection", () => {
  let callbacks=0;
  const host=configuration({authorize:()=>{callbacks++;return true;},inspectCandidate:()=>{callbacks++;return "present";}});
  const preflight=createAcpProviderPreflight(host);
  for(const providerId of ["Codex","codex\n"," codex","codex ","","*","__proto__","constructor",
    "C:\\Users\\x\\codex.exe","\\\\server\\share\\gemini","/tmp/gemini","./gemini","../codex","gemini --acp",42,null]) {
    assert.throws(()=>preflight.check({providerId} as AcpPreflightRequest),status(400));
  }
  for(const request of [null, [], {}, {providerId:"codex",path:"/tmp/codex-acp"},
    {providerId:"codex",directory:"."},{providerId:"codex",actorId:"owner"},
    {providerId:"codex",candidate:"other-program"},{providerId:"codex",[Symbol("hidden")]:"secret"},
    Object.create({providerId:"codex"})]) {
    assert.throws(()=>preflight.check(request as AcpPreflightRequest),status(400));
  }
  let traps=0;
  const getter=Object.defineProperty({},"providerId",{enumerable:true,get(){traps++;return "codex";}});
  const proxy=new Proxy({providerId:"codex"},{ownKeys(){traps++;throw Error("trap");}});
  assert.throws(()=>preflight.check(getter as AcpPreflightRequest),status(400));
  assert.throws(()=>preflight.check(proxy as AcpPreflightRequest),status(400));
  const wrongHost = [
    {...host,metadataBoundary:false},
    {...host,platform:"remote"},
    {...host,directories:["./","\\\\server\\share","/tmp"]},
    {...host,authorize:async()=>true},
    {...host,inspectCandidate:async()=> "present"},
    Object.defineProperty({...host},"inspectCandidate",{enumerable:true,get(){traps++;return host.inspectCandidate;}}),
    new Proxy(host,{ownKeys(){traps++;throw Error("trap");}}),
  ];
  for(const config of wrongHost) {
    assert.throws(()=>createAcpProviderPreflight(config as unknown as AcpProviderPreflightHost),status(400));
  }
  assert.equal(traps,0);
  assert.equal(callbacks,0);
});

test("miswired synchronous callback returning rejected native promise fails closed without unhandled rejection", async () => {
  const invalidInspector=createAcpProviderPreflight(configuration({
    inspectCandidate:(()=>Promise.reject(Error("private metadata"))) as unknown as AcpProviderPreflightHost["inspectCandidate"],
  }));
  assert.equal(invalidInspector.check({providerId:"codex"}).candidateStatus,"indeterminate");
  const invalidAuthorize=createAcpProviderPreflight(configuration({
    authorize:(()=>Promise.reject(Error("private role"))) as unknown as AcpProviderPreflightHost["authorize"],
  }));
  assert.throws(()=>invalidAuthorize.check({providerId:"gemini"}),status(403));
  await new Promise(resolve=>setImmediate(resolve));
});
