(function (global) {
  "use strict";
  const XS = (global.XStudy = global.XStudy || {});

  function clampPanValue(val, maxAbs) {
    const limit = Math.max(0, Number(maxAbs) || 0);
    return Math.max(-limit, Math.min(limit, Number(val) || 0));
  }

  function isZoomedScale(scale) {
    return (Number(scale) || 1) > 1.02;
  }

  function openLightbox(postId, imgGuide, fallbackSrc, triggerBtn, pageNum, deps) {
    deps = deps || {};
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
    let galleryItems = [];
    if (p && getPostImagesFn) {
      const rawImgs = getPostImagesFn(p);
      if (Array.isArray(rawImgs)) {
        galleryItems = rawImgs.filter(function (im) { return im && im.url; });
      }
    }
    if (!galleryItems.length) {
      const singleUrl = (p && getPostImageFn(p, pageNum)) || fallbackSrc || "";
      if (singleUrl) {
        const pg = pageNum !== null && pageNum !== undefined && !isNaN(Number(pageNum))
          ? Number(pageNum)
          : (p && p.sourcePage ? Number(p.sourcePage) : null);
        galleryItems = [{ page: pg, url: singleUrl }];
      }
    }
    if (!galleryItems.length) return;
    let startIdx = 0;
    if (pageNum !== null && pageNum !== undefined && !isNaN(Number(pageNum))) {
      const targetPg = Number(pageNum);
      const foundIdx = galleryItems.findIndex(function (im) { return Number(im.page) === targetPg; });
      if (foundIdx >= 0) startIdx = foundIdx;
    }
    const imgUrl = galleryItems[startIdx].url;

    if (typeof deps.setCurrentLightboxPostId === "function") {
      deps.setCurrentLightboxPostId(p ? p.id : (postId || ""));
    }

    const closeModalFn = deps.closeModal || function () {};
    const openModalFn = deps.openModal || function () {};
    const renderHighlightTextFn = deps.renderHighlightText || function (s) { return s; };
    const splitImgGuideFn = deps.splitImgGuide || function (t) { return { body: t, guide: "" }; };

    const img = document.getElementById("lb-img");
    const stage = document.querySelector(".lightbox-stage");
    const topBar = document.querySelector(".lightbox-top");

    let captionText = (p && p.imageCaption) || "";
    if (!captionText && triggerBtn) {
      const mediaCard = triggerBtn.closest(".media-card");
      const mediaCapEl = mediaCard && mediaCard.querySelector(".media-caption");
      if (mediaCapEl) captionText = mediaCapEl.textContent.trim();
    }
    const cleanCaption = String(captionText || "").trim();

    function syncLightboxTopBar(gal) {
      if (!topBar) return;
      const items = (gal && gal.items) || [];
      const curIdx = (gal && gal.index) || 0;
      const curItem = items[curIdx] || null;
      const countText = items.length > 1 ? ((curIdx + 1) + " / " + items.length) : "";
      const pageText = (curItem && curItem.page !== null && curItem.page !== undefined && !isNaN(Number(curItem.page)))
        ? ("P." + curItem.page)
        : "";
      const metaPrefix = [countText, pageText].filter(Boolean).join(" · ");
      const cap = document.getElementById("lb-caption");
      if (cap) {
        if (metaPrefix && cleanCaption) {
          cap.innerHTML = metaPrefix + " — " + renderHighlightTextFn(cleanCaption);
        } else if (metaPrefix) {
          cap.textContent = metaPrefix;
        } else if (cleanCaption) {
          cap.innerHTML = renderHighlightTextFn(cleanCaption);
        } else {
          cap.innerHTML = "";
        }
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
            switchGalleryBy(dir);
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
      topBar.style.display = (metaPrefix || cleanCaption) ? "flex" : "none";
    }

    function switchGalleryBy(delta) {
      if (!stage || !img || !stage._lbGallery) return false;
      const gal = stage._lbGallery;
      if (!Array.isArray(gal.items) || gal.items.length <= 1) return false;
      const nextIdx = gal.index + delta;
      if (nextIdx < 0 || nextIdx >= gal.items.length) return false;
      gal.index = nextIdx;
      const nextItem = gal.items[nextIdx];
      stage._lb = { scale: 1, tx: 0, ty: 0 };
      img.style.transition = "transform 0.16s ease, opacity 0.16s ease";
      img.style.opacity = "0.25";
      img.src = nextItem.url;
      img.style.transform = "translate3d(0px, 0px, 0) scale(1)";
      img.style.cursor = "";
      requestAnimationFrame(function () {
        img.style.opacity = "1";
      });
      syncLightboxTopBar(gal);
      return true;
    }

    if (stage) {
      stage._lb = { scale: 1, tx: 0, ty: 0 };
      stage._lbGallery = { items: galleryItems, index: startIdx };
      stage._switchGalleryBy = switchGalleryBy;
      stage._syncLightboxTopBar = syncLightboxTopBar;
    }

    if (img) {
      img.src = imgUrl;
      img.draggable = false;
      img.style.width = "100%";
      img.style.transition = "none";
      img.style.transform = "translate3d(0px, 0px, 0) scale(1)";
      img.style.opacity = "1";
      img.style.cursor = "";
    }

    if (stage) {
      stage.scrollTop = 0;
      stage.scrollLeft = 0;
      stage.style.alignItems = "center";
      stage.style.justifyContent = "center";

      if (!stage._v118Bound && img) {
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

        function hasMultiGallery() {
          return !!(stage._lbGallery && Array.isArray(stage._lbGallery.items) && stage._lbGallery.items.length > 1);
        }

        function clampPan() {
          const maxX = Math.max(0, (img.offsetWidth * stage._lb.scale - stage.clientWidth) / 2);
          const maxY = Math.max(0, (img.offsetHeight * stage._lb.scale - stage.clientHeight) / 2);
          stage._lb.tx = clampPanValue(stage._lb.tx, maxX);
          stage._lb.ty = clampPanValue(stage._lb.ty, maxY);
        }

        function applyImgTransform(animate) {
          img.style.transition = animate ? "transform 0.2s ease, opacity 0.2s ease" : "none";
          img.style.transform = "translate3d(" + stage._lb.tx + "px, " + stage._lb.ty + "px, 0) scale(" + stage._lb.scale + ")";
        }

        stage.addEventListener("touchstart", function (e) {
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
          e.preventDefault();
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
            if (Math.hypot(dx, dy) > 10) {
              moved = true;
            }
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
                  img.style.transition = "none";
                  img.style.transform = "translate3d(" + effDx + "px, 0px, 0) scale(1)";
                  img.style.opacity = "1";
                } else if (isSwipingDownClose) {
                  img.style.transition = "none";
                  img.style.transform = "translate3d(0px, " + dy + "px, 0) scale(1)";
                  img.style.opacity = String(Math.max(0.3, 1 - (Math.abs(dy) / (stage.clientHeight || 500)) * 0.7));
                }
              } else {
                if (Math.abs(dx) > Math.abs(dy) * 1.25 && Math.abs(dx) > 14) {
                  isSwipingClose = true;
                }
                if (isSwipingClose) {
                  img.style.transition = "none";
                  img.style.transform = "translate3d(" + dx + "px, 0px, 0) scale(1)";
                  const absDx = Math.abs(dx);
                  const op = Math.max(0.3, 1 - (absDx / (stage.clientWidth || 400)) * 0.7);
                  img.style.opacity = op;
                }
              }
            }
          }
        }, { passive: false });

        stage.addEventListener("touchend", function (e) {
          lastTouchEndTime = Date.now();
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
                applyImgTransform(true);
                img.style.opacity = "1";
              }
            } else {
              applyImgTransform(true);
              img.style.opacity = "1";
            }
          } else if (isSwipingDownClose) {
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
          } else if (isSwipingClose) {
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
            if (e.target === stage) {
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
        }, { passive: false });

        stage.addEventListener("touchcancel", function () {
          lastTouchEndTime = Date.now();
          mode = "none";
          applyImgTransform(true);
          img.style.opacity = "1";
        }, { passive: false });

        stage.addEventListener("wheel", function (e) {
          e.preventDefault();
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
          img.style.cursor = isZoomedScale(stage._lb.scale) ? "grab" : "";
          applyImgTransform(false);
        }, { passive: false });

        let mousePanning = false;
        let mouseMoved = false;
        let mouseDownX = 0;
        let mouseDownY = 0;
        let mouseStartTx = 0;
        let mouseStartTy = 0;
        let suppressStageClick = false;

        img.addEventListener("dragstart", function (e) {
          e.preventDefault();
        });

        stage.addEventListener("mousedown", function (e) {
          suppressStageClick = false;
          if (e.button !== 0) return;
          if (Date.now() - lastTouchEndTime < 450) return;
          if (!isZoomedScale(stage._lb.scale)) return;
          if (e.target !== img && e.target !== stage) return;
          e.preventDefault();
          mousePanning = true;
          mouseMoved = false;
          mouseDownX = e.clientX;
          mouseDownY = e.clientY;
          mouseStartTx = stage._lb.tx;
          mouseStartTy = stage._lb.ty;
          img.style.cursor = "grabbing";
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
          img.style.cursor = isZoomedScale(stage._lb.scale) ? "grab" : "";
          if (mouseMoved) suppressStageClick = true;
        }
        window.addEventListener("mouseup", endMousePan);
        window.addEventListener("blur", endMousePan);

        img.addEventListener("dblclick", function (e) {
          e.preventDefault();
          closeModalFn("lightbox-modal");
        });

        stage.addEventListener("click", function (e) {
          if (suppressStageClick) {
            suppressStageClick = false;
            return;
          }
          if (Date.now() - lastTouchEndTime < 450) return;
          if (e.target === stage) {
            closeModalFn("lightbox-modal");
          }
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
    }

    const guideHandle = document.getElementById("lb-guide-handle");
    const guidePanel = document.getElementById("lightbox-guide-panel");
    const guideEl = document.getElementById("lightbox-img-guide");

    if (guidePanel) {
      guidePanel.classList.remove("collapsed");
    }
    if (guideEl) {
      guideEl.style.display = "";
    }

    if (stage && typeof stage._syncLightboxTopBar === "function") {
      stage._syncLightboxTopBar(stage._lbGallery);
    }

    const activeGuide = imgGuide || (p ? splitImgGuideFn(p.text).guide : "");
    const cleanGuide = String(activeGuide || "")
      .replace(/^\s*(?:🖼️\s*)?\*{0,2}(?:這張原文怎麼看|原文圖表導讀|原文圖說|圖表導讀|圖說)\s*[:：]?\*{0,2}\s*/, "")
      .trim();
    if (guidePanel && guideEl) {
      if (cleanGuide) {
        guideEl.innerHTML = renderHighlightTextFn(cleanGuide);
        guidePanel.style.display = "";
      } else {
        guideEl.innerHTML = "";
        guidePanel.style.display = "none";
      }
    }

    if (guideHandle && guidePanel && !guideHandle._v118Bound) {
      let startY = 0;
      let startX = 0;
      let pDown = false;
      let pMoved = false;

      guideHandle.addEventListener("pointerdown", function (e) {
        e.stopPropagation();
        startY = e.clientY;
        startX = e.clientX;
        pDown = true;
        pMoved = false;
        try { guideHandle.setPointerCapture(e.pointerId); } catch (err) {}
      });

      guideHandle.addEventListener("pointermove", function (e) {
        if (!pDown) return;
        e.stopPropagation();
        const dy = e.clientY - startY;
        const dx = e.clientX - startX;
        if (Math.hypot(dx, dy) > 8) {
          pMoved = true;
        }
      });

      const handlePointerEnd = function (e) {
        if (!pDown) return;
        e.stopPropagation();
        pDown = false;
        const dy = e.clientY - startY;
        const dx = e.clientX - startX;
        try { guideHandle.releasePointerCapture(e.pointerId); } catch (err) {}

        if (!pMoved || Math.hypot(dx, dy) <= 8) {
          guidePanel.classList.toggle("collapsed");
        } else if (dy > 20) {
          guidePanel.classList.add("collapsed");
        } else if (dy < -20) {
          guidePanel.classList.remove("collapsed");
        }
      };

      guideHandle.addEventListener("pointerup", handlePointerEnd);
      guideHandle.addEventListener("pointercancel", handlePointerEnd);
      guideHandle._v118Bound = true;
    }

    openModalFn("lightbox-modal");
  }

  function toggleLightboxGuide() {
    const guideEl = document.getElementById("lightbox-img-guide");
    if (!guideEl) return;
    const isHidden = guideEl.style.display === "none";
    guideEl.style.display = isHidden ? "block" : "none";
  }

  XS.lightbox = {
    clampPanValue: clampPanValue,
    isZoomedScale: isZoomedScale,
    openLightbox: openLightbox,
    toggleLightboxGuide: toggleLightboxGuide,
  };
})(globalThis);
