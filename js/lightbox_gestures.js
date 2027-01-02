(function (global) {
  "use strict";
  const XS = (global.XStudy = global.XStudy || {});

  function clampPanValue(val, maxAbs) {
    const limit = Math.max(0, Number(maxAbs) || 0);
    return Math.max(-limit, Math.min(limit, Number(val) || 0));
  }

  function computePanLimits(opts) {
    opts = opts || {};
    const scale = Number(opts.scale) || 1;
    if (scale <= 1.02) return { maxX: 0, maxY: 0 };
    const imgW = Math.max(0, Number(opts.imgW) || 0);
    const imgH = Math.max(0, Number(opts.imgH) || 0);
    const viewW = Math.max(0, Number(opts.viewW) || 0);
    const viewH = Math.max(0, Number(opts.viewH) || 0);
    const padX = Math.max(0, Number(opts.padX) || 0);
    const padY = Math.max(0, Number(opts.padY) || 0);
    if (imgW <= 0 || imgH <= 0 || viewW <= 0 || viewH <= 0) {
      return { maxX: 0, maxY: 0 };
    }
    const overflowX = imgW * scale - viewW;
    const overflowY = imgH * scale - viewH;
    return {
      maxX: overflowX > 0 ? (overflowX / 2 + padX) : 0,
      maxY: overflowY > 0 ? (overflowY / 2 + padY) : 0,
    };
  }

  function isZoomedScale(scale) {
    return (Number(scale) || 1) > 1.02;
  }

  function stripGuidePrefix(raw) {
    return String(raw || "")
      .replace(/^\s*(?:🖼️\s*)?\*{0,2}(?:這張原文怎麼看|原文圖表導讀|原文圖說|圖表導讀|圖說)\s*[:：]\*{0,2}\s*/, "")
      .trim();
  }

  function cleanGuideBoilerplate(raw) {
    const pr = XS.postRender;
    if (pr && typeof pr.cleanImgGuideBoilerplate === "function") {
      return pr.cleanImgGuideBoilerplate(raw);
    }
    return String(raw || "").trim();
  }

  let _lbVecTimer = null;
  let _lbVecRenderTask = null;
  let _lbVecSeq = 0;
  let _lbVecDeps = null;

  function setVectorStatus(text) {
    const el = typeof document !== "undefined" ? document.getElementById("lb-vector-status") : null;
    const topBar = typeof document !== "undefined" ? document.querySelector(".lightbox-top") : null;
    if (!el) return;
    if (text) {
      el.textContent = text;
      el.classList.add("is-visible");
      if (topBar) topBar.style.display = "flex";
    } else {
      el.textContent = "";
      el.classList.remove("is-visible");
      if (topBar) topBar.style.display = topBar._hasBaseContent ? "flex" : "none";
    }
  }

  function cancelAndHideVectorOverlay() {
    if (_lbVecTimer) {
      clearTimeout(_lbVecTimer);
      _lbVecTimer = null;
    }
    _lbVecSeq++;
    if (_lbVecRenderTask && typeof _lbVecRenderTask.cancel === "function") {
      try { _lbVecRenderTask.cancel(); } catch (e) {}
    }
    _lbVecRenderTask = null;
    if (typeof document !== "undefined") {
      document.querySelectorAll(".lb-vector-overlay").forEach(function (cv) {
        cv.style.opacity = "0";
      });
    }
    setVectorStatus("");
  }

  function resetVectorOverlay() {
    cancelAndHideVectorOverlay();
  }

  function scheduleVectorRender() {
    cancelAndHideVectorOverlay();
    const mySeq = _lbVecSeq;
    _lbVecTimer = setTimeout(async function () {
      _lbVecTimer = null;
      if (mySeq !== _lbVecSeq) return;
      const modal = typeof document !== "undefined" ? document.getElementById("lightbox-modal") : null;
      if (!modal || modal.classList.contains("hidden")) return;
      const stage = document.querySelector(".lightbox-stage");
      const lbState = stage && stage._lb;
      const gal = stage && stage._lbGallery;
      if (!lbState || !gal || !Array.isArray(gal.items)) return;
      if ((Number(lbState.scale) || 1) < 1.6) return;
      const curItem = gal.items[gal.index];
      const pageNum = curItem && Number(curItem.page);
      if (!pageNum || isNaN(pageNum) || pageNum < 1) return;

      const deps = _lbVecDeps;
      const pdfVault = (deps && deps.pdfVault) || XS.pdfVault;
      const book = deps && typeof deps.getCurrentBook === "function" ? deps.getCurrentBook() : null;
      if (!pdfVault || !book || !book.id) return;

      const isScannedPage = Array.isArray(book.chapters) && book.chapters.some(function (ch) {
        return Array.isArray(ch.scannedPages) && ch.scannedPages.indexOf(pageNum) >= 0;
      });
      if (isScannedPage) {
        setVectorStatus("掃描原圖");
        return;
      }

      const activeImg = document.getElementById("lb-img");
      const slideStage = activeImg && activeImg.closest ? activeImg.closest(".lb-slide-stage") : null;
      const overlay = slideStage && slideStage.querySelector ? slideStage.querySelector(".lb-vector-overlay") : null;
      if (!activeImg || !slideStage || !overlay) return;

      try {
        if (typeof pdfVault.isDownloading === "function" && pdfVault.isDownloading(book.id)) {
          setVectorStatus("高清下載中…");
          return;
        }
        const doc = await pdfVault.acquireDoc(book.id, deps && deps.ensurePdfJs);
        if (mySeq !== _lbVecSeq) return;
        if (!doc) {
          if (typeof pdfVault.isDownloading === "function" && pdfVault.isDownloading(book.id)) {
            setVectorStatus("高清下載中…");
          }
          return;
        }
        const modalNow = document.getElementById("lightbox-modal");
        if (!modalNow || modalNow.classList.contains("hidden") || !stage._lb || stage._lb.scale < 1.6) return;

        const page = await doc.getPage(pageNum);
        if (mySeq !== _lbVecSeq || !page) return;
        const baseVp = page.getViewport({ scale: 1 });
        const elemRect = activeImg.getBoundingClientRect();
        const stageRect = slideStage.getBoundingClientRect();
        const imgRect = pdfVault.computeContainImageRect(elemRect, activeImg.naturalWidth || baseVp.width, activeImg.naturalHeight || baseVp.height);
        const plan = pdfVault.computeViewportRenderPlan({
          imgRect: imgRect,
          stageRect: stageRect,
          pageWidth: baseVp.width,
          pageHeight: baseVp.height,
          dpr: global.devicePixelRatio || 1,
          maxCanvasDim: 4096,
          maxCanvasPixels: 6000000,
        });
        if (!plan) return;

        overlay.width = plan.canvasW;
        overlay.height = plan.canvasH;
        overlay.style.left = plan.cssLeft + "px";
        overlay.style.top = plan.cssTop + "px";
        overlay.style.width = plan.cssWidth + "px";
        overlay.style.height = plan.cssHeight + "px";
        const ctx = overlay.getContext("2d");
        if (!ctx) return;
        ctx.clearRect(0, 0, plan.canvasW, plan.canvasH);
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, plan.canvasW, plan.canvasH);
        const vp = page.getViewport({ scale: plan.viewportScale });
        const task = page.render({ canvasContext: ctx, viewport: vp, transform: plan.transform });
        _lbVecRenderTask = task;
        await task.promise;
        if (_lbVecRenderTask === task) _lbVecRenderTask = null;
        if (mySeq !== _lbVecSeq) return;
        const modalEnd = document.getElementById("lightbox-modal");
        if (!modalEnd || modalEnd.classList.contains("hidden") || !stage._lb || stage._lb.scale < 1.6) return;
        overlay.style.opacity = "1";
        setVectorStatus("向量高清");
      } catch (err) {
        if (err && err.name === "RenderingCancelledException") return;
        console.error("[PdfVault] 燈箱向量重繪失敗:", err);
      }
    }, 180);
  }

  function openLightbox(postId, imgGuide, fallbackSrc, triggerBtn, pageNum, deps) {
    deps = deps || {};
    _lbVecDeps = deps;
    cancelAndHideVectorOverlay();
    let p = null;
    const posts = typeof deps.getPostsForCurrentBook === "function" ? deps.getPostsForCurrentBook() : [];
    if (posts && posts.length > 0) {
      p = posts.find(function (x) { return x.id === postId; });
    }
    const chapterCache = typeof deps.getChapterCache === "function" ? deps.getChapterCache() : null;
    if (!p && typeof chapterCache === "object" && chapterCache !== null) {
      const chKeys = Object.keys(chapterCache);
      for (let i = 0; i < chKeys.length; i++) {
        const cachedCh = chapterCache[chKeys[i]];
        if (cachedCh && Array.isArray(cachedCh.posts)) {
          const found = cachedCh.posts.find(function (x) { return x.id === postId; });
          if (found) {
            p = found;
            break;
          }
        }
      }
    }

    const getPostImageFn = deps.getPostImage || function () { return ""; };
    const getPostImagesFn = typeof deps.getPostImages === "function" ? deps.getPostImages : null;
    const splitImgGuideFn = deps.splitImgGuide || function (t) { return { body: t, guide: "" }; };
    const renderHighlightTextFn = deps.renderHighlightText || function (s) { return s; };
    const closeModalFn = deps.closeModal || function () {};
    const openModalFn = deps.openModal || function () {};

    let fallbackCaption = (p && p.imageCaption) || "";
    if (!fallbackCaption && triggerBtn) {
      const mediaCard = triggerBtn.closest(".media-card");
      const mediaCapEl = mediaCard && mediaCard.querySelector(".media-caption");
      if (mediaCapEl) fallbackCaption = mediaCapEl.textContent.trim();
    }
    const sharedGuideRaw = imgGuide || (p ? splitImgGuideFn(p.text).guide : "");
    const sharedGuideClean = cleanGuideBoilerplate(stripGuidePrefix(sharedGuideRaw));

    let galleryItems = [];
    if (p && getPostImagesFn) {
      const rawImgs = getPostImagesFn(p);
      if (Array.isArray(rawImgs)) {
        galleryItems = rawImgs.filter(function (im) { return im && im.url; }).map(function (im) {
          const hasOwnGuide = im.guide !== undefined && im.guide !== null && String(im.guide).trim() !== "";
          const gClean = cleanGuideBoilerplate(stripGuidePrefix(hasOwnGuide ? im.guide : sharedGuideClean));
          return {
            page: im.page,
            url: im.url,
            caption: String((im.caption !== undefined && im.caption !== null && String(im.caption).trim()) ? im.caption : fallbackCaption).trim(),
            guide: gClean,
          };
        });
      }
    }
    if (!galleryItems.length) {
      const singleUrl = (p && getPostImageFn(p, pageNum)) || fallbackSrc || "";
      if (singleUrl) {
        const pg = pageNum !== null && pageNum !== undefined && !isNaN(Number(pageNum))
          ? Number(pageNum)
          : (p && p.sourcePage ? Number(p.sourcePage) : null);
        galleryItems = [{ page: pg, url: singleUrl, caption: String(fallbackCaption || "").trim(), guide: sharedGuideClean }];
      }
    }
    if (!galleryItems.length) return;

    let startIdx = 0;
    if (pageNum !== null && pageNum !== undefined && !isNaN(Number(pageNum))) {
      const targetPg = Number(pageNum);
      const foundIdx = galleryItems.findIndex(function (im) { return Number(im.page) === targetPg; });
      if (foundIdx >= 0) startIdx = foundIdx;
    }

    if (typeof deps.setCurrentLightboxPostId === "function") {
      deps.setCurrentLightboxPostId(p ? p.id : (postId || ""));
    }

    const stage = document.querySelector(".lightbox-stage");
    const topBar = document.querySelector(".lightbox-top");
    let track = document.getElementById("lb-carousel-track");
    if (stage && !track) {
      stage.innerHTML = '<div class="lb-carousel-viewport"><div class="lb-carousel-track" id="lb-carousel-track"></div></div>';
      track = document.getElementById("lb-carousel-track");
    }

    function bindGuideHandle(handleEl, panelEl) {
      if (!handleEl || !panelEl || handleEl._v118Bound) return;
      let startY = 0;
      let startX = 0;
      let pDown = false;
      let pMoved = false;

      handleEl.addEventListener("pointerdown", function (e) {
        e.stopPropagation();
        startY = e.clientY;
        startX = e.clientX;
        pDown = true;
        pMoved = false;
        try { handleEl.setPointerCapture(e.pointerId); } catch (err) {}
      });
      handleEl.addEventListener("pointermove", function (e) {
        if (!pDown) return;
        e.stopPropagation();
        if (Math.hypot(e.clientX - startX, e.clientY - startY) > 8) pMoved = true;
      });
      const onEnd = function (e) {
        if (!pDown) return;
        e.stopPropagation();
        pDown = false;
        const dy = e.clientY - startY;
        const dx = e.clientX - startX;
        try { handleEl.releasePointerCapture(e.pointerId); } catch (err) {}
        if (!pMoved || Math.hypot(dx, dy) <= 8) {
          panelEl.classList.toggle("collapsed");
        } else if (dy > 20) {
          panelEl.classList.add("collapsed");
        } else if (dy < -20) {
          panelEl.classList.remove("collapsed");
        }
      };
      handleEl.addEventListener("pointerup", onEnd);
      handleEl.addEventListener("pointercancel", onEnd);
      handleEl._v118Bound = true;
    }

    function getActiveImg() {
      return document.getElementById("lb-img");
    }

    function syncActiveSlideIds(activeIdx) {
      if (!track) return;
      const slides = track.querySelectorAll(".lb-slide");
      slides.forEach(function (sl, i) {
        const isAct = i === activeIdx;
        const imgEl = sl.querySelector(".lightbox-img");
        const panelEl = sl.querySelector(".lightbox-guide-panel");
        const handleEl = sl.querySelector(".lb-guide-handle");
        const contentEl = sl.querySelector(".lb-guide-content");
        if (imgEl) {
          if (isAct) imgEl.id = "lb-img";
          else if (imgEl.id === "lb-img") imgEl.removeAttribute("id");
          imgEl.style.transition = "none";
          imgEl.style.transform = "translate3d(0px, 0px, 0) scale(1)";
          imgEl.style.opacity = "1";
          imgEl.style.cursor = "";
        }
        if (panelEl) {
          if (isAct) panelEl.id = "lightbox-guide-panel";
          else if (panelEl.id === "lightbox-guide-panel") panelEl.removeAttribute("id");
        }
        if (handleEl) {
          if (isAct) handleEl.id = "lb-guide-handle";
          else if (handleEl.id === "lb-guide-handle") handleEl.removeAttribute("id");
        }
        if (contentEl) {
          if (isAct) contentEl.id = "lightbox-img-guide";
          else if (contentEl.id === "lightbox-img-guide") contentEl.removeAttribute("id");
        }
      });
    }

    function applyTrackTransform(curIdx, offsetPx, animate) {
      if (!track) return;
      track.style.transition = animate ? "transform 0.26s cubic-bezier(0.22, 1, 0.36, 1)" : "none";
      if (offsetPx) {
        track.style.transform = "translate3d(calc(-" + (curIdx * 100) + "% + " + offsetPx + "px), 0, 0)";
      } else {
        track.style.transform = "translate3d(-" + (curIdx * 100) + "%, 0, 0)";
      }
    }

    function syncLightboxTopBar(gal) {
      if (!topBar) return;
      const items = (gal && gal.items) || [];
      const curIdx = (gal && gal.index) || 0;
      const curItem = items[curIdx] || null;
      const countText = items.length > 1 ? ((curIdx + 1) + " / " + items.length) : "";
      const editorialPageText = (typeof deps.formatBookPage === "function" && curItem && curItem.page !== null && curItem.page !== undefined)
        ? String(deps.formatBookPage(curItem.page) || "").trim()
        : "";
      const metaPrefix = [countText, editorialPageText].filter(Boolean).join(" · ");
      const capText = (curItem && curItem.caption) ? String(curItem.caption).trim() : "";
      const cap = document.getElementById("lb-caption");
      if (cap) {
        if (metaPrefix && capText) {
          cap.innerHTML = metaPrefix + " — " + renderHighlightTextFn(capText);
        } else if (metaPrefix) {
          cap.textContent = metaPrefix;
        } else if (capText) {
          cap.innerHTML = renderHighlightTextFn(capText);
        } else {
          cap.innerHTML = "";
        }
      }
      let vecStatus = topBar.querySelector("#lb-vector-status");
      if (!vecStatus) {
        vecStatus = document.createElement("span");
        vecStatus.id = "lb-vector-status";
        vecStatus.className = "lb-vector-status";
        topBar.appendChild(vecStatus);
      }
      let navWrap = topBar.querySelector(".lb-nav-btns");
      if (items.length > 1) {
        if (!navWrap) {
          navWrap = document.createElement("div");
          navWrap.className = "lb-nav-btns";
          navWrap.style.cssText = "display:flex;align-items:center;gap:6px;flex-shrink:0;";
          navWrap.innerHTML =
            '<button type="button" data-lb-nav="prev" aria-label="上一張" style="background:rgba(255,255,255,0.14);color:#fff;border:1px solid rgba(255,255,255,0.25);border-radius:999px;padding:3px 10px;font-size:12px;cursor:pointer;">上一張</button>' +
            '<button type="button" data-lb-nav="next" aria-label="下一張" style="background:rgba(255,255,255,0.14);color:#fff;border:1px solid rgba(255,255,255,0.25);border-radius:999px;padding:3px 10px;font-size:12px;cursor:pointer;">下一張</button>';
          topBar.appendChild(navWrap);
          navWrap.addEventListener("click", function (ev) {
            const btnEl = ev.target && ev.target.closest ? ev.target.closest("[data-lb-nav]") : null;
            if (!btnEl || !stage || !stage._lbGallery) return;
            ev.stopPropagation();
            const dir = btnEl.getAttribute("data-lb-nav") === "prev" ? -1 : 1;
            if (typeof stage._switchGalleryBy === "function") stage._switchGalleryBy(dir);
          });
        }
        navWrap.style.display = "flex";
        const prevBtn = navWrap.querySelector('[data-lb-nav="prev"]');
        const nextBtn = navWrap.querySelector('[data-lb-nav="next"]');
        if (prevBtn) prevBtn.disabled = curIdx <= 0;
        if (nextBtn) nextBtn.disabled = curIdx >= items.length - 1;
      } else if (navWrap) {
        navWrap.style.display = "none";
      }
      topBar._hasBaseContent = Boolean(metaPrefix || capText);
      topBar.style.display = topBar._hasBaseContent ? "flex" : "none";
    }

    function switchGalleryBy(delta) {
      if (!stage || !track || !stage._lbGallery) return false;
      const gal = stage._lbGallery;
      if (!Array.isArray(gal.items) || gal.items.length <= 1) return false;
      const nextIdx = gal.index + delta;
      if (nextIdx < 0 || nextIdx >= gal.items.length) return false;
      gal.index = nextIdx;
      stage._lb = { scale: 1, tx: 0, ty: 0 };
      cancelAndHideVectorOverlay();
      syncActiveSlideIds(nextIdx);
      applyTrackTransform(nextIdx, 0, true);
      syncLightboxTopBar(gal);
      return true;
    }

    // 建立並排輪播軌道：每張 slide 各自持有圖片舞台與底部獨立圖說
    if (track) {
      track.innerHTML = "";
      galleryItems.forEach(function (it, idx) {
        const slide = document.createElement("div");
        slide.className = "lb-slide";
        slide.setAttribute("data-slide-idx", String(idx));

        const stageWrap = document.createElement("div");
        stageWrap.className = "lb-slide-stage";
        const imgEl = document.createElement("img");
        imgEl.className = "lightbox-img";
        imgEl.src = it.url;
        imgEl.alt = it.caption || "原文高畫質圖表預覽";
        imgEl.draggable = false;
        imgEl.style.width = "100%";
        imgEl.addEventListener("dragstart", function (e) { e.preventDefault(); });
        imgEl.addEventListener("dblclick", function (e) {
          e.preventDefault();
          closeModalFn("lightbox-modal");
        });
        stageWrap.appendChild(imgEl);
        const vecCanvas = document.createElement("canvas");
        vecCanvas.className = "lb-vector-overlay";
        vecCanvas.setAttribute("aria-hidden", "true");
        stageWrap.appendChild(vecCanvas);
        slide.appendChild(stageWrap);

        const panelEl = document.createElement("div");
        panelEl.className = "lightbox-guide-panel lb-slide-guide-panel";
        const handleEl = document.createElement("div");
        handleEl.className = "lb-guide-handle";
        handleEl.setAttribute("aria-label", "上下滑動收放圖說");
        handleEl.innerHTML = '<span class="lb-guide-bar"></span>';
        const contentEl = document.createElement("div");
        contentEl.className = "lb-guide-content";
        if (it.guide) {
          contentEl.innerHTML = renderHighlightTextFn(it.guide);
          panelEl.style.display = "";
        } else {
          contentEl.innerHTML = "";
          panelEl.style.display = "none";
        }
        panelEl.appendChild(handleEl);
        panelEl.appendChild(contentEl);
        bindGuideHandle(handleEl, panelEl);
        slide.appendChild(panelEl);

        track.appendChild(slide);
      });
    }

    if (stage) {
      stage._lb = { scale: 1, tx: 0, ty: 0 };
      stage._lbGallery = { items: galleryItems, index: startIdx };
      stage._switchGalleryBy = switchGalleryBy;
      stage._syncLightboxTopBar = syncLightboxTopBar;
      stage.scrollTop = 0;
      stage.scrollLeft = 0;
    }

    syncActiveSlideIds(startIdx);
    applyTrackTransform(startIdx, 0, false);
    syncLightboxTopBar(stage ? stage._lbGallery : { items: galleryItems, index: startIdx });

    if (stage && !stage._v118Bound) {
      let lastTapTime = 0;
      let lastTapX = 0;
      let lastTapY = 0;
      let downX = 0;
      let downY = 0;
      let downTime = 0;
      let startTx = 0;
      let startTy = 0;
      let startDist = 0;
      let startScale = 1;
      let startMidX = 0;
      let startMidY = 0;
      let moved = false;
      let isSwipingClose = false;
      let isSwipingNav = false;
      let isSwipingDownClose = false;
      let lastDx = 0;
      let lastDy = 0;
      let lastTouchEndTime = 0;
      let mode = "none";
      let touchStartedInGuide = false;

      function hasMultiGallery() {
        return !!(stage._lbGallery && Array.isArray(stage._lbGallery.items) && stage._lbGallery.items.length > 1);
      }

      function isInGuidePanel(target) {
        return !!(target && target.closest && target.closest(".lightbox-guide-panel"));
      }

      function clampPan() {
        const img = getActiveImg();
        if (!img) return;
        const slideStage = img.closest ? img.closest(".lb-slide-stage") : null;
        const viewEl = slideStage || stage;
        let padX = 16;
        let padY = 12;
        if (viewEl && typeof global.getComputedStyle === "function") {
          const cs = global.getComputedStyle(viewEl);
          padX = Math.max(12, ((parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0)) / 2);
          padY = Math.max(12, ((parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0)) / 2);
        }
        const rawViewW = viewEl ? viewEl.clientWidth : stage.clientWidth;
        const rawViewH = viewEl ? viewEl.clientHeight : stage.clientHeight;
        const topBar = document.querySelector(".lightbox-top");
        const topOverlap = (topBar && topBar.style.display !== "none" && viewEl)
          ? Math.max(0, topBar.getBoundingClientRect().bottom - viewEl.getBoundingClientRect().top)
          : 0;
        const pv = (_lbVecDeps && _lbVecDeps.pdfVault) || XS.pdfVault;
        let imgW = img.offsetWidth;
        let imgH = img.offsetHeight;
        if (pv && typeof pv.computeContainImageRect === "function" && img.naturalWidth > 0 && img.naturalHeight > 0) {
          const contained = pv.computeContainImageRect({ left: 0, top: 0, width: imgW, height: imgH }, img.naturalWidth, img.naturalHeight);
          imgW = contained.width;
          imgH = contained.height;
        }
        const lim = computePanLimits({
          imgW: imgW,
          imgH: imgH,
          viewW: Math.max(1, rawViewW - padX * 2),
          viewH: Math.max(1, rawViewH - padY * 2 - topOverlap),
          scale: stage._lb.scale,
          padX: padX,
          padY: padY + topOverlap / 2,
        });
        stage._lb.tx = clampPanValue(stage._lb.tx, lim.maxX);
        stage._lb.ty = clampPanValue(stage._lb.ty, lim.maxY);
      }

      function applyImgTransform(animate) {
        const img = getActiveImg();
        if (!img) return;
        img.style.transition = animate ? "transform 0.2s ease, opacity 0.2s ease" : "none";
        img.style.transform = "translate3d(" + stage._lb.tx + "px, " + stage._lb.ty + "px, 0) scale(" + stage._lb.scale + ")";
      }

      stage.addEventListener("touchstart", function (e) {
        touchStartedInGuide = isInGuidePanel(e.target);
        if (touchStartedInGuide) { mode = "none"; return; }
        cancelAndHideVectorOverlay();
        if (e.touches.length >= 2) {
          mode = "pinch";
          const t1 = e.touches[0];
          const t2 = e.touches[1];
          startDist = Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY) || 1;
          startScale = stage._lb.scale;
          startTx = stage._lb.tx;
          startTy = stage._lb.ty;
          startMidX = (t1.clientX + t2.clientX) / 2;
          startMidY = (t1.clientY + t2.clientY) / 2;
          lastTapTime = 0;
          isSwipingClose = false;
          isSwipingNav = false;
        } else if (e.touches.length === 1) {
          const t = e.touches[0];
          downX = t.clientX;
          downY = t.clientY;
          downTime = Date.now();
          startTx = stage._lb.tx;
          startTy = stage._lb.ty;
          moved = false;
          isSwipingClose = false;
          isSwipingNav = false;
          isSwipingDownClose = false;
          lastDx = 0;
          lastDy = 0;
          mode = isZoomedScale(stage._lb.scale) ? "pan" : "swipe";
        }
      }, { passive: false });

      stage.addEventListener("touchmove", function (e) {
        if (touchStartedInGuide) return;
        e.preventDefault();
        cancelAndHideVectorOverlay();
        const img = getActiveImg();
        if (e.touches.length >= 2) {
          if (mode !== "pinch") {
            mode = "pinch";
            const t1 = e.touches[0];
            const t2 = e.touches[1];
            startDist = Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY) || 1;
            startScale = stage._lb.scale;
            startTx = stage._lb.tx;
            startTy = stage._lb.ty;
            startMidX = (t1.clientX + t2.clientX) / 2;
            startMidY = (t1.clientY + t2.clientY) / 2;
          } else {
            const t1 = e.touches[0];
            const t2 = e.touches[1];
            const dist = Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);
            const midX = (t1.clientX + t2.clientX) / 2;
            const midY = (t1.clientY + t2.clientY) / 2;
            stage._lb.scale = Math.max(1, Math.min(10, startScale * (dist / startDist)));
            if (!isZoomedScale(stage._lb.scale)) {
              stage._lb.scale = 1;
              stage._lb.tx = 0;
              stage._lb.ty = 0;
            } else {
              stage._lb.tx = startTx + (midX - startMidX);
              stage._lb.ty = startTy + (midY - startMidY);
              clampPan();
            }
            applyImgTransform(false);
          }
        } else if (e.touches.length === 1 && mode !== "pinch") {
          const t = e.touches[0];
          const dx = t.clientX - downX;
          const dy = t.clientY - downY;
          lastDx = dx;
          lastDy = dy;
          if (Math.hypot(dx, dy) > 10) moved = true;
          if (mode === "pan") {
            stage._lb.tx = startTx + dx;
            stage._lb.ty = startTy + dy;
            clampPan();
            applyImgTransform(false);
          } else if (mode === "swipe") {
            if (hasMultiGallery()) {
              if (dy > 16 && Math.abs(dy) > Math.abs(dx) * 1.25 && !isSwipingNav) {
                isSwipingDownClose = true;
              } else if (Math.abs(dx) > Math.abs(dy) * 1.25 && Math.abs(dx) > 14 && !isSwipingDownClose) {
                isSwipingNav = true;
              }
              if (isSwipingNav) {
                const gal = stage._lbGallery;
                const atEdge = (dx > 0 && gal.index <= 0) || (dx < 0 && gal.index >= gal.items.length - 1);
                const effDx = atEdge ? dx * 0.28 : dx;
                applyTrackTransform(gal.index, effDx, false);
              } else if (isSwipingDownClose && img) {
                img.style.transition = "none";
                img.style.transform = "translate3d(0px, " + dy + "px, 0) scale(1)";
                img.style.opacity = String(Math.max(0.3, 1 - (Math.abs(dy) / (stage.clientHeight || 500)) * 0.7));
              }
            } else if (img) {
              if (Math.abs(dx) > Math.abs(dy) * 1.25 && Math.abs(dx) > 14) {
                isSwipingClose = true;
              }
              if (isSwipingClose) {
                img.style.transition = "none";
                img.style.transform = "translate3d(" + dx + "px, 0px, 0) scale(1)";
                const absDx = Math.abs(dx);
                img.style.opacity = Math.max(0.3, 1 - (absDx / (stage.clientWidth || 400)) * 0.7);
              }
            }
          }
        }
      }, { passive: false });

      stage.addEventListener("touchend", function (e) {
        if (touchStartedInGuide) { touchStartedInGuide = false; mode = "none"; return; }
        lastTouchEndTime = Date.now();
        const img = getActiveImg();
        if (e.touches.length > 0) {
          mode = "none";
          return;
        }
        if (mode === "pinch") {
          if (stage._lb.scale < 1.06) {
            stage._lb.scale = 1;
            stage._lb.tx = 0;
            stage._lb.ty = 0;
            applyImgTransform(true);
          }
        } else if (isSwipingNav) {
          const dt = Math.max(Date.now() - downTime, 1);
          const triggerSwitch = Math.abs(lastDx) >= 55 || (Math.abs(lastDx) >= 32 && Math.abs(lastDx) / dt >= 0.35);
          if (triggerSwitch && typeof stage._switchGalleryBy === "function") {
            const switched = stage._switchGalleryBy(lastDx < 0 ? 1 : -1);
            if (!switched) {
              applyTrackTransform(stage._lbGallery.index, 0, true);
            }
          } else {
            applyTrackTransform(stage._lbGallery.index, 0, true);
          }
        } else if (isSwipingDownClose && img) {
          if (lastDy >= 90 && Math.abs(lastDy) > Math.abs(lastDx) * 1.25) {
            img.style.transition = "transform 0.18s ease, opacity 0.18s ease";
            img.style.transform = "translate3d(0px, " + (stage.clientHeight || 500) + "px, 0) scale(1)";
            img.style.opacity = "0";
            setTimeout(function () {
              closeModalFn("lightbox-modal");
              stage._lb = { scale: 1, tx: 0, ty: 0 };
              img.style.transform = "";
              img.style.opacity = "1";
              img.style.transition = "";
            }, 180);
          } else {
            applyImgTransform(true);
            img.style.opacity = "1";
          }
        } else if (isSwipingClose && img) {
          const dt = Math.max(Date.now() - downTime, 1);
          if (Math.abs(lastDx) >= 110 || (Math.abs(lastDx) >= 58 && Math.abs(lastDx) / dt >= 0.48)) {
            const dir = lastDx > 0 ? 1 : -1;
            img.style.transition = "transform 0.18s ease, opacity 0.18s ease";
            img.style.transform = "translate3d(" + (dir * (stage.clientWidth || 400)) + "px, 0px, 0) scale(1)";
            img.style.opacity = "0";
            setTimeout(function () {
              closeModalFn("lightbox-modal");
              stage._lb = { scale: 1, tx: 0, ty: 0 };
              img.style.transform = "";
              img.style.opacity = "1";
              img.style.transition = "";
            }, 180);
          } else {
            applyImgTransform(true);
            img.style.opacity = "1";
          }
        } else if (!moved && mode !== "none") {
          const isBg = e.target === stage || (e.target && e.target.classList && (e.target.classList.contains("lb-slide-stage") || e.target.classList.contains("lb-carousel-viewport")));
          if (isBg) {
            closeModalFn("lightbox-modal");
          } else {
            const t = e.changedTouches[0] || e.touches[0];
            const cx = t ? t.clientX : downX;
            const cy = t ? t.clientY : downY;
            const now = Date.now();
            const dt = now - lastTapTime;
            const dist = Math.hypot(cx - lastTapX, cy - lastTapY);
            if (dt >= 40 && dt <= 380 && dist < 48) {
              e.preventDefault();
              lastTapTime = 0;
              closeModalFn("lightbox-modal");
            } else {
              lastTapTime = now;
              lastTapX = cx;
              lastTapY = cy;
            }
          }
        }
        mode = "none";
        if (stage._lb && stage._lb.scale >= 1.6) scheduleVectorRender();
      }, { passive: false });

      stage.addEventListener("touchcancel", function () {
        touchStartedInGuide = false;
        lastTouchEndTime = Date.now();
        mode = "none";
        if (stage._lbGallery) applyTrackTransform(stage._lbGallery.index, 0, true);
        applyImgTransform(true);
        const img = getActiveImg();
        if (img) img.style.opacity = "1";
      }, { passive: false });

      stage.addEventListener("wheel", function (e) {
        if (isInGuidePanel(e.target)) return;
        e.preventDefault();
        const img = getActiveImg();
        const factor = e.ctrlKey ? (1 - e.deltaY * 0.01) : (e.deltaY < 0 ? 1.15 : 0.88);
        const oldScale = stage._lb.scale;
        let newScale = Math.max(1, Math.min(10, oldScale * factor));
        if (!isZoomedScale(newScale)) {
          newScale = 1;
          stage._lb.tx = 0;
          stage._lb.ty = 0;
        } else {
          stage._lb.scale = newScale;
          clampPan();
        }
        stage._lb.scale = newScale;
        if (img) img.style.cursor = isZoomedScale(stage._lb.scale) ? "grab" : "";
        applyImgTransform(false);
        cancelAndHideVectorOverlay();
        if (newScale >= 1.6) scheduleVectorRender();
      }, { passive: false });

      let mousePanning = false;
      let mouseMoved = false;
      let mouseDownX = 0;
      let mouseDownY = 0;
      let mouseStartTx = 0;
      let mouseStartTy = 0;
      let suppressStageClick = false;

      stage.addEventListener("mousedown", function (e) {
        suppressStageClick = false;
        if (e.button !== 0 || isInGuidePanel(e.target)) return;
        if (Date.now() - lastTouchEndTime < 450) return;
        if (!isZoomedScale(stage._lb.scale)) return;
        const img = getActiveImg();
        e.preventDefault();
        mousePanning = true;
        mouseMoved = false;
        mouseDownX = e.clientX;
        mouseDownY = e.clientY;
        mouseStartTx = stage._lb.tx;
        mouseStartTy = stage._lb.ty;
        if (img) img.style.cursor = "grabbing";
        cancelAndHideVectorOverlay();
      });

      window.addEventListener("mousemove", function (e) {
        if (!mousePanning) return;
        const dx = e.clientX - mouseDownX;
        const dy = e.clientY - mouseDownY;
        if (Math.hypot(dx, dy) > 4) mouseMoved = true;
        stage._lb.tx = mouseStartTx + dx;
        stage._lb.ty = mouseStartTy + dy;
        clampPan();
        applyImgTransform(false);
      });

      function endMousePan() {
        if (!mousePanning) return;
        mousePanning = false;
        const img = getActiveImg();
        if (img) img.style.cursor = isZoomedScale(stage._lb.scale) ? "grab" : "";
        if (mouseMoved) suppressStageClick = true;
        if (stage._lb && stage._lb.scale >= 1.6) scheduleVectorRender();
      }
      window.addEventListener("mouseup", endMousePan);
      window.addEventListener("blur", endMousePan);

      stage.addEventListener("click", function (e) {
        if (suppressStageClick) {
          suppressStageClick = false;
          return;
        }
        if (Date.now() - lastTouchEndTime < 450) return;
        const isBg = e.target === stage || (e.target && e.target.classList && (e.target.classList.contains("lb-slide-stage") || e.target.classList.contains("lb-carousel-viewport")));
        if (isBg) closeModalFn("lightbox-modal");
      });

      window.addEventListener("keydown", function (e) {
        const modal = document.getElementById("lightbox-modal");
        if (!modal || modal.classList.contains("hidden")) return;
        if (!hasMultiGallery() || isZoomedScale(stage._lb.scale)) return;
        if (e.key === "ArrowRight") {
          e.preventDefault();
          if (typeof stage._switchGalleryBy === "function") stage._switchGalleryBy(1);
        } else if (e.key === "ArrowLeft") {
          e.preventDefault();
          if (typeof stage._switchGalleryBy === "function") stage._switchGalleryBy(-1);
        }
      });

      stage._v118Bound = true;
    }

    openModalFn("lightbox-modal");
  }

  function toggleLightboxGuide() {
    const guideEl = document.getElementById("lightbox-img-guide");
    if (!guideEl) return;
    const isHidden = guideEl.style.display === "none";
    guideEl.style.display = isHidden ? "block" : "none";
  }

  function retryVectorRender() {
    const modal = typeof document !== "undefined" ? document.getElementById("lightbox-modal") : null;
    if (!modal || modal.classList.contains("hidden")) return;
    const stage = document.querySelector(".lightbox-stage");
    if (!stage || !stage._lb || (Number(stage._lb.scale) || 1) < 1.6) return;
    scheduleVectorRender();
  }

  XS.lightbox = {
    clampPanValue: clampPanValue,
    computePanLimits: computePanLimits,
    isZoomedScale: isZoomedScale,
    openLightbox: openLightbox,
    toggleLightboxGuide: toggleLightboxGuide,
    resetVectorOverlay: resetVectorOverlay,
    retryVectorRender: retryVectorRender,
  };
})(globalThis);
