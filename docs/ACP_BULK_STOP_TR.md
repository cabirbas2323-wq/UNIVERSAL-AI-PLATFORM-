# Oda İçin Seçili ACP Oturumlarını Durdurma

## Kapsam

`POST /api/rooms/:roomId/acp/stop-selected` yalnızca istemcinin açıkça seçtiği
1–50 oturum kimliğini ele alır. İstek `permission: "stop-selected-sessions"`,
`confirm: true` ve `sessionIds` alanlarını tam olarak taşımalıdır. Boş, fazla,
yinelenen veya çevresinde boşluk bulunan kimlikler reddedilir. Sunucu oturum
aramaz; tüm oturumları seçmez; agent başlatmaz, devam ettirmez, zamanlamaz ve
istem tekrarlamaz.

## Yetki ve gizlilik

Çağrıyı yapan kişi hedef odanın güncel bir üyesi olmalıdır. Oturum sahibi kendi
oturumunu durdurabilir; başka bir kullanıcının oturumu için güncel oda sahibi
rolü gerekir. Hedef kimliğin oda eşleşmesi her çağrı için ayrıca kontrol edilir.
Oda dışı veya bilinmeyen kimlikler aynı `denied` sonucu verir, hassas kayıt
alanları açıklanmaz. Yetki sonraki hedeflerden biri için geri çekilirse kalan
hedeflere ACP çağrısı gönderilmez.

## Sonuçlar ve tekrar deneme

- `stopped`: mevcut ACP yöneticisi sağlayıcı kapanışını ve kalıcı terminal durumu doğruladı.
- `already_stopped`: oturum zaten `STOPPED` durumundaydı.
- `unverified`: sağlayıcı kapanışı ya da terminal kayıt doğrulanamadı; başarı değildir.
- `denied`: oda kapsamı veya güncel yetki doğrulanamadı.

Sonuçlar seçilen kimlik sırasını korur ve her kimlik için tam bir kayıt verir.
`unverified` için aynı kimlikle açık stop çağrısı yeniden yapılabilir. ACP
yöneticisinin stop bariyeri nedeniyle bu retry yalnızca temizleme yapar; resume
izni oluşturmaz ve bir istemi yeniden çalıştırmaz. İşlem sıralıdır, eşzamanlı
sağlayıcı durdurma baskısı oluşturmaz. Bulk endpoint yöneticinin kalıcı stop
seçeneğini kullanır: devam eden tekil/graceful stop ile aynı hedefte buluşsa
bile resume iznini iptal eder ve yenisini oluşturmaz. Tekil `stopAcpSession`
çağrılarının olağan resume davranışı değişmez. API işletim sistemi pause işlevi sunmaz.

## SDK

```ts
const receipt = await client.stopSelectedAcpSessions(roomId, selectedSessionIds, true);
```

Bu sözleşme son kullanıcı onay arayüzü sağlamaz; çağıran uygulama açık seçim ve
onay adımlarını kullanıcıya göstermelidir.
