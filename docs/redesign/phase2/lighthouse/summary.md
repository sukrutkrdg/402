# Faz 2 Lighthouse ve SEO doğrulaması

Yerel production build (`next build` + `next start`), Chromium headless.

## Lighthouse

| Sayfa / mod | Performance | Accessibility | Best Practices | SEO | FCP | LCP | TBT | CLS |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Home / mobile | 93 | 100 | 79 | 100 | 0.9 s | 2.4 s | 270 ms | 0 |
| Home / desktop | 99 | 100 | 78 | 100 | 0.3 s | 0.9 s | 0 ms | 0 |
| Services / mobile | 88 | 100 | 79 | 100 | 1.0 s | 3.1 s | 270 ms | 0 |
| Services / desktop | 100 | 100 | 78 | 100 | 0.4 s | 0.7 s | 30 ms | 0 |

Home mobile önce **89** idi; pulse'ın `IntersectionObserver` + `requestIdleCallback` ile ertelenmesi ve below-fold bölümlerde `content-visibility` kullanılmasıyla **94** oldu. Son SEO/audit iyileştirmeleri (açıklamalar, canonical metadata, mobil navigasyon) sonrası **93**.

### LCP ve maliyet

- LCP öğesi: `div.home-page > section.home-hero > div.home-hero-copy > h1` — "Every call. One price. Proof onchain."
- Önce: LCP **2.7 s**, bunun **2.239 ms**'si render delay; TBT **320 ms**, performans **89**.
- Sonra: LCP **2.4 s**, TBT **270 ms**, performans **93**.
- Kalan başlıca maliyetler: AdSense üçüncü taraf kodu ve ana thread script evaluation. Best Practices bulgusunun ana nedeni de mevcut AdSense çerezidir.

## SEO HTML

`npm run test:services-seo` curl ile `/api/catalog` ve `/services` HTML'ini karşılaştırır:

- Katalog: **250 servis**
- `/services` HTML'inde bulunan isim: **250 / 250**
- Bulunan açıklama: **250 / 250**
- Bulunan `/api/x402/<id>` endpoint metni: **250 / 250**
- HTML'deki servis kartı: **250**
- Görünür kart: **24**; kalanlar `hidden` olarak HTML'de bulunur ve "Load more" ile açılır.
- Arama ve kategori filtresi 250 kartın tamamı üzerinde çalışır.

### Payload

| Ölçüm | Önce | Sonra | Fark |
| --- | ---: | ---: | ---: |
| `/services` HTML (ham) | 128.548 B | 557.274 B | **+428.726 B (+%333,5)** |

Artışın nedeni, 250 servisin isim, tagline, fiyat, kategori, açıklama ve endpoint bilgisinin server HTML'inde bulunmasıdır. 24 kart görünür, kalan 226 kart `hidden` olarak HTML'de bulunur; JavaScript kapalıyken `<noscript>` ile tümü gösterilir.