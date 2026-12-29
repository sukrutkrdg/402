# Devam-Et — 27–29 Aralık 2026 Tam Durum Raporu (Claude Code & Operasyon Kaydı)

Bu doküman, 27–28 Aralık 2026 tarihlerinde **LCX (Nikhil Sharma) 5 Ocak 2027 Salı 12:30 canlı görüşmesi**, **Ethereum L1 imzasız kredi & ana para iade mimarisi**, **Base ekosistem görünürlüğü (`eth_simulateV1`, EIP-5792, Ed25519 Rug Radar)** ve **6 resmi paketin otomatik OIDC yayın altyapısı** kapsamında tamamlanan tüm geliştirmeleri (`PR #261` – `PR #270`) özetler.

---

## 1. Ticari Bağlam (Nikhil / LCX Mail Zinciri)
- **LCX Tespiti 1:** `/.well-known/x402` içerisindeki `networks[]` dizisinde Solana'nın `payTo` adresi vardı, Base'in yoktu → `#260` (`a5b89ae`) ile çözüldü.
- **LCX Tespiti 2:** *"AI wallets start on Ethereum, and your payments happen on Base and Solana. So at the start an AI wallet can read your entry, but cannot pay for safe-swap yet."*
- **Çözüm Mimarisi:** Ethereum L1'de çağrı başı x402 settlement gas ücreti `$0.03–$0.04`'lık çağrıdan pahalı olduğu için, **Ethereum mainnet (`eip155:1`) üzerinde tek seferlik düz ERC-20 `USDC` veya `USDT` transferi (min $1) + aynı cüzdanla `personal_sign` → ön ödemeli `x-credit-token` (`ck_…`)** akışı kuruldu. Sonraki tüm çağrılar (`safe-swap`, `eth-safe-swap`, `token-verdict` vb.) sıfır gas ve sıfır çağrı-başı imzayla bu bakiyeden düşer.
- **5 Ocak 2027 12:30 Görüşme Akışı:** Nikhil 4 Ocak Pazartesi kendi kısmını yazılı paylaşacak; canlı görüşmede önce honeypot `STOP` (imzalanacak işlem dönmemesi), ardından Ethereum kredi + guarded `safe-swap` / `eth-safe-swap` ve LCX Liberty Wallet günlük limit / karar görünümü gösterilecek.

---

## 2. Tamamlanan PR'lar ve Değişiklikler

### PR #261 (`a9d0d16`) — Ethereum Mainnet Prepaid Credits (Uçtan Uca)
- **`src/lib/eth-credits.ts` & `src/app/api/credits/ethereum/route.ts`:**
  - `GET /api/credits/ethereum` (ödeme kuralları, `payTo`, kabul edilen kontratlar) ve `POST /api/credits/ethereum` (`{ txHash, signature }` doğrulaması + `mintCredits` + `linkCreditOwner` + `recordSettlement`).
  - `MIN_CONFIRMATIONS = 2`, `MAX_AGE_SEC = 86400` (24 saat), `MIN_USD = 1`, `ETH_CREDITS=off` kill-switch.
  - `creditsForPayment`: IEEE-754 float kırpma hatasını (`10245 * 1.4 = 14342.999999999998` → 1 cent kayıp) önlemek için tam sayı aritmetiğine (`Math.floor((paidCents * t.credits) / Math.round(t.usd * 100))`) geçirildi.
  - `kvSetNx` yerine `kvSetNxResult` kullanılarak **KV kesintisi (`503`)** ile **tekrarlanan talep (`409`)** birbirinden ayrıldı.
- **`src/lib/kv-budget.ts`:**
  - `ESSENTIAL` para-yolu allowlist'ine `"ethcredit:tx:"` eklendi (Upstash sert limit modunda geçerli ödemelerin reddedilmesi önlendi).
- **`src/app/api/credits/recover/route.ts`:**
  - Hızlı lokal EOA `verifyMessage` başarısız olursa Base ve Ethereum RPC üzerinden **ERC-1271 / ERC-6492 smart wallet** imza doğrulaması eklendi.
- **Keşif yüzeyleri:**
  - `src/app/api/catalog/route.ts` (`/.well-known/x402`): `networks[]` içine `Ethereum` (`eip155:1`, `payTo`, `settlement: "credits"`) ve `payment.ethereum` eklendi.
  - `src/app/api/mcp-manifest/route.ts`, `src/app/api/mcp-server-card/route.ts`, `src/app/api/llms/route.ts`, `src/app/credits/page.tsx` güncellendi.

### PR #262 (`9d58e0c`) — OKX Wallet / Çoklu-Ağ DApp Bağlantı Düzeltmesi
- **`src/app/credits/ethereum/EthProviders.tsx` & `EthCreditsClient.tsx`:**
  - Global `wagmiConfig` ilk zincir olarak `Base (8453)` tanımladığı için OKX Wallet'ta oluşan *"dApp ve cüzdan farklı ağlara bağlı"* uyarısı giderildi: `/credits/ethereum` sayfası yalnızca `chains: [mainnet]` içeren izole `EthProviders` kullanıyor, açılışta ve bağlantıda `wallet_switchEthereumChain("0x1")` gönderiyor ve doğrudan EIP-1193 `personal_sign` çağırıyor.

### PR #263 (`bba0f76`) — Ethereum L1 `USDT` `approve(0)` Koruması, ERC-8004 ve Otomatik Kaydırma
- **`src/lib/base-swap.ts` & `src/lib/safe-swap.ts`:**
  - Ethereum L1 üzerindeki orijinal Tether `USDT` (`0xdAC17F958D2ee523a2206206994597C13D831ec7`) kontratı mevcut `allowance > 0` iken yeni `approve(spender, amount)` çağrıldığında zincirde revert ettiği için, `chain.id === 1` + `USDT` + `actual > 0` durumunda otomatik `steps[0]` sıfırlama uyarısı ve imzaya hazır `needsApproval.resetTransaction` (`approve(spender, 0)`) + `approveTransaction` calldata'sı üretildi; `guardTransaction` içine hedef doğrulaması eklendi.
- **`src/lib/erc8004.ts` (`/.well-known/agent-registration.json`):**
  - Nikhil'in okuduğu ERC-8004 kayıt açıklamasına `POST /api/credits/ethereum`, `eth-token-verdict`, `eth-safe-swap` ve Base/Arbitrum/Ethereum/Optimism üzerinde `0x + LCX Liberty DEX` eklendi.
- **`src/app/credits/ethereum/EthCreditsClient.tsx`:**
  - Başarılı claim sonrası üretilen yeşil token kutusuna otomatik `scrollTo` / `scrollIntoView` eklendi.

### Son Paket (Bu Oturumun Kapanış PR'ı) — Ethereum Tamamlama, Katalog Odaklama & B2B Ortaklık Yüzeyi
1. **Ethereum Çoklu-RPC Yedekliliği (`src/lib/eth-transport.ts`):**
   - `baseTransport` benzeri `ethTransport` eklendi (`ETHEREUM_RPC_URL` → `ETH_ALCHEMY_RPC_URL` → `ETH_INFURA_RPC_URL` → `ETHEREUM_RPC_FALLBACKS` → public Ethereum RPC'leri → viem fallback). `/api/credits/ethereum`, `/api/credits/recover` ve `evm-swap.ts` (`chain.id === 1`) buraya bağlandı.
2. **Ortak Settlement Korumaları & `/api/onchain` Receipt Eşitliği (`src/lib/settlement-guards.ts`):**
   - `AUTHORIZATION_USED_TOPIC` ve `PERMIT2_SETTLEMENT_CONTRACTS` tek modülde birleştirildi (`eth-credits.ts` ve `api/onchain/[service]/route.ts` ortak kullanıyor).
   - `api/onchain/[service]/route.ts` artık `kvSetNxResult` (`503` vs `409`) kullanıyor ve yanıtlara `withBaseReceipt` ekliyor (`docs/followups.md` Madde 3 uyumu).
3. **Ethereum Kredilerinde `USDT` Desteği + `mcp/package.json` Senkronizasyonu:**
   - `/api/credits/ethereum` artık Ethereum mainnet üzerinde hem **USDC** hem **USDT** (6 decimal) kabul ediyor (tek gönderici, tek varlık kuralı; karışık transferler reddedilir).
   - `mcp/package.json` `0.3.2`'ye yükseltildi ve açıklaması/anahtar kelimeleri Ethereum + Solana + `safe-swap` + `Fleet` ile güncellendi.
4. **Ethereum L1 MEV Koruması & `maxGasPct` Ekonomik Kuralı (`src/lib/safe-swap.ts` & `src/lib/fleet.ts`):**
   - Ethereum L1 (`chain.id === 1`) `GO` yanıtlarına `mevProtection` (`https://rpc.flashbots.net/fast`, `https://rpc.mevblocker.io` ve `>50 bps` public-mempool sandwich uyarısı) eklendi.
   - `safe-swap` ve `Fleet` `swapPolicy` içine opsiyonel `maxGasPct` (`0 < maxGasPct <= 100`) kuralı eklendi: tahmini ağ gas ücreti işlem USD büyüklüğünün belirlenen yüzdesini aşarsa `STOP` döner; bağlı child token'lar bu sınırı gevşetemez.
5. **Katalog Odaklama (Hiçbir Çalışan URL Bozulmadan `hidden: true`):**
   - Anasayfa `FEATURED_SERVICE_IDS` artık doğrudan asıl gelir ürünlerini vitrine çıkarıyor: `safe-swap`, `eth-safe-swap`, `token-verdict`, `stock-safe-swap`, `sol-safe-swap`, `pre-trade-gate`.
   - Ajanların HTTP üzerinden para ödeyip çağırmayacağı 29 lokal-hesaplama / ofis-yardımcısı uç (`hash`, `unit-convert`, `ping`, `secure-token`, `log-analyze`, `ai-summarize`, `ai-translate` ve `business.ts` altındaki 22 çevrimdışı format/ofis aracı) `hidden: true` yapılarak vitrin ve manifest boyutu sadeleştirildi, `index-all` keepalive maliyeti düşürüldü. **Tüm `/api/x402/<id>` uçları %100 çalışmaya ve erişilebilir olmaya devam ediyor.**
6. **B2B Cüzdan & Platform Ortaklık Yüzeyi (`/partners` & `GET /api/partner-kit`):**
   - LCX Liberty Wallet gibi cüzdan/borsa/bot platformları için 3 gelir sütununu (Pre-Sign Wallet Guard, Fleet Spend & Trade Firewall, Prepaid Loop Credits & Swap Integrator Fee Share) sunan `/partners` sayfası ve makine-okunur `/api/partner-kit` ucu eklendi; `/agents` ve `/credits` sayfalarından linklendi.
7. **A2A Agent Card (`src/lib/a2a.ts` — `/.well-known/agent-card.json`) & Rooms Dizin Güncellemesi (#265):**
   - `A2A_SKILLS` 6'dan 10 odaklı yeteneğe çıkarıldı: `eth-token-verdict`, `eth-safe-swap`, `arb-safe-swap` ve `stock-safe-swap` eklendi; doğal dil yönlendiricisi (`routeRequest`) ve `callPlan.payment.ethereumCredits` güncellendi.
   - `rooms.aurmada.com/agents/402comtr` üzerindeki eski 12 Ekim CDP snapshot açıklamasını düzeltmek ve canlı MCP sunucusunu (`https://402.com.tr/api/mcp`) kaydetmek için domain doğrulama akışı çalıştırıldı.
8. **İmzasız (`personal_sign` Gerektirmeyen) Ethereum Kredi Ön-Siparişi & Kullanılmayan Kredi Ana Para İadesi (#266 — 28 Aralık 2026 Nikhil Mail Yanıtı):**
   - **Nikhil'in 28 Aralık sabahı gelen 2 sorusu:**
     1. *"The USDC transfer is a normal payment. The signed claim is a different kind of action, so I need to check with our engineers whether an AI wallet can sign it."*
     2. *"If an owner pauses the agent, can unused credit go back to the wallet that paid?"*
   - **Çözüm 1 — İmzasız Ethereum Kredi Ön-Siparişi (`POST /api/credits/ethereum/order` + `POST /api/credits/ethereum`):**
     - Kısıtlı yapay zeka cüzdanları standart ERC-20 `USDC`/`USDT` transferi gönderebildiği halde keyfi `personal_sign` çağrısını güvenlik politikası gereği kapatmış olabilir.
     - `POST /api/credits/ethereum/order` (`{ sender, usd }`): Transfer yayınlanmadan önce `ethcredit:utag:${sender}:${exactMicro}` anahtarını Redis `SET NX` ile kilitler, 4 haneli benzersiz mikro-etiketli (`0.000001`–`0.009999` USD) tam 6-decimal transfer tutarı ve tek kullanımlık `orderSecret` (`eos_…`, sunucuda yalnızca SHA-256 özeti tutulur) döndürür. Ethereum mempool botları bekleyen işlemi görse bile `(sender, exactMicro)` önceden kilitli olduğu ve `orderSecret` bilinmediği için front-run imkansızdır.
     - `POST /api/credits/ethereum`: Hem klasik `{ txHash, signature }` hem de imzasız `{ txHash, orderId, orderSecret }` ile çalışır; mikro-etiket farkını fazlasıyla karşılamak için `+1` harcanabilir cent eklerken `paidUsd` ana parasını tam-cent tabanında tutar.
   - **Çözüm 2 — Kullanılmayan Kredi Ana Para İadesi (`GET/POST /api/credits/refund` & `src/lib/credit-refund.ts`):**
     - Fleet child token duraklatıldığında (`PATCH /api/credits/fleet/<id> {"status":"paused"}`) kullanılmayan bakiye zaten %100 ana (`parent`) token üzerinde kalır.
     - Ana bakiyeyi kapatıp parayı geri almak isteyen cüzdan sahibi için `GET /api/credits/refund` (bakiyeyi yakmadan iade önizlemesi veya `?refundId=crf_…` durum sorgusu) ve `POST /api/credits/refund` (hem imzasız `x-credit-token` başlığıyla hem de ödeyen cüzdanın `personal_sign` imzasıyla) eklendi.
     - **Muhasebe & Güvenlik Garantileri:** Alıcı adresi her zaman zincirde ödeme yapan doğrulanmış `meta.payer` (`0x…`) cüzdanına kilitlidir (dışarıdan hedef adres verilemez). Promosyon bonusları (+%10 → +%50) nakde çevrilemez (`refundable = min(spendable, max(0, paid - spent))`), `recoverCredits` birleştirmelerinde doğrulanmış kalan ana para korunur (`$250` paketi `$375` krediye dönüşse bile iade tavanı her zaman `$250` kalır). Tek atomik Redis Lua (`BURN_FOR_REFUND_LUA`) ile token yakılır (altındaki tüm Fleet child token'lar anında durur) ve yükümlülük defteri güncellenir.
     - **Canlı İade Cüzdanı Kurulumu (28 Aralık 2026 — Tamamlandı):** Vercel Production ortamında `REFUND_WALLET_PRIVATE_KEY` tanımlandı ve canlıya alındı; ayrılmış sıcak iade cüzdanı (`0xd47bf1a58663a449a0127ca4cd8fcb3391d407f4`) Base ağında `USDC` ve gas `ETH` ile fonlandı.
   - **Nikhil Sharma Son Onay Maili (28 Aralık 2026):**
     - *"Paying with a plain transfer and no signed message looks like the simpler way for an AI wallet, so I will show our engineers that one first. The refund rule answers my other question: unused paid credit goes back only to the wallet that paid. Both points go into my part, which you will have by Monday 4 January. I need nothing more from you before our call on Tuesday 5 January."*

---

## 3. Gerçek Zincir Üzerinde Yapılan Canlı Doğrulamalar (27 Aralık 2026)
- Ethereum mainnet üzerinde `0xfe21…da1c` cüzdanından `0x973a…12d6` (`payTo`) adresine gerçek **1 USDC** transfer edildi (`tx: 0x45e7907011169f220ce043df8ec1a6534c86fc2685a6d63d2cbe6ee3920c8487`).
- OKX Wallet (`Ethereum` ağı) üzerinden `personal_sign` ile `/credits/ethereum` sayfasından `$1.00` (`100` cent) `ck_…` token başarıyla üretildi; ikinci denemede `409` replay kilidi doğrulandı.
- Üretilen token ile canlıda:
  - `eth-token-verdict` (`LINK`) → `200`, `x-credit-balance: 97` ($0.03 düşüldü, 0 gas, 0 imza).
  - `eth-safe-swap` (`10 USDC → LINK`) → Cüzdanda `0.123 USDC` kaldığı için `decision: "STOP"` (`wallet holds less than 10 USDC`), `x-credit-balance: 93`.
  - `eth-safe-swap` (`0.1 USDC → LINK`) → `decision: "GO"`, **12/12 güvenlik kontrolü geçti** ve Ethereum mainnet üzerinde **LCX Liberty DEX router (`0x0000000000b1ae06c96aB73FF4360d7AeAaB56F0`)** en iyi fiyatı verip doğrulanmış calldata döndürdü (`x-credit-balance: 89`).
- Ardından `/credits` üzerinden **Recover my balance** canlı çalıştırıldı: eski test token'ı anında sıfırlandı (`spendable: false`) ve kalan `$0.89` yeni gizli token'a taşındı.

---

## 4. 28 Aralık 2026 Tamamlanan Mimari, Simülasyon, Base Görünürlük ve Ölçek Paketi (#267)
1. **Gerçek EVM Stateful Bundle Simülasyonu (`eth_simulateV1`) & ERC-5792 Smart Wallet Atomik Batch (`src/lib/evm-bundle-sim.ts`, `src/lib/safe-swap.ts`, `src/lib/sellability.ts`, `src/lib/base-swap.ts`):**
   - `safe-swap` (Base, Ethereum, Arbitrum ve destekleyen tüm EVM RPC'lerinde) artık kullanıcı `approve` işlemini henüz zincire göndermeden bile tek bir `eth_simulateV1` bloğunda `[resetApprove(0)?, approve, swap, postBuyTransferProbe]` adımlarını canlı zincir durumunda ardışık simüle ediyor: swap revert ediyorsa, alıcıya `minOut` altında token geçiyorsa (gizli alım vergisi) veya alınan token aynı blokta dışarı transfer edilemiyorsa / >%50 vergi kesiyorsa (sıfırıncı dakika buyer-lock honeypot) `decision: "STOP"` ve `transaction: null` döndürür.
   - Tüm `safe-swap` `GO` yanıtlarına Base Smart Wallet / EIP-5792 / EIP-7702 uyumlu atomik `erc5792Batch` (`wallet_sendCalls` `v2.0.0`, `atomicRequired: true` ve `capabilities.dataSuffix` ile ERC-8021 `bc_pa0gqlv1` Builder Code atıfı + Base `paymasterService` yeteneği) ve tüm EVM zincirlerinde hazır `needsApproval.approveTransaction` eklendi.
   - `sellability.ts` artık `ALCHEMY_API_KEY` olmadığında veya hata verdiğinde Base RPC `eth_simulateV1` üzerinden canlı transfer simülasyonuna otomatik düşüyor.
2. **Base Görünürlük & Canlı Base Rug Kanıt Sistemi (`/.well-known/farcaster.json`, `/api/mcp`, `token-scout` → `verdict-ledger`, `/accuracy` & `GET /api/accuracy`):**
   - `farcaster-manifest` (`/.well-known/farcaster.json`) genel "API marketplace" yerine doğrudan *"Guard agent swaps on Base"* konumlandırmasına geçirildi; `/api/mcp` `initialize` metni `safe_swap`, `eth_safe_swap`, `stock_safe_swap`, Ethereum kredileri, Fleet ve iade akışıyla güncellendi.
   - 4 saatte bir yeni Base token'larını tarayan `token-scout` artık yakaladığı `AVOID` / `CAUTION` / `SAFE` kararlarını `t0` fiyat/likidite görüntüsüyle doğrudan `verdict-ledger`'a (`source: "scout"`) kaydediyor. `/accuracy` sayfasına ve yeni makine-okunur `GET /api/accuracy` ucuna, `t0`'da `AVOID` denilip sonrasında çöken token'ları tek tıkla paylaşılabilir imzalı PNG `Verdict Card` linkleriyle listeleyen **"Caught before collapse"** vitrini eklendi.
3. **AgentKit, ElizaOS, LangChain, MCP (`0.3.4`) & Python SDK (`0.2.0`) Senkronizasyonu + `coinbase/agentkit` Upstream PR Kiti:**
   - `integrations/agentkit` (`0.2.0`) ve `integrations/elizaos` içindeki tüm UTF-8 karakter bozulmaları temizlendi, `KNOWN_SWAP_TARGETS` içine **LCX Liberty DEX** kontratları eklendi (önceden yalnızca 0x kabul ediliyordu), `base-swap` yerine tam korumalı `safe-swap` (ve `eth-safe-swap` L1 USDT `approve(0)` desteği) bağlandı ve resmi `github.com/coinbase/agentkit` reposuna doğrudan PR açmak için `integrations/agentkit/COINBASE_UPSTREAM_PR.md` hazırlandı.
   - `integrations/langchain` içine `createTokenVerdictTool`, `createSafeSwapTool`, `createX402BazaarToolkit`; `sdk/python` (`bazaar402@0.2.0`) içine `token_verdict()`, `safe_swap()`, `create_ethereum_credit_order()`, `claim_ethereum_credits()`, `refund_credits()` eklendi; `mcp/` (`package.json`, `server.json`, `src/index.mjs`) `0.3.4`'e eşitlendi.
4. **Base `/api/onchain` İmzasız Ön-Sipariş & Burst Trafik Dayanıklılığı (`POST /api/onchain/order`, `src/lib/onchain-order.ts`, `src/lib/upstream-cache.ts`):**
   - `docs/followups.md` Madde 3 ve `personal_sign` kısıtlı Base AI cüzdanları için `POST /api/onchain/order` eklendi; `/api/onchain/[service]` üzerinde geçersiz `orderSecret` denemeleri `onchain:tx:<hash>` kilidine dokunmadan `401` ile reddediliyor.
   - `upstream-cache.ts` içine tüm upstream'leri kapsayan **single-flight request coalescing** (aynı anda gelen 50 özdeş sorgunun tek HTTP isteğini paylaşması) ve `429` devre kesici / kısa süreli doğrulanmış önbellek koruması eklendi.

---

## 5. Yayınlanan Resmi Dağıtım Paketleri, Otomatik Versiyon Sistemi & Site Güncellemeleri (28 Aralık 2026)

### A. Canlı Yayınlanan Sürümler (OIDC Trusted Publishing)
- **npm (`--provenance` OIDC) & Official MCP Registry (`registry.modelcontextprotocol.io`):**
  - `x402-bazaar-mcp@0.3.4` (`io.github.sukrutkrdg/x402-bazaar-mcp` — `redirect: "error"` origin kilidi + Ethereum/Base/Solana/Fleet güncellemeleri)
  - `x402-bazaar-agentkit@0.9.0` (`x-credit-token` / `X402_CREDIT_TOKEN` ön ödemeli mod, Ethereum L1 Tether `USDT` `approve(0)` otomatik sıfırlama, `maxGasPct`, `bundleSimulation`, 15 zincir)
  - `plugin-x402-bazaar@0.5.1` (ElizaOS — `X402_CREDIT_TOKEN` desteği, L1 `USDT` sıfırlama yönlendirmesi, `erc5792Batch` / `bundleSimulation` passthrough, 15 zincir)
  - `x402-bazaar-verdict@0.2.2` (Sıfır bağımlılıklı Node/bot SDK — 15 zincir + Robinhood Chain, Ed25519 `proof` tipi ve `redirect: "error"` kredi koruması)
- **PyPI (OIDC):**
  - `langchain-x402bazaar@0.7.2` (`X402_CREDIT_TOKEN` başlık desteği, `max_gas_pct`, Ethereum L1 `USDT` sıfırlama rehberi, 15 zincir)
  - `crewai-x402bazaar@0.7.2` (`X402_CREDIT_TOKEN` başlık desteği, `max_gas_pct`, Ethereum L1 `USDT` sıfırlama rehberi, 15 zincir)

### B. Otomatik Test + Patch Versiyon Yükseltme + OIDC Yayın Altyapısı
- **`sukrutkrdg/x402-bazaar-mcp` (`bca7ad3` — `.github/workflows/publish-mcp.yml`):**
  - `src/**`, `package.json`, `server.json` veya `README.md` değiştiğinde otomatik çalışır; sözdizimi/derleme kontrolünden geçtikten sonra mevcut versiyon yayındaysa `package.json`, `server.json`, `manifest.json` ve `src/index.mjs` (`VERSION`) içindeki versiyonu aynı anda `+0.0.1` yükseltir, npm + Official MCP Registry'ye yayınlar ve `[skip ci]` ile `main` dalına geri yazar.
- **`sukrutkrdg/x402-bazaar-plugins` (`e48acd7` — 5 ayrı `publish-*.yml`):**
  - Klasör bazlı (`paths:`) tetiklenir (`agentkit/`, `eliza/`, `sdk/`, `langchain/`, `crewai/`). Yalnızca değişen eklentinin test/build adımı çalışır, test geçerse `+0.0.1` patch versiyon yükseltilir, OIDC ile npm veya PyPI'a yayınlanır ve `concurrency` + `git pull --rebase` korumasıyla `master` dalına kaydedilir.

### C. Monorepo Senkronizasyonu, Footer GitHub Düzeltmesi, Üst Menü `/partners` ve Canlı Lansman Medyası
- **PR #268 (`4db0df5`):** `mcp/src/index.mjs` ve `mcp/server.json` dosyaları yayınlanan `0.3.4` güvenlik ve MCP Registry şema limitiyle eşitlendi.
- **PR #269 (`9f33183`):** Sitenin alt bilgisindeki (`src/components/nav-links.ts`) ana **GitHub** bağlantısı 1.185+ commit'lik ana platform reposuna (`https://github.com/sukrutkrdg/402`) yönlendirildi; yanına **MCP GitHub** (`https://github.com/sukrutkrdg/x402-bazaar-mcp`) ve `/partners` (*Wallet & DEX partners*) bağlantıları eklendi.
- **PR #270 (`9a5f8f0`):** B2B cüzdan ve DEX ortaklık sayfası (`/partners` — *Wallet & DEX partners*) üst menüdeki birincil **Agents** açılır menüsüne ve mobil navigasyona eklendi (`src/components/nav-links.ts`, `src/components/HeaderNav.tsx`, `test/nav-links.test.ts`); ayrıca `/partners` ve `/credits/ethereum` sayfaları `src/app/sitemap.ts` (`sitemap.xml`) içine dahil edildi.
- **Returning Agents 48 Saatlik İlk Canlı Zincir Özeti (26–28 Aralık 2026 — Base Mainnet `#76,479,632`):** Kendi cüzdanlarımız ve günlük keepalive ödemeleri (`24 tx`) tamamen hariç tutulduğunda, son 48 saatte ödeme yapan **6 dış ajan cüzdanının 4'ü geri dönerek 2+ kez ödeme yaptı (%66.7 repeat rate)**; toplam **16 dış ödemenin 10'u tekrar eden çağrılardan** geldi (`0x82ce…6f86` aynı gün 8 çağrı, `0x6031…c2d1` ertesi gün tekrar dönerek 2 ayrı UTC gününde ödeme).
- **X / Twitter Lansman ve Canlı Demo Medyası (Gitignore altında yerel):**
  - `base-app-assets/x-tweet-eth-l1/`: `x402-ethereum-l1-demo.mp4` (22 sn, 1080p 30fps) ve `x402-ethereum-l1-launch.png` (4K PNG).
  - `base-app-assets/x-live-demos/`: Canlı `https://402.com.tr` üzerinde gerçek tarayıcı etkileşimleriyle kaydedilen 4 adet 1080p 30fps MP4 demo videosu (`01-live-base-token-safety-demo.mp4`, `02-live-guarded-swap-and-stop-demo.mp4`, `03-live-track-record-and-partners-demo.mp4`, ve 29 Aralık sabah 07:49'da eklenen `04-live-stocks-and-base-radar-demo.mp4`) ile doğrulama kareleri (`01-frame-*.png`, `02-frame-*.png`, `03-frame-*.png`, `04-returning-agents-stats-live.png`).

---

## 6. Güncel Canlı Sistem Özeti ve Sıradaki Adımlar (5 Ocak 2027 Öncesi/Sonrası)
- **Canlı Üretim (`https://402.com.tr`):** Tüm uçlar (`safe-swap`, `eth-safe-swap`, `stock-safe-swap`, `sol-safe-swap`, `/api/credits/ethereum`, `/api/credits/ethereum/order`, `/api/credits/refund`, `/api/onchain/order`, `/accuracy`, `/api/accuracy/proof`, `/partners`, `/api/partner-kit`, `/.well-known/x402`, `/.well-known/farcaster.json`, `/.well-known/agent-registration.json`) %100 aktif ve ~2.000+ CI testi yeşil.
- **Takip Edilecek Açık Resmi & Ekosistem PR'ları (28 Aralık 2026 Güncel Durum):**
  - `https://github.com/coinbase/agentkit/pull/1661` (`OPEN`, `MERGEABLE`, `StepSecurity: SUCCESS` — 13 EVM + Solana `token-verdict` TS+Python; Coinbase Heimdall maintainer incelemesi bekleniyor, iç incelemeyi sıfırlamamak için dokunulmamalı; `#1661` merge sonrası `safe_swap` ikinci PR olarak açılacak)
  - `https://github.com/x402-foundation/x402/pull/3049` (`OPEN`, `MERGEABLE`, `check-verified-commits: SUCCESS` — 28 Aralık `3009df5` SSH imzalı commit ile güncel `main` üzerine rebase edildi ve `@carsonbot402`'nin 3 inceleme maddesi yanıtlandı)
  - `https://github.com/crewAIInc/crewAI/pull/9993` (`OPEN`, `MERGEABLE` — 28 Aralık `841abd8` SSH imzalı commit ile `v1.15.56` çakışması çözüldü ve sıfır bağımlılıklı `X402_CREDIT_TOKEN` + `allow_redirects=False` desteği eklendi)
  - `https://github.com/solana-foundation/pay-skills/pull/404` (`OPEN`, `MERGEABLE`, `Greptile: 5/5` — tüm inceleme notları kapatıldı, maintainer onayı bekleniyor)
  - `https://github.com/BankrBot/skills/pull/949`, `https://github.com/punkpeye/awesome-mcp-servers/pull/24563`, `https://github.com/xpaysh/awesome-x402/pull/2276`, `https://github.com/thejoven/awesome-eliza/pull/40` (`OPEN`, `MERGEABLE` — tamamı 28 Aralık `eth_simulateV1`, Ethereum L1 kredileri, Fleet ve yayınlanan paket sürümleriyle güncellendi; `base/skills#163` ise `wallet-mcp` `#171` ile kaldırıldığı için temiz notla kapatıldı)
- **Yaklaşan Kilometre Taşları:**
  1. **4 Ocak 2027 Pazartesi:** Nikhil Sharma (LCX) kendi yazılı demo akışını gönderecek; okunup canlı okuma sırası teyit edilecek.
  2. **5 Ocak 2027 Salı 12:30:** LCX canlı görüşmesi — (1) Honeypot `STOP` (imzalanacak işlem yok), (2) Ethereum L1 imzasız ön-sipariş / düz transfer → `x-credit-token`, (3) `eth-safe-swap` / `safe-swap` (`eth_simulateV1` + LCX Liberty DEX rotası) + kullanılmayan ana para iadesi + `/partners` B2B entegrasyon kiti.
  3. **Trafik Artışında Altyapı Geçişi:** LCX veya başka bir cüzdan partneri canlı trafik bağladığında Upstash Redis ücretsiz katmandan Pay-as-you-go plana ve özel Alchemy/QuickNode Base+Ethereum RPC'ye geçilecek.

---

## 7. 29 Aralık 2026 — Resmi Base Docs (`docs.base.org`) Sıfırdan Denetim & Geliştirme Paketi

`docs.base.org` (`llms.txt`, **Denim** & **Cobalt** ağ yükseltmeleri, **B20 v3**, **Base Earn API**, **Base Account SpendPermissionManager**, **Base–Solana Bridge** ve **CCTP v2**) sıfırdan taranarak mevcut kod tabanıyla karşılaştırıldı; canlıdaki 2 Denim protokol uyumsuzluğu kapatıldı ve 3 yeni Base-native özellik eklendi:

1. **Denim `200ms` Blok Süresi Uyumluluğu (`src/lib/base-swap-validity.ts`, `src/lib/liquidity-guard.ts`, `test/validity-build.test.ts`):**
   - Kasım 2026 Base **Denim** yükseltmesiyle Flashblocks emekli edilip saniyede 5 tam blok (`BLOCK_SECONDS = 0.2`) üretimine geçildiği için, eski `BLOCK_SECONDS = 2` / `DEFAULT_DEADLINE_BLOCKS = 25` (5 sn!) / `MAX_DEADLINE_BLOCKS = 31` (6.2 sn!) sabitleri **`BLOCK_SECONDS = 0.2`**, **`DEFAULT_DEADLINE_BLOCKS = 250` (`50 sn`)** ve **`MAX_DEADLINE_BLOCKS = 301` (`~60 sn`)** olarak güncellendi. `base-swap-validity`, `validity-tx` (`validity-build`) ve `liquidity-guard` artık Base sequencer'ın 60 saniyelik penceresiyle tam uyumlu çalışıyor.

2. **Denim B20 v3 Kuralları: `TRANSFER_EXECUTOR_POLICY` Doğrudan Transfer Kontrolü, Öz-Adres Revert & Bit-63 `NOT` Maskesi (`src/lib/b20-safety.ts`, `test/b20-denim-v3.test.ts`):**
   - **Doğrudan `transfer()` Executor Kontrolü:** Denim B20 v3 ile `TRANSFER_EXECUTOR_POLICY` artık yalnızca `transferFrom` değil, doğrudan `transfer()` dahil her yolda `msg.sender` üzerinde zorunlu olduğu için `b20TransferPreflight` (`executor` verilmediğinde `from` adresini test eder → yetkisizse `STOP`) ve `b20FreezeCheck` (`verdict: "EXECUTOR_BLOCKED"`, yanlış `"clear"` engellendi) güncellendi; `b20Gate` içine entegre edildi.
   - **Öz-Adres (`to === token`) Revert Kuralı:** B20 token kontratının kendi adresine yapılan transferler `b20TransferPreflight` üzerinde doğrudan `STOP` olarak işaretleniyor.
   - **PolicyRegistry Bit-63 `NOT` (Invert) Bayrağı:** `POLICY_INVERT_BIT = 1n << 63n`, `isPolicyInverted()`, `basePolicyId()` ve `effectivePolicyType()` eklendi (`NOT(allowlist) → blocklist`, `NOT(blocklist) → allowlist`); `policyAdmin`, `pendingPolicyAdmin` ve `compositePolicyChildIds` okumaları taban policy ID üzerinden maskeleniyor.

3. **Resmi Base Earn API (`https://api.base.org/earn/v1`) Entegrasyonu & Yeni `safe-earn` Servisi (`src/lib/base-earn.ts`, `src/lib/yield-scout.ts`, `src/lib/catalog/utility.ts`, `src/lib/a2a.ts`, `src/lib/tags.ts`, `src/lib/discovery-examples.ts`, `test/base-earn.test.ts`):**
   - `yield-scout` artık Aave v3 ve Moonwell yanında resmi **Base Earn (Morpho & Upshift)** USDC kasalarını da okuyor ve en iyi kasa Base Earn ise doğrudan `safe-earn?vaultId=…` yürütme bağlantısı döndürüyor.
   - Yeni **`safe-earn`** (`/api/x402/safe-earn`, `$0.03`, `category: "Lending"`):
     - Varsayılan olarak en yüksek APY'li **senkron (`withdrawalMode: "synchronous"`)** Morpho kasasını seçer; ajan `allowQueued=1` vermedikçe kuyruklu (`queued` — Upshift) kasalarda fon kilitlemeyi `decision: "STOP"` (`policyRule: "liquidity_lock_guard"`) ile reddeder.
     - Çıkış modunu (`withdraw` vs `request-withdraw` + `claim`) kasa tipiyle doğrular (`withdrawal_mode_mismatch` koruması).
     - Base Earn API'den dönen `calls[]` dizisinde yalnızca hedef kasa kontratlarını ve **tam talep edilen tutarla sınırlı** `approve()` çağrılarını kabul eder (sınırsız `approve(MAX_UINT256)` veya yabancı kontrat → `STOP`).
     - `eth_simulateV1` ile canlı Base state üzerinde çok adımlı simülasyon çalıştırır ve hem Base Earn API isteğine (`builderCode: "bc_pa0gqlv1"`) hem de dönen **EIP-5792 `wallet_sendCalls` `v2.0.0`** (`erc5792Batch` + `paymasterService`) zarfına ERC-8021 Builder Code ekler.
     - `A2A_SKILLS` (`/.well-known/agent-card.json`) ve doğal dil yönlendiricisine (`routeRequest`) eklendi.

4. **Base Account `SpendPermissionManager.revoke()` Calldata & Tek-İmza `revokeRiskyBatch` (`src/lib/spend-audit.ts`, `src/lib/agent-wallet-audit.ts`, `src/lib/catalog/onchain.ts`, `test/spend-audit-revoke.test.ts`):**
   - `spend-audit` artık CDP SQL event tuple ve nesnelerinden `salt` (`uint256`) ve `extraData` (`bytes`) alanlarını da koruyarak her aktif izin için deterministik `SpendPermissionManager.revoke(spendPermission)` (`0xf85210B21cC50302F477BA56686d2019dC9b67Ad`, ERC-8021 `bc_pa0gqlv1` ekli) `revokeTransaction` üretiyor.
   - Tüm `high` ve `medium` riskli izinleri tek imzada gasless iptal etmek için EIP-5792 `v2.0.0` `revokeRiskyBatch` (`paymasterService: { optional: true }`) döndürüyor ve `agent-wallet-audit` altında `spendPermissions.revokeRiskyBatch` olarak yüzeye çıkarıyor.

5. **Circle CCTP v2 + Resmi Base–Solana Bridge (`0x3eff…5188`) & Resmi Base `SOL` (`0x3119…cf82`, 9 Decimal) (`src/lib/bridge.ts`, `src/lib/base-swap.ts`, `src/lib/swap-page-tokens.ts`, `src/lib/catalog/onchain.ts`, `test/fresh-bridge-v2-solana.test.ts`):**
   - `fresh-bridge` artık eski CCTP v1 (`0xad09…f9d4`) yanında **Circle CCTP v2 Fast Transfer** (`MessageTransmitterV2` `0x81d40f21f12a8f0e3252bccb954d722d4c464b64`, Unichain/Linea/Sonic/World Chain domainleri dahil) ve resmi **Base–Solana Bridge** (`0x3eff766c76a1be2ce1acf2b69c78bcae257d5188`) + resmi Base `SOL` (`0x311935cd80b76769bf2ecc9d8ab7635b2139cf82`, 9 decimal) girişlerini tespit edip protokol bazında etiketliyor (`cctp-v1`, `cctp-v2`, `base-solana-bridge`).
   - Resmi Base `SOL` (`9` decimal) hem `BASE_MAJORS` (`safe-swap` / `base-swap` sembol çözümlemesi) hem de `/swap` sayfası token seçicisine (`BASE_PAGE_TOKENS`) eklendi.

- **Doğrulama & Durum:** `tsc --noEmit` ve tam üretim `next build` (`Next.js 16.5.3 Turbopack`, `37/37` statik sayfa ve tüm ödeme/kredi API rotaları) sıfır hatayla tamamlandı; 58 mevcut ödeme/kredi/iade/Fleet/swap paketi (`506/506` test), 23 Base & katalog paketi (`141/141` test) ve yeni uçtan uca ödeme ağ geçidi testi (`test/payment-base-upgrades.test.ts` — `5/5` test) tamamen yeşil.
- **Sıradaki Adım Notu:** Çalışma dizinindeki değişiklikler doğrulandı ve commit / `git push origin main` ile canlı `https://402.com.tr` deploy'una hazır. Gerekirse `mcp/` ve `integrations/` paketlerine `safe_earn` aracı eklenebilir veya 5 Ocak LCX görüşme hazırlığıyla devam edilebilir.

