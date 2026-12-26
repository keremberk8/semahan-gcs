# SEMAHAN YKS — Yer Kontrol İstasyonu

**SEMAHAN İHA Takımı** için özelleştirilmiş, Türkçe, sabit kanat ve çok rotorlu otonom görev **Yer Kontrol İstasyonu (YKS)**.

> Bu proje, MIT lisanslı [MiravVaitha/uas-ground-station](https://github.com/MiravVaitha/uas-ground-station) temel alınarak geliştirilmiş; marka kimliği, gerçek saha telemetri/komut eksiklikleri, HSS/geofence, hava dirençli yük bırakma hesabı, çevrimdışı harita ve FPV desteğiyle kapsamlı olarak genişletilmiştir.

---

## Öne Çıkan Özellikler

- **SEMAHAN Marka Kimliği:** Şeffaf vektör logo, favicon (`app/icon.svg`), koyu kokpit teması (`#090c11` / `#2965af`) ve tamamen Türkçe arayüz.
- **Canlı MAVLink v2 Telemetri & Gerçek Link Takibi:**
  - `HEARTBEAT`, `GLOBAL_POSITION_INT`, `ATTITUDE`, `VFR_HUD`, `SYS_STATUS`, `GPS_RAW_INT`, `RADIO_STATUS`, `MISSION_CURRENT`, `NAV_CONTROLLER_OUTPUT`, `WIND` ve `STATUSTEXT`.
  - **Gerçek `link_ok` kontrolü:** Araçtan 3 sn boyunca `HEARTBEAT` gelmezse arayüzde `SİNYAL YOK` ve sesli/görsel uyarı düşer.
- **Dinamik Donanım Bağlantısı (`Bağlantı` Modalı):**
  - UDP (`udpin:0.0.0.0:14550`), TCP, Seri Port (SiK 433/915 MHz, RFD900, USB `/dev/ttyUSB*` veya `COM*` port tarama + baudrate seçimi) ve özel `pymavlink` adresi.
- **Uçuş Kontrol ve Güvenlik:**
  - `ARM / DISARM`, `ACİL RTL`, uçuş modu değiştirme (`MANUAL`, `FBWA`, `FBWB`, `CRUISE`, `AUTO`, `LOITER`, `GUIDED`, `RTL`, `LAND`; döner kanatta otomatik `STABILIZE`/`ALT_HOLD`).
  - Faydalı yük / servo tetikleme (`DO_SET_SERVO`, kanal ve PWM seçimi).
  - Tüm kritik komutlarda yerel `<dialog>` onay penceresi.
- **Yapay Ufuk (PFD):** Roll, pitch, heading, hava hızı (IAS), irtifa, tırmanma hızı (VSI), uçuş modu ve ARM durumu.
- **Gelişmiş Görev Planlayıcı:**
  - `WAYPOINT`, `TAKEOFF`, `LOITER_UNLIM`, `LOITER_TURNS`, `DO_SET_SERVO`, `LAND`, `RTL` öğe tipleri.
  - Sıralama, `Araca Yükle`, `Araçtan Oku`, `Araçta Sil`.
  - Mission Planner / QGroundControl uyumlu **`.waypoints` (QGC WPL 110)** içe ve dışa aktarma.
- **Faydalı Yük Bırakma Çözücüsü:**
  - Klasik 1. derece vakum modeli **veya 3B RK4 Hava Dirençli (Drag)** yörünge entegrasyonu.
  - Anlık telemetriyi (hız, irtifa, heading ve rüzgar) tek tıkla doldurma ve hesaplanan bırakma noktasını + `DO_SET_SERVO` komutunu doğrudan göreve ekleme.
- **Harita, Çevrimdışı Mod ve HSS (Geofence):**
  - Varsayılan merkez: **Türkiye — Ankara Gölbaşı (`39.7825, 32.8012`)**.
  - Katmanlar: **Vektör** (OpenFreeMap Fiord), **Uydu** (Esri World Imagery), **Açık** (OpenFreeMap Liberty), **Offline Grid** (%100 internetsiz taktik ızgara) ve **Özel Tile URL** (MBTiles / lokal tile sunucusu).
  - HSS / Yasaklı bölge çemberleri, 40 m güvenlik tamponu ve anlık ihlal/yaklaşma uyarısı.
- **FPV / Kamera PiP Paneli:**
  - **USB / 5.8 GHz Alıcı** (`getUserMedia`), **MJPEG URL** ve **WebRTC / MediaMTX** gömülü akış.
- **Otomatik Kayıt ve Tekrar Oynatma (Replay):**
  - Canlı uçuşlar otomatik olarak `backend/recordings/<zaman>-<pid>.jsonl` dosyasına kaydedilir.
  - `TEKRAR` modu backend/araç olmadan `frontend/public/replay/flight.json` üzerinden `0.5x / 1x / 2x / 4x` hızlarında oynatılır.
- **Uçuş Öncesi Kontrol Listesi (Preflight):** `Kontrol` sekmesindeki katlanabilir panelde 5 canlı otomatik kontrol (Link/Heartbeat, GPS, Batarya, RF Bağlantı, HSS) ve `localStorage` ile kalıcı 5 manuel saha kontrolü; eksik otomatik kontrol varsa `ARM Et` onay penceresi uyarı gösterir.
- **Home Noktası ve ARMED Uçuş Süresi:** İlk geçerli GPS konumu otomatik `Home` olarak atanır (haritada yeşil `H` işareti ve `Mevcut Konumu Home Yap` butonu); durum çubuğunda anlık Home mesafesi ve ARMED uçuş sayacı (`MM:SS`) izlenir.
- **Kalıcı HSS / Görev ve TEKNOFEST JSON Desteği:** HSS bölgeleri ve görev noktaları `localStorage` üzerinde korunur; `HSS` sekmesi hem `HssZone[]` hem de TEKNOFEST `hss_koordinat_bilgileri` JSON biçimini içe/dışa aktarır.
- **Telemetri Dışa Aktarma:** `Grafik` sekmesinden tüm uçuş geçmişi (16 sütunlu standart şema) **CSV** veya **JSON** olarak indirilebilir.
- **Klavye Kısayolları (Masaüstü):** `1`–`5` kokpit sekmeleri, `F` uçağa odaklan, `Space` tekrar modunda oynat/duraklat, `Ctrl+Shift+R` canlı bağlantıda Acil RTL onayı.

---

## Mimari

```mermaid
flowchart LR
    UAV["ArduPilot / PX4<br/>Pixhawk / SITL / SiK"]
    SIM["sim_vehicle_mock.py<br/>(Ankara Demo)"]

    subgraph BE["FastAPI Backend (backend/app.py)"]
        BR["MavlinkBridge<br/>(dinamik reader thread)"]
        WS["WebSocket /ws (5 Hz)"]
        REST["REST API<br/>/connection, /mission, /command"]
        REC["JSONL Recorder"]
        BR --> WS
        BR --> REST
        BR --> REC
    end

    UI["Next.js 16 Kokpit<br/>(MapLibre + PFD + Recharts)"]
    LOG["frontend/public/replay/flight.json"]

    UAV -->|"UDP / Serial / TCP"| BR
    SIM -.->|"UDP 14550"| BR
    WS --> UI
    UI <--> REST
    LOG -.->|"TEKRAR Modu (Backend'siz)"| UI
```

---

## Kurulum ve Çalıştırma

### Gereksinimler
- **Python 3.10+** (3.12 önerilir)
- **Node.js 20+** (v22 önerilir)

### 1. Dahili Türkiye Simülatörüyle Hızlı Başlangıç (3 Terminal)

**Terminal 1 — Backend:**
```bash
cd backend
python3 -m venv .venv
source .venv/bin/activate   # Windows: .venv\Scripts\activate
pip install -r requirements.txt
uvicorn app:app --host 127.0.0.1 --port 8000
```

**Terminal 2 — Dahili Ankara ArduPlane Simülatörü:**
```bash
cd backend
source .venv/bin/activate
python sim_vehicle_mock.py
```

**Terminal 3 — Frontend:**
```bash
cd frontend
npm install
npm run dev
```
Tarayıcıda `http://localhost:3000` adresini açın.

### 2. Gerçek Uçuş Donanımı (Pixhawk / Cube / SiK Radyo / RFD900)
1. Telemetri radyosunu veya USB kabloyu bilgisayara takın.
2. Backend ve frontend'i çalıştırın.
3. Sağ üstteki **`Bağlantı`** butonuna tıklayın → **`Seri Port`** seçin → **`Yenile`** → `COMx` veya `/dev/ttyUSB0` ve baudrate (`57600` SiK, `115200` USB) seçip **`Bağlan / Uygula`** deyin.

### 3. ArduPilot SITL ile Kullanım
```bash
sim_vehicle.py -v ArduPlane --out udp:127.0.0.1:14550
```

### 4. Tekrar (Replay) Dosyası Üretme
Gerçek bir uçuş kaydını replay moduna aktarmak için:
```bash
cd backend
python make_replay.py recordings/<dosya>.jsonl --start 0 --duration 120
```
Veya dahili simülatörle demo Türkiye uçuşu üretmek için:
```bash
python sim_vehicle_mock.py --export-replay ../frontend/public/replay/flight.json --duration 120
```

### 5. Çevrimdışı Harita (MBTiles / Lokal Tile)
İnternetsiz uçuş sahasında:
- Haritanın sağ üstünden **`Offline Grid`** seçerek sıfır ağ isteğiyle taktik koordinat ızgarasında uçabilirsiniz.
- Kendi uydu/harita tile sunucunuz (ör. `tileserver-gl`) varsa **`Bağlantı`** penceresindeki *Özel Çevrimdışı Harita Tile URL'si* alanına `http://127.0.0.1:8080/tiles/{z}/{x}/{y}.png` adresini girip harita katmanından **`Özel`** seçin.

### 6. Testler
```bash
cd backend
.venv/bin/pytest -v
```
```bash
cd frontend
npm run lint && npm run build
```

---

## PC Masaüstü Uygulaması (Electron)

SEMAHAN YKS, gömülü web sunucusuyla **Windows (`.exe`)**, **Linux (`.AppImage`, `.deb`)** ve **macOS (`.dmg`)** üzerinde bağımsız masaüstü uygulaması olarak çalışır (`desktop/`).

- **Otomatik Backend Başlatma:** Uygulama açılışta `http://127.0.0.1:8000/health` adresini yoklar. Backend çalışmıyorsa ve yerel `backend/` diziniyle Python/`uvicorn` (`backend/.venv` veya sistem Python'u) bulunuyorsa `uvicorn app:app --host 0.0.0.0 --port 8000` otomatik olarak arka planda başlatılır ve uygulama kapanırken temizce sonlandırılır. Python/`uvicorn` yoksa uygulama çökmek yerine `TEKRAR` veya uzak backend modunda açılır.
- **Yerel Derleme ve Çalıştırma:**
  ```bash
  # 1. Önce statik web paketini (frontend/out) üretin
  cd frontend
  npm ci && npm run build

  # 2. Masaüstü bağımlılıklarını kurun ve çalıştırın
  cd ../desktop
  npm install
  npm start
  ```
- **Kurulum Paketi Üretme (`desktop/dist/`):**
  ```bash
  cd desktop
  CSC_IDENTITY_AUTO_DISCOVERY=false npm run dist:win     # Windows (.exe — NSIS ve portable)
  CSC_IDENTITY_AUTO_DISCOVERY=false npm run dist:linux   # Linux (.AppImage, .deb)
  CSC_IDENTITY_AUTO_DISCOVERY=false npm run dist:mac     # macOS (.dmg)
  ```
  Linux'ta paketlenmemiş klasör çıktısı için `CSC_IDENTITY_AUTO_DISCOVERY=false npm run pack:linux` (`desktop/dist/linux-unpacked`) kullanılabilir.

---

## Mobil Uygulama (Android APK, iOS ve PWA)

Mobil ve tablet ekranlarda (`< 1024px`) arayüz; tek satır üst çubuk, kaydırılabilir telemetri rozet şeridi ve **`Harita` | `Bölünmüş` | `Kokpit`** görünüm anahtarıyla uyarlanır.

### Android APK (Capacitor — `mobile/android`)
Gereksinimler: **Node.js 22+**, **Java 21**, **Android SDK** (`ANDROID_HOME` veya `mobile/android/local.properties` içinde `sdk.dir`).

```bash
# 1. Statik web çıktısını üretin
cd frontend
npm ci && npm run build

# 2. Capacitor Android projesini eşitleyin ve debug APK derleyin
cd ../mobile
npm install
npm run sync:android
npm run build:apk
```
Üretilen APK dosyası: `mobile/android/app/build/outputs/apk/debug/app-debug.apk`.

### iOS (`mobile/ios`)
Capacitor iOS projesi `mobile/ios` altında hazırdır. Derleme ve iPhone/iPad'e yükleme **macOS üzerinde Xcode** gerektirir:
```bash
cd mobile
npm install
npm run sync:ios
npx cap open ios
```

### PWA (Tarayıcıdan Kurulum)
Web arayüzü `manifest.webmanifest` ve tam ekran (`standalone`) desteği içerir. Tarayıcıdan açıldığında doğrudan ana ekrana uygulama olarak eklenebilir (Android Chrome: *Uygulamayı yükle / Ana ekrana ekle*, iOS Safari: *Paylaş → Ana Ekrana Ekle*).

---

## Sahada Telefondan PC Yer İstasyonuna Bağlanma

1. Telefonu ve yer istasyonu bilgisayarını aynı **Wi-Fi ağına** veya telefonun **kişisel erişim noktasına (hotspot)** bağlayın.
2. PC'de backend'i yerel ağdan erişilebilir şekilde başlatın (PC masaüstü uygulaması otomatik olarak `0.0.0.0:8000` üzerinde başlatır; manuel başlatıyorsanız):
   ```bash
   cd backend
   source .venv/bin/activate   # Windows: .venv\Scripts\activate
   uvicorn app:app --host 0.0.0.0 --port 8000
   ```
   PC'nin yerel IP adresini öğrenmek için Linux/macOS'ta `ip addr` veya `ifconfig`, Windows'ta `ipconfig` çalıştırın (ör. `192.168.1.50`).
3. Telefondaki SEMAHAN YKS uygulamasında **`Bağlantı`** penceresini açın.
4. **`YKS Backend Sunucu Adresi`** alanına `http://<PC-IP>:8000` (ör. `http://192.168.1.50:8000`) girin.
5. **`Kaydet & Yeniden Bağlan`** butonuna dokunun. Varsayılan adrese dönmek için **`Varsayılan`** butonunu kullanabilirsiniz.

> **Not:** Güvenlik duvarının TCP `8000` portuna yerel ağdan izin verdiğinden emin olun. Backend CORS ve Android Capacitor HTTP (`cleartext`) ayarları özel LAN IP aralıklarını (`192.168.x.x`, `10.x.x.x`, `172.16–31.x.x`) destekler.

---

## GitHub Actions Otomatik Kurulum Paketleri

[`.github/workflows/build-apps.yml`](.github/workflows/build-apps.yml) iş akışı; `main` dalına push, pull request ve manuel tetiklemede (`workflow_dispatch`) backend testlerini (`pytest`), frontend lint/build işlemini, 3 işletim sistemi için masaüstü paketlerini (`windows-latest`, `ubuntu-latest`, `macos-latest`) ve Android debug APK derlemesini otomatik çalıştırır.

Bir sürüm etiketi (`v*`) gönderildiğinde kurulum paketleri (`.exe`, `.AppImage`, `.deb`, `.dmg` ve `.apk`) otomatik olarak **GitHub Releases** sayfasında yayınlanır:
```bash
git tag v1.0.0
git push origin v1.0.0
```

---

## Saha Güvenlik Notu
İlk uçuş testlerinde, PID ayarlarında ve pre-arm kalibrasyonlarında telemetriyi `mavlink-router` veya `MAVProxy` ile çoklayarak arka planda **Mission Planner / QGroundControl**'ü yedek güvenlik istasyonu olarak açık tutmanız önerilir.

## Lisans ve Atıf
MIT Lisansı ([LICENSE](LICENSE)). Temel iskelet: `MiravVaitha/uas-ground-station`.
