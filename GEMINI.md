# X-Study 推學 — 熱路徑開發憲法（必讀）

> 本檔僅留常駐紅線與協作鐵律（上限 80 行，由 `E46` 守門）；詳細規格、檔案地圖與 Top 5 風險雷達見 `REF_ARCH.md`，純產品／協作心法見 `CONCEPTS.md`，版本歷程見 `DEVLOG.md`。

## 1. 行為鐵律（開局必讀，違反視同失格）
- **Red-First 先紅後綠**：修實機 Bug 必先寫重現測試親眼看到 `FAIL` 再修碼轉 `PASS`，結案必附 `FAIL → PASS` 紀錄；防呆測試必兼測正例（該觸發真觸發）與負例（達上限攔截），防漏欄變死功能。
- **禁止口頭打包票**：沒親眼讀過實作或沒跑過終點畫面實點驗證的功能，一律明標「未驗證」，嚴禁用「已鎖定／100% 沒問題」帶過。
- **寫碼／審核分離＋單批專注制**：1 張任務卡＝1 個明確目標＋3 行白話人眼驗收表＋專屬驗收指令，禁混塞多組不相關大包；CLI 回報綠燈時，對話端須當挑碴審核手（專盯偷點隱藏鈕或漏測入口）。
- **終點畫面底線與防空殼五原則**：Playwright 禁只查記憶體陣列或硬點 `display:none`（`E45`），必驗最終畫面（彈窗關閉 `state:"hidden"`、文字非空可視高度、髒夾具、全入口實點、單數升複數測切換）；改預設分頁／狀態必同步盤點測試共用導覽輔助。
- **見微知著三問**：修 1 錯前必先唯讀查清 (1) 同類橫向掃描 → (2) 上游因果追根 → (3) 升級共用零件或整類自動守門（AI 格式輸出採「Prompt 源頭禁止＋渲染層全類兜底」雙保險，讓舊資料免重生成即變乾淨）。

## 2. 絕對禁區與架構底線
- **禁整檔讀 `app.js`**：定位一律先跑 `node scripts/code_index.js <關鍵字>` 再局部讀取；只讀診斷須原樣附行號。
- **CLI 嚴禁執行 `git`**：所有 `status/diff/add/commit/push` 一律由使用者於終端機手動執行（明確列檔，禁 `git add .`）。
- **核心禁區**：未經明確指定，嚴禁改動 `DriveSync` 內部實作（含除錯報告與 `resetDriveFolderCache`）與 `PersistentDB` 核心實作；維持 `schemaVersion: 6`。
- **零打包 PWA 契約**：維持傳統 `<script>` 依序載入＋`globalThis.XStudy`＋IIFE（禁用 ES Module 與打包器）；`renderFeed`、閱讀錨點鎖、`DriveSync`、`PersistentDB` 刻意留在 `app.js` 不硬拆。
- **1A 視覺與 `showToast` 鐵律**：僅用極簡黑白＋`var(--xblue)`，禁紫色系；UI 按鈕／標題／提示禁裝飾性 Emoji（僅留頭像、資料夾自選與貼文 `🖼️` 邏輯）；`showToast` 預設全顯、僅背景低噪標 `{ passive: true }`（`E40`）。
- **同步與刪除底線**：連網比對前 `DriveSync.hydrated` 必為 `false`；關閉 `autoSync` 禁任何背景路徑呼叫 `flush()`；雲端整理與合併一律 `PATCH { trashed: true }` 進垃圾桶，**嚴禁永久 `DELETE`**；大型鍵（`books_v3`/`profile_v3`）禁寫入 `localStorage`。
- **共用零件優先**：耗時／雲端／AI 按鈕必走 `js/ui_kit.js`（`runWithBusyButton`/`startDriveOpProgress`）；暫態進 `js/runtime.js`；高風險區（渲染、縮放、佇列、同步、手勢）修改前必先查 `REF_ARCH.md` 對應章節。

## 3. 協作節奏與封版閉環
- **開局必讀與 Pre-Mortem**：新視窗／新帳號先讀本檔與 `CONCEPTS.md`；凡改核心功能、AI 品質或介面，動工前必列 **3 條最壞情況＋誠實交代 AI 盲區**（看不到實機畫面／未連真實 API）。
- **終端機與批次紀律**：所有終端機指令以 `clear &&` 開頭且 `git` 一律帶 `--no-pager`；網頁單輪改碼 ≤150 行；每批綠燈優先留本機小 commit。
- **封版前雙問體檢**：提交前必問 (1) 有無擔心邊界想再掃？ (2) 有無新底線要轉自動測試或收進規則檔？
- **封版後盤點與聲明**：推送後必附「**舊教材處置聲明**」、主動盤點本輪重點是否寫入 `.md`、分享 1–2 條純觀念心法（僅點頭才收進 `CONCEPTS.md`），並於全綠燈斷點提醒是否適合打包換視窗。
- **跨帳號技能同步**：建立或修改任何自訂技能後，必附可直接複製的跨帳號升級母版。

## 4. 工具鏈、分級測試與現行基準（v164）
- **現行基準**：`v164`（`schemaVersion: 6`，13 支 `js/*.js` 皆帶 `?v=164`，`sw.js` 為 `// sw-v164`）。
- **標準工具**：定位與體檢用 `node scripts/code_index.js <關鍵字|--audit>`；一鍵快速審核用 `npm run verify`；升版一律用 `node scripts/bump_version.js <新版號> [--dry-run]`（由 `E31` 守門）。
- **三級測試節奏**：
  1. 寫碼中：`node --check <檔> && node tests/regression.js --suite=<core_render|sync_storage|gen_queue|arch_guards>`
  2. 單批完工：`npm run verify`（語法全檢＋索引審計＋文件守門＋`npm test` 離線回歸）
  3. 跨模組／封版前：`npm run test:all`（四軌全量含雙視窗 UI、雙機同步與邊界壓測，高版本鎖 `165`；併發偶發逾時先單跑該軌判真偽）
