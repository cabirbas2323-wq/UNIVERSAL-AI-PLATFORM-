# Universal AI Platform: çevrimdışı yerel demo

Bu demo, gerçek AI hesabı veya API anahtarı kullanmadan mevcut platform işlevlerinin birlikte çalıştığını denetler. Linux üzerinde test edilmiştir. Windows'ta WSL kullanabilirsiniz; yerel Windows için bu demo henüz doğrulanmamıştır.

## Çalıştırma

1. Node.js 22.13+ ve Bun ile proje klasöründe kilitli bağımlılıkları kurun:
   `bun install --frozen-lockfile`
2. `npm run check` ile tip kontrolü, `npm test` ile birim/entegrasyon testleri çalıştırın.
3. `npm run smoke` derlenmiş API sunucusunu geçici bir SQLite veritabanıyla ve 127.0.0.1'de boş bir portla başlatır. Sahte sağlayıcı süreçlerini test klasörüne kopyalar. Mevcut verilerinizi veya gerçek hesaplarınızı kullanmaz. Test sonunda geçici dosyalar temizlenir.

## Beklenen altı PASS satırı

- Çalışma alanı, üç hazır oda, kullanıcı/oda üyeliği; otomatik araç izni yok.
- Üç ayrı sahte Gemini/Codex/Claude ACP süreci; bağımsız yanıtlar ve özel oturum olayları.
- İki tarafın açık mesajlaşma izni; farklı odalara erişim ve özel mesaj geçmişi reddedilir.
- MCP araç çağrısı varsayılan olarak engellenir. İzin verilince çağrı yapılır, yanıt doğrulanmamış olarak kaydedilir, aynı işlem anahtarıyla yinelenmez ve izin iptalinden sonra reddedilir.
- Oda sahibi çalışan ACP oturumunu durdurabilir; sürecin gerçekten kapandığı doğrulanır. Sahte durum değişiklikleri reddedilir.
- Sunucu yeniden başlatıldığında oda, mesaj ve denetim kaydı korunur; eski sağlayıcılar veya MCP sunucuları canlı görünmez.

## Sorun giderme

- Node sürümünüzü `node --version` ile denetleyin. SQLite desteği için en az Node 22.13 gereklidir.
- Derleme hatası varsa `npm run check` çıktısını inceleyin. Bağımlılıkları değiştirmeden kilit dosyasından yeniden kurun.
- Demo, gerçek sağlayıcı hatası değildir; yerel alt süreç, port, dosya veya güvenlik denetiminde başarısız olursa hata metnini gösterir. Gerçek hesabınızı bağlamayın.
- Windows'ta komut POSIX sinyal/çalıştırılabilir dosya düzeni nedeniyle açıkça durur. WSL kullanın veya normal testleri çalıştırın.

Bu, gerçek Gemini/Codex/Claude erişimi, uzaktan kullanıcı doğrulama, OS seviyesinde sandbox veya P2P bağlantı testi değildir. Yerel geliştirme dışında sunucuyu açmayın. İzin verilen MCP sonucu bile dış dünyadaki etkiyi tek başına kanıtlamaz.

## Yerel arayüzü elle kullanma

PowerShell'de `$env:UAP_ENABLE_INSECURE_DEV_AUTH = "true"`, Linux/WSL'de `export UAP_ENABLE_INSECURE_DEV_AUTH=true` çalıştırın; ardından `npm run dev` ve tarayıcıdan http://127.0.0.1:3000 adresini açın.

1. Geliştirme kullanıcı kimliğini seçin ve Alanları yükle düğmesine basın.
2. Alan ve oda oluşturun veya üç hazır geliştirme odası şablonunu uygulayın.
3. Yalnız kendi bilgisayarınızda kurulu, yapılandırılmış bir ACP sağlayıcısını bilinçli olarak başlatın. İstem için oturumu seçin; izin istenirse Bekleyen izinleri kontrol et düğmesini kullanın. İzin içeriğini inceleyin; otomatik onay yoktur.
4. İki oturum da mesajlaşmaya açıkça izin verirse aynı odada mesaj gönderebilirsiniz; bu mesaj kendiliğinden AI istemine dönüştürülmez.
5. Durum ve denetim alanında API, izinler, audit ve MCP sunucu bilgilerini inceleyin.

Bu arayüz yalnız geliştirme içindir. Gerçek kimlik doğrulama, genel ağdan erişim, kullanıcı davet sistemi ve uzaktan P2P henüz tamamlanmamıştır.
