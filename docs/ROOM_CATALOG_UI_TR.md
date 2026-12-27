# Hazır oda kataloğu: Türkçe yerel panel

Bu yeni panel çalıştırılan Universal AI Platform sunucusunun yerel ana sayfasında (`/`) bulunur. Mevcut **Yazılım geliştirme için 3 hazır oda oluştur** düğmesi geriye uyumluluk için korunmuştur.

1. Yerel geliştirme kimliğinizi girin ve **Alanları yükle** düğmesine basın.
2. Bir çalışma alanı seçin.
3. **Kataloğu getir** düğmesi sürümlü katalogdaki yedi iş akışını gösterir.
4. Açılır listeden bir şablonu ve tam sürümünü seçin. Açıklaması, önerilen roller, gereken kaynak beyanları ve yetenek ipuçları görüntülenir.
5. **Seçilen sürümün odalarını oluştur** düğmesine basmak ayrı bir açık işlemdir. Sahip/editör yetkisi gerekir. Bilinmeyen veya seçilmemiş bir sürüm çağrısı yapılmaz.

Aynı bölümde **Yeteneklere göre oda önerisi** alanına şu örnek gibi yalnızca yapılandırılmış beyanlar girilebilir:

```json
{
  "tools": [
    {
      "toolId": "editor:render",
      "capabilities": ["video.edit", "video.render"]
    },
    {
      "toolId": "editor:inspect",
      "capabilities": ["media.inspect", "media.read"]
    }
  ],
  "resources": ["editing-brief"]
}
```

**Oda önerilerini göster** düğmesi üyelik kontrolü uygulanan yerel öneri API'sini çağırır. Eşleşen ipuçları, araç kimlikleri, eksik kaynak/ipuçları, her oda için eşleşmeler ve bilinmeyen ipuçları listelenir. Sonuç doğrulanmamış beyanlardan hesaplanır; izin, araç kaydı, gerçek keşif veya istatistiksel güven düzeyi değildir. Öneri seçili şablonu değiştirmez, oda/ajan oluşturmaz ve araç çalıştırmaz. Oda oluşturma seçimi yine ayrı düğmededir.

Kimlik değişince eski katalog seçimi ve beyanlar temizlenir; geçersiz veya yinelenen beyanlar API'ye gönderilmez. Çalışma alanı değişince beyanlar ve öneri sonucu temizlenir. API'nin kullanıcı ve rol doğrulaması her durumda geçerlidir.

Bu sürümde arayüz DOM sözleşme testleri gerçek HTTP sunucusuna karşı çalıştırılmıştır. Bu testler gerçek tarayıcı/piksel görünümü veya ekran okuyucu davranışı doğrulaması değildir. Gerçek eklenti yeteneklerinin otomatik keşfi hâlâ yapılmamaktadır; kullanıcı veya bağlı AI beyanları kendisi hazırlar.
