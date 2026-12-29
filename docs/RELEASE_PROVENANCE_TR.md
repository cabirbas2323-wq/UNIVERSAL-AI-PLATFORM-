# 28 Aralık 2026 — bağımlılık ve kaynak dağıtımının teknik lisans taraması

**İncelenen kaynak:** `6c530f2a01079359914fb129828815351ee60b4a`. Bu not
tek bir yerel kaynak/ZIP checkpoint'ine ait teknik bulgudur; hukuki görüş,
tam lisans uyumu, tüm telif sahiplerinin doğrulanması veya satır satır
kod kökeni garantisi değildir. Başka bir commit ya da paket için tekrarlayın.
Bu turda yeni internet/fork içeriği indirilmedi, kaynak/lisanslar değiştirilmedi.

## 1. Kaynak ZIP ve asıl proje

- Depodaki `LICENSE` MIT, telif bildirimi 2026. MIT ifadesi harici
  motorları/bağımlılıkları otomatik olarak MIT yapmaz.
- Bu checkpoint'in teslim ZIP manifestinde yukarıdaki commit ve 276 kaynak
  dosyası vardır. 276'sının SHA-256 değeri izole git kaynak kopyasıyla
  eşleşmiştir; kök `LICENSE` dahildir. İzlenen dosyalarda NUL içeren
  ikili dosya veya git submodule bulunmadı. ZIP isim listesinde
  `node_modules`, `dist`, `.venv`, vendor veya .deb/.whl/.jar/.dll/.exe/.so
  türü hazır bağımlılık ikilisi bulunmadı. Kaynak paketleme betiği
  `git ls-files` listesini kullanır; bu, bağımlılıkların ayrıca kurulduğu bir
  kaynak teslimidir, üçüncü taraf ikililerini dağıtan kurulum paketi değildir.
- Yeniden oluşturulmuş yerel başlangıç commit’i
  `286709f62474f50d5afad632ce47f39305d4cd30` ile bu checkpoint arasında
  155 dosya farkı bulunur; ikili git farkı yoktur. `bun.lock`
  değişmemiştir; `package.json` farkı mevcut SDK subpath export'larını
  ekler, yeni doğrudan npm bağımlılığı/fork eklemez.
- [Önceki fork incelemesi](THIRD_PARTY_REUSE_REVIEW.md) kök lisans
  taramasını ve o tarihteki kod-kopyalamama kararlarını kaydeder. Bu turda
  yeni upstream fork taraması veya bağımsız kaynak benzerlik analizi
  yapılmadı. İzlenen ağaçta dış proje vendoring'i/binary dağıtımı kanıtı
  görünmüyor; **tek tek kod satırlarının dışarıdan alınmadığını
  bağımsız doğrulayamıyoruz**. Ayrı UAP Sol görevlerinin
  `verification/sol-local-rtc/` kaynak fixture'ları vardır; harici
  native WebRTC kütüphanesinin ikilisi dahil değildir.

## 2. Doğrudan npm bağımlılıkları (kilitli yerel kurulum metadata'sı)

| package.json girdisi | Bun kilidi / yerelde görülen sürüm | Kurulu package.json lisans alanı | Paket kökünde görülen dosyalar |
| --- | --- | --- | --- |
| `@types/express ^5.0.6` | 5.0.6 | MIT | LICENSE |
| `express ^5.3.0` | 5.3.0 | MIT | LICENSE |
| `tsx ^4.23.16` | 4.23.16 | MIT | LICENSE |
| `typescript ^7.0.2` | 7.0.2 | Apache-2.0 | LICENSE, NOTICE.txt |

Denetlenen Linux yerel `node_modules` kök/namespace'lerinde 81 paket
manifesti bulundu; 81 sürümün tamamı `bun.lock` içinde eşleşti.
Beyan edilen lisans alanları: 74 MIT, 4 ISC, 1 BSD-3-Clause, 2 Apache-2.0.
Bu sayım platforma özgü diğer kurulmamış opsiyonel paketleri veya
gömülü ikililerin tüm alt bileşenlerini kapsamaz. Üst düzey
`@esbuild/linux-x64@0.28.2` MIT metadata'sına rağmen bağımsız
LICENSE/NOTICE benzeri kök dosya görülmedi; ileride ikili paketlenecekse
doğru esbuild dağıtım bildirimlerini kontrol edin. TypeScript'in
Apache-2.0 bildirimleri de varsa yeniden dağıtım paketinde korunmalıdır.
Ana paket şu anda `private: true`; `package.json` içinde ayrı
`license` alanı yoktur, kök LICENSE mevcuttur. İleride npm yayınından
önce sahibiyle metadata/lisans tutarlılığı ve dağıtım kapsamı gözden
geçirilmelidir; bu not lisans değişikliği yapmaz.

## 3. İsteğe bağlı araçlar — çekirdek bağımlılık veya ZIP içeriği değil

| Harici fixture / araç | İncelenen yerel metadata veya repo referansı | Sınır |
| --- | --- | --- |
| Playwright, Playwright Core | Yerel 1.66.1, Apache-2.0, LICENSE ve NOTICE | Daha eski test dokümanlarında 1.62.1 geçer; bu tablo bugünkü izole kurulum metadata'sıdır. |
| `@sparticuz/chromium` | Yerel 158.0.1, MIT, LICENSE | **NPM sarmalayıcısının** lisans alanıdır; Chromium tarayıcı ikilisinin tüm üçüncü taraf bileşen lisansları değildir. |
| Miniflare | Yerel 5.20261217.1, MIT alanı | Paket içinde LICENSE/NOTICE benzeri isim görülmedi; canlı Cloudflare değildir. |
| workerd, `@cloudflare/workerd-linux-64` | Yerel 1.20261217.1, Apache-2.0 alanları | Paket içinde LICENSE/NOTICE benzeri isim görülmedi; ikili dağıtılmıyor. |
| pngjs | Yerel 7.0.0, MIT, LICENSE | İsteğe bağlı görsel fixture. |
| sharp/libvips (izole tarayıcı test ağacı) | `sharp@0.35.5` Apache-2.0; `@img/sharp-libvips-linux-x64@1.3.4` LGPL-3.0-or-later metadata | libvips paketinde LICENSE/NOTICE benzeri isim görülmedi; gömülü bileşenler ayrı incelenmeli. Çekirdek ağacın parçası değildir. |
| coturn | Gerçek yerel Debian `coturn.deb`, 4.6.1-2; `usr/share/doc/coturn/copyright` BSD-3-clause, Expat, GPL-3+ bileşen kayıtları içeriyor | Bir üst lisans etiketi bütün Debian paketine/geniş bağımlılıklarına atfedilemez. OpenSSL/NSS certutil ayrıca dış araçlardır. |
| Godot | Gerçek 4.8, `Godot_v4.8-stable_linux.x86_64`; repo rehberi MIT upstream referansı | Kurulu ikilinin tüm bildirimleri bu turda incelenmedi; gerçek dış oyun/asset dahil değil. |
| Luanti | Debian `luanti-server` ve `luanti-data`, 5.10.0+dfsg-5+deb13u1; ikisinin `usr/share/doc/.../copyright` metadata'sında LGPL-2.1+, GPL-2+, MIT/Expat, Apache, BSD ve CC dahil çoklu bileşen lisansları | Motor kodu için upstream LGPL ifadesi bütün ikili/veri paketini özetlemez. Paketler yalnız yerel fixture için çıkarıldı, ZIP'e konmadı. |
| Touchpoint | CI `touchpoint_py-0.3.0-py3-none-any.whl` SHA-256 `f31f49a02f1d6c81e71145cf2712567983cb0de91c9fc0fb1252d6c4d48f0199` sabitlemesi; eski root taraması MIT | Wheel bu denetimin yerel dosyalarında bulunmadı; güncel wheel/transitif lisansları bağımsız yeniden okunmadı. |
| Minecraft / Paper API | Bedrock doküman referansı `@minecraft/server@2.12.0`; `integrations/minecraft-java/pom.xml` Paper API `1.21.4-R0.1-20250925.065901-231` (provided), JUnit 5.11.4 (test) | Motorlar ve JAR'lar dahil değil; gerçek oyun/SDK lisansları ve dağıtım koşulları bu turda denetlenmedi. |
| Unity / Roblox / Luau | .NET 8 C# fixture ve Unity stub; Luau 0.751 VM fixture, rehberde Luau MIT referansı | Unity/Roblox motorları, Studio hesapları, gerçek oyun asset'leri dahil değil; yerel gerçek dağıtım lisansları tekrar doğrulanmadı. |
| Native WebRTC | Sol fixture dokümanında `@roamhq/wrtc@0.10.0` MIT olarak kayıtlı | Paket bu yerel kurulumda bulunmadı; native WebRTC alt bileşen bildirimleri bağımsız denetlenmedi. |
| ACP CLI/bridge | Codex/Claude ACP paketleri için eski rehber Apache-2.0, Gemini CLI ayrı kurulum | Gerçek sağlayıcı paketleri/hesapları ZIP'e dahil değil; sürüm/koşullar kurulumda yeniden denetlenmeli. |
| Node/Bun çalışma araçları | İzole Node 22.13.0 binary npm paketinde LICENSE dosyası var ancak ayrı license alanı yok; `@oven/bun-linux-x64@1.5.0` MIT alanı | Node/Bun ikilileri teslimde yok; gömülü üçüncü taraf bildirimlerinin tamamı bu taramada yok. |

Bir pakette LICENSE/NOTICE benzeri dosya ismi görülmemesi tek başına
lisans ihlali veya lisansın yokluğu sonucu değildir; arşiv/iç ikili
bildirimleri, upstream tam sürüm ve dağıtım koşulları ayrıca incelenir.
Buradaki paket alanları lisans beyanıdır, hukuki uyum onayı değildir.

## 4. Sonraki dağıtım kontrolü

1. Bugünkü kaynak ZIP'indeki kök LICENSE ve kaynak manifestini koruyun;
   yeniden oluşturulan son ZIP'te dosya listesi/hash ve ikili dahil
   edilmediğini yeniden kontrol edin.
2. İleride `node_modules`, üçüncü taraf runtime, tarayıcı/engine paketi
   veya uygulama kurulum dosyası dağıtılacaksa, exact sürüm ve tüm
   transitive/gömülü bileşen NOTICE, COPYRIGHT, LICENSE ve kaynak/dağıtım
   yükümlülüklerini ayrı uzman incelemesinden geçirin. Paket metadata
   veya kök MIT tek başına yeterli kanıt değildir.
3. Fork'tan **gerçek kaynak kodu** alınacaksa upstream URL/commit, gerçek
   dosya eşlemesi, değişiklikler ve lisans/attribution kayıtları önce
   oluşturulmalı. Belirsiz veya ticari olmayan lisanslı fork'tan kaynak
   aktarmayın; önceki [fork taramasındaki](THIRD_PARTY_REUSE_REVIEW.md)
   dışlama kuralları aynen korunur.
