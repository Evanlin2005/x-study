(function (global) {
  "use strict";
  const XS = (global.XStudy = global.XStudy || {});

  const GEN_DENSITY_PRESETS = {
    D1: {
      code: "D1",
      shortLabel: "D1 詳解",
      label: "D1 詳解拆細",
      desc: "充足白話鋪陳與生活類比，主動補齊前置背景；核心機制與步驟各自成篇，零遺漏。",
      maxScale: 1.2,
      countHint: "不硬湊下限；核心機制與關鍵步驟各自獨立成篇，僅收攏零碎小定義，本檔單章建議不超過 {MAX} 篇。",
      toneRule: "保留自然幽默與充足生活類比，主動補齊前置背景與因果過渡，將跳步原文展開成好懂白話；【原文零遺漏】與【爛教材主動補洞】全面落實，補充內容標註「（補充背景）」。",
      structureRule: "建議空行分三段（①大白話破題 → ②完整展開的因果邏輯與生活比喻 → ③附圖導讀）。",
      threadRule: "長推導、深度對照或額外背景優先放進 threads（0～2 則，每則約 100～200 字），嚴禁跨篇重複。",
      allowOmit: false
    },
    D2: {
      code: "D2",
      shortLabel: "D2 標準",
      label: "D2 流暢標準",
      desc: "自然流暢＋適量生活比喻（近舊版手感）；單一主題成篇，核心與重要範例全保留、零遺漏。",
      maxScale: 1.0,
      countHint: "不硬湊下限；單一核心主題成篇、僅合併過短單句，本檔單章建議不超過 {MAX} 篇。",
      toneRule: "保留自然流暢且帶適度幽默的精準生活類比，輕度去講義死板句型、保留重要範例；落實【原文零遺漏】與【爛教材主動補洞】，補充處標註「（補充背景）」。",
      structureRule: "建議空行分三段（①一句話大白話破題 → ②流暢好懂的因果邏輯與適度比喻 → ③附圖導讀）。",
      threadRule: "延伸補充、前置推導與易混淆對照放進 threads（0～2 則，每則約 100～180 字），嚴禁跨篇重複。",
      allowOmit: false
    },
    D3: {
      code: "D3",
      shortLabel: "D3 精煉",
      label: "D3 精煉高效",
      desc: "預設推薦｜保留俐落幽默、能合就合減少篇數；考點零遺漏，次要細節無損收進留言區。",
      maxScale: 0.8,
      countHint: "沒有最低篇數限制！能用 1 篇講清的同機制、連續步驟或同類對照務必合併成 1 篇，絕不為了湊篇數硬拆（本檔單章上限 {MAX} 篇）。",
      toneRule: "保留俐落機智口吻與點到為止的短比喻，砍掉冗長寒暄、鋪墊與重複敘事舉例，用緊湊因果／對照句換句話說濃縮原意（嚴禁模糊化精確數值、程度限定詞與因果方向）。核心考點【原文零遺漏】且【爛教材主動補洞】（標註「（補充背景）」）。",
      structureRule: "破題直入核心，主幹段可靈活採精簡對照句或短條列（不強制長散文），若有附圖仍單獨分段寫「🖼️ 這張原文怎麼看：」。",
      threadRule: "採無損分層：決定考點成立的核心數值與致命例外留主文；次要配比、完整推導步驟與延伸對照請精簡條列收進該篇 threads（0～2 則，不硬卡死 180 字），嚴禁跨篇重複。",
      allowOmit: false
    },
    D4: {
      code: "D4",
      shortLabel: "D4 緊湊",
      label: "D4 緊湊考點",
      desc: "積極合併、大幅濃縮句型；專攻核心考點與關鍵例外，主動略過之次要項目將列進清單。",
      maxScale: 0.65,
      countHint: "按小節與大考點積極合併，顯著壓低總篇數（絕不硬湊篇數，本檔單章上限 {MAX} 篇）。",
      toneRule: "保留俐落白話語氣但省去生活故事與長類比（僅留助記短句），將整段敘事改寫成高密度「前提→機制→結果」（嚴禁改錯數值、限定詞與因果方向）；遇晦澀核心考點仍須【爛教材主動補洞】並標註「（補充背景）」。可主動捨棄次要舉例與非核心背景，並將實際捨棄的項目條列進根層 omittedNotes（若全數涵蓋無捨棄請回傳空陣列 []，嚴禁硬湊）。",
      structureRule: "精簡破題＋緊湊條列或對照主幹，若有附圖單獨分段寫「🖼️ 這張原文怎麼看：」。",
      threadRule: "threads 僅保留關鍵例外條件與高頻易錯防雷（0～1 則），無必要就給空陣列 []。",
      allowOmit: true
    },
    D5: {
      code: "D5",
      shortLabel: "D5 極簡",
      label: "D5 考前極簡",
      desc: "最少篇數掃描骨架、公式與必背數據；略過推導與次要細節，並誠實列進略過清單。",
      maxScale: 0.5,
      countHint: "最大程度合併成最少篇數的考點骨架與總對照表（本檔單章上限 {MAX} 篇）。",
      toneRule: "純高效率考前口吻，零鋪陳零寒暄，只留核心結論、公式、判別條件與必背數據（嚴禁把精確數值或限定詞改糊）；quote 僅在有極短助記口訣時才填否則為 null。可捨棄推導過程與低頻細節，並將實際主動捨棄項目誠實列進根層 omittedNotes（沒捨棄就回傳 []，嚴禁硬湊）。",
      structureRule: "一句話結論＋高濃縮對照／條件條列，若有附圖單獨分段寫「🖼️ 這張原文怎麼看：」。",
      threadRule: "僅在存在致命例外時附 1 則極短防雷 threads，否則給空陣列 []。",
      allowOmit: true
    }
  };

  const QUIZ_OPTION_QUALITY_RULES =
    "【四選項均質化與高仿真誘答硬規則】：(a) 長度與複雜度對等：4 個選項須採平行句構與相近細節深度，字數差距盡量控制在 25%–30% 內，嚴禁只在正確選項塞入限定條件、括號補充或專有名詞；(b) 反「最長即正確」偏誤：禁止固定讓敘述最長、最詳細或最委婉的選項為正確答案，請刻意讓錯誤誘答與正確項等長甚至略長，並將正確答案均勻分散於 4 個位置；(c) 高仿真誘答：3 個錯誤選項皆須像真實考試干擾項（相鄰概念張冠李戴、因果或方向顛倒、條件或數值微調），嚴禁荒謬常識錯、敷衍短句或「完全無關／絕對不會」等一眼秒刪字眼。";

  function auditQuizOptionBalance(options, correctIndex) {
    const opts = Array.isArray(options)
      ? options.map(function (s) { return String(s || "").trim(); })
      : [];
    const idx = typeof correctIndex === "number" ? correctIndex : parseInt(correctIndex, 10);
    if (opts.length < 2 || isNaN(idx) || idx < 0 || idx >= opts.length) {
      return {
        lengths: opts.map(function (s) { return s.length; }),
        correctLength: 0,
        avgDistractorLength: 0,
        ratio: 1,
        isLongestCorrect: false,
        isLengthBiased: false,
      };
    }
    const lengths = opts.map(function (s) { return s.length; });
    const correctLength = lengths[idx];
    const distractors = lengths.filter(function (_, i) { return i !== idx; });
    const maxLen = Math.max.apply(null, lengths);
    const maxCount = lengths.filter(function (n) { return n === maxLen; }).length;
    const isLongestCorrect = correctLength === maxLen && maxCount === 1;
    const avgDistractorLength = distractors.length
      ? distractors.reduce(function (a, b) { return a + b; }, 0) / distractors.length
      : 0;
    const ratio = avgDistractorLength > 0 ? correctLength / avgDistractorLength : 1;
    const isLengthBiased = isLongestCorrect && ratio >= 1.5 && (correctLength - avgDistractorLength) >= 12;
    return {
      lengths: lengths,
      correctLength: correctLength,
      avgDistractorLength: Math.round(avgDistractorLength * 10) / 10,
      ratio: Math.round(ratio * 100) / 100,
      isLongestCorrect: isLongestCorrect,
      isLengthBiased: isLengthBiased,
    };
  }

  function normalizeGenDensity(val) {
    const s = String(val || "").trim().toUpperCase();
    return GEN_DENSITY_PRESETS[s] ? s : "D3";
  }

  function isGenericChapterTitle(t) {
    const s = String(t || "").trim();
    if (s.length < 2) return true;
    return /^(?:第\s*\d+\s*[章節回單元]|Ch\.?\s*\d+|Chapter\s*\d+|Part\s*\d+|段落\s*\d+|P\.?\s*\d+(?:\s*[-~～]\s*\d+)?|第\s*\d+\s*[-~～]\s*\d+\s*頁|未命名.*|.*掃描.*)$/i.test(s);
  }

  function cleanAiChapterTitle(rawTitle, rawText, idx, fallbackFn) {
    const s = String(rawTitle || "")
      .replace(/\.(?:pdf|txt|docx?|pptx?|md|epub)\b/gi, "")
      .replace(/[（(]\s*P\.?\s*\d+(?:\s*[-~～]\s*\d+)?\s*[)）]/gi, "")
      .replace(/[\r\n\t]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (isGenericChapterTitle(s)) {
      return typeof fallbackFn === "function"
        ? fallbackFn(rawText, idx)
        : ("第 " + (idx + 1) + " 章");
    }
    return s.length > 20 ? s.slice(0, 20).trim() : s;
  }

  function buildGenPostsSchema() {
    return {
      type: "OBJECT",
      properties: {
        posts: {
          type: "ARRAY",
          items: {
            type: "OBJECT",
            properties: {
              author: { type: "STRING" },
              avatar: { type: "STRING" },
              text: { type: "STRING" },
              sourcePage: { type: "INTEGER" },
              sourcePages: { type: "ARRAY", items: { type: "INTEGER" } },
              needsImage: { type: "BOOLEAN" },
              imageCaption: { type: "STRING" },
              imageGuides: {
                type: "ARRAY",
                items: {
                  type: "OBJECT",
                  properties: {
                    page: { type: "INTEGER" },
                    caption: { type: "STRING" },
                    guide: { type: "STRING" },
                  },
                  required: ["page", "caption", "guide"],
                },
              },
              quote: {
                type: "OBJECT",
                properties: {
                  author: { type: "STRING" },
                  avatar: { type: "STRING" },
                  text: { type: "STRING" },
                },
              },
              quizzes: {
                type: "ARRAY",
                items: {
                  type: "OBJECT",
                  properties: {
                    q: { type: "STRING" },
                    opts: { type: "ARRAY", items: { type: "STRING" } },
                    ans: { type: "INTEGER" },
                    exp: { type: "STRING" },
                  },
                  required: ["q", "opts", "ans", "exp"],
                },
              },
              threads: {
                type: "ARRAY",
                items: {
                  type: "OBJECT",
                  properties: {
                    author: { type: "STRING" },
                    avatar: { type: "STRING" },
                    text: { type: "STRING" },
                  },
                  required: ["author", "avatar", "text"],
                },
              },
            },
            required: ["author", "avatar", "text", "sourcePage", "quizzes"],
          },
        },
        omittedNotes: {
          type: "ARRAY",
          items: { type: "STRING" }
        },
        refinedTitle: { type: "STRING" },
      },
      required: ["posts"],
    };
  }

  function buildGenPostsPrompt(params) {
    const p = params || {};
    const title = p.title || "";
    const activeDensity = normalizeGenDensity(p.density);
    const densityCfg = GEN_DENSITY_PRESETS[activeDensity];
    const softMaxPosts = p.softMaxPosts || 8;
    const targetCount = p.targetCount;
    const ratio = p.ratio !== undefined ? p.ratio : 0.7;
    const currentCount = p.currentCount || 10;
    const candidatePages = Array.isArray(p.candidatePages) ? p.candidatePages : [];
    const skippedPages = Array.isArray(p.skippedPages) ? p.skippedPages : [];
    const topTags = Array.isArray(p.feedbackTags) ? p.feedbackTags : [];

    let dynamicCountRule = "";
    if (targetCount) {
      dynamicCountRule = (ratio < 1 || targetCount < currentCount)
        ? "【強制精簡去重】本章原本有 " + currentCount + " 則貼文，請大幅濃縮並合併相近概念，嚴禁重複提及相同知識，將總貼文數精準控制在 **約 " + targetCount + " 則**。"
        : "【強制細拆微觀】本章原本有 " + currentCount + " 則貼文，請將知識點拆得更細，嚴格遵守『一則貼文只講 1 個單一核心概念或步驟』，將總貼文數擴展至 **約 " + targetCount + " 則**。";
    } else {
      dynamicCountRule = "【生成密度檔位：" + densityCfg.label + "】：" + densityCfg.countHint.replace("{MAX}", String(softMaxPosts)) + " 嚴禁前密後疏或遺漏後半頁核心重點。";
    }

    const imgHintLine = candidatePages.length
      ? ("【已隨附頁面圖片供你直接檢視】：第 " + candidatePages.join(", ") + " 頁（僅當該頁圖表／結構式／公式圖對理解本則考點有實質幫助時，才設 needsImage=true 並填入 sourcePage；若合併跨頁概念需同時對照多張圖，可在 sourcePages 陣列填入最多 4 個頁碼，不需為保圖而硬拆貼文）" +
        (skippedPages.length ? "；另第 " + skippedPages.join(", ") + " 頁因單章圖頁超過 24 張未隨附視覺圖，若無法確認圖中細節請設 needsImage=false。" : ""))
      : "";

    let feedbackLine = "";
    if (topTags.length > 0) {
      const tagMap = { "篇數太多": "合併次要細碎考點、精簡每章篇數" };
      const mapped = topTags.map(function (t) { return tagMap[t] || t; });
      feedbackLine = "回饋禁令（" + mapped.join("；") + "）";
    }

    return [
      "你是一位很會說故事、口條流暢自然且帶有適度幽默感的頂大資深學長姐兼知識推主。",
      dynamicCountRule,
      "【章節名稱】：" + title,
      "【頁碼範圍】：第 " + (p.startPage || 1) + " ~ " + (p.endPage || p.startPage || 1) + " 頁",
      p.isScannedOnlyCh
        ? "【純掃描／圖表頁模式】：本章 PDF 無完整文字層，請直接精細辨識隨附的頁面圖片中之文字、數學公式、化學結構式與圖表標籤來撰寫貼文。"
        : "",
      (p.isScannedOnlyCh || isGenericChapterTitle(title))
        ? "【精準章節命名】：本章目前為掃描頁或通用佔位章名，請直接閱讀隨附頁面圖片或原文中的真實標題與核心主題，於 JSON 根層 `refinedTitle` 欄位回傳 20 字內的繁體中文乾淨章節名稱（嚴禁包含檔名副檔名、頁碼或亂碼）。"
        : "",
      p.isExerciseCh
        ? "【習題章節模式】：本章為課後習題／測驗題組，請歸納核心題型、破題思路、常見陷阱與解題步驟（勿硬套生活迷因，濃縮檔位可合併同題型但不可無故刪除題目）。"
        : "",
      imgHintLine,
      (Array.isArray(p.crossRefPages) && p.crossRefPages.length > 0
        ? "【跨章參照附圖】：第 " + p.crossRefPages.join(", ") + " 頁（本章原文提及前章圖表，已自動附圖供對照，可直接於 `sourcePage`/`sourcePages`/`imageGuides` 填入該 PDF 頁號，並於圖說註明出自前章）。"
        : ""),
      "【教材章節原文】：\n" + String(p.rawText || "").slice(0, 32000),
      "",
      "輸出要求（繁體中文 JSON）：",
      "1. 【口吻、濃縮密度與補洞規則】：" + densityCfg.toneRule + " 遇嚴肅歷史悲劇、工傷或社會議題時自動收斂輕佻玩笑；遇數學定理與物化機制時，務必交代適用前提與例外邊界。",
      "2. 【英文教材雙語輸出鐵律】：即使原始教材為全英文或中英夾雜，所有輸出內容（貼文內文、quote 吐槽引文、🖼️ 這張原文怎麼看圖說、以及 quizzes 題幹／選項／解析）一律以流暢白話的繁體中文為主體撰寫，嚴禁整段輸出英文。原文中的核心專有名詞、學術術語、縮寫或化學／胺基酸／物理代號，首次出現時必須保留英文並緊接括號中文，統一採『English（中文）』格式（例如 Gibbs free energy（吉布斯自由能）、MCS（多選殖位點）、Mesial（近心側）、Arg（精胺酸）），嚴禁只翻中文而遺漏原文關鍵詞，也嚴禁裸露未附中文說明的英文術語。",
      "3. 【非必要不放圖、支援多圖合併與獨立圖說鐵律】：若原文頁面僅為純文字或該圖非理解核心考點所必需，請設 needsImage=false；若該頁含關鍵圖表、結構式、代謝路徑或解剖圖譜，設 needsImage=true 並填 sourcePage（若本篇合併了跨頁概念且需同時附多張圖，請在 sourcePages 填最多 4 個頁碼，並將主圖填於 sourcePage），**同時必填 `imageCaption`（10–28 字繁中圖表主旨）**。多圖貼文（`sourcePages.length > 1`）**必須**在 `imageGuides` 陣列中為每張附圖各自產出對應 `{ page, caption, guide }`，各頁只寫該頁重點、絕不把多頁解說塞在一起；單圖亦可填 1 筆 `imageGuides` 或於文末單獨分段附上「🖼️ 這張原文怎麼看：」。【允許同圖多用】：若同一頁包含多張子圖、大型綜合代謝路徑或對照總表，多篇不同貼文**可以且應該**同時引用同一 `sourcePage`（不限一篇一圖），並各自在 `imageGuides`（或圖說）只聚焦解說與本則貼文直接相關的子區塊。【頁碼引用規則】：若原文標記含書本編輯頁碼（如 `[第12頁｜書本p.101]`），內文與圖說請引用書本頁碼（如 `p.101`），但 JSON `sourcePage`/`sourcePages`/`imageGuides.page` 仍須填入 PDF 整數頁號（如 `12`）。【圖說防胡說鐵律】：只准描述你能 100% 清晰辨識的區域、圖表主旨與明確文字標註；凡模糊或不確定之細線箭頭／微小數值，**嚴禁硬猜，不確定細節直接略過不猜，嚴禁寫『請點開大圖核對／請放大查看』等冗餘提醒**。",
      "4. quote 欄位可視需要附上一則 20~50 字的同學或教授幽默吐槽／金句引文（author、avatar、text）呼應重點（無畫龍點睛效果或極簡模式可直接省略）。",
      "5. 每則貼文附帶 1 題 4 選 1 單選測驗（quizzes），題幹帶情境感、exp 寫出清楚解析。" + QUIZ_OPTION_QUALITY_RULES,
      "6. 【段落與排版】：" + densityCfg.structureRule + " 若有附圖必提供對應圖說（多圖用 `imageGuides` 逐頁獨立說明，單圖可填 `imageGuides` 或文末分段「🖼️ 這張原文怎麼看：」），只導讀清晰可辨的區塊與標註，不確定細節直接略過不猜，嚴禁輸出冗餘放大提醒。",
      "7. 【公式排版與格式規範】：嚴禁內文輸出 `<em>`、`<i>`、`<sub>`、`<sup>`、`<br>` 等原始 HTML 標籤，禁止使用反引號（`）包裹中英文專有名詞或公式，亦避免輸出 `###`／`##` Markdown 標題語法或裸露行首 `* ` 項目符號（小標改用 `**粗體**`，條列改用 `1.` 或 `• `；斜體一律用 Markdown `*斜體*`，粗體用 `**粗體**`）。遇物理、數學、化學方程式或符號（如分數、積分、向量、希臘字母、上下標）時，須依學科語意與附圖核對並補齊 PDF 純文字抽取常遺漏的根號（`\\\\sqrt{...}`）、分式、次方與上下標，並使用標準 LaTeX 語法（行內用 $...$，獨立公式用 $$...$$）；輸出在 JSON 字串中所有反斜線皆須正確雙重跳脫（例如 \\\\sqrt、\\\\frac、\\\\Delta、\\\\theta），一般純文字與單位維持普通字元即可。",
      "8. 【詳細補充（threads）規則】：" + densityCfg.threadRule + " 【嚴禁跨貼文重複鐵律】：整章先切清各篇貼文互不重疊的知識點邊界；threads 只准「縱向深挖本則貼文細節」，嚴禁劇透或複述同章其他貼文！同樣遵守『English（中文）』雙語鐵律與 LaTeX 雙重跳脫。",
      feedbackLine,
    ].filter(Boolean).join("\n\n");
  }

  function buildAuditCoverageSchema() {
    return {
      type: "OBJECT",
      properties: {
        coveragePercent: { type: "INTEGER" },
        summary: { type: "STRING" },
        missingDetails: {
          type: "ARRAY",
          items: {
            type: "OBJECT",
            properties: {
              page: { type: "STRING" },
              topic: { type: "STRING" },
              detail: { type: "STRING" }
            },
            required: ["topic", "detail"]
          }
        }
      },
      required: ["coveragePercent", "summary", "missingDetails"]
    };
  }

  function buildAuditCoveragePrompt(params) {
    const p = params || {};
    const candidatePages = Array.isArray(p.candidatePages) ? p.candidatePages : [];
    return [
      "你是一位嚴謹但務實的醫科／理工教材品管審查員。",
      "請比對下方「教材章節原文（含隨附頁圖）」與「已生成貼文（含延伸留言 threads）」，重點找出有哪些**實質重要細節沒有講到**（例如漏掉的概念、機制步驟、關鍵數值／配比、例外條件、圖表關鍵標註或限定詞）。",
      "注意：若細節已完整寫在主文或延伸留言 threads 中，皆視為「已涵蓋」，不可誤報為遺漏；單純略過的寒暄與重複故事鋪陳也不算遺漏。",
      "【章節名稱】：" + (p.title || ""),
      "【使用密度】：" + (p.genDensityLabel || "未記錄"),
      candidatePages.length ? ("【已隨附頁面圖片】：第 " + candidatePages.join(", ") + " 頁") : "",
      "【教材章節原文】：\n" + String(p.rawText || "").slice(0, 26000),
      "",
      "【已生成貼文與延伸留言】：\n" + String(p.postsDigest || "").slice(0, 26000),
      "",
      "請以繁體中文 JSON 回傳：",
      "1. coveragePercent：0～100 的整數，代表整體實質考點覆蓋率（供讀者安心參考）。",
      "2. summary：1～2 句白話總評，直講這章涵蓋得如何、主要漏在哪些類型。",
      "3. missingDetails：條列所有確實未講到的實質細節（每項附 page 頁碼如 \"P.4\"、topic 主題短標題、detail 具體漏掉的內容）；若無明顯遺漏請回傳空陣列 []，嚴禁硬湊。"
    ].filter(Boolean).join("\n\n");
  }

  function buildCoverageSupplementSchema() {
    return {
      type: "OBJECT",
      properties: {
        posts: {
          type: "ARRAY",
          items: {
            type: "OBJECT",
            properties: {
              author: { type: "STRING" },
              avatar: { type: "STRING" },
              text: { type: "STRING" },
              sourcePage: { type: "INTEGER" },
              sourcePages: { type: "ARRAY", items: { type: "INTEGER" } },
              needsImage: { type: "BOOLEAN" },
              imageCaption: { type: "STRING" },
              imageGuides: {
                type: "ARRAY",
                items: {
                  type: "OBJECT",
                  properties: {
                    page: { type: "INTEGER" },
                    caption: { type: "STRING" },
                    guide: { type: "STRING" },
                  },
                  required: ["page", "caption", "guide"],
                },
              },
              quote: {
                type: "OBJECT",
                properties: {
                  author: { type: "STRING" },
                  avatar: { type: "STRING" },
                  text: { type: "STRING" },
                },
              },
              quizzes: {
                type: "ARRAY",
                items: {
                  type: "OBJECT",
                  properties: {
                    q: { type: "STRING" },
                    opts: { type: "ARRAY", items: { type: "STRING" } },
                    ans: { type: "INTEGER" },
                    exp: { type: "STRING" },
                  },
                  required: ["q", "opts", "ans", "exp"],
                },
              },
              threads: {
                type: "ARRAY",
                items: {
                  type: "OBJECT",
                  properties: {
                    author: { type: "STRING" },
                    avatar: { type: "STRING" },
                    text: { type: "STRING" },
                  },
                  required: ["author", "avatar", "text"],
                },
              },
            },
            required: ["author", "avatar", "text", "sourcePage", "quizzes"],
          },
        },
      },
      required: ["posts"],
    };
  }

  function buildCoverageSupplementPrompt(params) {
    const p = params || {};
    const missing = Array.isArray(p.missingDetails) ? p.missingDetails : [];
    const omitted = p.includeOmitted && Array.isArray(p.omittedNotes) ? p.omittedNotes : [];
    const candidatePages = Array.isArray(p.candidatePages) ? p.candidatePages : [];
    const missingText = missing.length
      ? missing.map(function (m, i) {
          const pg = m && m.page ? ("[" + m.page + "] ") : "";
          const tp = m && m.topic ? (m.topic + "：") : "";
          const dt = m && m.detail ? m.detail : (typeof m === "string" ? m : "");
          return (i + 1) + ". " + pg + tp + dt;
        }).join("\n")
      : "（無額外未提及明細）";
    const omittedSection = (p.includeOmitted && omitted.length > 0)
      ? ("\n\n【一併補生成之主動略過項目】：\n" + omitted.map(function (s, i) { return (i + 1) + ". " + String(s || ""); }).join("\n"))
      : "";
    const crossRefPages = Array.isArray(p.crossRefPages) ? p.crossRefPages : [];
    const crossRefHint = crossRefPages.length
      ? ("\n【跨章參照附圖】：第 " + crossRefPages.join(", ") + " 頁（本章原文提及前章圖表，已自動附圖供對照，可直接於 `sourcePage`/`sourcePages`/`imageGuides` 填入該 PDF 頁號，並於圖說註明出自前章）。")
      : "";
    const imgHint = (candidatePages.length
      ? ("【已隨附頁面圖片供核對】：第 " + candidatePages.join(", ") + " 頁（僅於必要時設 needsImage=true 並填 sourcePage；跨頁多圖可填 sourcePages 最多 4 頁）")
      : "") + crossRefHint;
    return [
      "你是一位很會說故事、口條流暢自然且精準不漏考點的頂大資深學長姐兼知識推主。",
      "任務：請針對下方「尚未講到的覆蓋率遺漏明細" + (p.includeOmitted && omitted.length > 0 ? "與主動略過項目" : "") + "」，將這些缺漏細節直接轉寫成流暢好讀、風格銜接本章的知識貼文。",
      "【章節名稱】：" + (p.title || ""),
      p.existingTopicsSummary ? ("【既有貼文已涵蓋主題（嚴禁重複寫已講過的內容）】：\n" + p.existingTopicsSummary) : "",
      "【本次必須補齊的遺漏細節】：\n" + missingText + omittedSection,
      imgHint,
      "【教材章節原文（供核對精確數值與脈絡）】：\n" + String(p.rawText || "").slice(0, 26000),
      "",
      "輸出要求（繁體中文 JSON）：",
      "1. 每則貼文只專注補齊上述尚未講到的缺漏細節（相近概念可適度合併，不硬湊篇數），口吻自然流暢、俐落好懂。",
      "2. 【英文教材雙語輸出鐵律】：一律以繁體中文為主體，核心專有名詞／縮寫／代號首次出現採『English（中文）』格式。",
      "3. 【公式排版與格式規範】：嚴禁輸出 `<em>`、`<i>`、`<sub>`、`<sup>`、`<br>` 等原始 HTML 標籤，禁止使用反引號（`）包裹中英文專有名詞或公式，亦避免輸出 `###`／`##` Markdown 標題語法或裸露行首 `* ` 項目符號（小標用 `**粗體**`，條列用 `1.` 或 `• `；斜體用 `*斜體*`、粗體用 `**粗體**`）；數學／物理／化學公式使用標準 LaTeX（`$...$`／`$$...$$`），JSON 反斜線須雙重跳脫（如 `\\\\sqrt`、`\\\\frac`、`\\\\Delta`）。",
      "4. 每則補遺貼文**必須**附帶至少 1 則縱向深挖考點細節的深度解析（`threads` 陣列至少 1 則，嚴禁留空），並附帶 1 題 4 選 1 單選測驗（`quizzes`），嚴禁重複既有貼文內容。" + QUIZ_OPTION_QUALITY_RULES,
      "5. 【附圖與獨立圖說規則】：若 `needsImage: true`，必須填寫 `imageCaption`（10–28 字繁中圖表主旨）；多圖貼文（`sourcePages.length > 1`）**必須**在 `imageGuides` 陣列中為每張附圖各自產出對應 `{ page, caption, guide }`，各頁只寫該頁重點、絕不把多頁解說塞在一起；單圖亦可填 1 筆 `imageGuides` 或於 `text` 文末單獨分段寫「🖼️ 這張原文怎麼看：」。【允許同圖多用】：若同一頁包含多張子圖、大型綜合代謝路徑或對照總表，多篇不同貼文**可以且應該**同時引用同一 `sourcePage`（不限一篇一圖），並各自在 `imageGuides`（或圖說）只聚焦解說與本則貼文直接相關的子區塊。只描述 100% 清晰可辨的區塊與標註，不確定細節直接略過不猜，嚴禁寫『請點開大圖核對／請放大查看』等冗餘提醒。",
    ].filter(Boolean).join("\n\n");
  }

  function buildAiSplitSchema() {
    return {
      type: "OBJECT",
      properties: {
        chapters: {
          type: "ARRAY",
          items: {
            type: "OBJECT",
            properties: {
              title: { type: "STRING" },
              startPage: { type: "INTEGER" },
              endPage: { type: "INTEGER" },
            },
            required: ["title", "startPage", "endPage"],
          },
        },
      },
      required: ["chapters"],
    };
  }

  function buildAiSplitPrompt(params) {
    const p = params || {};
    const targetCount = parseInt(p.targetCount, 10);
    const hasExact = !isNaN(targetCount) && targetCount > 0;
    const introLine = hasExact
      ? ("你是一位專業的學術教材主編。請閱讀以下從第 " + p.firstP + " 頁到第 " + p.lastP + " 頁的逐頁目錄摘要，依語意與主題邊界將全書剛好切分為 " + targetCount + " 個連續章節，並為每章取一個乾淨精煉的標題。")
      : ("你是一位專業的學術教材主編。請閱讀以下從第 " + p.firstP + " 頁到第 " + p.lastP + " 頁的逐頁目錄摘要，依語意與主題邊界將全書不遺漏、不重疊地切分為合適的連續章節，並為每章取一個乾淨精煉的標題。");
    const rule1 = hasExact
      ? ("1. 必須剛好回傳 " + targetCount + " 個連續章節物件；第 1 章 startPage 必須為 " + p.firstP + "，最後 1 章 endPage 必須為 " + p.lastP + "，相鄰章節須嚴格遞增連續（若某頁上半屬前章、下半屬後章，可共用該交界頁碼）。")
      : ("1. 第 1 章 startPage 必須為 " + p.firstP + "，最後 1 章 endPage 必須為 " + p.lastP + "，相鄰章節須嚴格遞增連續（若某頁上半屬前章、下半屬後章，可共用該交界頁碼）。");
    return [
      introLine,
      "【硬性規則】：",
      rule1,
      "2. 章節命名一律使用繁體中文（專有名詞可附英文），每章 title 必須是精準乾淨的語意標題且控制在 20 字以內（例如「Ch.1 酵素動力學與抑制機制」），嚴禁沿用頁首雜訊或敷衍編號。",
      "3. 嚴禁包含檔案副檔名（如 .pdf）、頁碼垃圾字或 OCR 亂碼，不可敷衍使用「未命名」「Part 1」。",
      "【教材名稱】：" + (p.title || ""),
      "【逐頁目錄摘要（共 " + p.pageCount + " 頁）】：\n" + (p.digest || ""),
    ].join("\n\n");
  }

  function buildSplitRecommendSchema() {
    return {
      type: "OBJECT",
      properties: {
        recommendedChapters: { type: "INTEGER" },
        alternativeChapters: { type: "INTEGER" },
        reason: { type: "STRING" },
        confidence: { type: "STRING" },
      },
      required: ["recommendedChapters", "alternativeChapters", "reason", "confidence"],
    };
  }

  function buildSplitRecommendPrompt(params) {
    const p = params || {};
    const h = p.habitSummary || { sampleCount: 0, medianPagesPerCh: 0, avgPagesPerCh: 0, medianCharsPerCh: 0, avgCharsPerCh: 0, recentSamples: [] };
    const sampleCount = Number(h.sampleCount) || 0;
    const recentText = Array.isArray(h.recentSamples) && h.recentSamples.length > 0
      ? h.recentSamples.map(function (s, i) {
          return (i + 1) + ". 「" + (s.bookTitle || "教材") + "」共 " + s.totalPages + " 頁 / " + (s.totalChars || 0) + " 字 → 切成 " + s.targetChapters + " 章（每章平均 " + s.avgPagesPerCh + " 頁 / " + (s.avgCharsPerCh || 0) + " 字）";
        }).join("\n")
      : "（目前尚無足夠歷史切章樣本）";
    const lowSampleNote = sampleCount < 3
      ? "【注意】：歷史樣本數少於 3 筆（目前 " + sampleCount + " 筆），請務必在 reason 中誠實註明「歷史樣本較少，本次主要依本書結構與頁數估算」。"
      : "";
    return [
      "你是一位熟悉醫學與理工教材閱讀節奏的學習架構師。",
      "請根據使用者的「歷史切章習慣摘要」與本次「待切範圍結構摘要」，推薦最適合的切分章數與一個備選章數。",
      "【使用者歷史切章習慣摘要（共 " + sampleCount + " 筆有效樣本）】：",
      "- 每章中位頁數：" + (h.medianPagesPerCh || 0) + " 頁｜平均：" + (h.avgPagesPerCh || 0) + " 頁",
      "- 每章中位字數：" + (h.medianCharsPerCh || 0) + " 字｜平均：" + (h.avgCharsPerCh || 0) + " 字",
      recentText,
      lowSampleNote,
      "【本次待切範圍】：",
      "- 教材名稱：" + (p.bookTitle || "未命名教材"),
      "- 頁數：" + (p.totalPages || 1) + " 頁｜總字數：約 " + (p.totalChars || 0) + " 字｜允許上限：" + (p.maxTargetY || 30) + " 章",
      "【逐頁標題／前段摘要】：\n" + String(p.digest || "").slice(0, 12000),
      "",
      "輸出 JSON 規則：",
      "1. recommendedChapters：1～" + (p.maxTargetY || 30) + " 的整數（主推薦章數）。",
      "2. alternativeChapters：1～" + (p.maxTargetY || 30) + " 的整數（備選章數，建議與主推薦相差 1～2 章）。",
      "3. reason：2～3 句繁體中文白話說明（結合歷史每章份量偏好與本書主題段落結構）。",
      "4. confidence：只能填 \"high\"、\"medium\" 或 \"low\"（樣本少於 3 筆時最高填 \"low\"）。",
    ].filter(Boolean).join("\n\n");
  }

  function buildStagedAnalyzeSchema() {
    return {
      type: "OBJECT",
      properties: {
        suggestedTitle: { type: "STRING" },
        suggestedChapters: { type: "INTEGER" },
        reason: { type: "STRING" },
      },
      required: ["suggestedTitle", "suggestedChapters", "reason"],
    };
  }

  function buildStagedAnalyzePrompt(opts) {
    const p = opts || {};
    const maxCh = Math.max(1, parseInt(p.maxTargetY, 10) || 30);
    return [
      "你是一位專業的學術教材主編。請一次閱讀以下待匯入教材的檔名與前段／目錄摘要，同時推薦最適合的「精簡繁體中文書名」與「切分章節數」。",
      "【原始檔名】：" + String(p.fileName || "未命名教材"),
      "【規模資訊】：共 " + (p.totalPages || 1) + " 頁 / 約 " + (p.totalChars || 0) + " 字（可切章上限 " + maxCh + " 章）",
      p.habitText ? ("【使用者歷史切章習慣】：\n" + p.habitText) : "",
      "【前段／目錄摘要】：\n" + String(p.digest || "").slice(0, 8000),
      "輸出 JSON 規則：\n1. suggestedTitle：20 字內的繁體中文乾淨書名（去除副檔名與雜訊編號）。\n2. suggestedChapters：1～" + maxCh + " 的整數。\n3. reason：1～2 句簡短繁體中文理由。",
    ].filter(Boolean).join("\n\n");
  }

  XS.prompts = {
    GEN_DENSITY_PRESETS: GEN_DENSITY_PRESETS,
    QUIZ_OPTION_QUALITY_RULES: QUIZ_OPTION_QUALITY_RULES,
    auditQuizOptionBalance: auditQuizOptionBalance,
    normalizeGenDensity: normalizeGenDensity,
    isGenericChapterTitle: isGenericChapterTitle,
    cleanAiChapterTitle: cleanAiChapterTitle,
    buildGenPostsSchema: buildGenPostsSchema,
    buildGenPostsPrompt: buildGenPostsPrompt,
    buildAuditCoverageSchema: buildAuditCoverageSchema,
    buildAuditCoveragePrompt: buildAuditCoveragePrompt,
    buildCoverageSupplementSchema: buildCoverageSupplementSchema,
    buildCoverageSupplementPrompt: buildCoverageSupplementPrompt,
    buildAiSplitSchema: buildAiSplitSchema,
    buildAiSplitPrompt: buildAiSplitPrompt,
    buildSplitRecommendSchema: buildSplitRecommendSchema,
    buildSplitRecommendPrompt: buildSplitRecommendPrompt,
    buildStagedAnalyzeSchema: buildStagedAnalyzeSchema,
    buildStagedAnalyzePrompt: buildStagedAnalyzePrompt,
  };
})(globalThis);
