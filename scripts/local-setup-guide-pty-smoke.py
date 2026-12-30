#!/usr/bin/env python3
"""Real disposable PTY: no raw token or profile data is logged or retained."""
import hashlib
import json
import os
import pty
import re
import select
import signal
import shutil
import socket
import subprocess
import tempfile
import time
import urllib.request
from pathlib import Path

root = Path(__file__).resolve().parents[1]
node = os.environ.get("NODE_BIN", "node")
guide = str(root / "scripts/local-setup-guide.mjs")
menu = "Seçim (1/2/3".encode()
new_prompt = "Yeni profil için boş".encode()
existing_prompt = "Mevcut profilin mutlak".encode()
confirm = "onaylıyor musunuz?".encode()
open_prompt = "Şimdi bu profili aç?".encode()
browser_prompt = "Yerel arayüzü varsayılan tarayıcıda aç?".encode()
listener = b"Universal AI Platform listening on http://127.0.0.1:"

class Session:
    def __init__(self, work, entry=guide, env_overrides=None):
        master, slave = pty.openpty()
        self.master = master
        self.env = {"PATH": os.environ.get("PATH", ""), "HOME": str(work),
                    "TMPDIR": str(work), "PORT": "0", "HOST": "127.0.0.1"}
        if env_overrides: self.env.update(env_overrides)
        self.proc = subprocess.Popen([node, entry], cwd=work, env=self.env,
            stdin=slave, stdout=slave, stderr=slave, close_fds=True, start_new_session=True)
        os.close(slave)
        self.buf = bytearray()

    def pump(self, timeout=.1):
        ready, _, _ = select.select([self.master], [], [], timeout)
        if ready:
            try:
                data = os.read(self.master, 4096)
            except OSError:
                data = b""
            self.buf.extend(data)
            assert len(self.buf) <= 64 * 1024, "unexpected fixture output size"

    def wait(self, marker, timeout=12):
        deadline = time.monotonic() + timeout
        while marker not in self.buf:
            assert time.monotonic() < deadline, "expected PTY stage not found"
            self.pump()
            if self.proc.poll() is not None:
                self.pump()
                assert marker in self.buf, "PTY process closed before expected stage"

    def answer(self, marker, text):
        self.wait(marker)
        os.write(self.master, text.encode() + b"\n")

    def finish(self, code):
        deadline = time.monotonic() + 15
        while self.proc.poll() is None:
            assert time.monotonic() < deadline, "PTY did not finish"
            self.pump()
        self.pump()
        assert self.proc.returncode == code, "unexpected PTY exit code"

    def stop(self):
        os.kill(self.proc.pid, signal.SIGINT)
        self.finish(0)

    def __enter__(self):
        return self

    def __exit__(self, *_):
        # Only this disposable root and its direct subprocess are touched.
        if self.proc.poll() is None:
            try:
                children = Path(f"/proc/{self.proc.pid}/task/{self.proc.pid}/children").read_text().split()
            except OSError:
                children = []
            for child in children:
                try: os.kill(int(child), signal.SIGTERM)
                except ProcessLookupError: pass
            try: os.kill(self.proc.pid, signal.SIGTERM)
            except ProcessLookupError: pass
            try: self.proc.wait(timeout=8)
            except subprocess.TimeoutExpired:
                for child in children:
                    try: os.kill(int(child), signal.SIGKILL)
                    except ProcessLookupError: pass
                self.proc.kill()
                self.proc.wait(timeout=4)
        os.close(self.master)
        self.buf[:] = b""

def no_listener(port):
    with socket.socket() as sock:
        sock.settimeout(.5)
        assert sock.connect_ex(("127.0.0.1", port)) != 0, "listener remains open"

def local_port(session):
    session.wait(listener)
    deadline = time.monotonic() + 3
    while True:
        match = re.search(listener + rb"(\d+)\r?\n", session.buf)
        if match:
            return int(match.group(1))
        assert time.monotonic() < deadline, "port not found"
        session.pump()

with tempfile.TemporaryDirectory(prefix="uap-setup-guide-") as scratch:
    work = Path(scratch).resolve()
    with Session(work) as x:
        x.answer(menu, "q")
        x.finish(0)
        assert b"1)" in x.buf and b"2)" in x.buf and b"3)" in x.buf
    with Session(work) as x:
        x.wait(menu)
        os.write(x.master, b"\x03")
        x.finish(0)
    non_tty = subprocess.run([node, guide], cwd=work, env={"PATH": os.environ.get("PATH", ""), "HOME": scratch},
        input=b"1\n", stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=5)
    assert non_tty.returncode != 0
    assert b"token" not in non_tty.stdout.lower() + non_tty.stderr.lower()
    print("PASS real PTY q/Ctrl+C cancellation and non-TTY fail-closed")

    target = work / "new profile"
    with Session(work) as x:
        x.answer(menu, "3"); x.answer(new_prompt, str(target)); x.answer(confirm, "hayır"); x.finish(0)
        assert not target.exists()
    with Session(work) as x:
        x.answer(menu, "3"); x.answer(new_prompt, "relative-profile"); x.finish(1)
        assert not (work / "relative-profile").exists()
    existing = work / "do-not-overwrite"
    existing.mkdir()
    sentinel = existing / "marker"; sentinel.write_bytes(b"unchanged disposable fixture")
    with Session(work) as x:
        x.answer(menu, "3"); x.answer(new_prompt, str(existing)); x.answer(confirm, "evet"); x.finish(1)
        assert set(p.name for p in existing.iterdir()) == {"marker"} and sentinel.read_bytes() == b"unchanged disposable fixture"
    print("PASS real refusal/relative path/existing profile preservation with no reset")

    # Real entry point against isolated incomplete package fixtures. No package
    # installs, shared checkout writes or synthetic token output.
    for failure, expected in [("deps", "DEPENDENCY_MANIFEST"), ("build", "COMPILED_ENTRY")]:
        fixture = work / ("incomplete-" + failure)
        (fixture / "scripts").mkdir(parents=True)
        for name in ["local-setup-guide.mjs", "launch-local.mjs", "local-owner-profile.mjs"]:
            shutil.copyfile(root / "scripts" / name, fixture / "scripts" / name)
        shutil.copyfile(root / "package.json", fixture / "package.json")
        if failure == "build":
            (fixture / "node_modules").symlink_to(root / "node_modules", target_is_directory=True)
        new_target = work / ("blocked-profile-" + failure)
        with Session(work, str(fixture / "scripts/local-setup-guide.mjs")) as x:
            x.answer(menu, "3"); x.answer(new_prompt, str(new_target)); x.answer(confirm, "evet")
            x.finish(1)
            assert ("UAP-LAUNCH:" + expected).encode() in x.buf
            assert "Yeni profil veya token oluşturulmadı".encode() in x.buf
            assert not new_target.exists() and listener not in x.buf and open_prompt not in x.buf
            assert not re.search(rb"(?:^|\r?\n)[A-Za-z0-9_-]{43}\r?\n", x.buf)
    # The new check mirrors actual persistent-profile environment constraints.
    config_target = work / "blocked-profile-config"
    with Session(work, env_overrides={"UAP_STORAGE":"memory"}) as x:
        x.answer(menu, "3"); x.answer(new_prompt, str(config_target)); x.answer(confirm, "evet"); x.finish(1)
        assert not config_target.exists() and listener not in x.buf
        assert "Yeni profil veya token oluşturulmadı".encode() in x.buf
        assert not re.search(rb"(?:^|\r?\n)[A-Za-z0-9_-]{43}\r?\n", x.buf)
    print("PASS real new-profile readiness rejects missing dependencies/build and incompatible settings before profile or token")

    with Session(work) as x:
        before = sorted(p.name for p in work.iterdir())
        x.answer(menu, "1")
        x.answer(browser_prompt, "hayır")
        port = local_port(x)
        tokens = re.findall(rb"(?:^|\r?\n)([A-Za-z0-9_-]{43})\r?\n", x.buf)
        assert len(tokens) == 1, "expected one ephemeral child token"
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        request = urllib.request.Request(f"http://127.0.0.1:{port}/api/identity",
            headers={"Authorization": "Bearer " + tokens[0].decode()})
        with opener.open(request, timeout=3) as response:
            assert json.loads(response.read())["actorId"] == "user_owner"
        x.stop(); no_listener(port)
        assert sorted(p.name for p in work.iterdir()) == before
        del tokens
    print("PASS real temporary demo local bearer/clean shutdown, no new profile")

    with Session(work) as x:
        x.answer(menu, "3"); x.answer(new_prompt, str(target)); x.answer(confirm, "evet")
        x.wait(open_prompt)
        tokens = re.findall(rb"(?:^|\r?\n)([A-Za-z0-9_-]{43})\r?\n", x.buf)
        assert len(tokens) == 1, "expected one disposable child token"
        token = tokens[0]
        x.answer(open_prompt, "hayır")
        x.finish(0)
        config = json.loads((target / "owner-auth.json").read_text())
        assert config == [{"actorId": "user_owner", "sha256": hashlib.sha256(token).hexdigest()}]
        assert token not in (target / "owner-auth.json").read_bytes()
        assert set(p.name for p in target.iterdir()) == {"owner-auth.json"}
        assert listener not in x.buf
    print("PASS real new profile: only fingerprint, explicit no-open, no database")

    with Session(work) as x:
        x.answer(menu, "2"); x.answer(existing_prompt, str(target))
        x.answer(browser_prompt, "hayır")
        port = local_port(x)
        request = urllib.request.Request(f"http://127.0.0.1:{port}/api/identity",
            headers={"Authorization": "Bearer " + token.decode()})
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with opener.open(request, timeout=3) as response:
            payload = json.loads(response.read())
        assert payload["actorId"] == "user_owner" and payload["mode"] == "local-bearer"
        assert token not in x.buf, "persistent token was reprinted"
        x.stop()
        no_listener(port)
        assert (target / "workspace.sqlite").is_file()
        assert json.loads((target / "owner-auth.json").read_text()) == config
    del token
    print("PASS real existing profile launch/local bearer/clean shutdown, fingerprint unchanged")

    open_target=work / "new-and-open"
    with Session(work) as x:
        x.answer(menu, "3"); x.answer(new_prompt, str(open_target)); x.answer(confirm, "evet")
        x.wait(open_prompt)
        tokens = re.findall(rb"(?:^|\r?\n)([A-Za-z0-9_-]{43})\r?\n", x.buf)
        assert len(tokens) == 1
        x.answer(open_prompt, "evet")
        x.answer(browser_prompt, "hayır")
        port=local_port(x)
        request=urllib.request.Request(f"http://127.0.0.1:{port}/api/identity",
            headers={"Authorization":"Bearer "+tokens[0].decode()})
        with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(request,timeout=3) as response:
            assert json.loads(response.read())["actorId"]=="user_owner"
        x.stop(); no_listener(port)
        assert (open_target/"workspace.sqlite").is_file()
        assert json.loads((open_target/"owner-auth.json").read_text()) == [{"actorId":"user_owner","sha256":hashlib.sha256(tokens[0]).hexdigest()}]
        del tokens
    print("PASS real new profile immediate-open/one token/clean shutdown")
