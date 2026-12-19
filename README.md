# JiraNote — Lokal Jira & Markdown Çalışma Alanı

Jira kartlarınızı API üzerinden filtreli olarak çekip; her talep için kendi klasöründe **standart Markdown (`.md`)** notları, tarih-saat damgalı iş güncellemeleri, linkler ve kullanıcı tarafından isimlendirilen görseller tutmanızı sağlayan hafif, sıfır bağımlılıklı lokal web uygulaması.

## Özellikler

- **Jira API Entegrasyonu (Şirket içi Server/Data Center v2 + Cloud v3):**
  - Bearer Personal Access Token (PAT), E-posta + API Token veya Kullanıcı Adı + Şifre desteği
  - Özelleştirilebilir JQL filtresi ve hazır JQL şablonları
  - Kurumsal self-signed sertifikalar için SSL doğrulama seçeneği
  - Senkronizasyon sırasında **notlarınız, iş güncellemeleriniz, linkleriniz, görselleriniz ve özel kart sıranız asla silinmez/ezilmez**.
- **Jira Tarzı Kart Listesi & Dinamik Filtreleme:**
  - Gelen kart verisine göre dinamik oluşan Durum, Öncelik, Atanan, Sprint, Etiket, Kaynak ve canlı arama filtreleri
  - Tek sütun veya genişletilebilir ızgara görünümü (orta ayırıcıyı sürükleyerek veya çift tıklayarak genişletin)
  - Sürükle-bırak (ve ↑/↓) ile kendi iş sıranızı belirleme
- **Standart Markdown Saklama (Obsidian / VS Code uyumlu):**
  - Her talep kendi klasöründe saklanır:
    ```
    vault/
      PAY-241/
        PAY-241.md      # YAML frontmatter + Talep İçeriği + Notlar + İş Güncellemeleri + Linkler + Görseller
        images/
          3ds-hata-ekrani.png
    ```
  - İsterseniz **Ayarlar → Lokal Klasör & Markdown** sekmesinden mevcut Obsidian/iCloud klasörünüzü seçebilirsiniz.
- **Akıllı Görsel Yönetimi:**
  - Sürükle-bırak, dosya seç veya herhangi bir yerde ekran görüntüsünü `Cmd+V` / `Ctrl+V` ile yapıştırın
  - Her yüklemede **dosya adı mutlaka size sorulur** (rastgele isim konulmaz), aynı isim varsa uyarır.

## Başlatma

Harici paket (`npm` veya `pip`) kurulumu gerekmez; macOS'taki yerleşik Python 3 ile doğrudan çalışır:

```bash
./start.sh
```
veya Finder üzerinden `Baslat.command` dosyasına çift tıklayabilirsiniz.

Varsayılan adres: `http://127.0.0.1:8765` (farklı port için: `python3 server.py --port 9000 --open`).
