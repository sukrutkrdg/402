# 402 redesign — Aşama 0 planı

## Amaç ve sınırlar

402'yi Nervos'un görsel dilini kopyalamadan, **verifiable machine economy** fikrine uygun, modern ve güven veren bir ürün yüzüne taşımak. Bu aşamada üretim sayfaları değiştirilmedi; yalnızca mevcut ekran görüntüleri, iki gerçek prototip ve tasarım kararı için gerekli dokümantasyon hazırlandı.

- URL'ler korunacak; `/` katalog olarak kalacak, `/services` ek sayfa olacak.
- `src/app/api/**` ve ödeme/kredi/x402 mantığına dokunulmayacak.
- Tailwind 3.4'te kalınacak; v4 migration kapsam dışı.
- `KV_ANALYTICS=off` nedeniyle canlı sayaç/feed verisi yok. Tasarımlar statik gerçekler kullanır; örnek API cevapları ve ağ animasyonları **demo** olarak işaretlidir.

## Mevcut durum özeti

- 22 kullanıcı sayfası 1440 ve 390 genişlikte, dark/light olarak görüntülendi: `docs/redesign/before/` (88 görüntü, `capture-log.json` içinde hata yok).
- Ana sayfa yalnızca katalogdan oluşuyor; ürün vaadini anlatan bir giriş yok.
- `HeaderNav` 6 birincil + 10 "More" bağlantısı taşıyor; emoji ve metin stilleri karışık.
- `globals.css` içinde zaten `.card`, `.btn`, `.pill`, `.label` ve light/dark değişkenleri var; bunlar evrilecek.
- `verdict-status.ts`, `ThemeToggle`, wagmi provider'ları ve ödeme modalleri işlevsel olarak korunacak.
- Ana performans riski 250 servisin client payload'ı ve her kartta ödeme/wallet modüllerinin yüklenmesi. Landing server-render edilecek; ödeme bileşenleri etkileşimde lazy yüklenecek.

## İki görsel yön

### A — Signal / Verifiable machine economy (onaylı başlangıç)

Koyu nötr zemin, Base mavisi vurgu, ince grid/çizgiler, mono veri etiketleri ve ödeme/verdict pulse'ı. Sakin, teknik ve güven veren bir ürün dili. Servis keşfi kartlarla, karar yüzeyi structured JSON ile gösterilir.

- Ana sayfa: `public/prototype/a/index.html`
- Token check: `public/prototype/a/check.html`

### B — Ledger / Editorial protocol

Sıcak açık kâğıt, mürekkep siyahı, kobalt vurgu, serif başlıklar, numaralı protokol bölümleri ve defter/ledger anlatımı. A'dan belirgin biçimde farklı; daha editoryal, açıklayıcı ve “protokol dokümanı” karakterinde.

- Ana sayfa: `public/prototype/b/index.html`
- Token check: `public/prototype/b/check.html`

Her iki yönün ekran görüntüleri `docs/redesign/proposals/{dark,light}/{desktop,mobile}/` altında. Prototipler noindex statik HTML'dir; yalnızca tasarım onayı için hazırlandı ve sonraki aşamada üretim koduna taşınmayacak.

## Önerilen menü / bilgi mimarisi

Sağda her zaman tek CTA: **Check a token → `/app`**.

- **Product:** Token Check `/app`, Marketplace `/`, Stocks `/stocks`, Swap `/swap`, NEAR `/near`
- **Agents:** MCP & Integrations `/agents`, Prepaid Credits `/credits`, Playground `/playground`, Terminal `/terminal`, Workflows `/workflows`, Fleet `/fleet`
- **Developers:** API Catalog `/api/catalog`, OpenAPI `/openapi.json`, Agent Card `/.well-known/agent-card.json`, Status `/status`, Dashboard `/dashboard`
- **Footer:** Embed `/embed`, Radar `/radar`, Scout `/scout`, Leaderboard `/leaderboard`, Stats `/stats`, Terms `/terms`, Privacy `/privacy`, sosyal bağlantılar ve iletişim.

Hiçbir URL kaldırılmaz. Emoji yerine `lucide-react` öneriliyor: tutarlı 1.5px çizgi dili, named-import ile tree-shaking, `aria-hidden` varsayılanı ve kolay özelleştirilebilirlik. Bağımlılık Aşama 1'de, ayrıca gerekçesiyle eklenecek.

## Sayfa geçiş önceliği

Trafik verisi analitik kapalı olduğu için sıralama ürün rolü ve navigasyon önemine göre yapıldı:

1. **P0:** `/`, `/app`, `/agents`, `/credits`, yeni `/services`
2. **P1:** `/playground`, `/workflows`, `/fleet`, `/terminal`, `/embed`, `/mcp`
3. **P2:** `/radar`, `/scout`, `/stocks`, `/near`, `/swap`, `/status`, `/leaderboard`
4. **P3:** `/dashboard`, `/stats`, `/privacy`, `/terms`, brand varlıkları
5. **Ayrı ve en son:** `/credits` içindeki ödeme akışı, `/app`, `WalletProtect`, `/swap` işlem bileşenleri — yalnızca görsel değişiklik, mevcut güvenlik düzeltmeleri korunarak.

## Aşama kapıları

- Aşama 1: Tailwind 3.4 token evrimi, tipografi, ikon seti, header/footer, `/design-system` (noindex).
- Aşama 2: yeni ana sayfa + `/services`; server-render, lazy ödeme modülleri, mobil Lighthouse hedefleri.
- Aşama 3: sayfa grupları, her grup ayrı PR.
- Aşama 4: para akışı sayfaları, her biri ayrı PR ve mevcut davranış testleri.
- Aşama 5: Playwright before/after, kırık link ve sitemap 200 kontrolü, `docs/redesign/report.md`.

Her PR: `npm run typecheck && npm test && npm run build && npm run lint`.

## Şu an gereken karar

**A (Signal)** veya **B (Ledger)** yönü seçilecek. Seçimden sonra üretim kodu başlamadan önce prototip dosyaları kaldırılacak veya yalnızca tasarım referansı olarak `docs/` altında tutulacak.