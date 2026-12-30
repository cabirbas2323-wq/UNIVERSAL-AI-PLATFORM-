/** Native Windows cmd.exe wrapper check. Only copied wrappers and disposable
 * fixture entry scripts are executed; no actual launcher, profile, AI, browser,
 * credential, package install or server is started. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, realpathSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
assert.equal(process.platform, "win32", "Native Windows fixture required");
const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const system = process.env.SystemRoot ?? process.env.SYSTEMROOT;
assert.ok(system && isAbsolute(system), "Windows system root required");
const command = join(system, "System32", "cmd.exe");
const scratch = mkdtempSync(join(tmpdir(), "uap-wrapper-"));
const release = join(scratch, "UAP Türkçe alan");
const entry = ["launch-local.mjs", "local-setup-guide.mjs"];
const cases = [
  ["Start-UAP-Preview.cmd", "launch-local.mjs", ["--temporary-owner"]],
  ["Start-UAP-Browser.cmd", "launch-local.mjs", ["--temporary-owner", "--open-browser"]],
  ["Start-UAP-Setup.cmd", "local-setup-guide.mjs", []],
];
const marker = "UAP_WRAPPER_FIXTURE ";
try {
  mkdirSync(join(release, "scripts"), { recursive: true });
  for (const name of entry) {
    writeFileSync(join(release, "scripts", name), `
import {basename} from "node:path";
import {fileURLToPath} from "node:url";
console.log(${JSON.stringify(marker)} + JSON.stringify({
  entry: basename(fileURLToPath(import.meta.url)),
  args: process.argv.slice(2),
  cwd: process.cwd(),
  node: process.execPath
}));
`);
  }
  for (const [wrapper, expectedEntry, expectedArgs] of cases) {
    const path = join(release, wrapper);
    // Prevent cmd metacharacter expansion even if a nonstandard TEMP is set.
    assert.ok(!/["%!*?\r\n^&|<>]/u.test(path), "Unsupported temporary path");
    copyFileSync(join(repo, wrapper), path);
    const result = spawnSync(command, ["/d", "/s", "/c", '""' + path + '""'], {
      cwd: scratch,
      windowsVerbatimArguments: true,
      windowsHide: true,
      encoding: "utf8",
      timeout: 10000,
      maxBuffer: 32 * 1024,
      env: {
        SystemRoot: system, WINDIR: system, ComSpec: command,
        PATH: [dirname(process.execPath), join(system, "System32"), system].join(";"),
        PATHEXT: ".COM;.EXE;.BAT;.CMD"
      },
      input: ""
    });
    assert.equal(result.error, undefined, wrapper + " spawn");
    assert.equal(result.status, 0, wrapper + " status");
    const lines = result.stdout.split(/\r?\n/u).filter(line => line.startsWith(marker));
    assert.equal(lines.length, 1, wrapper + " fixture ran exactly once");
    const observed = JSON.parse(lines[0].slice(marker.length));
    assert.equal(observed.entry, expectedEntry, wrapper + " entry");
    assert.deepEqual(observed.args, expectedArgs, wrapper + " args");
    assert.equal(realpathSync(observed.cwd).toLowerCase(), realpathSync(release).toLowerCase(), wrapper + " cwd");
    assert.equal(realpathSync(observed.node).toLowerCase(), realpathSync(process.execPath).toLowerCase(), wrapper + " node");
    console.log("PASS native Windows copied wrapper: " + wrapper + " · exact entry, arguments, path with spaces/Unicode");
  }
  const portable = join(scratch, "Portable UAP Türkçe");
  const runtime = join(portable, "runtime"), appScripts = join(portable, "app", "scripts");
  mkdirSync(runtime, { recursive: true }); mkdirSync(appScripts, { recursive: true });
  const bundledNode = join(runtime, "node.exe"); copyFileSync(process.execPath, bundledNode);
  for (const name of readdirSync(dirname(process.execPath))) {
    if (/\.dll$/i.test(name)) copyFileSync(join(dirname(process.execPath), name), join(runtime, name));
  }
  writeFileSync(join(appScripts, "local-setup-guide.mjs"), `
import {basename} from "node:path";
import {fileURLToPath} from "node:url";
console.log(${JSON.stringify(marker)} + JSON.stringify({entry:basename(fileURLToPath(import.meta.url)),args:process.argv.slice(2),cwd:process.cwd(),node:process.execPath}));
`);
  const portableWrapper = join(portable, "Start-UAP-Portable.cmd");
  copyFileSync(join(repo, "packaging", "windows-portable", "Start-UAP-Portable.cmd"), portableWrapper);
  assert.ok(!/["%!*?\r\n^&|<>]/u.test(portableWrapper), "Unsupported portable fixture path");
  const portableResult = spawnSync(command, ["/d", "/s", "/c", '""' + portableWrapper + '""'], {
    cwd: scratch, windowsVerbatimArguments: true, windowsHide: true, encoding: "utf8", timeout: 10000,
    maxBuffer: 32 * 1024,
    env: { SystemRoot: system, WINDIR: system, ComSpec: command,
      PATH: [dirname(process.execPath), join(system, "System32"), system].join(";"),
      PATHEXT: ".COM;.EXE;.BAT;.CMD" }, input: ""
  });
  assert.equal(portableResult.error, undefined, "portable wrapper spawn");
  assert.equal(portableResult.status, 0, "portable wrapper status");
  const portableLines = portableResult.stdout.split(/\r?\n/u).filter(line => line.startsWith(marker));
  assert.equal(portableLines.length, 1, "portable setup fixture ran exactly once");
  const portableObserved = JSON.parse(portableLines[0].slice(marker.length));
  assert.equal(portableObserved.entry, "local-setup-guide.mjs");
  assert.deepEqual(portableObserved.args, []);
  assert.equal(realpathSync(portableObserved.cwd).toLowerCase(), realpathSync(join(portable, "app")).toLowerCase());
  assert.equal(realpathSync(portableObserved.node).toLowerCase(), realpathSync(bundledNode).toLowerCase());
  console.log("PASS native Windows copied portable wrapper · bundled Node, app working directory, Unicode path");
  console.log("PASS fixture only; no server, profile, browser, provider, package install or credential");
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
