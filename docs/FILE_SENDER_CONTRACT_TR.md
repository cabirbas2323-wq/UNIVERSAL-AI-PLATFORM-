# Deneysel v4 dosya gönderici sözleşmesi (UI/transport bağlı değil)

Bu bağımsız bileşen dosya seçmez, dosya yolu açmaz, dosya yazmaz, yüklemez veya indirme başlatmaz. Bir authenticated encrypted P2P pair için, mevcut v4 capability hazır ve üyelik iptal sinyali aktif olduğunda kullanılması amaçlanmıştır. İleride gerçek transport katmanı bu bağlamı kendisi sağlamalıdır.

- Yalnız açık yerel onay ile 1–1.048.576 byte sentetik/seçili buffer kabul edilir; NFC güvenli dosya adı, MIME allowlist, canonical 16-byte random base64url ID. CSPRNG ve WebCrypto SHA-256 kullanılır.
- Kaynak buffer ayrık kopyalanır; açık authenticated alıcı kabulü olmadan chunk verilemez. En çok bir adet bekleyen chunk; yanlış, yinelenen veya gelecekteki ACK sözleşmeyi sonlandırır. 12.000 byte chunk sınırı, en çok 88 chunk.
- Son chunk ACK yalnız alım bildirimidir. Durum ayrı awaiting-verification olur; yerel byte kopyası temizlenir. Yalnız aynı transfer ID ve SHA-256 içeren authenticated alıcı sonucu digest-acknowledged durumuna geçebilir. Bu, alıcının diske kaydettiğini veya kullanıcı tarafından indirildiğini kanıtlamaz.
- Üyelik iptali, capability kaybı veya close yeni veri yayınını kapatır; async digest tamamlanmış olsa bile iptalden sonra offer dönmez. JS/WebCrypto iç kopyalarının işletim düzeyinde adli silinmesi garanti edilmez.

Bu çalışma sentetik veriler ve native WebCrypto ile kontrat testidir. Uygulamanın mevcut text/room transport'u değiştirilmedi. Authenticated packet codec, ACK ve digest result mesajı şeması, transport seviyesinde replay/backpressure, zaman aşımı, gerçek iki tarayıcıda end-to-end dosya akışı ve kullanıcı kabul/indirme ekranı bundan sonra yapılmalıdır.
