# X-Study 推學 — 開發鐵律與防呆護欄（必讀）

## 1. 禁區與操作流程
- **嚴禁整檔讀取 `app.js`**：一律先用局部 `SearchText` 與小範圍 `ReadFile` 定位行號後再局部修改。
- **嚴禁在 CLI 內執行 `git`**（包含 `status / diff / log / add / commit / push`，全由使用者於終端機手動操作）。
- **嚴禁更動 `DriveSync` 內部實作與除錯報告邏輯**（除非使用者明確指定）。
- **只讀診斷禁止摘要省略**：凡要求印出程式碼片段，必須原樣附行號輸出。
- **修改完必驗語法**：改 JS 後跑 `node --check app.js`（有改 `sw.js` 加跑 `node --check sw.js`）確認 Exit Code 0 即結束。
- **版號同步與平板防快取**：升版須同步更新 `index.html`（`styles.css?v=`、`app.js?v=`）與 `app.js`（`APP_VER`）；有改 `sw.js` 須同步 `// sw-vXXX`，且對 `navigate`／`/`／`.html` 維持 `fetch(req, { cache: "no-cache" })` 搭離線 fallback。
- **輕量模型派工節奏**：與輕量模型協作時，每次只派發 1 個單一微任務，完成並通過驗證再接下一個；禁止一次塞入跨多模組的大任務包。
- **高風險區防技術債守則**：修改渲染管線、捲動狀態、雲端同步或背景監聽器前，須先盤點所有重複監聽器與呼叫點（優先整併舊債、禁止疊床架屋貼補丁），資料欄位只做向後相容加法，改後須檢查 diff 防變數遮蔽並執行關鍵邊界回歸驗證。

## 2. UI 視覺、縮放與防踩坑清單（1A 標準）
- **CSS 必查舊補丁**：改樣式前先全檔搜尋該 selector，清掉後段殘留 `!important`；外層已 `translateX(-50%)` 置中時，動畫不可重複寫水平 `-50%`。
- **頂部列護欄**：禁止在 `updateHeader()` 內呼叫 `showTopHeader()`。
- **UI 統一風格與視覺鐵律（1A）**：維持 X 極簡黑白＋X 藍（`var(--xblue)`），禁用紫色系與花俏漸層；次要操作收進貼邊懸浮選單（`.x-popover-menu`），純圖示按鈕統一加 `data-tip`。所有介面按鈕、標題、選單、狀態列、空狀態與系統提示**嚴禁裝飾性 Emoji**（如 `⚠️✅⏳📋🔄💡✨🔥⚡📌` 等），一律用純文字或單色線條 SVG；僅保留個人頭像、資料夾自選圖示與選擇器、貼文 AI 角色頭像（勿誤刪 `showToast` 正規分類式與 `indexOf("🖼️")` 等程式邏輯）。
- **10 檔縮放封頂（防 3.5x 疊加與頂部卡死）**：工具彈窗／抽屜／Toast 僅在 `body > #id` 頂層套用 `--ui-chrome-zoom`（封頂 `1.25x`），嚴禁在 `.modal-box` 或 `.book-card` 重複套 `zoom`；`.modal-backdrop, .dialog-backdrop` 維持 `align-items: flex-start !important; overflow-y: auto !important;` 搭 `.modal-box { margin: auto !important; }`；浮動定位（`.x-popover-menu`、`.x-longpress-tip`）設 `left/top` 前須除以自身 `zoom`。
- **長按、手勢與互動規範**：
  - 攔截放手誤觸的 `click` 監聽須掛在 **capture 階段（第三參數 `true`）**；長按目標為 `<button>` 時不可用 `e.target.closest("button")` 誤擋自身。
  - 書名／章節卡長按改名固定 `1000ms`、位移 > `8px` 取消，彈窗／選單內點擊不受 `isLongPressTriggered` 攔截；按鈕長按氣泡獨立用 `isTipTriggered`（`500ms`、位移 > `8px` 取消）。
  - 雙擊判定須分開記錄 `downX/Y`（防拖曳）與 `lastTapX/Y`（判雙擊）；燈箱縮放與滑動以 JS 接管，放大時停用左右滑返回；點 `.modal-backdrop` 灰區自動關閉（測驗與 Reels 除外）。
- **事件與參數檢查**：呼叫 `handleAction` 須用 `(action字串, btn)` 簽名；動態按鈕須帶齊 `data-book-id`、`data-ch` 等必要屬性。

## 3. 非同步、生成佇列、SSE 串流與 ETA 鐵律
- **非同步狀態快照**：背景生成或換章在 `await` 前須記下 `(currentBookId, selectedChapterIdx, activeTab, feedRenderSeq)`，回來若已變更立刻中止，嚴禁寫回舊狀態。
- **單一佇列與 SSE 串流**：所有章節生成一律走 `enqueueChapters` → `processGenQueue`（嚴格 FIFO，`priority: true` 插隊），嚴禁 `handleAutoNextChapter` 直呼 `generateChapterPosts`；章節串流走 `callGeminiPostsStream`（`:streamGenerateContent?alt=sse`）並標記 `data-stream-temp`，中途失敗必清半成品並顯示復原卡，整章完成才去標記落盤。
- **錯誤隔離與自校 ETA**：單次請求逾時 `120000ms` 並以 `timedOut` 區分 `AbortError`；佇列層控重試（`noInternalRetry: true`）；單章失敗記 `redactGenSecret`＋`nextStep` 指引並續跑下章；`stopBookGeneration` 不波及其他書；每次佇列變動必呼叫 `saveGenQueueSnapshot()`；停止後 15 秒冷卻跳過 `pregenNextChapterDeep`；無 API Key 不得阻擋已生成章節的閱讀與自動換章。
- **ETA 同步與防汙染**：依模型存 `xstudy_eta_stats_v1`（隨 `etaStats` 同步雲端），以 EWMA 校準 `msPerKChar` 與 `firstPostMs`，計時起點放重試迴圈內以排除 429 待機與中止樣本。

## 4. 核心檔案地圖與資料鍵名
- **檔案職責**：
  - `index.html`（DOM 骨架與版號查詢參數）
  - `styles.css`（1A 視覺、縮放封頂與 KaTeX 排版）
  - `app.js`（核心邏輯，破萬行一律局部搜尋讀取）
  - `sw.js`（PWA 快取與 HTML `no-cache` 策略）
- **`PersistentDB`（IndexedDB）核心鍵**：`profile_v3`、`books_v3`、`folders_v5`、`custom_api_key`
- **`localStorage` 核心鍵**：`xstudy_reading_state_v1`（單章與跨裝置閱讀錨點）、`xstudy_eta_stats_v1`（分模型 ETA 統計）、`xstudy_gemini_api_key`、`xstudy_gemini_model`、`xstudy_auto_next_ch`、`xstudy_pending_index_sync`、`xstudy_post_feedbacks`

## 5. 貼文渲染管線與跨裝置閱讀錨點護欄
- **渲染順序不可顛倒**：`renderHighlightText` 須先抽離 `$$`/`\[`/`\(`/`$` 為 `@@KMATH_n@@` 佔位符（允許行內公式含中文）→ 執行 `escapeHtml()` → 還原安全標籤白名單（`strong`/`em`/`i`/`sub`/`sup`）與 Markdown 粗斜體 → 轉換公式外下標（跳過 HTML 標籤與 `@@KMATH_n@@`）→ 最後回填 KaTeX；`fixMathExpr` 須先保護 `\text{}`/`\mathrm{}` 再補齊 `\sqrt` 與希臘字母單反斜線。生成 Prompt 嚴禁輸出原始 HTML 標籤，並須依學科語意補齊 PDF 抽字常遺漏的根號與雙重反斜線。
- **前景監聽器單一入口**：全檔只保留一組 `visibilitychange` 自動拉取／離開存檔入口（冷卻 `8000ms`），禁止重複註冊第二套。
- **閱讀錨點規則（1B + 2B）**：貼文外層固定為 `article.tweet-card[data-post-id]`；未讀完章節還原至上次 `postId` 與偏移量（`baselineY = 80`，含 `_isRestoringAnchor` 鎖與 `350ms` 二次校正），已讀完（`completed: true`）重進回開頭；滑動 2000ms 防抖後透過 `persistIndexOnly()` 輕量推雲；`applyRestoredPayload` 合併 `readingState` 時須於函式頂層宣告 `remoteIsNewer` 與以 `window._preserveScrollOnce` 防止同裝置靜默同步彈回頂部。
