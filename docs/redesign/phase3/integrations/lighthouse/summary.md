# Faz 3 / Grup 1 Lighthouse

Yerel production build, Chromium headless. `/mcp` bir API/JSON-RPC rotası olduğu için görsel Lighthouse ve ekran görüntüsü kapsamına alınmadı; `GET /mcp` 200 döndüğü doğrulandı.

| Sayfa | Mod | Performance | Accessibility | Best Practices | SEO | LCP | TBT | CLS |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Agents | mobile | 91 | 100 | 79 | 100 | 2.4 s | 320 ms | 0 |
| Agents | desktop | 100 | 100 | 78 | 100 | 0.8 s | 0 ms | 0 |
| Playground | mobile | 93 | 100 | 79 | 100 | 2.8 s | 190 ms | 0 |
| Playground | desktop | 100 | 100 | 78 | 100 | 0.7 s | 10 ms | 0 |
| Embed | mobile | 91 | 100 | 75 | 100 | 2.6 s | 280 ms | 0 |
| Embed | desktop | 100 | 100 | 78 | 100 | 0.6 s | 10 ms | 0 |
| Workflows | mobile | 94 | 100 | 75 | 100 | 2.4 s | 220 ms | 0 |
| Workflows | desktop | 100 | 100 | 78 | 100 | 0.6 s | 10 ms | 0.011 |
| Fleet | mobile | 93 | 100 | 79 | 100 | 2.4 s | 260 ms | 0 |
| Fleet | desktop | 100 | 100 | 78 | 100 | 0.6 s | 0 ms | 0 |
| NEAR | mobile | 94 | 100 | 79 | 100 | 2.1 s | 260 ms | 0 |
| NEAR | desktop | 100 | 100 | 78 | 100 | 0.6 s | 20 ms | 0 |

Best Practices bulgusunun ana nedeni mevcut AdSense üçüncü taraf çerezidir. Tüm sayfalarda accessibility 100, SEO 100 ve mobil performance ≥ 91.

Ek doğrulamalar:
- `/agents` prepay tier ve bonus metinleri `CREDIT_TIERS` üzerinden üretiliyor; 0.25, 1, 5, 20, 50, 100, 250 tier'larının tamamı mevcut.
- `/agents` kod blokları `overflow-x: auto` ile mobilde yatay kaydırılabilir; sayfa taşması yok.
- `/near` tablosunda ilk 8 satır görünür, 33 satırın tamamı HTML'de; `Show all 33` ile açılıyor.