/** Static navigation contract; real active text/group RTC popup evidence is in
 * scripts/messages-file-pair-link-smoke.mjs. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
const html=readFileSync(new URL("../../public/messages.html",import.meta.url),"utf8");
const js=readFileSync(new URL("../../public/messages.js",import.meta.url),"utf8");
const group=readFileSync(new URL("../../public/messages-group.js",import.meta.url),"utf8");
const css=readFileSync(new URL("../../public/messages.css",import.meta.url),"utf8");
test("messaging exposes one explicit independent no-opener file-pair link, not a general room attachment",()=>{
  const composer=html.match(/<form id="composer"[\s\S]*?<\/form>/)?.[0];
  assert.ok(composer);
  const link=composer.match(/<a id="file-pair-link"[^>]*>[\s\S]*?<\/a>/)?.[0];
  assert.ok(link);
  assert.match(link,/href="\/file-pair"/);
  assert.match(link,/target="_blank"/);
  assert.match(link,/rel="noopener noreferrer"/);
  assert.match(link,/referrerpolicy="no-referrer"/);
  assert.match(link,/aria-label="Ayrı dosya aktarımı \(yeni sekme\)"/);
  assert.match(link,/aria-describedby="file-pair-hint"/);
  assert.match(composer,/id="file-pair-hint">Deneysel 1:1.*bu metin veya grup odası değişmez/);
  assert.match(composer,/button type="button"[^>]*disabled aria-label="Dosya gönderme"/);
  assert.match(composer,/id="preview"[^>]*aria-label="Dosya veya görseli yalnızca cihazda önizle"/);
  assert.match(composer,/sohbet içi dosya ekleme desteklenmiyor/);
  assert.doesNotMatch(link,/onclick=|javascript:|\?invite=|#room|name=/i);
  // Pure anchor: neither text nor group runtime binds a handler/URL or
  // transfers current room state to the independent pair.
  for(const code of [js,group])assert.doesNotMatch(code,/file-pair-link|\/file-pair|window\.open\(/);
  assert.match(css,/#file-pair-entry[\s\S]*?flex-wrap: wrap/);
  assert.match(css,/#file-pair-link \{ min-height: 42px; \}/);
});
