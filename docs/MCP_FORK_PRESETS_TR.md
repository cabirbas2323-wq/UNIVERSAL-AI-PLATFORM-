# İsteğe bağlı gerçek Filesystem MCP entegrasyonu

Universal AI Platform bir adapter altyapısı sağlar; üçüncü taraf MCP sunucusunu kendiliğinden kurmaz, başlatmaz veya izin vermez. Bu kılavuz kullanıcı forkunda incelenen gerçek Filesystem MCP sunucusunu ayrı, **salt okunur** yerel bir süreç olarak kullanır. Kendi hesabınız, bilgisayarınız ve seçtiğiniz kaynaklara erişim kuralları korunur. Bu bir işletim sistemi sandbox'ı değildir.

## Kaynak ve lisans

- İncelenen upstream: [modelcontextprotocol/servers, commit `172e0d52`](https://github.com/modelcontextprotocol/servers/tree/172e0d52ae4add9ce7bbade3bfa842fce34157ce/src/filesystem). Kullanıcının forkunda aynı commit karşılaştırıldı.
- Test edilen yayımlanmış paket: [`@modelcontextprotocol/server-filesystem@2.4.3`](https://www.npmjs.com/package/@modelcontextprotocol/server-filesystem/v/2.4.3), [manifest](https://github.com/modelcontextprotocol/servers/blob/172e0d52ae4add9ce7bbade3bfa842fce34157ce/src/filesystem/package.json), Node **24 veya üstü**. UAP çekirdeği Node 22.13+ desteklemeye devam eder; bu harici test/araç için Node 24 gerekir.
- İnceleme ve gerçek npm kurulumu aynı paket sürümüne dayanır; npm kaydındaki integrity `sha512-g+5xMPY87CCmzLOiWkv5bL9P7cNLGrO51NErCtEGge7R4tsTqOlIWYUcYXV1SxfDdYpTLtqL2+SiWdrZXHlkVQ==` kurulan ayrı paket kilidinde de doğrulandı. Kaynak commit ile npm dağıtımının birebir üretilmesi kanıtlanmış değildir.
- [Upstream LICENSE](https://github.com/modelcontextprotocol/servers/blob/172e0d52ae4add9ce7bbade3bfa842fce34157ce/src/filesystem/LICENSE): MIT ve Apache-2.0 kod lisansı geçişi; spesifikasyon dışındaki dokümanlar CC-BY-4.0. Kurulan paketin LICENSE dosyası SHA-256 `0382b0057770ca05e9c350a50aa3b1c1fea84da0bc81d723bf00b9aa841be58a`. Paket ve bağımlılıkları UAP kaynak arşivine kopyalanmadı, otomatik bağımlılık yapılmadı. Yeniden dağıtım öncesinde tüm transitif lisans, telif ve varsa NOTICE yükümlülüklerini ayrıca inceleyin; UAP'nin MIT lisansı üçüncü taraf lisanslarını değiştirmez.

## Yerel ve izole kurulum

Bir **ayrı boş klasör** içinde ve inceleme yaptıktan sonra operatörün kendisi tam sürümü kurabilir. Bu örnekte kurulum betikleri kapatılır:

```sh
npm install --ignore-scripts --save-exact @modelcontextprotocol/server-filesystem@2.4.3
```

Paketle gelen `LICENSE`, `package.json`, çözülmüş `package-lock.json` ve integrity'yi kontrol edin. `@latest`, otomatik indirip çalıştırma ve gerçek token kullanımı yoktur. Ürünün normal çalışması bu paketi gerektirmez.

Odanın sahibi, [MCP yerel kurulum rehberinde](MCP_SETUP.md) tarif edilen mevcut kayıt mekanizması ile sunucuyu açıkça kaydedebilir. Komut mutlak Node 24 executable yoludur; argümanlar ayrı dizidir:

```json
{
  "name": "Salt okunur proje dosyaları",
  "command": "<mutlak Node 24 executable yolu>",
  "args": ["<mutlak kurulu MCP paketinin dist/index.js yolu>", "--read-only", "--confine-roots", "<mutlak izinli proje klasörü>"],
  "envKeys": []
}
```

Mutlak izinli klasör, açıkça seçilmiş **dar ve güvenilir** bir proje veya test dizini olmalı. Bilgisayar kökü, ev dizini, parolalar, oturum dosyaları ve tüm GitHub hesap verilerine erişim vermeyin. `--read-only` araç listesinden yazma araçlarını çıkartır; `--confine-roots` legacy MCP Roots kapsamının operatörün dizinlerinden dışarı genişlemesini sınırlar. Kaynak: [upstream kullanım ve sınırları](https://github.com/modelcontextprotocol/servers/blob/172e0d52ae4add9ce7bbade3bfa842fce34157ce/src/filesystem/README.md).

Oda üyeleri keşif yapabilir ama bu çağrı izni değildir. Ajan oturumuna yalnız gerekli kesin `serverId:toolName` kapsamı verilir (örneğin `read_text_file`), diğer araçlar varsayılan olarak reddedilir. İş bitince izni iptal edip sunucuyu kaldırın. Araç çıktısı kendi başına eylemin kesin doğrulanması olmaz. Bu yöntem kullanıcının OS yetkilerini azaltmaz, kötü niyetli yerel executable'ı engellemez ve eşzamanlı dosya değiştirme/hardlink/junction risklerini ortadan kaldırmaz. Özellikle Windows'ta upstream'in belirttiği dosya sistemi yarış sınırları ayrıca değerlendirilmelidir.

## Gerçek yerel smoke (geliştirici)

`npm run build` sonrası, Node 24 ile daha önce ayrı kurduğunuz, doğrulanmış paket girişini verin. Test kişisel dosyalar üzerinde çalışmaz; kendi geçici iki klasörünü ve sentetik metnini oluşturur. Linux'ta çalıştırıldı; Windows testi henüz yoktur.

```sh
UAP_ENABLE_FILESYSTEM_FIXTURE=1 \
UAP_FILESYSTEM_MCP_ENTRY=/absolute/path/node_modules/@modelcontextprotocol/server-filesystem/dist/index.js \
node scripts/mcp-filesystem-fork-smoke.mjs
```

Kontroller: gerçek stdio MCP legacy başlatma, açık onaylı yerel SDK kayıt makbuzu ve bağımsız oda listesi doğrulaması; sahip dışında doğrudan API ve SDK kayıt reddi; yazma araçlarının yokluğu; izin verilmemiş oturum/araç/diğer oda reddi; izinli sentetik metin okuması ve `unverified`; idempotency tekrarının reddi; izinli dizin dışındaki mutlak yol, `..` geçişi ve symlink sızıntısının reddi; izin iptali, server removal ve sentetik dosyaların değişmediğinin kontrolü. Symlink desteklenmiyorsa test bunu açıkça bildirir. `envKeys: []` ile gerçek hesap anahtarı veya canlı servis yoktur. Bu test ayrı npm paketini otomatik indirmez, ekleme/çalıştırma eylemini normal UAP akışına bağlamaz.

## Diğer değerlendirilen forklar (henüz entegre değil)

- [GitHub MCP, `6fbcd00`](https://github.com/github/github-mcp-server/tree/6fbcd00b2034502ba3001a49dfaf93593aee7069), MIT: yerel `stdio`, `--read-only` ve belirli araçlarla sınırlandırma. Gerçek hesap/PAT gerektiği için gerçek bağlantı doğrulanmadı ve bugün credential kullanılmadı.
- [Playwright MCP, `2337aff`](https://github.com/microsoft/playwright-mcp/tree/2337aff0213d28db41d3e3daf48cee19b3d0bd82), Apache-2.0: ayrı izole browser fixture potansiyeli, alpha Playwright bağımlılığı ve origin allowlist'in tek başına güvenlik sınırı olmaması nedeniyle varsayılan entegrasyon yapılmadı. Sonraki [sabit 0.0.88 gerçek yerel stdio/Chromium fixture](PLAYWRIGHT_MCP_FIXTURE_TR.md) başarılı oldu; hâlâ varsayılan kurulum, gerçek profil veya ağ sandbox iddiası yok.
- Godot MCP: genel proje yollarını oda kapsamına güvenli şekilde bağlayıp kanonik symlink/junction kontrolleri yapmadan izinlendirilmemeli. Merkezi planner gerektiren AgentTeams türü projeler UAP'nin BYO-AI mimarisi için zorunlu bağımlılık yapılmadı.

### Doğrulanmamış hazır oda önerileri (kurulum veya izin değildir)

MCP oda öneri API'sinin varsayılan `rulesetVersion: 1` davranışı değişmez. Yeni dashboard, ayrı `rulesetVersion: 2` seçimiyle incelenen Filesystem MCP'nin yalnız kesin `read_file`, `read_text_file`, `read_multiple_files` (document.read) ve `read_media_file` (media.read) adlarından aday yetenek çıkarır. Yeni SDK'da `recommendMcpTemplates(roomId, serverId, { rulesetVersion: 2, expectedCatalogRevision })` açıkça istenebilir. Büyük/küçük harf, benzer ad, açıklama veya schema iddiaları yorumlanmaz; eski v1 isteyen istemciler aynı davranışı görür. Bu adaylar doğrulanmamıştır ve hiçbir çağrı, oda, ajan, kaynak veya erişim izni oluşturmaz. Gerçek yerel pinned Filesystem fixture smoke, hem v1 hem v2'yi ve katalogdan araştırma şablonu adayını test eder.
