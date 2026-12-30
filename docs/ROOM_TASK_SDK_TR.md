# Yerel oda görev listesi SDK'sı

`LocalRoomClient` ile kullanıcının yerel oda kontrol listesini yönetebilirsiniz. Bu yöntemler AI oturumu başlatmaz, görev planlamaz, ajanlar arası handoff oluşturmaz ve P2P/Cloudflare üzerinden veri paylaşmaz. Kullanılan oda ve çalışma alanı üyelikleri sunucu tarafından kontrol edilir. Görev listesi en fazla 100 kayıt içerir; oluşturma ve düzenleme için hem oda hem çalışma alanında owner/editor yetkisi gerekir, viewer yalnızca okuyabilir.

SDK, mevcut sayısal loopback HTTP ve açıkça yapılandırılmış yerel kimlik doğrulaması kullanır. Örnek (yetkili istemci zaten oluşturulmuş):

```ts
import type { LocalRoomClient, RoomTask } from "universal-ai-platform/sdk";

async function addChecklistItem(client: LocalRoomClient, roomId: string) {
  const items: RoomTask[] = await client.listRoomTasks(roomId);
  const receipt = await client.createRoomTask(roomId, { title: "Erişilebilirliği incele" });
  if (receipt.status === "unknown") {
    // Yazılmış olabilir; yeni bir POST göndermeden önce kullanıcıyla mevcut listeyi incele.
    return { previousItems: items, currentItems: await client.listRoomTasks(roomId) };
  }

  // Örnek: kullanıcı bu kaydı tamamladığında, okunan revizyonla açıkça güncelle.
  return receipt.task;
}
```

- `listRoomTasks(roomId): Promise<RoomTask[]>`: GET; tam oda kapsamı, kanonik UUIDv4, ISO zaman bilgileri, revizyon ve en fazla 100 benzersiz görev kaydı doğrulanır.
- `createRoomTask(roomId, { title })`: Başlık en fazla 200 UTF-16 kod birimi, trim sonrası boş olamaz; tek POST. İlk okumada bulunan kimliğin yeni kayıt gibi sunulması reddedilir. Yeni görev `completed:false`, `revision:1` olmalıdır.
- `updateRoomTask(roomId, taskId, { expectedRevision, title?, completed? })`: En az bir düzenleme alanı gerekir. Önce belirtilen görev ve revizyon okunur; tek PATCH gerçekleştirilebilir. Değişiklik yoksa kayıt ve revizyon aynı kalmalıdır, varsa revizyon tam bir artmalıdır. Oluşturulma tarihi ve kapsam değişemez.

Her iki yazma yöntemi `LocalRoomTaskMutationReceipt` döndürür. `status:"verified"` geçerli yanıt ve ikinci, bağımsız yerel liste okumasında aynı kaydın görüldüğü anlamına gelir. AI görevinin çalıştığı veya kayıt başka cihazlara aktarıldığı anlamına gelmez. `status:"unknown"` ve `task:null`, yazmanın doğrulanamadığı, ancak gerçekleşmiş olabileceği anlamındadır. SDK mutasyonu otomatik tekrarlamaz; yanıtı kayıp POST için başlık eşleşmesiyle kimlik tahmin etmez. Yeniden listeleyip durumu değerlendirin. Aynı başlığa sahip farklı görevler mümkündür.

Hatalar `LocalRoomClientError` ile bildirilir:
- `input`: istek geçersiz, ağ isteği gönderilmez.
- `task_missing`: güncellemeden önceki oda listesinde belirtilen görev yoktur (başka odaya ait görev de ayırt edilmez).
- `task_conflict`: ön okumada revizyon farklıdır veya değişiklik için revizyon sınırına ulaşılmıştır; güncel listeyi okuyun.
- `http`: sunucunun açıkça reddettiği HTTP sonucu (ör. 403, 409, 429); hata gövdesi dışarı verilmez.
- GET için `timeout`, `transport`, `response` vb. doğrudan bildirilebilir. Yazma yanıtı veya son okuma doğrulanamadığında genellikle `unknown` döner; otomatik tekrar yapılmaz.

İstekler ve yanıtlar yalnızca görev metadata alanlarını içerir. SDK mevcut yerel Bearer anahtarının veya SHA-256 parmak izinin istek/yanıt içinde yankılanmasını reddeder. Bu genel gizli-bilgi tarayıcısı değildir; görev başlıklarına hesap anahtarı, parola, özel konuşma veya hassas bilgi eklemeyin. Görev silme/arşivleme, otomatik AI planlama veya uzaktaki cihazlara senkronizasyon bu sözleşmenin parçası değildir.
