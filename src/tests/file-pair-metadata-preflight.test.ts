import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { FILE_CHUNK_BYTES, MAX_FILE_BYTES, MAX_FILE_CHUNKS, isFileMetadataV4, isFileOfferV4 } from "../collaboration/peer-file-share-contract.js";
function offer(name:unknown,mediaType:unknown,size:unknown):unknown {
  return {kind:"file-offer",v:4,transferId:"A".repeat(22),name,mediaType,size,
    chunkBytes:FILE_CHUNK_BYTES,chunks:typeof size==="number"?Math.ceil(size/FILE_CHUNK_BYTES):0,sha256:"0".repeat(64)};
}
test("metadata-only preflight uses unchanged exact v4 offer limits, safe names, MIME allowlist and one MiB boundary",()=>{
  assert.equal(MAX_FILE_BYTES,1_048_576);assert.equal(FILE_CHUNK_BYTES,12_000);assert.equal(MAX_FILE_CHUNKS,88);
  for(const name of ["file.bin","çalışma.txt","safe report.pdf"]){
    for(const type of ["application/octet-stream","application/pdf","image/jpeg","image/png","text/plain"])
      for(const size of [1,12_000,12_001,MAX_FILE_BYTES]){
        assert.equal(isFileMetadataV4(name,type,size),true);
        assert.equal(isFileOfferV4(offer(name,type,size)),true);
      }
  }
  const invalid:[unknown,unknown,unknown][]=[
    ["file.bin","application/octet-stream",0],["file.bin","application/octet-stream",MAX_FILE_BYTES+1],
    ["file.bin","application/octet-stream",-1],["file.bin","application/octet-stream",NaN],
    ["file.bin","application/octet-stream",1.5],["file.bin","application/octet-stream","1"],
    ["file.bin","text/html",1],["file.bin","",1],
    ...["CON.bin","NUL.txt","AUX","COM¹.foo","LPT9.bin","../secret","a/b","a\\b","a:b","bad\u202ename",
      ".hidden","trailing."," leading.txt","tail.txt ","", "e\u0301.txt","a".repeat(121)].map(name=>[name,"application/octet-stream",1] as [unknown,unknown,unknown]),
  ];
  for(const [name,type,size] of invalid){
    assert.equal(isFileMetadataV4(name,type,size),false);
    assert.equal(isFileOfferV4(offer(name,type,size)),false);
  }
  // Metadata-only success is not an offer verification or transfer capability.
  assert.equal(isFileMetadataV4("file.bin","application/octet-stream",1),true);
  assert.equal(isFileOfferV4({...offer("file.bin","application/octet-stream",1) as object,sha256:"not-a-digest"}),false);
});
test("dedicated owner validates metadata before RTC/signaling and rechecks before first encrypted file-mode packet",()=>{
  const ui=readFileSync(new URL("../../public/file-pair-ui.js",import.meta.url),"utf8");
  const preflight=ui.slice(ui.indexOf("function selectedFileMetadata()"),ui.indexOf("function showError"));
  assert.match(preflight,/files\.length !== 1/);assert.match(preflight,/file\.name\.normalize\("NFC"\)/);
  assert.match(preflight,/!isFileMetadataV4\(name, mediaType, size\)/);
  assert.doesNotMatch(preflight,/arrayBuffer|digest|send\(|fetch\(|RTCPeerConnection/);
  const submit=ui.slice(ui.indexOf('setup.addEventListener("submit"'));
  assert.ok(submit.indexOf('if (role === "owner") selectedFileMetadata()')>=0);
  assert.ok(submit.indexOf('if (role === "owner") selectedFileMetadata()')<submit.indexOf("captureIceConfig()"));
  assert.ok(submit.indexOf('if (role === "owner") selectedFileMetadata()')<submit.indexOf("prepareOwnerNegotiation"));
  const sender=ui.slice(ui.indexOf("async function beginSender"),ui.indexOf("async function beginReceiver"));
  assert.ok(sender.indexOf("selectedFileMetadata()")<sender.indexOf("capability.offer("));
  assert.match(sender,/bytes\.byteLength !== size/);
  assert.match(submit,/showError\(error instanceof InvalidFileSelectionError\)/);
});
