# Küçük P2P dosya eki — tehdit modeli ve protokol kararı

**Taban:** `ec69a8bfe3d5a1327cc79df4bcdc14b35092312b` (`dot/dec29-1200`)

## Mevcut akışların sınırı

- Ana çift mesajlaşma akışı v1 AES-GCM packet'lerinde yalnızca `{kind:"message", text}` kabul ediyor; metin en fazla 4.000 karakter ve şifreli payload sınırı 24.000 byte. Açık bir consent/feature negotiation yok.
- `experimentalSharing` v2, sıfır sequence tüketilmiş taze oturumu ayrı bir sharing sözleşmesine ayırır. Offer/accept/ready durumları, pair/group/member/epoch/expiry binding, kısa text request, rate limit ve revoke vardır. Text packet 2 KB ile sınırlıdır; file byte/chunk/accept-download API'si ve browser UI yoktur.
- V1 ve sharing validator'ları exact schema ister. `file` alanı veya unknown field eklemek eski/deneysel istemcilerin sessiz kabulü anlamına gelmez; mevcut v1 uygulamalar bunu reddetmelidir. Sinyalleşme yalnız SDP/mailbox taşır; dosya ve mesaj signaling'e eklenmez.
- Main UI dosya seçimini yalnız cihazda önizler. Bu yerel dosyanın karşıya gittiği anlamına gelmez.

## Tehditler ve sınırlar

1. Kötü niyetli/buggy eş aşırı büyük teklif, yanlış chunk, duplicate/replay veya yanlış sıralı chunk ile bellek tüketimi ya da alıcıda sahte tamamlama oluşturabilir.
2. Şifreleme dosyanın kendisini doğrulasa da offer'daki filename, MIME, size ve hash alıcıya açık olur; gönderici bunları sahteleyebilir. İndirme öncesi bound ve digest kontrolü gerekir.
3. RTCDataChannel `bufferedAmount` dolarsa hızlı chunk döngüsü transport'u kapatabilir. Her chunk için bounded backpressure/ack ve tek transfer kotası olmadan aktarım hazır değildir.
4. Otomatik indirme/açma, HTML/active content preview, path join veya file type'a göre çalıştırma güvenli değildir. Alıcı açıkça kabul etmeli; uygulama ancak inert `Blob`/save picker sunmalı.
5. İki mevcut eşin farklı protokol sürümlerinde olması normaldir. Yalnızca versiyonlu, opt-in, exact-schema capability'den sonra file control/packet kabul edilmeli; eski v1 text flow değişmemeli.
6. Session revoke/close/expiry, consent geri çekilmesi veya oda rol kaybı transferi de iptal etmeli ve geç gelen chunk/download sonuçlarını atmalı. Signaling ACK teslim kanıtı değildir.

## Test edilebilir ilk sözleşme

- Ayrı `uap-file-v4` deneysel protocol/capability; v1, v2 sharing ve trio v3 paketlerine ek alan konmaz.
- Offer yalnız bir dosyayı kapsar; filename tek bir NFC basename, maksimum 120 code unit; kontrol/biçim/çift yönlü yönlendirme karakterleri, ayraçlar, Windows aygıt adları ve baştaki/sondaki boşluklar veya sondaki nokta reddedilir. MIME yalnız sınırlı allowlist. Offer 1 byte–1 MiB, en çok 12.000 byte ham chunk, en çok 88 chunk, canonical SHA-256 hex ve CSPRNG ile üretilmiş, canonical base64url biçiminde 128-bit transfer ID taşır.
- Chunk base64url canonical, transfer ID eşleşmiş, indeks beklenen aralıkta ve decoded boyut tam expected chunk length olmalı. Duplicate/out-of-order/unknown transfer, boş veya fazla chunk, toplam boyut aşımı reddedilir.
- Receiver metadata gösterildikten sonra `accept`/`reject` açık eylemi verir. Alıcı kabulünden önce chunk kabul edilmez ve download başlamaz. Transfer başına yalnız bir outstanding chunk/ack; close/revoke/expiry her iki yönde abort eder. Son parçada toplam byte ve SHA-256 eşleşmeden inert Blob/save düğmesi oluşturulmaz.
- Synthetic testler schema/cap/duplicate/replay/expiry/digest ve legacy reject davranışını kapsar. Bu ilk dilim sadece bağımsız contract ve testtir: mevcut transport'a file packet bağlamaz, UI'da gönderim/indirme yapmaz.

## Bu aşamada neden transport/UI eklenmiyor

Mevcut `BrowserPeerDataSession` and `PeerDataSession` yalnızca text ve close/confirm control'lerini açar; `BrowserPeerRoom` public surface'i de yalnız `send(text)` sunar. Gerçek dosya aktarımı requires two-ended v4 opt-in negotiation, chunk send/ack state machine, cancellable read/digest, readiness/backpressure and Blob URL cleanup, plus user-facing explicit acceptance/download UI. Tek taraflı UI veya helper eklemek güvenli working feature olmaz. Bu checkpoint contract-fail-closed testleri verir; taşıma ve UI entegrasyonu sonraki bağımsız aşamadır.

## Doğrulama kapsamı

Yerel synthetic bytes dışında gerçek/private file kullanılmaz. Gerçek provider, Cloudflare, WAN, browser two-device transfer, auto download veya local file system integration bu slice içinde yoktur. Trio/grup protokolü değişmez. Root-owned Workerd/Chromium smoke scripts untouched.

## Local contract checkpoint result

The separate v4 offer/chunk shape validators and synthetic negative tests were added. The project type-check/build and full test suite pass on Node 22.13.0 and Node 24.22.3. The latest full-suite count is 539/539. This confirms the isolated contract compiles alongside current text implementations; it does not claim a working file share.

## Bounded v4 capability handshake

An isolated `FileCapabilityNegotiatorV4` state machine now defines the setup boundary only: explicit sender `offer`, receiver `accept` or `reject`, sender `confirm`, then receiver `finish`. Packets bind the existing 32-hex pair ID, opposite role, exact offer nonce, accept nonce, and a maximum 60-second expiry. Each state machine is single-use. Replay, wrong scope/version/role and invalid or noncanonical nonce are rejected; expiry and local clock rollback retire the pending capability. An initiator prepares the confirmation before the receiver finishes; the transport must still establish delivery and preserve the ordered authenticated stream before sending file packets. Production callers must obtain nonces from a CSPRNG and send these packets only over an authenticated encrypted peer transport. This code is not connected to that transport or any UI, so normal text/session behavior remains unchanged.

Focused synthetic tests cover both-party consent, decline, complete three-step binding, replay, mismatch, expiry, clock rollback, and close. The feature still requires a two-sided transport adapter, backpressure/ack, file digest assembly, user acceptance/download UI, and local browser integration before it can be called file sharing.
