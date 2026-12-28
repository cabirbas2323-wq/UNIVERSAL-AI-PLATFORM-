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
