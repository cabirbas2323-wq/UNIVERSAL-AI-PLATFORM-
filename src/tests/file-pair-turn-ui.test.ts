/** Static page contract only; actual RTC/Workerd/TLS byte transfer is separately
 * exercised by scripts/file-pair-turn-live-smoke.mjs. */
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
const html=readFileSync(new URL("../../public/file-pair.html",import.meta.url),"utf8");
const ui=readFileSync(new URL("../../public/file-pair-ui.js",import.meta.url),"utf8");

test("dedicated file-pair TURN controls are labelled, host-only default, and never named form credentials",()=>{
  assert.match(html,/id="ice-mode"/);
  assert.match(html,/<option value="host-only" selected>/);
  assert.match(html,/<option value="direct-preferred">/);
  assert.match(html,/<option value="relay-only">/);
  assert.match(html,/id="ice-server-fields" hidden/);
  for(const id of ["ice-mode","turn-url","turn-user","turn-secret","turn-expiry"]){
    assert.match(html,new RegExp('<label for="'+id+'">'));
    const control=html.match(new RegExp('<(?:input|select) id="'+id+'"[^>]*>'))?.[0];
    assert.ok(control);assert.doesNotMatch(control,/\bname=/);
  }
  assert.match(html,/<input id="turn-user" type="password"/);
  assert.match(html,/<input id="turn-secret" type="password"/);
  assert.match(html,/<input id="turn-consent" type="checkbox">/);
  assert.match(html,/id="ice-path" role="status" aria-live="polite"/);
  assert.doesNotMatch(html,/<script>(?!<\/script>)/);
});

test("file-pair uses existing local ICE and selected-path helpers, no storage/relay discovery or credential log surface",()=>{
  assert.match(ui,/from "\/peer-sdk\/peer-ice-config\.js"/);
  assert.match(ui,/from "\/peer-sdk\/peer-ice-path\.js"/);
  assert.match(ui,/if \(mode === "host-only"\) return \{ config: peerRtcConfig\(\)/);
  assert.match(ui,/!\$\("turn-consent"\)\.checked/);
  assert.match(ui,/peerRtcConfig\(\{ mode, relays: \[\{url,username,credential,expiresAt\}\] \},now\)/);
  assert.match(ui,/finally \{ clearTurnFields\(\); \}/);
  assert.match(ui,/rtcFactory: config =>/);
  assert.match(ui,/return new RTCPeerConnection\(config\)/);
  assert.match(ui,/forgetIceConfig\(config\); forgetIceConfig\(pendingRtcConfig\)/);
  assert.match(ui,/readConnectedPeerIcePath\(pc\)/);
  assert.match(ui,/path\.localRelayProtocol === "tls"/);
  assert.match(ui,/if \(attempt < 3\)/);
  assert.match(ui,/closePair\("Yerel geçici TURN süresi doldu; dosya eşi kapandı\."\)/);
  assert.doesNotMatch(ui,/localStorage|sessionStorage|indexedDB|sendBeacon|console\.|stunUrls|turn\.google|fetch\(/);
  const invite=ui.match(/\$\("owner-invite"\)\.value = JSON\.stringify\(\{[\s\S]*?\}\);/)?.[0];
  assert.ok(invite);assert.doesNotMatch(invite,/turn|credential|rtcConfig|expiry/i);
});
