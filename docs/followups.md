# Follow-up Tasarım Notları

Bu dosya, AŞAMA 1–4 kapsamına bilinçli olarak alınmayan mimari işleri kaydeder. Buradaki maddeler için bu PR'da kod değişikliği yapılmamıştır.

## 1. Ortak execution, manifest ve typed schema

### Sorun
`src/app/api/x402/[service]/route.ts` fiyat, handler, receipt, telemetry ve discovery davranışını büyük ölçüde kendi içinde taşıyor. `workflows/run` başka bir route'un GET handler'ını import ediyor. Katalog metadata'sı ile handler'lar aynı modül grafiğinde yüklendiği için metadata endpoint'leri bütün server-only handler'ları ayağa kaldırıyor. `ServiceParam` yalnızca string alanlar üretiyor; dinamik fiyat, enum, POST ve response schema'sı yüzeyler arasında ayrışabiliyor.

### Önerilen çözüm
- Route'lardan bağımsız bir `executeService()` application katmanı çıkar; x402, credits, onchain, workflows ve MCP ince adapter'lar olarak kalsın.
- Katalog metadata'sını server-only handler registry'den ayır; public catalog/OpenAPI/MCP yalnızca manifest'i yüklesin.
- `ServiceParam` içine type, enum, default, example ve validation ekleyip catalog, OpenAPI, MCP ve discovery örneklerini aynı şemadan üret.
- Dinamik fiyatları manifest üzerinde adlandırılmış pricing policy olarak tanımla.

### Etkilenen dosyalar
`src/app/api/x402/[service]/route.ts`, `src/app/api/onchain/[service]/route.ts`, `src/app/api/workflows/run/route.ts`, `src/app/api/mcp/route.ts`, `src/lib/catalog/*`, `src/lib/effective-price.ts`, `src/lib/mcp-tools.ts`, `src/app/api/openapi/route.ts`, `src/app/api/catalog/route.ts`, `src/app/api/discovery/resolve/route.ts`, `src/app/api/llms/route.ts`, `src/lib/discovery-examples.ts`.

### Risk
Bütün ödeme raylarının davranışı değişir; fiyat, refund, receipt ve discovery paritesi test matrisi olmadan regresyon riski yüksek. Manifest ayrımı cold-start ve bundle sınırlarını iyileştirir ancak geniş, kademeli bir refactor ister.

## 2. Genel replay reservation ve post-settlement commit/outbox

### Sorun
x402 handler'ı settlement'tan önce çalışıyor. Replay reservation yalnız `buy-credits` için var. Sample/index/usage/revenue/retention ve bazı kalıcı kayıtlar settlement öncesinde yazılıyor; settlement başarısız olsa bile bu yan etkiler kalabiliyor. Paralel aynı ödeme, yalnız biri settle olurken birden fazla pahalı handler çalıştırabiliyor. Function kill veya timeout sonrası settlement ile kayıt arasında recovery journal yok.

### Önerilen çözüm
- Canonical authorization kimliğinden (from, nonce, value, validBefore, to, network) bütün paid istekler için genel bir in-flight/replay reservation üret.
- Handler yan etkilerini doğrudan kalıcı store'a yazmak yerine per-request pending kaydına al; settlement kesinleşince commit et, kesin başarısızlıkta rollback et.
- Alert/monitor kayıtlarında pending → active iki fazlı model kullan.
- Settlement journal ve reconciliation işi ile timeout/kill sonrası durumu zincir/facilitator ile uzlaştır.
- Sale/revenue/index freshness/sample/retention yazımlarını aynı post-settlement commit sınırına taşı.

### Etkilenen dosyalar
`src/app/api/x402/[service]/route.ts`, `src/lib/kv.ts`, `src/lib/store.ts`, `src/lib/usage.ts`, `src/lib/keepalive-economics.ts`, `src/lib/sample-cache.ts`, `src/lib/index-freshness.ts`, `src/lib/alerts.ts`, `src/lib/rug-monitor.ts`, `src/lib/credits.ts`, `src/lib/fleet.ts`, `src/app/api/workflows/run/route.ts`.

### Risk
Para ve ürün doğruluğunun merkezidir. Yanlış rollback, ödenmiş hizmeti geri alabilir; yanlış replay kimliği meşru retry'ları engelleyebilir. Redis script/TTL/idempotency tasarımı ve gerçek facilitator failure senaryoları birlikte doğrulanmalı.

## 3. Onchain rail'in ortak executor'a bağlanması ve payer imzası

### Sorun
`/api/onchain/[service]` kendi parametre okuma, base-price tahsilatı, hata ve receipt davranışını kullanıyor. `effectivePriceFor()` uygulanmadığı için dinamik modlar düşük ücretlendirilebiliyor. Redemption yalnız tx hash bildirimine dayanıyor; taze bir USDC transferini izleyen üçüncü taraf hash'i önce gönderip sonucu alabilir.

### Önerilen çözüm
- Onchain rail'i ortak execution servisine bağla; effective price, 45K parametre sınırı, refusal/refund ve receipt sözleşmesi x402/credits ile aynı olsun.
- Redemption'ı tx hash + server nonce/order id imzasına bağla; imzanın Transfer `from` adresiyle eşleştiğini doğrula, akıllı cüzdanlarda EIP-1271 destekle.
- Tercihen ödeme öncesi order kaydı oluştur ve transferi o order'a bağla.

### Etkilenen dosyalar
`src/app/api/onchain/[service]/route.ts`, `src/app/api/x402/[service]/route.ts`, `src/lib/effective-price.ts`, `src/lib/envelope.ts`, `src/lib/price.ts`, ilgili client ödeme akışı `src/app/app/page.tsx`.

### Risk
Fiyat ve erişim kontrolünün iki yerde ayrışması gelir kaybı ve front-running doğurur. Payer imzası eklemek mevcut onchain kullanıcı akışını değiştirir; Solana/EVM ve smart-wallet imza desteği birlikte ele alınmalı.

## 4. KV result-typed API ve cron değişiklikleri

### Sorun
`kvGet`, `kvSMembers`, `kvLRange` gibi API'ler başarısızlıkla gerçek boş sonucu aynı `null`/`[]` değeriyle döndürüyor. Cron'lar bu belirsizliği gerçek boşluk sanıp alert/monitor kaydı siliyor, baseline eziyor veya gereksiz keepalive harcaması yapabiliyor. Alert/monitor/outbox yazımları sessizce başarısız olabiliyor. Bazı cron'lar deadline/fairness taşımıyor; stock-action baseline'ı alert'ten önce yazılınca event kaybolabiliyor.

### Önerilen çözüm
- KV okumalarını `{ ok: true, value } | { ok: false }` sonucuna taşı; destructive state transition'ları yalnız `ok: true` iken çalıştır.
- Kritik set/add/write işlemleri için checked API veya Lua sonucu kullan.
- Stock actions, paid alert/monitor registration ve keepalive için durable outbox/pending kaydı ekle; önce event'i yaz, sonra baseline'ı ilerlet.
- Cron'lara genel deadline, fair cursor, per-service backoff/quarantine, heartbeat ve fail-open/fail-closed politikası ekle.
- KV analytics off-switch'ini bütün writer'lara uygula; per-instance bütçe/rate-limit sınırlarını açıkça belgele veya global sayaçla değiştir.

### Etkilenen dosyalar
`src/lib/kv.ts`, `src/lib/store.ts`, `src/lib/rate-limit.ts`, `src/lib/usage.ts`, `src/lib/alerts.ts`, `src/lib/rug-monitor.ts`, `src/lib/upstream-cache.ts`, `src/lib/health.ts`, `src/lib/index-health.ts`, `src/app/api/cron/check-alerts/route.ts`, `src/app/api/cron/stock-actions/route.ts`, `src/app/api/cron/index-all/route.ts`, `src/app/api/cron/index-gap/route.ts`.

### Risk
Yanlış fail-closed politikası bütün ücretli akışı durdurabilir; yanlış fail-open politikası ücret/alert kaybı yaratır. Migration sırasında eski ve yeni API'lerin karışması yeni belirsizlikler üretebilir. Her cron için ayrı outage senaryosu ve idempotency testi gerekir.