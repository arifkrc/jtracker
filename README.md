# JiraNote — Lokal Jira, Zengin Notlar & Whiteboard Çalışma Alanı

Jira kartlarınızı API üzerinden filtreli olarak çekip; her talep için kendi klasöründe **standart Markdown (`.md`)** notları, tarih-saat damgalı iş güncellemeleri, akıllı linkler ve kullanıcı tarafından isimlendirilen görseller tutmanızı sağlayan hafif, sıfır harici bağımlılıklı lokal web uygulaması.

## Özellikler

- **Jira API Entegrasyonu (Server/Data Center v2 + Cloud v3):**
  - Bearer Personal Access Token (PAT), E-posta + API Token veya Kullanıcı Adı + Şifre desteği
  - Özelleştirilebilir JQL filtresi, hazır JQL şablonları ve sayfalamalı (pagination) çekme
  - Kurumsal self-signed sertifikalar için SSL doğrulama seçeneği
  - Senkronizasyon sırasında **notlarınız, iş güncellemeleriniz, linkleriniz, görselleriniz ve özel kart sıranız asla silinmez/ezilmez**.
- **Jira Tarzı Kart Listesi, Kayıtlı Filtreler & Durum Yönetimi:**
  - Gelen kart verisine göre dinamik oluşan Durum, Öncelik, Atanan, Sprint, Etiket, Kaynak ve canlı arama filtreleri
  - Sol menüde **Varsayılan**, **Favori (★)** ve **Kayıtlı Filtreler** (isteğe bağlı özel JQL ile)
  - Tek sütun veya genişletilebilir ızgara görünümü; sürükle-bırak ve sıra seçici ile kendi iş sıranızı belirleme
  - **Ayarlar → Durumlar** sekmesinden özelleştirilebilir durum listesi ve Jira renk kategorileri
- **Zengin Metin Editörü (WYSIWYG) & Akıllı Görsel Yönetimi:**
  - Başlıklar, listeler, yapılacak kutuları, yazı tipleri ve metin etrafına hizalanabilir görseller
  - Sürükle-bırak, dosya seç veya `Cmd+V` / `Ctrl+V` ile ekran görüntüsü yapıştırma
  - Her yüklemede **dosya adı mutlaka size sorulur** (rastgele isim konulmaz), çakışmada uyarır
- **Genel Notlar & Serbest Whiteboard:**
  - **Genel Notlar (`_notes/`):** Jira kartlarından bağımsız, otomatik İçindekiler (outline) destekli zengin metin notları
  - **Whiteboard (`_boards/`):** Excalidraw esintili sonsuz çalışma alanı (şekiller, oklar, yapışkan notlar, serbest kalem, görsel ekleme, geri/ileri alma ve tam-içerik PNG dışa aktarma)
- **Standart Markdown Saklama (Obsidian / VS Code uyumlu):**
  - Her talep kendi klasöründe saklanır:
    ```
    vault/
      PAY-241/
        PAY-241.md      # YAML frontmatter + Talep İçeriği + Notlar + İş Güncellemeleri + Linkler + Görseller
        images/
          3ds-hata-ekrani.png
      _notes/
      _boards/
    ```
  - İsterseniz **Ayarlar → Klasör & Markdown** sekmesinden mevcut Obsidian/iCloud klasörünüzü seçebilirsiniz.

## Başlatma & Kullanım Seçenekleri

### 1. Tarayıcıda Kurulumsuz Kullanım (Windows & macOS — Python Gerekmez)

GitHub Pages üzerinden doğrudan tarayıcıda açabilirsiniz (`docs/`):
- Tüm kartlarınız, notlarınız, filtreleriniz ve tahtalarınız tarayıcıda (**IndexedDB**) kalıcı olarak saklanır.
- Chrome veya Edge'de **Ayarlar → Klasör & Markdown → Seç** ile bilgisayarınızdan bir klasör seçtiğinizde tüm `.md` dosyaları ve `images/` klasörleri doğrudan diskinize yazılır (File System Access API).
- *Not:* Canlı Jira API bağlantısı (tarayıcı CORS kısıtı nedeniyle) aşağıdaki lokal başlatıcı ile çalışır.

### 2. Lokal Çalıştırma (Windows & macOS — Canlı Jira API Desteği)

Harici paket (`npm` veya `pip`) kurulumu gerekmez; yalnızca Python 3 yeterlidir:

- **Windows:** `Baslat.bat` dosyasına çift tıklayın (veya komut satırında `Baslat.bat 9000`).
- **macOS:** `Baslat.command` dosyasına çift tıklayın veya terminalde:
  ```bash
  ./start.sh
  # veya farklı portla:
  ./start.sh --port 9000
  ```

Varsayılan adres: `http://127.0.0.1:8765`

## Testleri Çalıştırma

```bash
python3 -m unittest discover -s tests -v
```
