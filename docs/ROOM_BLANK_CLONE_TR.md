# Boş oda şablonu olarak kopyalama

Bu akış, seçili oda sahibinin aynı çalışma alanında bağımsız ve boş bir oda oluşturmasını sağlar. Kaynak odanın sahibi olmak ve çalışma alanında güncel `owner` veya `editor` rolüne sahip olmak gerekir. Arayüz adı ve açık onayı ister.

Yeni oda yeni bir `room_` kimliği alır; yalnızca isteği yapan kişi oda sahibi ve üye olur. Kaynakta kayıtlı `category@version` değeri mevcut katalogda tam olarak bulunuyorsa aynen korunur. Bilinmeyen, özel veya sürümsüz tür `null` olur. Kaynağın açıklaması ve talimatları, ajan oturumları, hesapları, depoları ve URL'leri, eklentileri, yetkileri, üyeleri, mesajları, görevleri, günlükleri ve süreç durumu kopyalanmaz. Bu işlem oda planlayıcısı veya koordinatör değildir.

## Yerel API

`POST /api/rooms/:roomId/clone-empty` gövdesi yalnızca şu alanları kabul eder:

```json
{"operationId":"room_<32 küçük hex karakter>","name":"Yeni oda adı"}
```

İstek kimliği yeni oda kimliği olarak kullanılır. Oda ekleme mevcut atomik store işlemiyle yapılır; aynı kimliğe yeniden POST yeni oda üretmez ve çakışmada `409` döner. İstemci POST'u otomatik tekrar göndermez; belirsiz yanıtı aynı kimliği oda listesinden okuyarak çözer. Yetki, kaynak oda ve çalışma alanı üzerinde sunucuda doğrulanır.

Arayüz gecikmiş yanıtı ancak güncel oda/çalışma alanı kapsamı ve tam oda sahibi/kimlik eşleşmesi doğrulanınca seçer. Rol düşerse oluşturulmuş sonuç oda listesinde kalabilir ama yeni oda otomatik seçilmez.

## Sınırlar

Kopyalama yalnız yerel oda metaverisi ve güvenli tür kimliğini kapsar. Dosya/hesap erişimi, agent başlatma, izin devri, dış ağ çağrısı veya kalıcı şablon düzenleme içermez. Mevcut oda silme veya düzenleme davranışını değiştirmez.
