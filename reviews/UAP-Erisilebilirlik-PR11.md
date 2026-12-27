# Universal AI Platform | Erişilebilirlik incelemesi
**PR #11 · plan/initial-implementation-roadmap · 73b8b7e8d230779bcbc7fb339fd416b3abb89dab**

## Karar
İlk düzeltme, bir API isteğinin nasıl sonuçlandığını odağı taşımadan bildirmek olmalı. Klavye ile istek başlatılabiliyor. Yanıt ise düğme grubunun sonunda sessizce değişebilen bir metin bloğunda yer alıyor.

[Kapsamdaki kaynak kod](https://github.com/cabirbas2323-wq/UNIVERSAL-AI-PLATFORM-/blob/73b8b7e8d230779bcbc7fb339fd416b3abb89dab/src/server.ts#L127-L208) içinde GET / tarayıcıya bir tanıtım sayfası ve Quick API Inspector sunuyor. Ayrı bir üretim paneli saptanmadı. main dalının e74e786 sürümündeki HTML şablonuyla karşılaştırmada yalnızca adaptör listesindeki Playwright satırının Chromium ve Touchpoint açıklamalarıyla değiştiği görüldü. main çalıştırılmadı.

## Tarayıcıda doğrulananlar
Node 24.22.3 ile temiz bir arşiv kopyasında npm run dev çalıştırıldı. Playwright, başsız Chromium 156.0.8078.79 ile http://127.0.0.1:39117/ adresini açtı. Test yerel ve kimlik bilgisi olmadan yapıldı.

- Erişilebilirlik ağacında sekiz düğmenin de adı görünen yöntem ve yol ile eşleşti. Tab sırası kaynak sırasını izledi (src/server.ts, 175–182). GET grubunda health → workspaces → workspaces/ws_default/rooms → adapters → acp/providers → rooms/room_default/audit, ardından POST grubunda acp/sessions → coordinates/convert. Son düğmeden Shift+Tab ile sessions düğmesine dönüldü. Kısa yanıtla son düğmeden ileri gidildiğinde sayfa içinde odak kilitlenmedi.
- Sekiz odakta hesaplanan çerçeve rgb(16,16,16) auto 1px idi. İlk düğmenin ekran görüntüsünde koyu odak çizgisi açıkça görüldü. 320 CSS piksel genişlikte çalışma alanları hata yanıtıyla belge genişliği 320 kaldı.
- GET /api/health Enter ile 200, GET /api/workspaces Boşluk ile 401 verdi. İkinci sonuç kimlik doğrulamasız denemeye aittir. Klavye etkinleştirmesi iki durumda da çalıştı. Çıktı yükseklikleri 170 ve 129 pikseldi, dikey kaydırma gerekmedi.

## Kaynak incelemesi ve kontrast
src/server.ts 127–173 içinde İngilizce içerikle uyumlu lang="en", sayfa başlığı, bir h1, bölüm h2’leri ve doğal listeler var. Ana içeriği çevreleyen main yok. 175–182 içinde doğal button kullanımı klavye ve adlandırma için iyi bir temel sağlıyor.

134–142 satırlarındaki sRGB renklerinden bağıl parlaklıkla hesaplanan oranlar aşağıda. Sayfa zemini için varsayılan beyaz kabul edildi.

| Öğe | Renk çifti | Oran |
|---|---|---|
| Gövde | #111827 / #ffffff | 17,74:1 |
| Açıklama | #4b5563 / #ffffff | 7,56:1 |
| JSON | #f3f4f6 / #111827 | 16,12:1 |
| Düğme kenarı | #d1d5db / #ffffff | 1,47:1 |

Üç metin çifti normal metinde 4,5:1 hedefini aşıyor. Düğmenin beyaz dolgusu ile sayfa aynı renkte. Zayıf kenar, özellikle yan yana uzun yolların tıklanabilir alanlarını ayırt etmeyi zorlaştırabilir. Kenarın işlevi tanımak için gerekli olup olmadığına göre değerlendirilmesi gerekir. Tek başına bu oran kesin uygunsuzluk kararı verdirmez.

## Düzeltme sırası ve kabul testleri

1. **P1 — İstek durumunu duyurun.** 184–201 satırlarında yükleme, HTTP sonucu ve ağ hatası aynı pre öğesinin textContent değerini değiştiriyor. Canlı durum bölgesi yok. Ekran okuyucu kullanan kişi değişikliği kaçırabilir. Önceden DOM’da bulunan kısa bir role="status" alanında yöntem, yol ve sonucu bildirin. JSON ayrı kalsın. 173 ve 191 civarındaki user_owner bilgisinin yetki garantisi vermediğini açıklayın. **Kabul testi** — Ekran okuyucuyla 200, 401 ve bağlantı hatasını deneyin. Odak düğmede kalsın, sonuç bir kez bildirilsin, tüm JSON kendiliğinden okunmasın. 401 için anlaşılır oturum yönlendirmesi verilsin.
2. **P2 — Uzun yanıtlara erişimi güvenceye alın.** 140 ve 184 satırlarında yükseklik sınırlı ve yatay kaydırma açık. Çıktının özel bir erişilebilir adı yok. Uzun içerikte risk henüz doğrulanmadı. main ekleyin, çıktı için görünür başlık ve onunla adlandırılmış bölge kullanın. Taşma olduğunda klavyeyle odaklanabilmesini sağlayın. **Kabul testi** — Uzun satırlı ve 320 pikselden yüksek örnek yanıtta Chromium ve Firefox ile bölgeye ulaşın, iki eksende kaydırın, Tab ve Shift+Tab ile çıkın. Odak görünür kalsın.
3. **P2 — İşlemin etkisini düğmede belirtin.** 181–182 satırlarındaki POST yolları teknik olarak benzersiz. Özellikle oturum oluşturma etkisi hızlı taramada kaçabilir. Görünen yola “Create Gemini session” ve “Convert sample coordinates” gibi kısa açıklamalar ekleyin. **Kabul testi** — Erişilebilir ad görünen ifadeyi ve yolu içersin. Kullanıcı etkinleştirmeden hangi işlemin oturum oluşturduğunu ayırt edebilsin.
4. **P2 — Düğme sınırlarını güçlendirin.** 141–142 satırlarında daha koyu bir kenar seçin, mevcut odak görünürlüğünü koruyun. **Kabul testi** — Normal ve üzerine gelinmiş durumda kenar ile bitişik zeminler arasında en az 3:1 hedefleyin. Klavye odağını her iki durumda ve yüksek kontrast modunda ayrıca kontrol edin.

## Sınırlar
Ekran okuyucu, Firefox, Safari, zorunlu renkler, oturum açılmış akışlar, uzun JSON ve POST işlemleri denenmedi. Görsel odak incelemesi ilk düğmeyle sınırlıydı. Kontrast hesabı kaynak renklerine dayanıyor. Bu rapor tam WCAG uygunluk belgesi değildir. Proje dosyaları değiştirilmedi.
