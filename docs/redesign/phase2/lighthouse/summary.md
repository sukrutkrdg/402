# Faz 2 Lighthouse

Yerel production build (`next build` + `next start`), Chromium headless. Kategoriler: Performance, Accessibility, Best Practices, SEO.

| Sayfa / mod | Performance | Accessibility | Best Practices | SEO | FCP | LCP | TBT | CLS |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Home / mobile | 89 | 100 | 75 | 100 | 1.0 s | 2.7 s | 320 ms | 0 |
| Home / desktop | 100 | 100 | 78 | 100 | 0.3 s | 0.6 s | 0 ms | 0 |
| Services / mobile | 94 | 100 | 79 | 100 | 1.0 s | 2.4 s | 210 ms | 0 |
| Services / desktop | 100 | 100 | 78 | 100 | 0.3 s | 0.8 s | 10 ms | 0 |

Best Practices puanını etkileyen başlıca bulgu, mevcut Google AdSense etiketinin ürettiği üçüncü taraf çerezidir; yeni service console/cüzdan chunk'ları ilk yüklemede bulunmadığından bu puan Faz 2 etkileşim yüklemesinden kaynaklanmaz. Ayrıntılı JSON raporları bu klasördedir.