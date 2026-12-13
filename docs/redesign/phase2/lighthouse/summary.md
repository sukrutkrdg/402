# Faz 2 Lighthouse ve SEO doğrulaması

Yerel production build (`next build` + `next start`), Chromium headless.

## Lighthouse

| Sayfa / mod | Performance | Accessibility | Best Practices | SEO | FCP | LCP | TBT | CLS |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Home / mobile | 94 | 100 | 75 | 100 | 0.9 s | 2.1 s | 270 ms | 0 |
| Home / desktop | 100 | 100 | 78 | 100 | 0.3 s | 0.7 s | 0 ms | 0 |
| Services / mobile | 92 | 100 | 79 | 100 | 0.9 s | 2.6 s | 260 ms | 0 |
| Services / desktop | 100 | 100 | 78 | 100 | 0.4 s | 0.7 s | 10 ms | 0 |

Home mobile önce **89** idi; pulse'ın `IntersectionObserver` + `requestIdleCallback` ile ertelenmesi ve below-fold bölümlerde `content-visibility` kullanılmasıyla **94** oldu.

### LCP ve maliyet

- LCP öğesi: `div.home-page > section.home-hero > div.home-hero-copy > h1` — "Every call. One price. Proof onchain."
- Önce: LCP **2.7 s**, bunun **2.239 ms**'si render delay; TBT **320 ms**, performans **89**.
- Sonra: LCP **2.1 s**, render delay **1.651 ms**; TBT **270 ms**, performans **94**.
- Kalan başlıca maliyetler: AdSense üçüncü taraf kodu (yaklaşık 307 ms main-thread), ana thread'de script evaluation (835 ms) ve TTFB (451 ms). Best Practices bulgusunun ana nedeni de mevcut AdSense çerezidir.

## SEO HTML

`npm run test:services-seo` curl ile `/api/catalog` ve `/services` HTML'ini karşılaştırır:

- Katalog: **250 servis**
- `/services` HTML'inde bulunan isim: **250 / 250**
- HTML'deki servis kartı: **250**
- Görünür kart: **24**; kalanlar `hidden` olarak HTML'de bulunur ve "Load more" ile açılır.
- Arama ve kategori filtresi 250 kartın tamamı üzerinde çalışır.

### Payload

| Ölçüm | Önce | Sonra | Fark |
| --- | ---: | ---: | ---: |
| `/services` HTML (ham) | 128.548 B | 345.557 B | **+217.009 B (+%168,8)** |

Artışın nedeni, daha önce yalnızca 24 kartın HTML'e yazılmasıydı; artık 250 kartın isim, tagline, fiyat ve kategori içeriği aynı HTML'de. Ayrıntılar: `seo-html.json`.