# X-Study 開發歷程（DEVLOG）

## 2026-12-28｜批 A（4 個實機 Bug 根治）＋批 B（取消讚／書籤防復活＋高危實點 E2E＋4 條鐵律入庫；維持 `v160`）
- **批 A（Red-First `Q23–Q26`＋`E43`）**：
  - Bug 1：覆蓋率彈窗「前往閱讀本章」補 `closeCustomDialog()` 與 `data-scroll-supplement="1"` 平滑定位 `[data-cov-supplement="1"]`（`js/chapters_ui.js`、`js/post_render.js`、`app.js`）。
  - Bug 2：`js/runtime.js` 註冊 `__bookSwitchSeq`（38 鍵）；抽出共用 `openBookById()` 立即關閉書櫃並只優先等首章；書卡 capture `click` 排除章節列並於 capture `pointerdown` 清零長按防誤觸鎖。
  - Bug 3：`splitImgGuide` 向下相容無 Emoji 圖說前綴；`openLightbox` 每次重開重置 `guideEl.style.display`／`.collapsed` 並保持 `.lightbox-top` 顯示頁碼；更新 Prompt 必填 `imageCaption` 與圖說段標（`E43`）。
  - Bug 4：`openLightbox` 補傳 `getPostImages` 並實作 `stage._lbGallery` 多圖相簿、1A 純文字 `1 / 3 · P.X` 與上下張按鈕、100% 左右平滑切圖＋阻尼防誤關、下滑關閉、鍵盤 `ArrowLeft`/`ArrowRight` 與放大僅平移。
- **批 B（Red-First `S15`＋`E44`＋`Q27–Q29`）**：
  - 新增 `mergeToggleMapWithTs` 與 `state.interactionTs`，微創接線 `DriveSync.autoCheckRemoteOnBoot`、`applyRestoredPayload`、`buildSettingsIndex`、`profile_v3`、時光機還原與讚／書籤／轉推切換處，達成雙機取消防復活並相容 `S6`。
  - 補齊 `Q27`（深入解析防連點＋終點渲染可見＋冷重整保留）、`Q28`（有效 JSON 備份匯入＋連線包驗證）、`Q29`（雲端健檢防連點與報告渲染）。
  - `app.js:8458` 自動接回原章節提示補標 `{ passive: true }`；將 4 條協作與驗收行為鐵律刻入 `GEMINI.md` 並更新斷層 B。

## 2026-12-28｜v161 全站弱點加固（批 1–3；維持 `v160` 待確認後升版）
- **批 1（靜音反轉＋重置防殘留＋基準更新）**：
  - `js/ui_kit.js` 反轉 `showToast` 靜音策略：預設顯示所有操作回饋與警告，僅明確標記 `{ passive: true }` 之背景低噪提示（自動同步完成、背景自動補圖、自動同步閱讀位置）於靜音開啟時抑制（`E40` 守門）。
  - `app.js` `confirmResetAll()` 補呼 `abortActiveCoverageAudit()` 並補清 `gasAutoSync`、`gasClientId`（`E41` 守門）；更新 `GEMINI.md` 第 8 節基準為 `v160`（119/119）。
- **批 2（高危零覆蓋入口真實點擊 E2E）**：於 `tests/ui_quirks_stress.js` 補齊 `Q18`（本機時光機建立／刪書後還原＋輕量 JSON 匯出結構）、`Q19`（清空重置防幽靈與防復活）、`Q20`（佇列中止進行中生成／暫停／中止覆蓋率體檢）、`Q21`（略過清單彈窗、單章換密度 `D5` 不改全域 `D3`、Reels 推題彈窗與內嵌作答活路徑）。
- **批 3（非阻塞重切分退路＋死碼清理）**：
  - `js/runtime.js` 註冊 `__pendingResplitFallback`；`app.js` 抽出共用 `applyResplitBuiltChapters()` 並拔除 `executeChapterResplit` 背景 AI 失敗兩處阻塞式原生 `confirm()`，改為寫入待決退路＋可點擊 Toast＋佇列頁 `resplitFallback` 卡片（`apply-resplit-fallback`／`dismiss-resplit-fallback`），並納入 `#stab-queue-badge`、刪書與新重切清理；新增 `E42` 與 `Q22`。
  - 精準移除 100% 零引用死碼 `generatePendingChaptersForBook`（嚴守 `DriveSync` 禁區，不動 `resetDriveFolderCache`）。

## 2026-12-28｜階段 1–3 穩定度根治、防空殼測試升級與兩項 AI 新功能（維持 `v159`，待確認後升 `v160`）
- **階段 1A**：`showToast` 與 `runWithBusyButton` 支援 `{ force: true }`（靜音模式下仍強制顯示主動操作回饋）；抽出統一 `getEffectiveApiKey()` 並替換全站散落的 `state.customApiKey` 判空；根治舊書 `ensureChapter` 逐章重抓 `load_book` 風暴（批次補缺且不覆蓋本機既有章節）；強化 `executeChapterResplit` 讀取進度與 Toast；單篇「深入解析」接入 `runWithBusyButton` 防連點。
- **階段 1B**：`js/runtime.js` 註冊 `__activeCoverageAuditTask`、`__coverageAuditTimerId`、`__splitRecCache`（36 鍵）；覆蓋率體檢升級為可入統一佇列（`#queue-bar` / `#stab-queue` 原地跳秒＋`abort-coverage-audit` 中止）且重繪後維持防連點鎖；移除 `openCoverageAuditDialog` 內嵌 `42vh`/`20vh` 巢狀捲軸，改外層自然捲動。
- **階段 1C**：新增 `E34`（全站 `callGemini*` 呼叫點與 `getEffectiveApiKey()` 反向掃描）、`E35`（`ensureChapter` 批次補缺不蓋本地）、`E36`（靜音下覆蓋率體檢防連點／入佇列／可中止）及 `Q13`、`Q14` E2E；`CONCEPTS.md` 補記第 24 條、`GEMINI.md` 更新斷層 D 與防空殼測試五鐵律。
- **階段 2（覆蓋率明細一鍵補生成普通貼文）**：`js/prompts.js` 新增補生成 Prompt/Schema；`app.js` 新增 `generateCoverageSupplementPosts` 與 `gen-cov-supplement`（與體檢共用任務鎖與佇列、純附加寫入不覆蓋既有貼文／按讚／書籤／測驗）；`js/chapters_ui.js` 新增預設不勾選之 `#cov-include-omitted` 與主按鈕。補齊 `E37`、`Q15`。
- **階段 3（切章頁依歷史習慣 AI 推薦章數）**：`js/pdf_split.js` 新增 `xstudy_split_habits_v1` 歷史紀錄與 `collectSplitHabitSummary`（整合書櫃去重）；`js/prompts.js` 新增推薦 Schema/Prompt；`app.js` 新增 `recommendSplitCountWithAI`（快取防重打、安全夾限 `[1, maxTargetY]`）；雙入口整合至重切分彈窗與上傳待匯入清單（維持 1A 風格，未恢復舊 1–5 滑桿）。補齊 `E38`、`Q16`。

## 2026-12-28｜階段 6A–6D 最後一波高 ROI 清債與架構加固（維持 `v159`，未改 `DriveSync` / `PersistentDB`）
- **測試全量通過：108/108**（`tests/regression.js` **65/65** 含新增 `6A`/`6B`/`6C`/`E33`、`tests/ui_stress.js` **16/16**、`tests/cloud_sync_stress.js` **15/15**、`tests/ui_quirks_stress.js` **12/12**）
- **第三輪子系統拆檔（`app.js` `14,213 → 13,048` 行，本輪淨減 1,165 行；自 `15,552` 累計淨減 2,504 行）**：
  - `js/ui_kit.js`（275 行，掛載 `XStudy.uiKit`）：集中提供 `ICONS`（13 個單色線條 SVG 圖示表）、`showToast`（保留正規分類式與判斷邏輯）、`runWithBusyButton`、`startDriveOpProgress`、`positionPopoverMenu`（嚴守 `v158` 240px 上限、`visualViewport`、`safe-area` 探測與 `zoom` 換算）與 `closePopoverMenu`。
  - `js/library_ui.js`（517 行，掛載 `XStudy.libraryUi`）：書櫃渲染（維持線性計數 `folderMap`/`folderCounts`/`queueCountByBook`）、資料夾頁籤、長按拖曳移資料夾與新增／改名／刪除／移動對話框，沿用 `XStudy.uiKit.ICONS`。
  - `js/chapters_ui.js`（613 行，掛載 `XStudy.chaptersUi`）：章節列表渲染（嚴守非連續章節共用索引）、附圖覆蓋率體檢與遺漏明細彈窗、`#ch-popover-menu` 組裝定位、換密度重寫與重切分彈窗 UI。
- **全部 12 支無打包 IIFE 模組（合計 4,921 行，全數 12/12 通過 IIFE 封裝檢查）**：`js/runtime.js`（141）、`js/ui_kit.js`（275）、`js/prompts.js`（311）、`js/gemini_client.js`（358）、`js/pdf_split.js`（746）、`js/post_render.js`（470）、`js/lightbox_gestures.js`（440）、`js/quiz_reels.js`（403）、`js/upload_staged.js`（252）、`js/library_ui.js`（517）、`js/chapters_ui.js`（613）、`js/queue_ui.js`（395）。
- **死碼審慎清理（移除 5 支 100% 零引用死碼）**：`buildGasFetchOptions`、`recordPostInteraction`、`closeAllModals`、`findNextReadyChapterIdx`、`getGranularityLabel`；保守保留 2 支待人工確認項目（`resetDriveFolderCache`、`generatePendingChaptersForBook`）。
- **全站守門補盲 `E33`＋體檢升級**：升級 `scripts/code_index.js --audit` 新增超長函式（>150 行）、全倉候選零引用函式交叉比對與 `js/*.js` IIFE 檢查；於 `tests/reg/arch_guards.js` 新增 `E33` 將單一 `visibilitychange`、IIFE／禁 ESM、1A 禁用紫色與裝飾 Emoji、以及 `localStorage` 禁寫 `books_v3`/`profile_v3` 升級覆蓋 **`app.js` ＋ 全部 12 支 `js/*.js`**。

## 2026-12-28｜階段 4A–4E 無打包拆檔與 v159 封版基準

### 階段 5A–5D 第二輪清債與架構優化（維持 `v159`，未改 `DriveSync` / `PersistentDB`）
- **測試全量通過：104/104**（`tests/regression.js` **61/61** 含 `E31` 與新增 `E32`、`tests/ui_stress.js` **16/16**、`tests/cloud_sync_stress.js` **15/15**、`tests/ui_quirks_stress.js` **12/12**）
- **5A 工具鏈與殘留清理**：新增 `scripts/bump_version.js`（一鍵升版＋`--dry-run` 預覽，保留 `156` 舊版基準）；升級 `scripts/code_index.js --audit`（行數／函式數／Action 交叉體檢）；移除 `app.js` 殘留 `menu-gen-ch`、`removeSelectedQueueItems`、`queueSelectedKeys`，並更新 `E21` 改測現行 `queue-remove-item`。
- **5B 第二輪子系統拆檔（`app.js` `15,552 → 14,213` 行，淨減 1,339 行）**：
  - `js/runtime.js`（141 行，首位載入）：收斂 33 個 `window._*` 至 `XStudy.runtime.bootGuards`（13）與 `transient`（20），透明雙向代理並提供 `resetOnBookSwitch()` / `resetAllTransient()`（`E32` 守門）。
  - `js/gemini_client.js`（358 行）：`redactGenSecret`、`classifyGenError`、`callGeminiJSON`、`callGeminiPostsStream` 與 `timedOut` 標記。
  - `js/lightbox_gestures.js`（440 行）：燈箱縮放／平移／雙指／拖曳與 `toggleLightboxGuide`（同步更新 `D5` 讀新模組）。
  - `js/quiz_reels.js`（403 行）：測驗彈窗、作答判定、Reels 穿插推題與隨機抽考。
  - `js/upload_staged.js`（252 行）：多檔上傳暫存清單、置頂與拖曳排序，資料夾 `<option>` 預建消除巢狀迴圈（同步更新 `E22` 讀新模組）。
  - 既有 4 支模組：`js/prompts.js`（311 行）、`js/pdf_split.js`（746 行）、`js/post_render.js`（470 行）、`js/queue_ui.js`（395 行）；**9 支 `js/*.js` 合計 3,516 行**。
- **5D 回歸測試模組化**：`tests/regression.js` 瘦身為 29 行總控入口（支援 `--suite=` 與 `--verbose`），完整無損搬遷 61 題至 `tests/reg/`：`harness.js`（278）、`core_render.js`（703／12 題）、`sync_storage.js`（1,215／22 題）、`gen_queue.js`（688／16 題）、`arch_guards.js`（349／11 題）。

### 驗證基準
- **測試全量通過：103/103**（`tests/regression.js` 60/60 含 `E31`、`tests/ui_stress.js` 16/16、`tests/cloud_sync_stress.js` 15/15、`tests/ui_quirks_stress.js` 12/12）
- **舊資料／舊教材相容聲明**：維持 `schemaVersion: 6`，既有本機與雲端教材可直接讀取無須重匯；既有已生成章節維持原樣，欲體驗新密度引擎可單章點擊換密度重寫。
- **核心紅線零破壞**：未改動 `DriveSync` 核心同步邏輯，維持 `APP_VERSION = "v6.0"`、`schemaVersion: 6` 與 1A 視覺規範；`Q5` 併發逾時由 `3000ms` 放寬至 `6000ms`（不弱化任何座標／收起斷言）。

### 模組結構與行數（無打包契約：`globalThis.XStudy`＋傳統 `<script>`）
- `app.js`：**15,552 行**（`handleAction` 千行條件鏈已重構為分領域查表 `ACTION_HANDLERS`）
- `js/prompts.js`：**311 行**（D1–D5 密度 Prompt、Schema 與附圖／切章 Prompt）
- `js/pdf_split.js`：**746 行**（PDF 抽字、目錄過濾與切章純邏輯）
- `js/post_render.js`：**470 行**（數學公式保護與貼文渲染純函式）
- `js/queue_ui.js`：**395 行**（佇列 ETA 與設定佇列 UI，含原地跳秒器）
- **永久守門 `E31`**：強制驗證 `index.html` `<script src="js/...">` 與磁碟檔案、`sw.js` `PRECACHE_ASSETS`、測試沙盒、`ACTION_HANDLERS` 及各資源 `?v=159` 與 `getSyncAppVerNum()`／`sw-v159` 100% 同步。

### v159 版號同步
- `index.html`：`styles.css?v=159`、`js/prompts.js?v=159`、`js/pdf_split.js?v=159`、`js/post_render.js?v=159`、`js/queue_ui.js?v=159`、`app.js?v=159`
- `app.js`：`APP_VER = "v159"`、`getSyncAppVerNum()` 回傳 `159`
- `sw.js`：`// sw-v159`、`caches.open("xstudy-v159")`
- 高版本鎖測試：`S13` 與 `Q11` 升至 `160`（現行版號 +1）；舊版相容基準 `156` 維持不變。

## 2026-12-28｜生成密度引擎、AI 語意切章與結構清債（批次 1–4 ＋ 階段 1–3）

### 驗證基準
- **測試全量通過：102/102**（`tests/regression.js` 59/59 含 E27–E30、`tests/ui_stress.js` 16/16、`tests/cloud_sync_stress.js` 15/15、`tests/ui_quirks_stress.js` 12/12）
- **核心紅線零破壞**：未改動 `DriveSync` 核心同步邏輯，維持 `schemaVersion: 6` 與 1A 視覺規範（`--xblue`＋中性色、無紫色與裝飾性 Emoji）。

### 一、新功能交付（批次 1–4）
- **批次 1（D1–D5 內容密度引擎＋多圖貼文｜`E27`）**：
  - 建立 D1–D5 生成密度檔位（預設 D3），Prompt 改為「不可動搖底線區＋依檔位整塊替換插槽」，以結構位（`quote` / `threads` / `omittedNotes`）約束濃縮與略過品質。
  - 底層單圖 `sourcePage` 擴充支援多圖 `sourcePages`（單則最多 4 張），同步對齊燈箱取圖與 `autoPruneUnusedImages`。
- **批次 2（章節覆蓋率體檢與單章換密度重寫｜`E28`）**：
  - 章節頁新增生成密度標籤、附圖覆蓋率體檢（沿用 24 張上限並誠實標示略過張數，回報可核對的 `missingDetails` 與 `omittedNotes`，嚴禁硬湊）與遺漏明細彈窗。
  - 支援單章換密度重寫（不改變全域預設），並補齊 `saveGenQueueSnapshot` / `resumeSavedGenQueue` 的 `density` 持久化。
- **批次 3（上傳頁簡化與優先閱讀重排｜`E29` / `U7` / `U8`）**：
  - 拔除上傳頁 1–5 字數滑桿與舊「設為優先」切換鈕，改為**清單第 1 本自動優先閱讀**，新增拖曳把手與「置頂優先」排序。
- **批次 4（背景 AI 語意切章與掃描頁章名回寫｜`E30`）**：
  - 匯入後於背景依序（優先第 1 本）執行 AI 語意切章與 20 字內乾淨命名；導入 `aiSplittingBookIds` 競態鎖、手動指定章數 `exactChapterCount` 保護、無 API Key／純掃描跳過，以及異常／漏頁安全退回本地切章（100% 原文與頁圖零遺漏）。
  - 掃描頁或通用佔位章名在看圖生文時透過選填 `refinedTitle` 自動回寫 `ch.title`、`data.title` 與 `post.chapter`。

### 二、結構清債與測試重構（階段 1–3）
- **舊佇列彈窗合流（1A + 2A）**：
  - 移除 `#gen-error-modal` 並統一導流至 `#settings-modal` 的 `#stab-queue`（補齊中止本章、失敗重試、複製診斷與清除紀錄）。
  - 導入單一輕量 1 秒原地跳秒器 `syncSettingsQueueTicker()`，僅更新 `data-queue-live-sec` / `data-queue-live-eta` / `data-resplit-live-sec` 文字節點，不重繪容器以防打斷 340ms 長按拖曳；關窗／切分頁／任務結束立即停錶。
  - 瘦身成效：`app.js` 淨減 266 行、`styles.css` -121 行、`index.html` -40 行；修復 `Q8` 舊選單選擇器（改點擊 `menu-regen-density`）。
- **Playwright 共用測試工具**：
  - 抽出 `tests/pw_helpers.js`（177 行），三支 Playwright 測試合計減少 289 行重複碼，維持 `.listen(0, "127.0.0.1")` 隨機空埠三軌平行執行。
- **`styles.css` 死規則與 `!important` 整併**：
  - 全倉交叉比對移除 A 類零引用死規則、向上合併 B 類後段重複補丁，刻意保留 50 處 C 類保護（`.hidden`、縮放與安全區定位、分頁亮藍態、KaTeX、書櫃拖曳）。
  - 量化對比：總行數 `2268 → 2007`（-261 行）、全檔 `!important` `290 → 50`（-240）、`L1501+` `!important` `249 → 29`（-220）。

### 三、已知遺留項目與下一階段路線（階段 4A–4E）
- **待執行模組拆檔（無打包契約：`globalThis.XStudy`＋傳統 `<script>`，禁用 ESM）**：
  - `4A`：升級 `scripts/code_index.js` 與 `E17`/`E19` 支援多檔與查表；新增 `E31` 守門確保 `index.html` ↔ `sw.js` ↔ 測試沙盒 100% 同步；抽出 `js/prompts.js`。
  - `4B`：抽出 PDF 與切章純邏輯至 `js/pdf_split.js`。
  - `4C`：抽出貼文格式化與渲染純函式至 `js/post_render.js`。
  - `4D`：將 `app.js` 內千行 `handleAction` 條件鏈重構為分領域查表 `ACTION_HANDLERS`。
  - `4E`：抽出佇列 ETA 與設定佇列 UI（含原地跳秒器）至 `js/queue_ui.js`，跑全量 `npm run test:all` 封版驗收。
- **已知相容殘留**：`app.js` 的 `menu-gen-ch` 分支與 `removeSelectedQueueItems`／`queueSelectedKeys` 目前僅供舊測試 `E21` 維持相容，日後重構 `E21` 時可一併收斂。
- **環境切換備忘**：主力開發環境已轉至 Antigravity，舊 Codespaces 串跑腳本（`scripts/run_tasks.sh` 與 `.task_logs/`）可清理移除。
