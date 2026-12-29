# Yerel Git metadata hazır olma denetçisi

`src/local-git/readiness.ts`, ileride açıkça izin verilen oda kaynakları için bağımsız, salt okunur bir yardımcıdır. Sunucuya, odaya, depolama katmanına veya arayüze bağlanmaz.

## Açık kullanım

Çağıran kod, güvenilir ve mutlak `workspaceRoot` ile bu köke göre onaylanmış `projectDirectory` değerini açıkça vermelidir. Kök tahmini ve dizin taraması yapılmaz.

```ts
import { inspectLocalGitReadiness } from "../local-git/readiness.js";

const result = inspectLocalGitReadiness({
  workspaceRoot: "/srv/approved-workspaces",
  projectDirectory: "project-17",
  includeBranch: true,
});
```

`includeBranch` varsayılan olarak kapalıdır. Kapalıyken dal adı/ref çıktıda yer almaz. Açıldığında yalnızca `HEAD` içindeki tam `refs/heads/...` adını, karşılık gelen tek loose ref dosyasını, loose ref yoksa sınırlı `packed-refs` dosyasını okur. Ref adı da yalnızca bu açık seçenekle döner. Metin biçimi küçük harfli 40 hex karakterse SHA-1, 64 hex karakterse SHA-256 olarak adlandırılır; sıfır kimlik reddedilir. Bu, dosyada bulunan karakter biçimini doğrular; Git nesnesinin varlığını, geçmişi, dal sağlığını veya çalışma ağacı durumunu doğrulamaz.

## Güvenlik sınırı

- Kök mutlak ve kanonik olmalı; `.`/`..`, device/UNC, kontrol karakteri, Linux backslash belirsizliği, aşırı uzun yol veya çok uzun bileşen reddedilir. Her üst dizin symlink olmamalı ve dizin olmalıdır.
- `.git` yalnızca normal dizinse kabul edilir. Gitfile/worktree/submodule pointer'ı, harici metadata dizini ve symlink izlenmez.
- Proje, `.git`, `HEAD`, seçilmiş ref ve gerekirse `packed-refs` bileşenleri tekrar kontrol edilir. Her seçili bileşen trusted root ile aynı aygıtta ve desteklenen yerel Linux filesystem türünde olmalıdır. Nested ağ/aygıt mount'ları filesystem türü veya `st_dev` değişikliğiyle reddedilir. Metadata dosyaları regular, tek bağlantılı dosya olmalıdır.
- Dosyalar no-follow açılır. Boyut sınırları `HEAD` 1 KiB, loose ref 1 KiB, `packed-refs` 1 MiB'dir. UTF-8 katı çözülür; metadata satırı yalnızca tek satır ve isteğe bağlı son LF kabul eder. Dosya inode, link sayısı, tür, boyut, mtime ve ctime değerleri açılış ve okuma sonrası karşılaştırılır.
- Hata yanıtları sabit bir reason allowlist kullanır; OS hata mesajı veya dosya yolu dışarı verilmez.
- Hiçbir dosya içeriği taranmaz; Git nesnesi, config, remote URL, credential okunmaz. Git alt süreci, hook, ağ, clone/fetch ve yazma yoktur.

## Sınırlar

Bu yardımcı sandbox değildir. Bind mount aynı filesystem ve aygıt kimliğini koruyorsa Node'un taşınabilir API'siyle saptanamayabilir. Dizin üstlerinin kontrolü ve dosya stat/open karşılaştırmaları arasında da atomik `openat` zinciri garantisi yoktur; eşzamanlı güvenilmeyen dizin değişikliklerine karşı güvenlik kanıtı saymayın. Root açıkça güvenilir ve yerel seçilmelidir. Linux dışı sistemler veya tanınmayan filesystem türleri kapalı biçimde `unsupported` döndürür.

`verified` yalnızca desteklenen conventional metadata düzeni ve okunan metin biçimi doğrulandı demektir. Eksik veri `unknown`, izin/path/format sınırı dışı durum `unsupported` olur. Uygulama bu çıktıları erişim izni vermek için tek başına kullanmamalıdır.

## Doğrulama

Yalnızca geçici sentetik `.git` dizinleri kullanıldı; gerçek kullanıcı reposu okunmadı. Odaklı testler loose ve packed branch, detached HEAD, branch gizliliği, eksik/malformed/zero/UTF-8 metadata, path traversal ve gizli hata metni, UNC/device/backslash, symlink, hardlink, gitfile ve byte sınırlarını kapsar.

```sh
node --import tsx --test src/tests/local-git-readiness.test.ts
npm run check
```

Node 24.22.3 ile odaklı test ve TypeScript kontrolü geçti. Node 22 bu ortamda kurulu değildi.

### Bütünleşik yerel doğrulama ve normal packed-refs

Gerçek disposable Git CLI fixture yalnız kendi geçici sentetik deposunu
oluşturdu: normal branch, annotated tag ile packed-refs, detached HEAD.
Denetçi Git çalıştırmadı; fixture Git CLI ile doğrulanmış exact object ID'sini
karşılaştırdı. Packed-refs içinde standart tag/remote-tracking ref satırları
bulunması artık seçili branch okumayı engellemez; bu diğer ref'ler metadata
çıktısına eklenmez. Boş baş/son ref bileşenleri malformed olarak reddedilir.
Node22.13 ve Node24.24 üzerinde 13/13 odaklı sentetik ve gerçek disposable
Git fixture başarılı. Linux dışı platformda açık unsupported sonucu
döndürülür; Windows/macOS desteği iddia edilmez. Linux-only test grubu
yalnız Linux'ta çalışır, diğer platformlar ayrı fail-closed testini alır.

Build sonrası `node scripts/local-git-readiness-smoke.mjs` yalnız yeni geçici,
kendine ait sentetik Git dosyalarını oluşturur; ağ, kullanıcı deposu,
remote config, gerçek proje dosyaları veya GitHub hesabı kullanılmaz.
