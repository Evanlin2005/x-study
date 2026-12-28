# X-Study 推學 — 開發鐵律與防呆護欄（必讀）

## 1. 禁區與操作流程
- **嚴禁整檔讀取 `app.js`**：一律先用局部 `SearchText` 與小範圍 `ReadFile` 定位行號後再局部修改。
- **嚴禁在 CLI 內執行 `git`**（包含 `status / diff / log / add / commit / push`，全由使用者於終端機手動操作）。
- **嚴禁更動 `DriveSync` 內部實作與除錯報告邏輯**（除非使用者明確指定）。
- **只讀診斷禁止摘要省略**：凡要求印出程式碼片段，必須原樣附行號輸出。
- **修改完必驗語法**：改 JS 後跑 `node --check app.js`（有改 `sw.js` 加跑 `node --check sw.js`）確認 Exit Code 0 即結束。
- **版號同步與平板防快取**：升版須同步更新 `index.html`（`styles.css?v=`、`app.js?v=`）與 `app.js`（`APP_VER`、`getSyncAppVerNum()` 回傳數值）；有改 `sw.js` 須同步 `// sw-vXXX`，並同步將 `S13`/`Q11` 高版本鎖測試升為「現行版號 +1」（舊版假資料基準保留不改），且對 `navigate`／`/`／`.html` 維持 `fetch(req, { cache: "no-cache" })` 搭離線 fallback。
- **輕量模型派工節奏**：與輕量模型協作時，每次只派發 1 個單一微任務，完成並通過驗證再接下一個；禁止一次塞入跨多模組的大任務包。
- **高風險區防技術債守則**：修改渲染管線、捲動狀態、雲端同步或背景監聽器前，須先盤點所有重複監聽器與呼叫點（優先整併舊債、禁止疊床架屋貼補丁），資料欄位只做向後相容加法，改後須檢查 diff 防變數遮蔽並執行關鍵邊界回歸驗證。

## 2. UI 視覺、縮放與防踩坑清單（1A 標準）
- **CSS 必查舊補丁**：改樣式前先全檔搜尋該 selector，清掉後段殘留 `!important`；外層已 `translateX(-50%)` 置中時，動畫不可重複寫水平 `-50%`。
- **頂部列護欄**：禁止在 `updateHeader()` 內呼叫 `showTopHeader()`。
- **UI 統一風格與視覺鐵律（1A）**：維持 X 極簡黑白＋X 藍（`var(--xblue)`），禁用紫色系與花俏漸層；次要操作收進貼邊懸浮選單（`.x-popover-menu`），純圖示按鈕統一加 `data-tip`。所有介面按鈕、標題、選單、狀態列、空狀態與系統提示**嚴禁裝飾性 Emoji**（如 `⚠️✅⏳📋🔄💡✨🔥⚡📌` 等），一律用純文字或單色線條 SVG；僅保留個人頭像、資料夾自選圖示與選擇器、貼文 AI 角色頭像（勿誤刪 `showToast` 正規分類式與 `indexOf("🖼️")` 等程式邏輯）。
- **10 檔縮放封頂（防 3.5x 疊加與頂部卡死）**：工具彈窗／抽屜／Toast 僅在 `body > #id` 頂層套用 `--ui-chrome-zoom`（封頂 `1.25x`），嚴禁在 `.modal-box` 或 `.book-card` 重複套 `zoom`；`.modal-backdrop, .dialog-backdrop` 維持 `align-items: flex-start !important; overflow-y: auto !important;` 搭 `.modal-box { margin: auto !important; }`；浮動定位（`.x-popover-menu`、`.x-longpress-tip`）設 `left/top` 前須除以自身 `zoom`。
  - **`.x-popover-menu` 防裁切與鍵盤關閉（v158）**：CSS `min-width`/`max-width` 限寬 `min(240px, ...)`、`max-height` 採 `100vh`/`100dvh` 搭 `env(safe-area-inset-*)` 退路並設 `overflow-y: auto; box-sizing: border-box;`，項目加 `overflow-wrap: anywhere;`；`app.js` 動態定位須同步保留 `240px` 上限、於 `visualViewport.scale ≈ 1` 時取 `visualViewport` 尺寸對齊 `dvh`、以探測節點讀取 `safe-area` 邊距；按 `Escape` 須關閉 `#ch-popover-menu`（由 `Q5` 守門）。
- **長按、手勢與互動規範**：
  - 攔截放手誤觸的 `click` 監聽須掛在 **capture 階段（第三參數 `true`）**；長按目標為 `<button>` 時不可用 `e.target.closest("button")` 誤擋自身。
  - **防誤觸鎖必隨新 `pointerdown`／`mousedown` 清零**：拖曳或長按放手後暫攔 `click` 的旗標或倒數鎖，須於 capture 階段偵測到下一次 `pointerdown`（或滑鼠 `mousedown`）立即清零，避免跨元件拖放未觸發合成 `click` 時吃掉使用者的下一次真實點擊；燈箱放大狀態須同時支援觸控與滑鼠拖曳平移（阻斷 `dragstart` 並設游標 `grab`/`grabbing`）。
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
  - `js/runtime.js`、`js/ui_kit.js`、`js/prompts.js`、`js/gemini_client.js`、`js/pdf_split.js`、`js/post_render.js`、`js/lightbox_gestures.js`、`js/quiz_reels.js`、`js/upload_staged.js`、`js/library_ui.js`、`js/chapters_ui.js`、`js/queue_ui.js`（12 支無打包 IIFE 模組，依序掛載於 `globalThis.XStudy`，`js/runtime.js` 須居首位）
  - `app.js`（核心邏輯，13,048 行，一律局部搜尋讀取）
  - `sw.js`（PWA 快取與 HTML `no-cache` 策略）
  - `scripts/bump_version.js`（一鍵升版工具，支援 `--dry-run`）、`scripts/code_index.js`（索引與 `--audit` 交叉體檢）
  - `tests/regression.js`（輕量總控，支援 `--suite=`）＋ `tests/reg/{harness,core_render,sync_storage,gen_queue,arch_guards}.js`、`tests/cloud_sync_stress.js`、`tests/ui_quirks_stress.js`、`tests/fake_gdrive.js`（永久回歸、雲端同步與介面邊界壓測、假雲端；`fake_gdrive.js` 支援 `PATCH ?uploadType=media` 與 `faults.writeFailByName` 注入 `503`；`tests/.*_passed.json` 續跑快取已納入 `.gitignore`）
- **`PersistentDB`（IndexedDB）核心鍵**：`profile_v3`、`books_v3`、`folders_v5`、`custom_api_key`
- **`localStorage` 核心鍵**：`xstudy_reading_state_v1`（單章與跨裝置閱讀錨點）、`xstudy_eta_stats_v1`（分模型 ETA 統計）、`xstudy_gemini_api_key`、`xstudy_gemini_model`、`xstudy_auto_next_ch`、`xstudy_pending_index_sync`、`xstudy_post_feedbacks`、`gasAutoSync`（`autoSync` 開關持久化）

## 5. 貼文渲染管線與跨裝置閱讀錨點護欄
- **渲染順序不可顛倒**：`renderHighlightText` 須先抽離 `$$`/`\[`/`\(`/`$` 為 `@@KMATH_n@@` 佔位符（允許行內公式含中文）→ 執行 `escapeHtml()` → 還原安全標籤白名單（`strong`/`em`/`i`/`sub`/`sup`）與 Markdown 粗斜體 → 轉換公式外下標（跳過 HTML 標籤與 `@@KMATH_n@@`）→ 最後回填 KaTeX；`fixMathExpr` 須先保護 `\text{}`/`\mathrm{}` 再補齊 `\sqrt` 與希臘字母單反斜線。生成 Prompt 嚴禁輸出原始 HTML 標籤，並須依學科語意補齊 PDF 抽字常遺漏的根號與雙重反斜線。
- **前景監聽器單一入口**：全檔只保留一組 `visibilitychange` 自動拉取／離開存檔入口（冷卻 `8000ms`），禁止重複註冊第二套。
- **閱讀錨點規則（1B + 2B）**：貼文外層固定為 `article.tweet-card[data-post-id]`；未讀完章節還原至上次 `postId` 與偏移量（`baselineY = 80`，含 `_isRestoringAnchor` 鎖與 `350ms` 二次校正），已讀完（`completed: true`）重進回開頭；滑動 2000ms 防抖後透過 `persistIndexOnly()` 輕量推雲；`applyRestoredPayload` 合併 `readingState` 時須於函式頂層宣告 `remoteIsNewer` 與以 `window._preserveScrollOnce` 防止同裝置靜默同步彈回頂部。

## 6. 雙機同步防呆、永久回歸測試與協作護欄
- **雙機同步防呆（防舊機覆蓋新機）**：
  - 連網開頁未完成雲端比對前，`DriveSync.hydrated` 必須維持 `false`，嚴禁背景推送。
  - 每次索引同步須帶 `syncRev`（樂觀鎖）與 `lastWriterAppVerNum`（版號防呆）；舊版分頁偵測到新版雲端時自動鎖死上傳並提醒重整。
  - 雲端上傳失敗必保留 `dirty` 標記不吞錯；嚴禁在背景操作直接觸發全量覆寫 `handleDrivePush()`；「立即下載雲端」須走強制拉取並檢查結構差異。
  - 偵測到資料夾歸零、章節結構倒退或書數異常驟減時，必跳防倒退熔斷確認窗。
  - 重大覆蓋前自動存「本機時光機」還原點（最近 3 份），30 秒節流須同時比對內容是否變動（書數／資料夾數／作答數任一變動不得跳過）。
- **資料儲存與刪除底線**：
  - `PersistentDB.setKV` 嚴禁把 `books_v3`、`profile_v3` 等大型資料鏡像寫入 `localStorage`；並主動清理舊版 `xstudy_v3_`～`v5_` 殘留鍵。
  - 刪書（`deleteBookCompletely`）須同步中止該書生成佇列與重切分、清除章節統計（以雙底線前綴 `bookId + "__"` 避免誤傷他書）與閱讀進度，並容許書櫃為空（不再強制復活範例教材）。
- **跨帳號開局必讀**：任何新視窗或新帳號開工前，須一併讀取本檔與 `CONCEPTS.md`（歷來開發觀念心法），將觀念內化後再動手（僅在踩出通用新洞見時才收錄進 `CONCEPTS.md`，不再硬湊條數）。
- **永久回歸測試與全套壓測**：每次修改高風險功能或封版前，必執行 `node --check app.js && node --check sw.js && npm test && npm run test:ui && npm run test:sync && npm run test:quirks` 確認全數綠燈（`package.json` 的 `test:sync`／`test:quirks` 已預設帶 `--all`；開發中若直接跑 `node tests/cloud_sync_stress.js` 會使用續跑快取，封版前禁止略過）。
- **協作與封版流程規範**：
  - 所有給使用者執行的 Codespaces 終端機指令，開頭一律加上 `clear &&`。
  - 餵給 CLI 的改碼一律拆成單一微小任務，採單行起訖錨點（嚴禁「用腳本修補腳本」）。
  - 每版封版或大階段結束時，固定於對話中結合實戰分享 1–2 條不寫程式也用得到的高價值觀念，由使用者點頭精選後才寫入 `CONCEPTS.md`；並在全綠燈斷點提醒是否適合打包交接。
  - 每次發布新版本必附一行「**舊教材處置聲明**」（明確說明既有教材是否需刪除重匯）。
  - **封版前雙問體檢**：每次大改完成、準備提交推送前，AI 必須主動問使用者兩件事：（1）本次改動有沒有擔心的邊界或新潛在 Bug 想順手再掃一次？（2）有沒有新確立的「絕對不能壞的底線」要收進 `GEMINI.md` 並加入 `tests/regression.js` 由電腦每次自動驗證？
- **全面事前壓力測試（Pre-Mortem）與複雜任務強制拆單**：不只限於儲存與同步，凡修改任何核心功能、AI 生成／讀圖品質、介面互動或版本更新，動工前必先列出 3 條最壞情況與邊界風險，並誠實說明 AI 測試盲區（看不到實機畫面、未連真實 API）。凡跨超過 2 個模組或改動超過 3 處的複雜需求，嚴禁硬撐一次改完，須先唯讀盤點 → 提出分階段修復與驗收計畫 → 等使用者拍板再分批施工。
- **介面美觀與 PWA 更新自動守門**：透過 `tests/regression.js` 同步驗證 1A 視覺底線（禁紫色系色碼、縮放封頂、彈窗防裁切滾動、無裝飾 Emoji）與 PWA 新版偵測不強制打斷生成／作答；每批全綠燈後優先留乾淨本機存檔點，降低大包回退風險。
- **誠實與透明溝通底線**：嚴禁憑印象猜測未讀取的程式碼、行號或資料結構（先唯讀查清再下結論）；每次回覆涉及品質評估或封版時，必主動區分「已實測驗證」、「僅靜態推理」與「尚未處理的技術債／能力盲區」，絕不報喜不報憂。
- **封版後主動詢問補寫 `.md` 護欄**：每次版本封版推送完成後，AI 必須主動盤點並列出本輪對話中使用者提過的重要問題、新觀念或風險提醒（尚未收進規則檔者），詢問使用者是否要將其中項目永久寫入 `GEMINI.md` 或 `CONCEPTS.md`（本條規則本身亦須永久保留並於封版後確實執行）。
- **每批全綠燈本機小 commit 紀律**：分批施工時，每一批改動通過語法檢查與 `node tests/regression.js` 全綠燈後，優先在本機留存一筆獨立小 commit（明確列檔、嚴禁 `git add .`），避免後續批次互相污染並保留秒退單批能力。
- **悲觀 ETA 1.35x 體驗原則**：佇列預估時間底層紀錄保持真實，對外顯示一律採 1.35 倍悲觀緩衝加上頁圖張數耗時加成；首篇出現後改報整章剩餘預估，超時則誠實顯示已耗時並持續處理，絕不卡在假裝快好。
- **大檔容量防呆規範**：匯入存圖鎖定 2400px 寬（JPEG 0.90）並強制套用行動端畫布安全面積上限（10,000,000 px²）防止閃退；送 AI 讀圖維持 1440–1600px（JPEG 0.85／掃描頁 0.88）；雲端健檢自動預警超過 20MB 的肥檔，避免行動網路同步逾時。


## 7. 雲端整理安全底線、精簡測試與工程細則
- **檔案分工與心法節奏**：`GEMINI.md` 收錄所有工程細節與 AI 施工約束；每版封版固定在對話中分享 1–2 條高價值觀念給使用者吸收，僅經使用者精選點頭才永久收錄進 `CONCEPTS.md`（不灌水、不硬湊）。
- **雲端整理安全底線**：雲端整理與同名資料夾收整一律走 Google Drive `PATCH { trashed: true }` 移至垃圾桶（30 天內可還原），**嚴禁永久 `DELETE`**；整理與合併前必彈確認並自動建立本機時光機。孤兒檔採「雲端＋本機書單聯集」保護，遇總目錄缺失／損毀／重複、版本鎖定或本機未上載時自動鎖死。跨資料夾合併採「只補缺不蓋舊」，中途任一步失敗立即中止且絕不動來源資料夾。
- **精簡測試節奏**：施工中不每小步重複洗版，於功能完成或封版前一次跑完整 `node tests/regression.js`（預設只印失敗項與總結，需要全清單再加 `--verbose`）。
- **網頁單輪改碼 150 行上限**：網頁協作單輪改碼控制在 150 行以內以維持回覆流暢，超過就拆小輪或改派 `gemini-cli`。
- **分檔架構時間戳盲點**：追查教材遺失或版本新舊時，不可只看雲端單書檔（`book_*.json`）修改時間，須先核對總目錄（`index.json`）與中文對照表。
- **耗時／雲端按鈕防連點與還原規範**：凡涉及雲端、備份或網路等待的按鈕，一律優先共用 `runWithBusyButton` 或 `startDriveOpProgress`（防重入鎖、點擊瞬間禁用並改字、階段進度或跳動秒數、`finally` 強制還原；登入後狀態改字者設 `preserveTextOnFinish: true`），並由 `tests/regression.js` E16–E17 永久通則測試自動守門。
- **工程施工細則（原心法整併入庫）**：(1) 先唯讀查清全部相關路徑再開刀，不邊猜邊貼補丁；(2) 跨模組鍵名、符號與檔名嚴禁憑印象猜測，必以邊界案例鎖死；(3) 改造舊按鈕前必先查清並拆除同名舊開關；(4) 備份／還原點一律做獨立深拷貝副本；(5) 節流防抖須同時比對內容是否重大變動；(6) 視覺底線同步轉入自動化檢查；(7) 封版前雙問體檢、封版後盤點 `.md` 形成閉環。
- **Playwright 無頭瀏覽器雙測試驗收紀律**：封版前必執行 `npm test` 與 `npm run test:ui`（手機 390×844 ＋ 平板 768×1024 雙視窗）；撰寫 Playwright 測試必遵守：(1) 離線攔截所有外網連線；(2) 停用 Service Worker（`serviceWorkers: "block"`）；(3) 涉及冷啟動或長佇列測試須開獨立乾淨分頁、先經同源靜態檔（如 `/manifest.json`）寫入模擬資料再進首頁，避開 `beforeunload` 自動存檔競爭；(4) 驗隱藏或關閉狀態須明確指定 `state: "hidden"`。
- **狀態首次寫入防呆與 Playwright 關閉驗證**：判斷「值有變更才落盤」時，嚴禁用目標值作為 `load()` 為 `null` 的預設物件（須顯式判斷 `!existing || existing.k !== target`）；所有切書入口（書櫃卡片、`lib-open`、優先閱讀）必同步呼叫 `syncActiveChapterReadingState` 與 `persistIndexOnly()`。Playwright 驗證彈窗隱藏須等元素本體 `waitForSelector("#id", { state: "hidden" })`，嚴禁寫 `#id.hidden` 造成未關前即放行的假綠燈。
- **前景監聽單一入口與生成管線語意閉環**：`app.js` 全檔僅允許單一 `visibilitychange` 監聽器（定時靜默續期須具防重入守衛 `_gdriveSilentRenewTimer`）；`generateChapterPosts` 任何提前結束點嚴禁裸回 `false`，須顯式區分正常略過（`SKIPPED`，落盤 `skipped` 且不記失敗清單）、缺原文暫停（`MISSING_CHAPTER_DATA`，`pauseQueue: true` 退回隊首防止後續排隊瞬間空轉燒光）、空原文（`EMPTY_SOURCE`）與中止（`ABORTED`）。
- **非連續章節共用索引、失敗不誤配與精準回報底線**：章節陣列位置（`pos`）與真實編號（`index`/`idx`）嚴禁混用；查找、換章、預抓、進度條與錯誤顯示一律走共用工具（`getChapterIdx` / `findChapterPosByIdx` / `findChapterByIdx` / `getNextChapterInfo`），查無或遇空字串／越界須回 `null`／`-1`（嚴禁退回 `chapters[0]` 張冠李戴）；批次移除佇列以過濾前後差值回報實際筆數；跨裝置同步遇雲端 `chapters: []` 必觸發防倒退熔斷，由 `tests/regression.js` E21 守門。

## 見微知著三問（修 1 錯前，先查 1 類與上游）
凡遇任何單點 Bug、畫面怪異或異常數值，**嚴禁頭痛醫頭腳痛醫腳**；動手修補前必先唯讀清查三件事：
1. **同類橫向掃描（Sibling Audit）**：這是不是整類元件／按鈕／分頁的通病？（例：1 顆雲端按鈕沒防連點 → 一次掃清全部雲端按鈕；1 個分頁漏切換 → 核對 HTML 全部頁籤。）
2. **上游因果追根（Upstream Root Cause）**：這是不是更大系統失衡的煙霧彈？（例：464 筆佇列卡頓 → 先查「誰塞進 464 筆」，再優化渲染。）
3. **升級成通則防線（Class-Level Invariant）**：改用共用元件或整類自動化通則測試一刀封死，不靠人腦記憶。

## 系統性風險雷達（Top 5 斷層帶，持續滾動更新）
- **斷層 A（無防呆高危批次與自動排隊｜v156 部分收斂）**：已封死「全部生成／清空佇列」確認防呆、`gen-ch` 延遲載入跨書防覆蓋與非連續章節共用索引（E11/E19/E21）；持續巡檢其餘章節與上傳批次動作。
- **斷層 B（跨裝置分檔同步分裂｜v160 強化）**：已補齊 `PersistentDB.clearAll`＋`__xstudyResetting` 防復活、雲端空章節 `[]` 防倒退熔斷（E20/E21）、`autoSync` 全路徑尊重、`_dirtySeq`／`_delSeq` 雙佇列序號條件清除、`hasPending`（含健檢第 6 項與合併安全鎖）納入 `deletedBooks`、`load_all` 圖片失敗不升版不洗圖、被動停留 `localOnly`（`S0–S14` 鎖定），且 **`autoCheckRemoteOnBoot` 取消讚／書籤／轉推逐筆 LWW 防復活已完成並由 `E44`/`S15` 鎖定**；持續關注真實 Google Drive 限流、多機 `rev` 衝突與實機 OAuth 續期。
- **斷層 C（單檔大程式碼耦合｜v159 5A–6D 大幅收斂）**：已完成三輪無打包拆檔（12 支 `js/*.js` 合計 4,921 行＋`ACTION_HANDLERS` 查表＋`js/runtime.js` 收斂 33 個全域變數＋`tests/reg/` 模組化＋`E31`/`E32`/`E33` 全模組靜態守門），`app.js` 由 `15,552 → 13,048` 行（累計淨減 2,504 行）；持續以 `code_index.js --audit` 與 E12/E19 零孤兒 action 通則測試守門。
- **斷層 D（耗時按鈕缺乏統一生命週期｜v159 強化收斂）**：全站雲端／備份／時光機與 AI 互動耗時函式皆已納入共用引擎 `js/ui_kit.js`（`runWithBusyButton`／`startDriveOpProgress`），並由 `E17`（雲端與耗時函式）＋ `E34`（全站 `callGemini*` 呼叫點與 `getEffectiveApiKey()` 反向掃描）雙守門；未來新增任何雲端或 AI 耗時按鈕須持續接入共用引擎並補入清單。
- **斷層 E（長佇列與大教材效能邊界｜v159 6B 強化）**：書櫃（`js/library_ui.js` `renderLibraryView`）與雙佇列面板已完成線性化與 50 筆上限渲染（E10/E19/E20），`js/upload_staged.js`（`renderStagedUploads`）已完成 `Map` 線性查重、資料夾 `<option>` 預建消除巢狀迴圈與單次拖曳監聽綁定；後續持續關注大檔上傳／重切分邊界。

## 8. 現行版本基準與跨視窗接手速查（v160）
- **目前版本與基準**：`v160`（前版 `v159`；`v157` 程式為 `973d38d`／文件 `fb4defd`；`schemaVersion: 6`，與 `app.js` 內的 `APP_VERSION = "v6.0"` 為不同用途，勿混淆）。
- **版本號全同步點**：使用 `node scripts/bump_version.js <新整數版號>`（支援 `--dry-run`），自動同步更新 `index.html`（`styles.css?v=160`、全部 12 支 `js/*.js?v=160`、`app.js?v=160`）、`app.js`（`var APP_VER = "v160";`、`getSyncAppVerNum()` 回傳 `160`）、`sw.js`（`// sw-v160`、`caches.open("xstudy-v160")`），並將高版本鎖測試（`tests/cloud_sync_stress.js` `S13`、`tests/ui_quirks_stress.js` `Q11`）改測「新版 +1」；`tests/cloud_sync_stress.js` 預設假資料與 `tests/reg/` 刻意維持 `156`，用來驗證舊版相容讀取。全站資源 `?v=` 與 `sw-vXXX` 一致性由 `E31` 永久守門。
- **v160 已鎖定測試基線（119/119 全綠燈）**：`npm test`（`regression.js`＋`tests/reg/`）**71/71**（含 `E31–E39` 與 `6A`–`6C`）、`npm run test:ui`（`ui_stress.js` 手機＋平板雙視窗）**16/16**、`npm run test:sync`（`cloud_sync_stress.js --all`）**15/15**（`S0–S14`）、`npm run test:quirks`（`ui_quirks_stress.js --all`）**17/17**（`Q1–Q17`）。
- **`showToast` 靜音反轉鐵律**：預設強制顯示所有操作回饋與警告，僅背景被動低噪提示（自動同步完成、背景補圖、自動同步閱讀位置等）標記 `{ passive: true }`，嚴禁回退為依賴 Emoji 或關鍵字白名單過濾（由 `E40` 永久守門）。
- **`autoSync` 全路徑護欄**：關閉 `autoSync` 時嚴禁任何背景路徑呼叫 `flush()`，且須保留待傳佇列並誠實顯示 `local`（不可亮已同步綠燈）。已收口：`initDriveSyncFromStorage`（還原 `gasAutoSync`／`cfg.autoSync`）、3 處 1500ms debounce timer、`autoCheckRemoteOnBoot`、`DriveSync.flush()` `finally` 續傳、`handleDrivePush()` `finally` 續傳與 `flushOnLeave`（`visibilitychange -> hidden`）。
- **同步佇列與圖片檔不變量（`S0`/`S9`/`S12`）**：
  - `dirtyBooks`／`deletedBooks` 存布林值 `true`，並搭配平行序號表（`_dirtySeq`／`_delSeq`）；`DriveSync.flush()` 與 `handleDrivePush()` 須快照 `startDirtySeq`／`startDelSeq`，收尾皆只清除序號未變項目，防止上傳／刪除飛出期間新異動被誤清，也防止連續刪書遇 `503` 遺漏續刪。雲端健檢第 6 項與跨資料夾合併安全鎖的 `hasPending` 亦須納入 `deletedBooks`；`autoCheckRemoteOnBoot` 續傳 `flush()` 前改顯示 `"syncing"`。
  - 被動停留訊號（passive dwell）保持 `localOnly`，不誤觸雲端髒標記（`markBehaviorSignalModified`）。
  - `load_all` 讀雲端圖片包（`book_${bid}_imgs.json`）若遇 HTTP 失敗（如 `503`）或 JSON 損毀，須標記 `partialFailure = true` 並記入 `failedBookIds`，嚴禁升版 `syncRev` 或洗空本機既有 `pageImages`。
- **舊教材相容性**：`v159` 未異動 `schemaVersion`（維持 `6`）與資料結構，既有 `v156`–`v158` 本機與雲端教材可直接相容讀取，無須刪除或重匯；既有已生成章節維持原樣，欲體驗新密度引擎可單章點擊換密度重寫。

## 跨帳號技能同步紀律
- **更新技能必附跨帳號升級母版**：凡建立或修改任何自訂技能（如「打包目前對話」），完成後必主動附上一段可直接複製貼給其他帳號同步升級的完整母版指令，避免跨帳號技能版本漂移。

## 工程架構、AI 整合與開發提效守則

1. **多檔位 Prompt 採「模組插槽替換」，禁文末補丁疊加**：拆成「不可動搖底線區」與「依檔位整塊替換的動態插槽區」；對抽象品質（幽默、濃縮、略過）改用明確結構位（`quote` / `threads` / `omittedNotes`）約束，不寫無效百分比。
2. **上層策略改動前，先查底層欄位基數與下游管線**：例如放寬跨頁合併貼文前，必先盤點底層單值／陣列基數（`sourcePage` → `sourcePages`）及下游清圖（`autoPruneUnusedImages`）、燈箱取圖與持久化，防止上層合併導致底層掉資料。
3. **以空間順序取代易忘切換鈕**：能由排序自然表達的意圖（例如上傳清單第 1 筆自動＝優先閱讀、拖曳置頂即切換），不再增設靠人工記憶點擊的開關。
4. **AI 覆蓋率與省略回報誠實防線**：覆蓋率百分比定位為安心參考，核心價值為可核對的 `missingDetails` 與 `omittedNotes`；Prompt 必帶「無遺漏／無捨棄回傳空陣列 `[]`，嚴禁硬湊」，附圖體檢沿用 24 張上限並誠實註明略過張數。
5. **區分「離線回歸」與「實機抽測」邊界**：離線測試專守確定性防線（不壞舊功能、不丟資料、不留孤兒按鈕）；AI 文風、濃縮失真與實機觸控改採小批完成即早試真教材，不盲目堆疊重複 E2E。
6. **「1 查 1 改」與夾帶預讀工作流**：定位一律先查 `node scripts/code_index.js <關鍵字>`，禁止憑記憶猜錨點；本批驗證指令通過後，順手用 `&&` 夾帶印出下一批目標錨點，砍半來回輪次。
7. **分級測試節奏**：單批施工只跑 `node --check app.js && npm test`（約 2 秒）並補該批專屬單測；僅在封版 `git push` 前跑一次 `npm run test:all`（3 套 Playwright 採隨機空埠平行併發）。
8. **Node 沙盒與瀏覽器 API 邊界規範**：對非核心瀏覽器輔助（如圖片壓縮）保留 `typeof Image !== "undefined"` 安全退路；`tests/regression.js` 驗證 SSE 串流時顯式補掛 `sandbox.TextDecoder = TextDecoder`，驗證佇列立即派發時用 `setMockGenerate` 攔截實傳參數，不依賴排隊瞬間快照。
9. **高頻狀態更新採「原地節點更新」，禁整塊重繪打斷互動**：如佇列每秒耗時與 ETA 跳秒（`syncSettingsQueueTicker`），僅在視窗與分頁可見且有進行中任務時啟動單一 `setInterval`，每秒只更新專屬 `data-*` 文字節點，嚴禁重繪整個列表 `innerHTML` 打斷長按拖曳或點擊，離開即 `clearInterval` 防洩漏。
10. **CSS `!important` 整併紅線**：刪死規則前須全倉核對動態組字前綴（如 `media-grid-`、`staged-`）與第三方樣式（如 KaTeX）；凡壓制行內 `style`、`.hidden`、縮放安全區與拖曳狀態者必須保留，重複補丁改以正確層疊順序向上合併取代硬蓋。
11. **無打包模組拆檔契約（`globalThis.XStudy`）**：靜態 PWA 拆檔一律採傳統 `<script>` 依序載入＋`globalThis.XStudy` 命名空間（禁用 ES Module），保持瀏覽器與 Node `vm` 沙盒零打包一致；所有拆出的 `js/*.js` 必須同步註冊於 `index.html` 與 `sw.js` 並由永久守門測試（`E31`）強制鎖死。

12. **防空殼測試五鐵律**：撰寫或升級任何自動化測試時，必須嚴守：(1) **Red-First**（能抓到未修復前的真實失敗）；(2) **髒夾具**（模擬預設靜音、冷快取、部分失敗、僅 localStorage 有 Key 等真實環境）；(3) **外在契約活路徑**（驗證按鈕狀態、Toast、佇列徽章、DB 落盤等真實可見結果，不測假內部指標）；(4) **全域反向掃描**（如 `E17`/`E34` 自動掃描全站新舊呼叫點防漏網）；(5) **盲區誠實劃界**（明列尚未連真實 API 或實機親測的項目）。
13. **單一功能完整檢驗 4 件套（Feature DoD）**：凡新增或大改任何功能，必須依「每個 UI 入口」逐一通過 4 關才算完工：(1) 活路徑真實點擊 E2E（不得只測入口 A 而跳過入口 B）；(2) 抗連點／可中止／靜音下可見回饋；(3) 冷重整與跨機合併防空值覆蓋；(4) 髒夾具邊界（預設靜音、冷快取、僅 localStorage Key、長清單）。
14. **4 條協作與驗收行為鐵律（所有新視窗與 CLI 開局必讀強制遵守）**：
    - **Red-First 強制先紅後綠**：修實機 Bug 必先寫出重現測試親眼看到 `FAIL`，再修碼轉 `PASS`，結案必附 `FAIL → PASS` 紀錄。
    - **禁止口頭打包票**：沒親眼讀過程式碼或沒跑過終點畫面實點驗證的功能，一律明標「未驗證」，嚴禁用「已鎖定／100% 沒問題」帶過。
    - **單批專注制**：每次派給 CLI 只專攻 1 組高度相關問題，禁止混塞多組不相關大包稀釋驗收深度。
    - **終點畫面與肉眼可見底線**：Playwright 測試嚴禁只查記憶體陣列，必驗最終畫面（彈窗確實關閉、顯示文字非空且可視高度達標、手勢先測髒狀態、單數升級複數必測複數切換）。

## 9. 高效開發工作流與提速工具箱（新視窗與 CLI 必用）

1. **索引優先定位與靜態體檢（延續前文第 6 條，禁讀整支萬行大檔）**：
   - 改碼前一律先跑 `node scripts/code_index.js <關鍵字>` 秒查函式、`ACTION_HANDLERS` 鍵值與 HTML ID 精準行號，再局部讀取。
   - 每次大改或清債前後跑 `node scripts/code_index.js --audit`，自動盤點超過 150 行的超長函式、孤兒 action 與候選零引用死碼。
2. **一鍵升版防漏（`scripts/bump_version.js`，詳見第 8 節同步點）**：
   - 升版不再手動改多檔；先跑 `node scripts/bump_version.js <新版號> --dry-run` 確認同步清單（`index.html` 全部 `?v=`、`app.js`、`sw.js`、`S13`/`Q11` 高版本鎖 `新+1`，保留舊基準 `156`），無誤再正式執行，並由 `E31` 自動守門。
3. **三級分層測試節奏（快篩 → 離線回歸 → 平行四軌；細化前文第 7 條）**：
   - **寫碼中（約 1 秒）**：`node --check <異動檔>` 搭配 `node tests/regression.js --suite=<領域>`（僅跑 `tests/reg/` 對應領域：`core_render` / `sync_storage` / `gen_queue` / `arch_guards`）。
   - **單批完工（約 2 秒）**：`npm test` 跑完 65 題離線回歸。
   - **跨模組節點／封版**：`npm run test:all`（3 套 Playwright 以 `.listen(0, "127.0.0.1")` 隨機空埠平行併發）。遇併發偶發逾時先單跑該軌比對耗時倍率，區分真 Bug 與 CPU 搶資源。
4. **CLI 多階段批次派工格式（防假綠燈＋Fail-Fast）**：
   - 一次派發多段任務給 CLI 時，每段必備四要素：(a) 開工前唯讀盤點並記下基準行數與題數；(b) 每段附帶「直接呼叫新增／搬遷模組的專屬斷言」，防空殼或漏掃假綠燈；(c) 強制停損閘門（單段失敗最多精準重修 1 次，第 2 次未過立刻停機，嚴禁帶病往下跑）；(d) CLI 嚴禁執行 `git`，由使用者在綠燈節點手動明確列檔留存本機小 commit。
5. **共用零件＋自動守門優先（不靠人腦記憶；擴充前文第 11 條）**：
   - 新增按鈕、SVG 圖示、防連點進度或彈出選單優先複用 `js/ui_kit.js`；新增全域暫態統一納入 `js/runtime.js`（嚴格區分 `bootGuards` 與 `transient`）；新增 Playwright 測試複用 `tests/pw_helpers.js`。
   - 新拆模組維持 IIFE＋`globalThis.XStudy` 零打包契約，並直接交由 `E31`（多檔／SW／版號同步）、`E32`（暫態分層）與 `E33`（全模組 1A 視覺與單一 `visibilitychange` 紅線）永久守門。
6. **架構重構煞車線（防過度拆檔變傳參地獄）**：
   - 僅拆離高內聚子系統（API、Prompt、切章、渲染、燈箱、測驗、上傳、佇列、書櫃、章節）；高度連動的核心主幹（`renderFeed`、閱讀錨點捲動鎖、`DriveSync`、`PersistentDB`）刻意留在 `app.js`，不為追行數硬拆。
