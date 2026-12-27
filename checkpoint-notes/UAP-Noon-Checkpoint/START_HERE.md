# Universal AI Platform — 26 Aralık 2026 öğlen teslimi

**Durum:** Geliştirilmiş yerel MVP ve ayrı deneysel mesaj/sinyalleşme prototipleri. Projenin tamamı bitmiş veya üretime hazır değildir.

## Dosyalar

- `UAP-Source/`: Test edilmiş tam proje kaynak kodu. GitHub'dan başka bir dal indirmenize gerek yok.
- `UAP-Source/docs/PROJECT_VISION_TR.md`: Burak'ın tam nihai proje tanımı ve sekiz hedefe göre doğrulanmış/eksik durum. README bu belgeye bağlanır.
- `UAP-Noon.patch`: Orijinal PR #11 dalındaki **73b8b7e8d230779bcbc7fb339fd416b3abb89dab** commit'ine göre tüm değişiklikler. Bu, public main'e doğrudan uygulanacak bir yama değildir.
- `CHECKPOINT.md`, `BLOCKERS.md`: Geliştirme aşamaları ve çözülemeyen/henüz doğrulanmamış işler.
- `round11-clean-tests.log`, `round11-clean-smoke.log`, `round11-install.log`, `round11-apply.log`: Temiz kopya doğrulamasının somut çıktıları.

## Kurulum

ZIP dosyasını boş bir klasöre çıkarın. Terminali `UAP-Source` klasöründe açın. Node.js 22.13+ ve Bun gereklidir. Linux bulut bilgisayarında Node 24.24.0 ve Bun 1.5.0 ile kilitli kurulum ve aşağıdaki kontroller doğrulandı:

```sh
bun install --frozen-lockfile
npm run check
node --import tsx --test src/tests/*.test.ts
npm run build
```

Normal ortamda `npm test` de aynı test dosyalarını çalıştırır. Bulut çalışma ortamının IPC kısıtlaması nedeniyle doğrudan Node komutu kullanıldı. Temiz kopyada 76/76 test başarılı. Nihai proje tanımının eklenmesinden sonra yeniden yapılan temiz kopya doğrulaması da 76/76 test ve 6/6 demo ile başarılıdır.

Linux / WSL'de gerçek sağlayıcı hesabı kullanmadan yerel senaryo testi:

```sh
npm run smoke
```

6/6 senaryo başarılıdır. Bu komut kendi geçici SQLite dosyasını ve sahte ACP/MCP süreçlerini kullanır. Windows yerel smoke betiği henüz desteklenmiyor; Linux veya WSL kullanın.

## Türkçe yerel yönetim paneli

Windows PowerShell:

```powershell
$env:UAP_ENABLE_INSECURE_DEV_AUTH = "true"
npm run start
```

Linux / WSL:

```sh
UAP_ENABLE_INSECURE_DEV_AUTH=true npm run start
```

Tarayıcıda http://127.0.0.1:3000 adresini açın; yerel kimliği seçin ve alanları yükleyin. Bu geliştirme kimliği gerçek giriş değildir. Gerçek ACP sağlayıcısı başlatmadan önce kendi bilgisayarınızda ilgili CLI'nın güven ortamını ve hesabını yapılandırmanız gerekir. Panelin gerçek tarayıcıda görsel/screen reader testi henüz yapılmadı.

Detaylı Türkçe kullanım: `UAP-Source/docs/LOCAL_SMOKE_TR.md`; güvenlik: `UAP-Source/docs/SECURITY.md`; ayrı P2P prototipleri: `UAP-Source/docs/PEER_MESSAGES.md`.

## Yama kullanmak isterseniz (isteğe bağlı)

Yalnızca **73b8b7e8d230779bcbc7fb339fd416b3abb89dab** tabanındaki ayrı, temiz bir çalışma kopyasında:

```sh
git apply --check /yamayı-çıkardığınız-yol/UAP-Noon.patch
git apply /yamayı-çıkardığınız-yol/UAP-Noon.patch
```

Ana dala push/merge veya deploy yapmayın; önce değişiklikleri inceleyin. Bu yama tam tabanda temiz uygulanarak kaynak karşılaştırması, kilitli bağımlılık kurulumu ve testler doğrulandı. Public main'deki eski kurulum talimatları bu teslimin tabanı değildir.

**Güvenlik:** Sunucu yalnız loopback'te çalışır. Gerçek doğrulama, OS sandbox, gerçek WebRTC/Cloudflare/TURN bağlantısı ve 50 ajan yük testi eksiktir. Gerçek hesap bilgileri, özel mesajlar veya veritabanı bu arşive dahil değildir.
