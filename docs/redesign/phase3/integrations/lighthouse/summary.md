# Faz 3 / Grup 1 Lighthouse

Yerel production build, Chromium headless. `/mcp` bir API/JSON-RPC rotası olduğu için görsel Lighthouse ve ekran görüntüsü kapsamına alınmadı; `GET /mcp` 200 döndüğü doğrulandı.

| Sayfa | Mod | Performance | Accessibility | Best Practices | SEO | LCP | TBT | CLS |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Agents | mobile | 93 | 100 | 79 | 100 | 2.5 s | 230 ms | 0 |
| Agents | desktop | 100 | 100 | 78 | 100 | 0.7 s | 0 ms | 0 |
| Playground | mobile | 93 | 100 | 79 | 100 | 2.8 s | 190 ms | 0 |
| Playground | desktop | 100 | 100 | 78 | 100 | 0.7 s | 10 ms | 0 |
| Embed | mobile | 91 | 100 | 75 | 100 | 2.6 s | 280 ms | 0 |
| Embed | desktop | 100 | 100 | 78 | 100 | 0.6 s | 10 ms | 0 |
| Workflows | mobile | 94 | 100 | 75 | 100 | 2.4 s | 220 ms | 0 |
| Workflows | desktop | 100 | 100 | 78 | 100 | 0.6 s | 10 ms | 0.011 |
| Fleet | mobile | 93 | 100 | 79 | 100 | 2.4 s | 260 ms | 0 |
| Fleet | desktop | 100 | 100 | 78 | 100 | 0.6 s | 0 ms | 0 |
| NEAR | mobile | 91 | 100 | 79 | 100 | 2.5 s | 310 ms | 0 |
| NEAR | desktop | 100 | 100 | 78 | 100 | 0.7 s | 20 ms | 0 |

Best Practices bulgusunun ana nedeni mevcut AdSense üçüncü taraf çerezidir. Tüm sayfalarda accessibility 100, SEO 100 ve mobil performance ≥ 91.