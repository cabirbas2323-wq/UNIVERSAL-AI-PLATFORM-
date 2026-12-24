# Oda sohbeti (deneme)

Davet koduyla oda açma/katılma ve WebRTC ile mesajlaşma. Tanıştırma servisi mesaj taşımaz. Mesajlar oda sahibinin cihazından diğerlerine dağıtılır ve saklanmaz.

## Yerelde çalıştırma

    cd p2p
    npm install
    npm run dev        # http://127.0.0.1:8787 adresini iki sekmede aç

Test (dev çalışırken): `npx playwright install chromium && npm test`

## Yayınlama

    npx wrangler login
    npm run deploy     # size bir workers.dev adresi verir

## Henüz yok

- TURN yedeği: bazı ağlarda (özellikle mobil internet) bağlantı kurulamayabilir.
- Kimlik doğrulama: davet kodunu bilen herkes girer, adlar doğrulanmaz.

Oda açma/katılma IP başına dakikada 30 denemeyle sınırlıdır.
