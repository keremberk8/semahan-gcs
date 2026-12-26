# Uyulması zorunlu kurallar

Bu depoda çalışan her yapay zekâ aracı (Antigravity, Claude vb.) ve geliştirici bu kurallara uyar.
Bir kurala uyulamıyorsa iş durdurulur ve proje sahibine sorulur. Kural atlanmaz.

Önce `CLAUDE.md` dosyasını oku; oradaki kısıtlar bağlayıcıdır (replay backend olmadan çalışır, yeni
bağımlılık sormadan eklenmez, frontend yalnızca normalize telemetri kullanır, MAVLink çözme ve yük
bırakma matematiğini kullanıcı yazar, commit ve push'u kullanıcı yapar).

## Uçuş güvenliği

- Desteklenen görev komutları: waypoint, takeoff, loiter (sınırsız veya turlu), land, RTL,
  `DO_SET_SERVO`. Başka komut içeren görev reddedilir; sessizce waypoint'e çevirme.
- Bir komut ancak kendi `COMMAND_ACK` onayı gelince başarılı sayılır. Zaman aşımına uğrayan komut
  sonradan çalıştırılmaz.
- Uçuş modu numarası araç tipine göre seçilir. Tip bilinmiyorsa komut gönderilmez.
- GCS, gimbal ve companion heartbeat'leri araç sayılmaz.
- Gerçek araçta ilk deneme pervanesiz, masada yapılır.

## Push'tan önce

- `cd backend && pytest` (gerekirse: `pip install -r requirements.txt pytest httpx`)
- `cd frontend && npm ci && npm run lint && npm run build`
- Replay'i backend kapalıyken aç ve oynat.
- `main`'e push GitHub derlemesini başlatır; sonucunu kontrol et.
- `v*` etiketi herkese açık GitHub sürümü yayınlar. Yalnızca proje sahibi isteyince etiket at.
- Sorunu ve çözümünü tarihle `NOTES.md` dosyasına yaz.

## Henüz denenmedi

Gerçek araç, USB-OTG bağlantısı ve gerçek yarışma sunucusu. Denenene kadar "çalışıyor" diye yazma.
