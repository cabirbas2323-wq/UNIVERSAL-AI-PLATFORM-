# Hazır oda şablonundan oda seçimi

`POST /api/workspaces/:workspaceId/room-templates/:templateId/instantiate`

Çalışma alanı sahibi veya editörü, istek gövdesinde `roomKeys` alanıyla şablondaki odalardan bir alt küme oluşturabilir. Örneğin `video-editing@1` için şu gövde Medya Varlıkları ve Dışa Aktarım İnceleme odalarını oluşturur.

```json
{
  "roomKeys": ["review", "assets"],
  "idempotencyKey": "video-kurulum-1"
}
```

Oda anahtarlarını `GET /api/room-templates` yanıtındaki seçili şablon sürümünden alın. `roomKeys` gönderilmediğinde tüm odalar oluşturulur. Boş diziler, yinelenen anahtarlar ve seçili şablona ait olmayan anahtarlar 400 döndürür. Oluşturulan odalar ve yetenek ipuçları katalog sırasıyla döner. Kaynak gereksinimleri şablon düzeyinde kalır.

Aynı kullanıcı ve çalışma alanı, aynı `idempotencyKey`, aynı şablon sürümü ve aynı oda kümesiyle tekrar denediğinde 200 ve orijinal oda kimliklerini alır. Gönderim sırası farkı ve tüm odalar için dizinin atlanması sonucu değiştirmez. Geçerli başka bir seçim veya şablon sürümü aynı anahtarla 409 döndürür. Sunucu güncel çalışma alanı ve oda izinlerini tekrar denetler. Anahtarlar 30 dakika (en fazla 1024 kayıt) saklanır; SQLite kullanıldığında oluşturulan odalarla aynı işlemde kaydedilir ve yeniden başlatmada korunur. Bellek modunda yalnız aynı süreçte geçerlidir. Çalışma alanındaki rol değişikliği eski anahtarı süre sonuna kadar geçersiz kılar; eski izin geri verilse bile tekrar kabul edilmez. Süre dolduğunda veya bellek modu yeniden başlatıldığında belirsiz bir isteği tekrarlamadan önce mevcut odaları kontrol edin.

Oda grubu atomik olarak oluşturulur. Kaynak bağlama, ajan başlatma ve eklenti veya araç izni verme işlemleri ayrıca yönetilir.
