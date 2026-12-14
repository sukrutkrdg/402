# Faz 3 / Grup 3 Lighthouse

Yerel production build, Chromium headless. `/brand` daha önce yalnızca görsel üretim rotalarına sahipti; bu grupta mevcut asset'leri gösteren bir brand index sayfası eklendi. Yedi brand asset rotası da `200 image/png` olarak doğrulandı.

| Sayfa | Mod | Performance | Accessibility | Best Practices | SEO | LCP | TBT | CLS |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Privacy | mobile | 93 | 100 | 79 | 100 | 2.4 s | 260 ms | 0 |
| Privacy | desktop | 100 | 100 | 78 | 100 | 0.6 s | 0 ms | 0 |
| Terms | mobile | 93 | 100 | 79 | 100 | 2.3 s | 280 ms | 0 |
| Terms | desktop | 100 | 100 | 78 | 100 | 0.6 s | 0 ms | 0 |
| Brand | mobile | 87 | 100 | 75 | 100 | 3.4 s | 250 ms | 0 |
| Brand | desktop | 99 | 100 | 78 | 100 | 0.9 s | 10 ms | 0 |

Brand mobile LCP öğesi hero açıklaması; render delay 2.909 s. Ana maliyet AdSense + script evaluation. Best Practices bulgusunun ana nedeni de mevcut AdSense üçüncü taraf çerezi.