# 00.00 TRT'ye kadar devam öncelikleri
Kullanıcının güncel vizyonu: her kullanıcı kendi cihazı ve AI hesabı, Cloudflare sadece signaling, yalnız izinli mesaj paylaşımı, oda sahibi ayrılırsa oda kapanır, AI planner platforma ait değil. Ana dal, diğer Codex işleri ve önceki ZIP değişmez.
- Tur 1 (19:50–19:55, tamam): belgesel CDP kimliği, güvenli bağlam ve postcondition, 225 test.
- Tur 2 (20:28 tamam; 20:30 planlı): bağlam değişiklik/olay tüketimi; asgari veri, bounded/sequenced olay sinyalleri ve tekrar kontrolü; API/SDK güvenliği + test.
- Tur 3 (21:38 tamam; 21:30 planlı): P2P signaling/transport güvenliği, local-only ve bağlantı yaşam döngüsü; mümkünse gerçek Chromium/RTC yerel test, değilse gerçek durum blokere. En az bir anlamlı testli kod iyileştirmesi.
- Tur 4 (22:37 tamam; 22:30 planlı): bağımsız oturum/oda/izin/ajandan ajana paylaşım güvenliği ve dayanıklılığı; yalnız mevcut altyapıya uyan iş, yeni planner yok.
- Tur 5 (23:33 tamam; 23:30 planlı): temiz kurulum, güvenlik/regresyon, kaynak manifest/yama, güncel ZIP ve CHECKPOINT/BLOCKERS. 00:00 sonrası yeni çalışma yok. Bu plan bağımsız turda mevcut kod/testlere göre uyarlanabilir. Kullanıcıya kesin olmayan sonuç veya sahte tamamlanma oranı verme.
Her tur yeni checkpoint versiyonu ve son testleri kaydetsin; sandbox scratch uçucu, Library checkpoint dayanıklı kaynaktır.
