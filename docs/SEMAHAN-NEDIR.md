# SEMAHAN GCS nedir, ne işe yarar?

**Kısaca:** İnsansız hava aracını (İHA) yerden izlediğin ve yönettiğin program. Mission Planner'ın, SEMAHAN takımına göre hazırlanmış, Türkçe bir benzeri.

Araçtaki uçuş kontrol kartı (Pixhawk/Cube, ArduPilot veya PX4) telsizle veri yollar. SEMAHAN bu veriyi okur, ekranda gösterir ve araca komut gönderir.

```
İHA  ⇄  telsiz / USB / Wi-Fi  ⇄  backend (Python)  ⇄  ekran (tarayıcı, PC uygulaması, telefon)
```

## Ekranda neler var?

| Bölüm | Ne işe yarar |
|---|---|
| Harita | Aracın yeri, izi, ev noktası, görev noktaları, yasak bölgeler |
| Yapay ufuk ve göstergeler | Yatış, yunuslama, yön, hız, irtifa, uçuş modu |
| Uçuş kontrol | ARM/DISARM, acil eve dönüş (RTL), mod değiştirme, servo tetikleme |
| Görev planlayıcı | Haritaya nokta koyup araca yükleme, `.waypoints` dosyası açma/kaydetme |
| Yük bırakma | Hız, irtifa ve rüzgâra göre yükün nereden bırakılacağını hesaplar |
| HSS / geofence | Yasak bölgeye veya alan dışına çıkınca uyarır |
| Kontrol listesi | Kalkıştan önce bağlantı, GPS, batarya kontrolü |
| Parametreler | Otopilot ayarlarını okuyup değiştirme |
| Kamera (FPV) | Araçtaki görüntüyü küçük pencerede gösterir |
| Grafik ve kayıt | Uçuşu kaydeder, sonradan tekrar oynatır, CSV/JSON indirir |
| Yarışma | Savaşan İHA görevi için yardımcı ekran (sınırları aşağıda) |

## Nasıl denenir? (araç olmadan)

Üç ayrı terminalde (Windows'ta `source ...` yerine `.venv\Scripts\activate`):

1. `cd backend && python -m venv .venv && source .venv/bin/activate && pip install -r requirements.txt && uvicorn app:app`
2. `cd backend && source .venv/bin/activate && python sim_vehicle_mock.py`
3. `cd frontend && npm install && npm run dev`, sonra tarayıcıda `http://localhost:3000`

Sadece kayıtlı uçuşu izlemek için 3. adım yeter: ekranda **TEKRAR** modunu seç.

Gerçek araçta: telsizi tak, **Bağlantı** → **Seri Port** → port ve hız (SiK 57600, USB 115200) → **Bağlan**.

## Yarışma sekmesi neyi yapar, neyi yapmaz?

| Yapar | Yapmaz |
|---|---|
| Adres kaydedilince telemetriyi saniyede bir `/api/telemetri_gonder` adresine yollar | Sunucuya kullanıcı adı ve şifreyle giriş yapmaz |
| Demo rakip İHA'ları gösterir | Gerçek rakip konumlarını sunucudan okumaz |
| 4 saniyelik kilitlenme sayacını elle başlatıp kaydeder | Kamerada hedefi kendisi bulmaz |
| Elle yazdığın QR metnini kaydeder | QR kodu kameradan okumaz, sunucuya yollamaz |

Yarışmada gerçek sunucu giriş isteyecekse, giriş ve rakip okuma kısmı resmi haberleşme dokümanına göre ayrıca yazılmalı.

## Güvenle kullanmadan önce

- Yazılım testleri ve simülatör dışında, **gerçek araçta denenmedi**.
- İlk uçuşlarda yanında Mission Planner veya QGroundControl açık olsun.
- Komutları önce **pervane sökükken** dene.
- Telefondan USB ile doğrudan bağlanınca komutun onayı okunmaz; "gönderildi" yazması aracın yaptığı anlamına gelmez, uçuş modunu ekrandan kontrol et.
- Yük bırakma hesabı bir tahmindir; sahada deneme atışıyla doğrulanmalı.
