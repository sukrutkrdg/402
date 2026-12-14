# Faz 3 / Grup 2 Lighthouse

Yerel production build, Chromium headless.

| Sayfa | Mod | Performance | Accessibility | Best Practices | SEO | LCP | TBT | CLS |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Radar | mobile | 90 | 100 | 75 | 100 | 2.4 s | 340 ms | 0.008 |
| Radar | desktop | 98 | 100 | 78 | 100 | 0.6 s | 10 ms | 0.094 |
| Scout | mobile | 91 | 100 | 75 | 100 | 2.6 s | 290 ms | 0 |
| Scout | desktop | 100 | 100 | 78 | 100 | 0.6 s | 0 ms | 0 |
| Stocks | mobile | 85 | 100 | 79 | 100 | 3.0 s | 380 ms | 0 |
| Stocks | desktop | 100 | 100 | 78 | 100 | 0.6 s | 10 ms | 0 |
| Terminal | mobile | 92 | 100 | 79 | 100 | 2.6 s | 250 ms | 0 |
| Terminal | desktop | 100 | 100 | 78 | 100 | 0.6 s | 10 ms | 0 |
| Leaderboard | mobile | 88 | 100 | 79 | 100 | 2.6 s | 370 ms | 0 |
| Leaderboard | desktop | 100 | 100 | 78 | 100 | 0.6 s | 0 ms | 0 |
| Status | mobile | 92 | 100 | 75 | 100 | 2.3 s | 310 ms | 0 |
| Status | desktop | 100 | 100 | 78 | 100 | 0.7 s | 10 ms | 0 |
| Dashboard | mobile | 90 | 100 | 75 | 100 | 2.6 s | 300 ms | 0 |
| Dashboard | desktop | 100 | 100 | 74 | 100 | 0.7 s | 10 ms | 0 |

Best Practices bulgusunun ana nedeni mevcut AdSense üçüncü taraf çerezi. Düşük mobil performanslı sayfalarda ana maliyet AdSense + büyük veri tabloları; Radar'daki layout shift, sabit satır/bölüm yükseklikleri ve ortak method metniyle **0.228 → 0.008** değerine indirildi.