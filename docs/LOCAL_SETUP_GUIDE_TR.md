# Yerel kurulum sihirbazı

Bu rehber kaynak klasörü ve Node gerektiren staged preview içindir. Windows
kullanıcısına Node/Bun kurdurmayan daha kolay yol, workflow artifact'indeki
`UAP-Windows-x64-Portable.zip` dosyasını çıkarıp
`Start-UAP-Portable.cmd` dosyasını açmaktır; paketin adımları ve doğrulama
bilgileri kaynak depodaki Windows portable kurulum rehberinde yer alır.

Windows'ta kaynak/staged-preview ZIP'ini çıkardıktan sonra `Start-UAP-Setup.cmd` dosyasını açın. macOS/Linux'ta `sh Start-UAP-Setup.sh` çalıştırın. Başlatıcı Node.js 22.13+ kullanır; eksikse [resmi Node.js indirme sayfasını](https://nodejs.org/en/download) kullanarak kendiniz kurun. Temiz staged preview için ilk bağımlılık hazırlığında ayrıca PATH içindeki mevcut Bun gerekir; resmi adımlar [Bun kurulum belgesindedir](https://bun.sh/docs/installation). Sihirbaz otomatik runtime indirmez veya yönetici yetkisi istemez. Yalnız temiz staged preview için, kullanıcı açıkça onaylarsa kilitli bağımlılık kurulumu yapar. Bağımlılık klasörü zaten varsa kurulum seçeneğini gizler; normal açılışta yeniden kurulum denemez. Sihirbaz yalnız etkileşimli terminalde çalışır; yönlendirilmiş/TTY olmayan çağrıda child başlatmaz.

Kaynak ve önizleme paketinde üç temel seçenek sunulur:

1. **Geçici demo:** önce salt okunur `--check`, sonra geçici RAM modunda tek çalıştırmalık yerel token gösterimi. Kalıcı profil veya hesap oluşturmaz.
2. **Mevcut ayrı profil:** dizin yolunu yazın. Başlatıcı önce `--check` yapar, ardından mevcut profili açar. Sihirbaz mevcut profil ayarlarını sıfırlamaz; normal runtime açılırsa kullanıcının kalıcı SQLite verileri olağan uygulama davranışıyla işlem görebilir.
3. **Yeni ayrı boş profil:** yeni mutlak yerel dizin yolu ve açık `evet` gerekir. İlk olarak `--check-new-profile` salt okunur paket/ayar ön kontrolü yapılır: Node, bağımlılık, derleme, arayüz dosyaları ve ayrı profil ile uyumlu çalışma ayarları kontrol edilir; profil ve token oluşturulmaz. Ardından mevcut `local-owner-profile.mjs --init` aracı atomik, yalnız yeni dizin oluşturur. Token yalnız etkileşimli terminalde bir kez gösterilir; güvenilir parola kasasına kaydedin. Sihirbaz sonrasında açmayı ayrıca sorar; `hayır` derseniz yalnız hazırlık yapılır.

1, 2 veya 3 ile başlatmadan önce varsayılan sistem tarayıcısının açılmasını ayrıca seçebilirsiniz. `evet` verilirse mevcut başlatıcının `--open-browser` seçeneği kullanılır; `hayır` seçeneği yalnız terminalde çalıştırır. Bu seçim otomatik değildir.

Yalnız `PREVIEW-MANIFEST.json` içeren, kaynak `src/` ve `node_modules/`
bulunmayan temiz önizleme paketinde ek **4. Kilitli bağımlılıkları kur**
seçeneği görünür. İlk kurulumdan sonra `node_modules/` bulunacağı için bu
seçenek gizlenir; sonraki açılışlarda bağımlılık kurulumu tekrarlanmaz.
Bu, ilk kez hazırlanan önizleme için isteğe bağlıdır. Önce güvenilir
yayıncıdan aldığınız ZIP/manifest özetini bağımsız olarak karşılaştırın.
Sihirbaz PATH içindeki mevcut yerel **Bun** yürütücüsünü (Windows'ta
`bun.exe`) bulur, tam yolunu ve çalışacağı paket klasörünü gösterir:
`bun install --frozen-lockfile`. Bun'u kendisi indirmez/yüklemez veya
npm'e geçmez. Kullanıcı **evet** demeden kurulum ve subprocess yoktur.

Onaydan sonra mevcut manifest doğrulayıcısı ve sabitlenen **yerel**
manifest SHA-256 özeti kullanılarak bütün listelenmiş dosyalar doğrulanır.
Bu yerel özet bir yayıncı imzası, bağımsız güven kanıtı veya tedarik
zinciri denetimi değildir. Temiz klasörde mevcut `node_modules`,
ek kök dosyası/config/symlink veya üst dizinde başka paket projesi/config
varsa sihirbaz bu kurulumu reddeder. Kurulumdan hemen önce manifest,
`package.json`, `bun.lock`, kök düzeni ve seçilen Bun yürütücüsü tekrar
kontrol edilir. Aynı güvenilen klasörü eşzamanlı değiştirmeyin.

Kurulum ağdan kilitli paketleri indirebilir ve `node_modules` ile geçici
ayrı cache/HOME oluşturur; Bun'un izinli bağımlılık kurulum betikleri
çalışabilir. UAP hesabı/AI anahtarı veya kullanıcıya özgü npm/Bun
environment ayarları alt sürece aktarılmaz. Güvenilir Bun ve paket
kaynakları gerekir; bu bir OS sandbox'ı değildir. Geçici önbellek
temizlenir. Kurulumdan sonra manifest tekrar doğrulanır ve yalnız
`--check-new-profile` salt okunur hazırlık kontrolü çalışır.
**Profil, token, sunucu veya tarayıcı açılmaz.** Başarılıysa aynı sihirbaz
ana menüyü yeniden gösterir; 4. seçenek kaybolur ve bağımlılık kurulumu
tekrarlanmaz. Oradan 1, 2 veya 3'ü seçip başlatmayı, ayrıca tarayıcı
açılmasını tercih edebilirsiniz. Menüde q veya Ctrl+C iptal ederse
başlatma yapılmaz. Kurulum iptal/başarısız olursa otomatik
tekrar/temizlik yapılmaz; kısmi `node_modules` kalabilir. Eski klasörü
koruyup güvenilir ZIP'i yeni temiz klasöre çıkarın.

Herhangi bir ön kontrolde hata olursa runtime açılmaz. Yeni profil ilk ön kontrolü başarısız olursa profil/token oluşturulmaz; terminalde belirtilen eksik bağımlılık/derleme veya ayar hatasını giderip tekrar deneyin. Sonraki, gerçek profil ön kontrolü başarısız olursa hazır profili ve tokenı koruyun; hatayı giderdikten sonra 2. seçeneği kullanın. Ön kontrol ağ/port erişilebilirliğini veya bütün dosyaların kriptografik bütünlüğünü kanıtlamaz. Yeni profil init hata verirse var olan dizin üzerine yazılmaz. Seçim sırasında Ctrl+C veya q iptal eder; runtime başlatıldıysa Ctrl+C normal sunucu kapanışını ister. Başarısız veya iptal edilen hazırlık yeni başlatma aşamasına geçmez; Windows sarmalayıcı başarısızlıkta mesajın okunması için bekler. Başarısız ön kontrol/hazırlık sıfırdan farklı çıkış kodu döndürür. Sihirbaz 1/2/3 ve doğrulama çocuk süreçlerini sabit `process.execPath` ve argüman dizisiyle, 4. seçenekte Bun kurulumunu da doğrulanan mevcut mutlak Bun yolu ve sabit argümanlarla, her durumda `shell: false` kullanarak başlatır. Token argüman, URL veya sihirbaz loguna eklenmez; init aracı kendi tokenını yalnız terminale yazar.

Sarmalayıcı ve 1/2/3 seçenekleri paket kurmaz. Yalnız temiz önizlemedeki 4. seçenekte, ayrı açık onaydan sonra yukarıdaki kilitli Bun kurulumu ağ/disk kullanabilir. Tarayıcı yalnızca 1/2/3 akışında açık `evet` seçilirse açılır. Cloudflare/AI hesabı oluşturulmaz. Mevcut `Start-UAP-Preview` geçici demo davranışı aynı kalır.

> Windows davranışı fiziksel Windows makinesinde sınanmadı. Güvenlik kontrolleri mevcut Windows uyumlu profil/launcher araçlarına devredilir; burada Linux PTY/CLI ve portable staging kontrolü çalıştırılmıştır.

**Ağ kısıtlaması:** 30 Aralık izole Linux denemesinde gerçek Bun 1.5.0 ve doğrulanmış taze önizleme, kilitli paket indirmesine başladı; ağ ortamının DNS kısıtlaması nedeniyle kurulum tamamlanmadı. Sihirbaz güvenli biçimde durdu, profil/token/sunucu oluşturmadı. Sihirbaz kullanıcıya ait proxy/registry veya AI anahtarlarını otomatik devralmaz. Kendi güvendiğiniz terminalde ağ ayarlarını doğrulayıp temiz ZIP üzerinde belgelenen manuel `bun install --frozen-lockfile` yolunu seçebilirsiniz. Fiziksel Windows ağ/kurulum doğrulanmamıştır.
