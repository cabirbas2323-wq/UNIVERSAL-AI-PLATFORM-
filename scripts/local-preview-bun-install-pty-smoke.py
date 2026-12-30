#!/usr/bin/env python3
"""Real isolated prebuilt wizard PTY + actual manifest verifier.
The executable named bun is a synthetic recorder; it never accesses a
network or installs real dependencies. Success creates a minimal fake
Express resolution entry solely for the actual read-only launcher check.
"""
import hashlib
import json
import os
import pty
import re
import select
import shutil
import signal
import subprocess
import sys
import tempfile
import time
from pathlib import Path

root=Path(__file__).resolve().parents[1]
node=Path(shutil.which(os.environ.get("NODE_BIN","node")) or os.environ.get("NODE_BIN","node")).resolve(strict=True)
menu="Seçim (1/2/3/4".encode()
main_menu="Seçim (1/2/3, iptal için q):".encode()
confirmation="Bu bağımlılık kurulumunu onaylıyor musunuz?".encode()
ready="Bağımlılık hazırlığı tamamlandı".encode()
readiness="Hazırlık salt okunur paket ve ayar ön kontrolü".encode()
postverify="Kurulum sonrası önizleme manifesti doğrulaması".encode()
firstverify="Aşama: Önizleme manifesti doğrulaması".encode()
listener=b"Universal AI Platform listening on"
secret_keys=["OPENAI_API_KEY","ANTHROPIC_API_KEY","UAP_MCP_HOST_BEARER","NPM_CONFIG_REGISTRY","BUN_INSTALL_CACHE_DIR_EXTERNAL","HTTP_PROXY"]
marker="private-synthetic-environment-marker"

class Session:
    def __init__(self,work,preview,path,extra=None):
        master,slave=pty.openpty()
        self.master=master
        env={"PATH":str(path)+os.pathsep+str(node.parent)+os.pathsep+"/usr/bin:/bin","HOME":str(work),"TMPDIR":str(work),"HOST":"127.0.0.1","PORT":"0",
             **{key:marker for key in secret_keys},"BUN_INSTALL_CACHE_DIR":marker}
        if extra: env.update(extra)
        self.proc=subprocess.Popen(["/bin/sh",str(preview/"Start-UAP-Setup.sh")],cwd=work,
            env=env,stdin=slave,stdout=slave,stderr=slave,close_fds=True,start_new_session=True)
        os.close(slave)
        self.buf=bytearray()
    def pump(self,timeout=.1):
        ready_fds,_,_=select.select([self.master],[],[],timeout)
        if ready_fds:
            try:self.buf.extend(os.read(self.master,4096))
            except OSError:pass
        assert len(self.buf)<=128*1024,"unexpected fixture output size"
    def wait(self,needle,timeout=15,count=1):
        until=time.monotonic()+timeout
        while self.buf.count(needle)<count:
            assert time.monotonic()<until,"expected isolated PTY stage missing: "+repr(self.buf[-300:])
            self.pump()
            if self.proc.poll() is not None:
                self.pump();assert needle in self.buf,"PTY closed before expected stage: "+repr(self.buf[-500:])
    def answer(self,needle,value):
        self.wait(needle);os.write(self.master,value.encode()+b"\n")
    def finish(self,code):
        until=time.monotonic()+20
        while self.proc.poll() is None:
            assert time.monotonic()<until,"PTY did not finish"
            self.pump()
        self.pump();assert self.proc.returncode==code,"unexpected PTY exit"
    def no_runtime(self):
        assert listener not in self.buf
        assert marker.encode() not in self.buf
        assert not re.search(rb"(?:^|\r?\n)[A-Za-z0-9_-]{43}\r?\n",self.buf),"unexpected token-looking line"
    def __enter__(self):return self
    def __exit__(self,*_):
        if self.proc.poll() is None:
            # Only this disposable PTY and its direct fixture child processes.
            try: children=Path(f"/proc/{self.proc.pid}/task/{self.proc.pid}/children").read_text().split()
            except OSError: children=[]
            for child in children:
                try: os.kill(int(child),signal.SIGTERM)
                except ProcessLookupError: pass
            try: self.proc.terminate();self.proc.wait(timeout=6)
            except subprocess.TimeoutExpired:
                for child in children:
                    try: os.kill(int(child),signal.SIGKILL)
                    except ProcessLookupError: pass
                self.proc.kill();self.proc.wait(timeout=4)
        os.close(self.master);self.buf[:]=b""

def fake_bun(work,mode):
    bin_dir=work/("bin-"+mode);bin_dir.mkdir()
    recorder=work/("record-"+mode+".json")
    script=bin_dir/"bun"
    # Explicit synthetic stand-in. Never use the real Bun binary in this test.
    script.write_text("#!"+sys.executable+"\n"+f"""
import json,os,signal,sys,time
from pathlib import Path
mode={mode!r}
record=Path({str(recorder)!r})
secret_keys={secret_keys!r}
if mode=="cancel":
    signal.signal(signal.SIGINT,lambda *_:sys.exit(0))
    signal.signal(signal.SIGTERM,lambda *_:sys.exit(0))
record.write_text(json.dumps({{"argv":sys.argv[1:],"cwd":os.getcwd(),"home":os.environ.get("HOME"),
    "cache":os.environ.get("BUN_INSTALL_CACHE_DIR"),"temp":os.environ.get("TMPDIR"),
    "xdg":os.environ.get("XDG_CONFIG_HOME"),"userinfo":os.environ.get("USERPROFILE"),
    "secret_keys_present":[key for key in secret_keys if key in os.environ],
    "package_override":os.environ.get("NPM_CONFIG_REGISTRY")}}))
assert sys.argv[1:]==["install","--frozen-lockfile"]
if mode=="cancel":
    while True:time.sleep(0.1)
if mode=="failure":
    Path("node_modules").mkdir()
    Path("node_modules/fixture-partial").write_text("deliberate incomplete fake install")
    sys.exit(41)
directory=Path("node_modules/express");directory.mkdir(parents=True)
(directory/"package.json").write_text(json.dumps({{"name":"express","version":"0.0.0-fixture","main":"index.cjs"}}))
(directory/"index.cjs").write_text("module.exports = {{}}; // metadata fixture only")
if mode=="tamper-post":
    path=Path("package.json");path.write_text(path.read_text()+"\\n")
""",encoding="utf-8")
    script.chmod(0o700)
    return bin_dir,recorder

with tempfile.TemporaryDirectory(prefix="uap-preview-bun-pty-") as scratch:
    work=Path(scratch).resolve()
    master=work/"verified preview master"
    staged=subprocess.run([str(node),str(root/"scripts/stage-local-preview.mjs"),"--output",str(master)],
        cwd=root,env={"PATH":os.environ.get("PATH",""),"HOME":scratch,"TMPDIR":scratch},
        stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=120)
    assert staged.returncode==0,"actual isolated prebuilt staging failed"
    assert (master/"PREVIEW-MANIFEST.json").is_file() and not (master/"node_modules").exists()
    def clone(name,parent=work):
        out=parent/name;shutil.copytree(master,out);return out
    def no_side_effects(preview,recorder=None):
        if recorder:assert not recorder.exists(),"unexpected fake install subprocess"
        assert not (preview/"node_modules").exists()
        assert not list(preview.rglob("owner-auth.json"))
        assert not list(preview.rglob("workspace.sqlite"))
    def assert_record(preview,recorder):
        data=json.loads(recorder.read_text())
        assert data["argv"]==["install","--frozen-lockfile"]
        assert data["cwd"]==str(preview.resolve())
        assert data["secret_keys_present"]==[] and data["package_override"] is None
        temporary=Path(data["home"])
        assert temporary.parent==work and temporary.name.startswith("uap-preview-bun-")
        assert data["temp"]==data["home"]==data["xdg"]==data["userinfo"]
        assert data["cache"]==str(temporary/"cache")
        assert not temporary.exists(),"disposable cache not cleaned"
        assert not list(preview.rglob("owner-auth.json")) and not list(preview.rglob("workspace.sqlite"))

    denied=clone("declined")
    command,record=fake_bun(work,"decline")
    initial_hash=hashlib.sha256((denied/"PREVIEW-MANIFEST.json").read_bytes()).hexdigest()
    before_work=sorted(p.name for p in work.iterdir());before_root=sorted(p.name for p in denied.iterdir())
    with Session(work,denied,command) as x:
        x.answer(menu,"4");x.wait(confirmation)
        assert b"bun install --frozen-lockfile" in x.buf
        assert str(command/"bun").encode() in x.buf and str(denied).encode() in x.buf
        assert firstverify not in x.buf and not record.exists()
        x.answer(confirmation,"hayır");x.finish(0);x.no_runtime()
        assert firstverify not in x.buf
    no_side_effects(denied,record)
    assert sorted(p.name for p in work.iterdir())==before_work and sorted(p.name for p in denied.iterdir())==before_root
    assert hashlib.sha256((denied/"PREVIEW-MANIFEST.json").read_bytes()).hexdigest()==initial_hash
    print("PASS real PTY explicit decline: no verify/install subprocess, writes, profile/token/runtime")

    missing=clone("missing-bun");empty=work/"empty PATH";empty.mkdir()
    with Session(work,missing,empty) as x:
        x.answer(menu,"4");x.finish(1);x.no_runtime()
        assert "Bun PATH içinde bulunamadı".encode() in x.buf
        assert firstverify not in x.buf
    no_side_effects(missing)
    print("PASS missing Bun actionable, no download/npm fallback or verification/install")

    bad=clone("tampered-listed-file")
    (bad/"public/dashboard.js").write_bytes((bad/"public/dashboard.js").read_bytes()+b"\n// synthetic tamper")
    command,record=fake_bun(work,"verify")
    with Session(work,bad,command) as x:
        x.answer(menu,"4");x.answer(confirmation,"evet");x.finish(1);x.no_runtime()
        assert firstverify in x.buf and b"UAP-PREVIEW:FILE_HASH" in x.buf
        assert readiness not in x.buf
    no_side_effects(bad,record)
    print("PASS actual pinned manifest verifier rejects changed file; fake Bun never invoked")

    command,record=fake_bun(work,"config")
    for kind in ["root-config","symlink-modules","ancestor-config","changed-lock"]:
        if kind=="ancestor-config":
            parent=work/"configured-parent";parent.mkdir()
            (parent/"package.json").write_bytes(b'{"private":true,"workspaces":["*"]}')
            preview=clone(kind,parent)
        else:preview=clone(kind)
        sentinel=work/"untouched-sentinel";sentinel.mkdir(exist_ok=True)
        if kind=="root-config":(preview/".npmrc").write_text("registry=https://invalid.fixture")
        if kind=="symlink-modules":(preview/"node_modules").symlink_to(sentinel,target_is_directory=True)
        if kind=="changed-lock":(preview/"bun.lock").write_bytes((preview/"bun.lock").read_bytes()+b"\n")
        with Session(work,preview,command) as x:
            x.answer(menu,"4");x.finish(1);x.no_runtime()
            assert "Önizleme temiz".encode() in x.buf and confirmation not in x.buf and firstverify not in x.buf
        assert not record.exists()
        assert not list(sentinel.iterdir())
    print("PASS root config/symlink/ancestor project/lock changes refused before subprocess")

    failed=clone("failed-install");command,record=fake_bun(work,"failure")
    with Session(work,failed,command) as x:
        x.answer(menu,"4");x.answer(confirmation,"evet");x.finish(1);x.no_runtime()
        assert firstverify in x.buf and postverify not in x.buf and readiness not in x.buf
        assert "otomatik tekrar yok".encode() in x.buf
    assert_record(failed,record)
    assert (failed/"node_modules/fixture-partial").is_file(),"partial dependency data must not be deleted/retried"
    print("PASS failed fake Bun exact argv/CWD/filtered env, partial file retained and no readiness/launch")

    postbad=clone("post-install-tamper");command,record=fake_bun(work,"tamper-post")
    with Session(work,postbad,command) as x:
        x.answer(menu,"4");x.answer(confirmation,"evet");x.finish(1);x.no_runtime()
        assert postverify in x.buf and b"UAP-PREVIEW:FILE_HASH" in x.buf and readiness not in x.buf
    assert_record(postbad,record)
    print("PASS post-install actual pinned manifest recheck rejects altered package before readiness")

    success=clone("successful synthetic preparation");command,record=fake_bun(work,"success")
    with Session(work,success,command) as x:
        x.answer(menu,"4");x.answer(confirmation,"evet");x.wait(main_menu);x.answer(main_menu,"q");x.finish(0);x.no_runtime()
        assert firstverify in x.buf and postverify in x.buf and readiness in x.buf and ready in x.buf
        assert "bu menüden başlatma seçebilirsiniz".encode() in x.buf
        assert x.buf.count(menu)==1 and x.buf.count(main_menu)==1,"same PTY must return to the main menu without the install option"
    assert_record(success,record)
    assert (success/"node_modules/express/index.cjs").is_file()
    print("PASS actual verifier + real read-only launcher readiness with synthetic resolution entry; no real dependencies/network/profile/token/server")

    incompatible=clone("incompatible-readiness");command,record=fake_bun(work,"incompatible")
    with Session(work,incompatible,command,{"UAP_STORAGE":"memory"}) as x:
        x.answer(menu,"4");x.answer(confirmation,"evet");x.finish(1);x.no_runtime()
        assert readiness in x.buf and ready not in x.buf
    assert_record(incompatible,record)
    print("PASS successful fake install but incompatible real readiness: no auto-launch/profile")

    cancelled=clone("cancelled-install");command,record=fake_bun(work,"cancel")
    with Session(work,cancelled,command) as x:
        x.answer(menu,"4");x.answer(confirmation,"evet")
        deadline=time.monotonic()+15
        while not record.exists():
            assert time.monotonic()<deadline,"fake Bun did not start";x.pump()
        # Child exits zero on SIGINT; latch must still forbid next steps.
        os.kill(x.proc.pid,signal.SIGINT);x.finish(1);x.no_runtime()
        assert readiness not in x.buf and postverify not in x.buf and ready not in x.buf
    assert_record(cancelled,record);assert not (cancelled/"node_modules").exists()
    print("PASS explicit in-flight Ctrl+C to fake Bun process group, zero exit never advances")
