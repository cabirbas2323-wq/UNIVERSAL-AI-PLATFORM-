"""Disposable POSIX PTY test: profile init, two real loopback server runs.
Only synthetic records; token never printed by harness and only hash stored."""
import hashlib,json,os,pty,re,select,signal,subprocess,tempfile,time
from pathlib import Path
from urllib.request import Request,urlopen
from urllib.error import HTTPError

if os.name!="posix":raise SystemExit("POSIX disposable PTY fixture only; Windows not verified.")
root=Path(__file__).resolve().parent.parent
node=os.environ.get("UAP_NODE_FIXTURE","node")
with tempfile.TemporaryDirectory(prefix="uap-owner-profile-fixture-") as tmp:
    scratch=Path(tmp).resolve()
    profile=scratch/"Profile Ö synthetic"
    env={"PATH":os.environ.get("PATH",""),"HOME":str(scratch),"TMPDIR":str(scratch),"HOST":"127.0.0.1","PORT":"0"}
    master,slave=pty.openpty()
    proc=subprocess.Popen([node,str(root/"scripts/local-owner-profile.mjs"),"--init",str(profile)],cwd=scratch,env=env,stdin=slave,stdout=slave,stderr=slave,close_fds=True)
    os.close(slave)
    out=bytearray()
    try:
        deadline=time.monotonic()+15
        while time.monotonic()<deadline:
            if select.select([master],[],[],.2)[0]:
                try: data=os.read(master,4096)
                except OSError: break
                if not data:break
                out.extend(data)
                if len(out)>16000:raise RuntimeError("Fixture output exceeded bound")
            if proc.poll() is not None and not select.select([master],[],[],.1)[0]:break
        assert proc.wait(timeout=3)==0
        found=re.search(rb"(?m)^([A-Za-z0-9_-]{43})\r?$",out)
        assert found is not None
        token=found.group(1).decode("ascii")
        out[:]=b"\0"*len(out)
    finally:
        os.close(master)
        if proc.poll() is None:proc.kill();proc.wait()
    auth=profile/"owner-auth.json"
    raw=auth.read_text()
    assert json.loads(raw)==[{"actorId":"user_owner","sha256":hashlib.sha256(token.encode()).hexdigest()}]
    assert token not in raw
    db=profile/"workspace.sqlite"
    launch=[node,str(root/"scripts/launch-local.mjs"),"--profile",str(profile)]
    check=subprocess.run([*launch,"--check"],cwd=scratch,env=env,capture_output=True,timeout=20)
    assert check.returncode==0 and not db.exists() and token.encode() not in check.stdout+check.stderr
    def request(base,path,status,with_token=False,body=None):
        headers={}
        if with_token:headers["Authorization"]="Bearer "+token
        if body is not None:headers["Content-Type"]="application/json"
        req=Request(base+path,data=json.dumps(body).encode() if body is not None else None,headers=headers)
        try:
            with urlopen(req,timeout=5) as response:
                assert response.status==status
                return json.load(response)
        except HTTPError as err:
            assert err.code==status
            return None
    for step in (0,1):
        child=subprocess.Popen(launch,cwd=scratch,env=env,stdout=subprocess.PIPE,stderr=subprocess.STDOUT)
        log=bytearray()
        try:
            deadline=time.monotonic()+20
            port=None
            while time.monotonic()<deadline:
                if child.poll() is not None:raise RuntimeError("Profile server exited early")
                if select.select([child.stdout],[],[],.2)[0]:log.extend(os.read(child.stdout.fileno(),4096))
                if len(log)>20000:raise RuntimeError("Profile log exceeded bound")
                match=re.search(rb"listening on http://127\.0\.0\.1:(\d+)",log)
                if match:port=int(match.group(1));break
            assert port
            base=f"http://127.0.0.1:{port}"
            request(base,"/api/identity",401)
            assert request(base,"/api/identity",200,True)["actorId"]=="user_owner"
            if step==0:
                request(base,"/api/workspaces",201,True,{"name":"Synthetic Profile Persistence","workspaceId":"profile-fixture"})
                # Existing SQLite writer lease denies a second runtime on the same profile.
                competing=subprocess.run(launch,cwd=scratch,env=env,capture_output=True,timeout=15)
                assert competing.returncode!=0 and b"listening on" not in competing.stdout+competing.stderr
                assert token.encode() not in competing.stdout+competing.stderr
                assert request(base,"/api/identity",200,True)["actorId"]=="user_owner"
            else:assert any(x["workspaceId"]=="profile-fixture" for x in request(base,"/api/workspaces",200,True)["workspaces"])
            assert db.is_file() and token.encode() not in log
            child.send_signal(signal.SIGTERM)
            assert child.wait(timeout=10)==0
            log.extend(child.stdout.read());assert token.encode() not in log
        finally:
            if child.poll() is None:child.kill();child.wait()
            child.stdout.close()
    assert auth.read_text()==raw
    assert not (scratch/"data").exists()
    print("PASS new profile TTY one-time hash-only initialization, check no DB, loopback owner 401/200, actual SQLite persistence over restart, competing runtime denied, no token in launcher logs, no default data path")
