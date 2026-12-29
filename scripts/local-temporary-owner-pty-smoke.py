"""Disposable POSIX PTY smoke. Never print or persist the generated token."""
import json, os, pty, re, select, signal, subprocess, sys, tempfile, time
from pathlib import Path
from urllib.request import Request, urlopen
from urllib.error import HTTPError

if os.name != "posix":
    raise SystemExit("POSIX disposable PTY fixture only; native Windows not verified.")
root = Path(__file__).resolve().parent.parent
node = os.environ.get("UAP_NODE_FIXTURE", "node")
with tempfile.TemporaryDirectory(prefix="uap-temporary-owner-") as scratch:
    master, slave = pty.openpty()
    child = None
    try:
        env = {"PATH": os.environ.get("PATH", ""), "HOME": scratch, "TMPDIR": scratch, "HOST": "127.0.0.1", "PORT": "0"}
        command = ["sh", str(root/"Start-UAP-Preview.sh")] if os.environ.get("UAP_TEMP_OWNER_WRAPPER") == "1" else [node, str(root/"scripts"/"launch-local.mjs"), "--temporary-owner"]
        child = subprocess.Popen(command, cwd=scratch,
                                 env=env, stdin=slave, stdout=slave, stderr=slave, close_fds=True)
        os.close(slave); slave = None
        output = bytearray()
        end = time.monotonic() + 20
        token = port = None
        while time.monotonic() < end:
            if child.poll() is not None: raise RuntimeError("Fixture server exited early.")
            if select.select([master], [], [], .2)[0]:
                output.extend(os.read(master, 4096))
            if len(output) > 20000: raise RuntimeError("Fixture output exceeded bound.")
            found = re.search(rb"(?m)^([A-Za-z0-9_-]{43})\r?$", output)
            listening = re.search(rb"listening on http://127\.0\.0\.1:(\d+)", output)
            if found and listening: token = found.group(1).decode("ascii"); port = int(listening.group(1)); break
        if not token or not port: raise RuntimeError("Fixture token or listener not observed.")
        url=f"http://127.0.0.1:{port}/api/identity"
        try:
            urlopen(url, timeout=4)
            raise RuntimeError("Anonymous identity was unexpectedly accepted.")
        except HTTPError as error:
            if error.code != 401: raise RuntimeError("Anonymous identity did not return expected 401.")
        with urlopen(Request(url,headers={"Authorization":"Bearer "+token}),timeout=4) as response:
            data=json.load(response)
        assert data["mode"]=="local-bearer" and data["actorId"]=="user_owner"
        assert not (Path(scratch)/"data").exists()
        output[:] = b"\0"*len(output); token = None
        child.send_signal(signal.SIGTERM);child.wait(timeout=8)
        assert child.returncode==0
        print("PASS disposable PTY temporary owner, anonymous 401, actual bearer owner read, no local DB, clean exit; token not printed by test")
    finally:
        if child is not None and child.poll() is None:
            child.kill();child.wait()
        if slave is not None:os.close(slave)
        os.close(master)
