# Doğrulama sınırları ve açık işler

- **Minecraft Bedrock** — Önceki üretici ve yeni stream aynı simülasyonda çalıştırıldı. Bedrock Dedicated Server veya gerçek oyuncu oturumu çalıştırılmadı.
- **Minecraft Java** — Paper 1.21.4 API ile Java 21 derlemesi, Maven `package`, iki API birim testi ve Java’dan UAP bağlamına iki kare geçti. Paper/Minecraft dünya sunucusu çalıştırılmadı. Kurulum, yöneticinin kendi yetkili sunucusunu, izinli dünya ve varlıkları, güvenilir companion plugin ve yerel aktarım yolunu gerektirir.
- **Unity** — Yayıncı C# 9 ile derlendi. Fixture Unity API şekillerini simüle ederek üç kareyi UAP’ye aktardı. Gerçek Unity Editor/Player ve fizik sahnesi denenmedi.
- **Roblox** — Örnek gerçek Luau derleyicisi ve VM’de çalıştı. BasePart/CFrame nesneleri fixture’da simüle edildi. Studio ve Windows test ortamı kullanılmadı.
- **Taşıma ve eylemler** — Host sahipli in-process port ve motor alt süreç pipe’ı doğrulandı. Cihazlar arası aktarım, canlı oda altyapısı ve oyun eylemi yürütme bu teslimde doğrulanmadı. Oyun adaptörlerinin eylem giriş noktası bulunmuyor.

Gerçek motor kabulü, hesap kullanmadan ve üçüncü taraf oyun sunucusuna bağlanmadan, Godot ve Luanti testlerinde karşılandı. Eksik canlı çalışmalar için tamamlanmış entegrasyon iddiası yoktur.
