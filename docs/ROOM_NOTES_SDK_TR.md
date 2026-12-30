# Kişisel oda notunu typed yerel SDK ile yönetme

`LocalRoomClient` yalnız mevcut, açıkça yapılandırılmış loopback kimlik doğrulamasını kullanır. Kişisel oda notu otomatik çalışma bağlamına, AI isteğine, görev listesine veya P2P sohbetine eklenmez. Kullanıcı, notunu kendi AI'sına açmak isterse bu erişimi ayrıca açıkça seçmelidir. Yerel Bearer yetkisini verdiğiniz istemci, aynı yerel aktörün diğer mevcut izinlerine de sahip olabilir; bu token yalnızca not okuma yetkisi değildir.

Her not çağrısında **beklenen aktör kimliği** açıkça belirtilir. Bu değer başka bir aktörü seçmek veya taklit etmek için kullanılmaz: SDK her not GET/PATCH isteğinde `x-uap-expected-actor` karşılaştırma başlığını gönderir; sunucu doğruladığı aktörle birebir eşleşmeyen isteği not okumadan/yazmadan 403 ile reddeder. SDK ayrıca mevcut `/api/identity` yanıtındaki aktörü ve kimlik modunu doğrular, not yolu her zaman sunucunun doğruladığı kendi aktörüne aittir. Örnek:

```ts
import type { LocalRoomClient, RoomNote, LocalPrivateRoomNoteUpdateReceipt } from "universal-ai-platform/sdk";

async function readOwnNote(client: LocalRoomClient, roomId: string, expectedActorId: string): Promise<RoomNote> {
  return client.getPrivateRoomNote(roomId, expectedActorId);
}

// Kullanıcı yeni not metnini açıkça kaydetmeyi seçtiğinde:
async function saveOwnNote(
  client: LocalRoomClient, roomId: string, expectedActorId: string,
  previouslyRead: RoomNote, text: string,
): Promise<LocalPrivateRoomNoteUpdateReceipt> {
  // Oda/aktör seçimini değiştirdiysen önce yeni kapsamı açıkça oku.
  if (previouslyRead.roomId !== roomId) throw new Error("Oda kapsamı değişti.");
  return client.updatePrivateRoomNote(roomId, expectedActorId, {
    expectedRevision: previouslyRead.revision,
    text,
  });
}
```

- `getPrivateRoomNote(roomId, expectedActorId): Promise<RoomNote>` önce aktörü doğrular, sonra tam oda notunu okur ve aktörü tekrar doğrular. Başka aktörün notu seçilemez. Metadata yoksa `text:"", revision:0, updatedAt:null` olan sanal kayıt döner.
- `updatePrivateRoomNote(roomId, expectedActorId, input: RoomNoteUpdate)` tüm girdiyi ağ çağrısından önce doğrular ve kopyalar. CRLF satır sonları LF'ye çevrilir, diğer boşluklar korunur. 4000 UTF-16 kod birimi sınırı ve güvenli metin/kimlik kuralları uygulanır. Önce not ve aktör tekrar okunur; önceki revizyon eşleşmezse veya aktör değişmişse PATCH gönderilmez. Yalnız bir açık PATCH gerçekleştirilir. Aynı metin değişmediyse tüm kayıt aynı kalmalıdır; değişiklik varsa revizyon tam bir artmalı ve geçerli zaman önceki kayıttan geri gitmemelidir. Geçerli PATCH yanıtı, bağımsız GET ve aktör kontrollü tam kayıt eşleşmesi ile doğrulanır.
- `LocalPrivateRoomNoteUpdateReceipt`: `{roomId,status:"verified",note:RoomNote}` veya `{roomId,status:"unknown",note:null}`. `unknown` içinde not gövdesi bulunmaz; yazma gerçekleşmiş ancak doğrulanamamış olabilir. Otomatik tekrar, eski API'ye fallback, paylaşım veya not metninden sonuç tahmini yapılmaz. Yeniden okumak ve yeni açık kullanıcı kararı beklemek gerekir.

`LocalRoomClientError` kodları: `input` (geçersiz veya kimlik bilgisi yankısı içeren girdi), `private_note_actor_mismatch` (doğrulanmış aktör/kimlik modu farklı), `private_note_conflict` (ön okuma revizyonu değişti veya sınırda), `http` (sunucunun açık reddi, ör. 403 veya 409) ve taşıma/yanıt doğrulama hataları. Ön okuma hataları yazma göndermez; yazma sonrası belirsizlik `unknown` olarak döner. Sunucu hata gövdesindeki metin veya özel not içeriği SDK hata mesajlarına geçirilmez.

Kimlik kontrolü mevcut güvenilir yerel runtime ve sabit istemci auth başlıklarına dayanır; gözlenen aktör değişikliğini reddeder, güvensiz/ele geçirilmiş sunucuyu kriptografik olarak doğrulamaz. Kullanıcı aynı aktör için okuma/düzenlemeyi açıkça seçmelidir. Üyelik ve viewer/owner/editor yetkileri her HTTP isteğinde sunucu tarafında uygulanır. Yerel Bearer veya parmak izinin nota yazılması/yankılanması reddedilir; genel parola taraması yapılmaz. Başka sırları notlara koymayın, notu sağlayıcıya/başka üyeye otomatik göndermeyin. Yerel SQLite ve DB yedeği şifrelenmemiş not içeriğini kapsar.

Backend sözleşmesi ve saklama sınırları: [ROOM_NOTES_TR.md](ROOM_NOTES_TR.md).

Bu kimlik sabitlemesi güncellenmiş sunucu ve aynı sürüm SDK/Dashboard
birlikte çalıştığında uygulanır. Eski bir sunucu isteğe bağlı başlığı
tanımayabilir; SDK'nın ön/son kimlik kontrolleri eski veya kötü niyetli
bir endpoint'in davranışı için atomik ya da kriptografik güvence değildir.
Farklı sürüm, değiştirilen yerel kimlik yapılandırması veya doğrulanmamış
loopback runtime'ında eski kimlikle özel not yazımını sürdürmeyin.
