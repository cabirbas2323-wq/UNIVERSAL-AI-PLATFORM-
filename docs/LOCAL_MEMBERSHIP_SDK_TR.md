# Yerel üyelik ve rol SDK’sı

`LocalRoomClient` mevcut açık yerel kimlik bilgisiyle çalışır. Üyelik,
yalnız yerel platform kayıt defterindeki bir aktörün workspace veya oda
rolüdür. Davetiye, e-posta, hesap oluşturma veya harici kimlik bağlantısı
kurulmaz.

```ts
const workspace = { kind: "workspace", id: selectedWorkspaceId } as const;
const page = await client.listMemberships(workspace, { limit: 20, offset: 0 });
// Kullanıcının açıkça seçtiği yerel aktör ve rol.
const receipt = await client.setMembershipRole(workspace, selectedLocalActorId, "viewer");
```

Her kapsamın kendi sahibi, `GET /api/workspaces/:id/members` veya
`GET /api/rooms/:id/members` ile listeler. Liste yalnız yerel aktör
kimliği ve rolü taşır. `nextOffset` bir sonraki sayfa içindir. Sayfa en
çok 50 kayıttır. Sayfalar anlık okumalardır, arada üyelik değişebilir.
`actorId` ile tek aktör okunabilir. E-posta biçimli eski üye değerleri
yeni DTO'da gösterilmez.

Değişiklik, mevcut POST yolunda yalnız `editor` veya `viewer` için
yapılır. Sahip rolü korunur. Odaya eklemeden önce aktörün aynı
workspace'e ait olması gerekir. Workspace rolü oda üyeliği veya mesaj
izni oluşturmaz. SDK başarılı POST için gövdesiz 204 ve doğru kapsamda
yeni rol okumasını arar.

- `verified` ile rol, sunucudan yeniden okunarak eşleşti.
- `role_unverified` ile POST 204 döndü ve sonraki rol okuması eşleşmedi
  veya tamamlanamadı.
- `cleanup_unverified` ile oda viewer POST'u 503 döndü. Rol uygulanmış
  olabilir. `observedRole` varsa yeni okumanın sonucudur. Bu yanıt
  süreç temizliğinin tamamlandığı anlamına gelmez.

Oda viewer değişikliği mevcut paylaşım rızasını geri çeker ve yalnız
hedef aktörün o odadaki süreçlerinin durdurulmasını ister. Yeniden
editor verme eski rızayı etkinleştirmez. SDK rol POST'unu otomatik
tekrarlamaz. Ağ hatası oluşursa değişiklik sonucu belirsiz kalabilir.

## Oda üyesini tamamen kaldırma

```ts
const removal = await client.removeRoomMember(selectedRoomId, selectedLocalActorId);
// status: verified | membership_unverified | cleanup_unverified
```

Yalnız oda sahibi seçtiği yerel üyeyi kaldırabilir; kendi üyeliğini veya başka
bir oda/çalışma alanı üyeliğini silemez. SQLite v2'de üyelik silme, mesaj
onayının ve kapsam içindeki mevcut kullanıcı/oturum eylem izinlerinin geri
çekilmesi, çalıştırılmamış CREATED yapılandırmalarının terminal STOPPED olması
ve gerçek silmeye ait tek `room.member_removed` denetim kaydı aynı işlemdedir.
Denetim kaydı süreç temizliğini doğrulamaz. Rollback veya üye zaten yokken
yinelenen temizlik yeni silme kaydı oluşturmaz.

Yerel runtime eski seçili oturumları durdurur; 503 `cleanup_unverified`
sonucunda üyelik silinmiş fakat süreç temizliği doğrulanmamış olabilir.
Aynı kaldırmayı açıkça yeniden istemek, süreç-içi eski oturum listesinin
temizliğini yeniden dener. SDK otomatik tekrar yapmaz; çözümlenmemiş kayıt
var olduğu sürece yeniden ekleme engellenir. Runtime yeniden başlatılması
sonrası eski CREATED kimliği ve iptal edilmiş izinler geri gelmez; ancak
önceki runtime'a ait süreçlerin öldüğünü veya daha önce paylaşılan verileri
geri aldığımızı garanti etmeyiz. Bu işlem Cloudflare/P2P üyeliği, harici
hesap veya özel geçmiş silme değildir.

Ayrıntılar: [Yerel oda istemcisi](LOCAL_ROOM_CLIENT_TR.md#yerel-oda-üyesini-tamamen-kaldırma).
