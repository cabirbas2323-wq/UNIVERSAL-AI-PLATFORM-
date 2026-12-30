# ACP v1: sağlayıcının son oturum kontrol listesi

Bu özellik UAP'ın plan yapması veya proje ilerlemesini tahmin etmesi değildir.
ACP v1 destekleyen sağlayıcı, kendi session/update bildiriminde eski
plan kontrol listesini gönderebilir. UAP satır metinlerini saklamadan yalnız
toplam, bekleyen, devam eden ve tamamlanan kayıtları sayar. Her geçerli
bildirim önceki sayıları tamamen değiştirir; boş liste dört sıfırdır.
Geçersiz, desteklenmeyen veya 256'dan büyük liste bilinmiyor (null) olur.
Yeni plan biçimleri ve markdown/dosya planları desteklenmez, ilan edilmez
ve içerikleri okunmaz/yeniden oluşturulmaz.

**Sağlayıcının son bildirdiği oturum listesi; bu istemle eşleşmesi
doğrulanmadı.** ACP v1 eski bildiriminde istem kimliği olmadığından gecikmiş
bir listeyi mevcut istemle ilişkilendirmek mümkün değildir. Bu nedenle
sayılar kesin proje ilerlemesi, yüzde, gerçek işin doğrulandığı veya kalan
süre anlamına gelmez. Yalnız canlı, bildirim kabul eden, iptal edilmemiş
istem penceresinde okunabilir. Yeni istem gönderildiğinde, istem
tamamlandığında/iptalde, oturum durdurulduğunda/kapandığında veya yetki
değiştiğinde görünmez. Yeniden bağlantı geçmişi göstermez.

Yetkili yerel platform sahibi, çalışma alanı sahibi ve seçili AI oturumunun
sahibi olan oda sahibi/editörü, SDK ile açıkça isteyebilir:

    const result = await localRoomClient.getAcpPlanCounts(sessionId, roomId, actorId);
    console.log(result.counts); // null veya {total, pending, inProgress, completed}

Bu çağrı sağlayıcıya RPC yollamaz, AI başlatmaz, istem oluşturmaz. Yerel
Bearer kimliği ve beklenen aktör karşılaştırmasıyla yalnız kendi oturumunun
özel uç noktasından okur; sorgu/gövde, genel oda kartı, veri tabanı veya geçmiş
yoktur. Oda yönetiminin AI ile Canlı İletişim bölümünde yalnız bu panelden gönderilmiş kendi etkin isteminiz sırasında “Oturum kontrol listesini oku” düğmesi çıkar. Her tıklama tek yerel okuma yapar; otomatik ilerleme sorgusu yoktur. Sonuç yalnız anlık görüntüdür; başka panelden başlatılmış istemlerde bu düğme gösterilmez. İptal, istemin tamamlanması veya kapsam değişikliği sonucunda görünüm temizlenir.
Kullanıcı tarafından zaten çalıştırılan oturumu gözlemlemek dışında hiçbir
plan eylemi yapılmaz. Gerçek hesap veya gerçek model testi yapılmadı.

Protokol: https://agentclientprotocol.com/protocol/v1/agent-plan
