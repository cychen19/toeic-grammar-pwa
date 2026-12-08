(() => {
  "use strict";

  // =========================================================================
  // 1. Storage Constants (Strict Domain Isolation Prefix)
  // =========================================================================
  const STORAGE_PREFIX = "toeic_grammar_v1_";
  const STORAGE_KEYS = {
    PROGRESS: STORAGE_PREFIX + "progress",
    MISTAKES: STORAGE_PREFIX + "mistakes"
  };

  // =========================================================================
  // 2. Application State
  // =========================================================================
  const state = {
    catalog: null,              // Loaded from ./data/index.json
    unitCache: {},              // { [unitId]: unitJson }
    activeTab: "units",         // "units" | "mistakes" | "settings"
    view: "tab",                // "tab" | "lesson" | "quiz" | "summary"
    currentUnitId: null,
    lessonIndex: 0,
    quiz: null,                 // { mode: "unit"|"mistakes", unitId, title, questions: [{...q, _unitId, _unitTitle}], index, selectedKey, results: [] }
    progress: loadProgress(),
    mistakes: loadMistakes(),
    swStatus: "檢查中…",
    isOnline: navigator.onLine,
    exportPreview: ""
  };

  // DOM References
  const dom = {
    app: document.getElementById("app"),
    headerLeft: document.getElementById("header-left"),
    headerTitle: document.getElementById("header-title"),
    headerRight: document.getElementById("header-right"),
    headerProgressWrap: document.getElementById("header-progress-wrap"),
    headerProgressBar: document.getElementById("header-progress-bar"),
    main: document.getElementById("main-content"),
    stickyFooter: document.getElementById("sticky-footer"),
    bottomNav: document.getElementById("bottom-nav"),
    mistakesBadge: document.getElementById("mistakes-badge"),
    toast: document.getElementById("toast")
  };

  let toastTimer = null;

  // =========================================================================
  // 3. Storage Helpers
  // =========================================================================
  function defaultProgress() {
    return { units: {} };
  }

  function loadProgress() {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.PROGRESS);
      if (!raw) return defaultProgress();
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && parsed.units && typeof parsed.units === "object") {
        return parsed;
      }
    } catch (_) {
      // Fallback to default on corrupted JSON
    }
    return defaultProgress();
  }

  function saveProgress() {
    try {
      localStorage.setItem(STORAGE_KEYS.PROGRESS, JSON.stringify(state.progress));
    } catch (_) {
      showToast("無法寫入本機儲存空間，請檢查瀏覽器設定");
    }
  }

  function loadMistakes() {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.MISTAKES);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed;
      }
    } catch (_) {
      // Fallback to empty
    }
    return {};
  }

  function saveMistakes() {
    try {
      localStorage.setItem(STORAGE_KEYS.MISTAKES, JSON.stringify(state.mistakes));
    } catch (_) {
      showToast("無法寫入本機儲存空間，請檢查瀏覽器設定");
    }
    updateMistakesBadge();
  }

  function ensureUnitProgress(unitId) {
    if (!state.progress.units[unitId]) {
      state.progress.units[unitId] = {
        lessonCompleted: false,
        questions: {},
        completedAt: null
      };
    }
    if (!state.progress.units[unitId].questions) {
      state.progress.units[unitId].questions = {};
    }
    return state.progress.units[unitId];
  }

  function recordAnswer(unitId, questionId, selectedKey, isCorrect) {
    const unitProg = ensureUnitProgress(unitId);
    const existing = unitProg.questions[questionId] || {
      attempts: 0,
      correctCount: 0,
      lastCorrect: false,
      lastAnswer: null,
      updatedAt: null
    };

    existing.attempts += 1;
    if (isCorrect) {
      existing.correctCount += 1;
    }
    existing.lastCorrect = isCorrect;
    existing.lastAnswer = selectedKey;
    existing.updatedAt = new Date().toISOString();
    unitProg.questions[questionId] = existing;

    const unitData = state.unitCache[unitId];
    if (unitData && Array.isArray(unitData.questions)) {
      const answeredCount = Object.keys(unitProg.questions).length;
      if (answeredCount >= unitData.questions.length && !unitProg.completedAt) {
        unitProg.completedAt = new Date().toISOString();
      }
    }
    saveProgress();

    if (!isCorrect) {
      const m = state.mistakes[questionId] || {
        questionId,
        unitId,
        wrongCount: 0,
        lastWrongChoice: selectedKey,
        lastWrongAt: null
      };
      m.unitId = unitId;
      m.wrongCount += 1;
      m.lastWrongChoice = selectedKey;
      m.lastWrongAt = new Date().toISOString();
      state.mistakes[questionId] = m;
      saveMistakes();
    }
  }

  function removeMistake(questionId) {
    if (state.mistakes[questionId]) {
      delete state.mistakes[questionId];
      saveMistakes();
      return true;
    }
    return false;
  }

  function clearAppStorageOnly() {
    const keysToRemove = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (key && key.startsWith(STORAGE_PREFIX)) {
        keysToRemove.push(key);
      }
    }
    keysToRemove.forEach((key) => localStorage.removeItem(key));
    state.progress = defaultProgress();
    state.mistakes = {};
    state.exportPreview = "";
    updateMistakesBadge();
  }

  // =========================================================================
  // 4. Data Loading
  // =========================================================================
  async function loadCatalog() {
    const resp = await fetch("./data/index.json");
    if (!resp.ok) {
      throw new Error("無法載入課程清單 (data/index.json)");
    }
    state.catalog = await resp.json();
    return state.catalog;
  }

  async function loadUnitData(unitId) {
    if (state.unitCache[unitId]) {
      return state.unitCache[unitId];
    }
    const unitMeta = (state.catalog?.units || []).find((u) => u.unitId === unitId);
    const fileUrl = unitMeta?.file || `./data/${unitId}.json`;
    const resp = await fetch(fileUrl);
    if (!resp.ok) {
      throw new Error(`無法載入單元資料 (${fileUrl})`);
    }
    const data = await resp.json();
    state.unitCache[unitId] = data;
    return data;
  }

  async function preloadAllUnits() {
    const units = state.catalog?.units || [];
    await Promise.allSettled(units.map((u) => loadUnitData(u.unitId)));
  }

  // =========================================================================
  // 5. Statistics Helpers
  // =========================================================================
  function getUnitStats(unitMeta) {
    const unitProg = state.progress.units[unitMeta.unitId];
    const cached = state.unitCache[unitMeta.unitId];
    const totalQuestions = cached?.questions?.length ?? unitMeta.questionCount ?? 0;

    if (!unitProg || !unitProg.questions) {
      return {
        totalQuestions,
        answeredUnique: 0,
        totalAttempts: 0,
        totalCorrect: 0,
        accuracy: null,
        progressPct: 0,
        status: "未開始"
      };
    }

    const qEntries = Object.values(unitProg.questions);
    const answeredUnique = qEntries.length;
    let totalAttempts = 0;
    let totalCorrect = 0;
    qEntries.forEach((entry) => {
      totalAttempts += entry.attempts || 0;
      totalCorrect += entry.correctCount || 0;
    });

    const accuracy = totalAttempts > 0 ? Math.round((totalCorrect / totalAttempts) * 100) : null;
    const progressPct = totalQuestions > 0
      ? Math.min(100, Math.round((answeredUnique / totalQuestions) * 100))
      : 0;

    let status = "未開始";
    if (totalQuestions > 0 && answeredUnique >= totalQuestions) {
      status = "已完成";
    } else if (answeredUnique > 0 || unitProg.lessonCompleted) {
      status = "學習中";
    }

    return {
      totalQuestions,
      answeredUnique,
      totalAttempts,
      totalCorrect,
      accuracy,
      progressPct,
      status
    };
  }

  function getOverallStats() {
    const units = state.catalog?.units || [];
    let totalQuestions = 0;
    let answeredUnique = 0;
    let totalAttempts = 0;
    let totalCorrect = 0;
    let completedUnits = 0;

    units.forEach((u) => {
      const s = getUnitStats(u);
      totalQuestions += s.totalQuestions;
      answeredUnique += s.answeredUnique;
      totalAttempts += s.totalAttempts;
      totalCorrect += s.totalCorrect;
      if (s.status === "已完成") completedUnits += 1;
    });

    const accuracy = totalAttempts > 0 ? Math.round((totalCorrect / totalAttempts) * 100) : null;
    const mistakeCount = Object.keys(state.mistakes).length;

    return {
      totalUnits: units.length,
      completedUnits,
      totalQuestions,
      answeredUnique,
      totalAttempts,
      totalCorrect,
      accuracy,
      mistakeCount
    };
  }

  // =========================================================================
  // 6. Utilities (Escaping, Toast, Clipboard)
  // =========================================================================
  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function showToast(message) {
    dom.toast.textContent = message;
    dom.toast.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      dom.toast.classList.remove("show");
    }, 2200);
  }

  async function copyToClipboard(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch (_) {
        // Fall through to execCommand fallback (important for iOS Safari edge cases)
      }
    }

    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.top = "-9999px";
    textarea.style.left = "-9999px";
    document.body.appendChild(textarea);

    const isIOS = /ipad|iphone|ipod/i.test(navigator.userAgent);
    if (isIOS) {
      const range = document.createRange();
      range.selectNodeContents(textarea);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      textarea.setSelectionRange(0, text.length);
    } else {
      textarea.select();
    }

    let success = false;
    try {
      success = document.execCommand("copy");
    } catch (_) {
      success = false;
    }
    document.body.removeChild(textarea);
    return success;
  }

  function buildAskAiPrompt(questionObj, selectedKey) {
    const optionsLines = (questionObj.options || [])
      .map((opt) => `(${opt.key}) ${opt.text}`)
      .join("\n");

    const selectedOpt = (questionObj.options || []).find((o) => o.key === selectedKey);
    const correctOpt = (questionObj.options || []).find((o) => o.key === questionObj.answer);
    const isCorrect = selectedKey === questionObj.answer;

    const myChoiceLine = isCorrect
      ? `我選的答案：(${selectedKey}) ${selectedOpt ? selectedOpt.text : ""}（這題答對了，但想更深入了解文法細節）`
      : `我選的錯誤答案：(${selectedKey}) ${selectedOpt ? selectedOpt.text : ""}\n正確答案：(${questionObj.answer}) ${correctOpt ? correctOpt.text : ""}`;

    return [
      "我正在練習多益 Part 5 文法題，請用簡單白話幫我詳細講解這題：",
      "",
      "【題目】",
      questionObj.question,
      "",
      "【四個選項】",
      optionsLines,
      "",
      myChoiceLine,
      "",
      "請幫我說明：",
      "1. 為什麼我選的答案對/不對？",
      "2. 空格前後有哪些關鍵線索可以快速判斷詞性或文法？",
      "3. 請再舉 1 個類似的多益高頻例句幫助記憶。"
    ].join("\n");
  }

  function updateMistakesBadge() {
    const count = Object.keys(state.mistakes).length;
    if (count > 0) {
      dom.mistakesBadge.textContent = count > 99 ? "99+" : String(count);
      dom.mistakesBadge.classList.remove("hidden");
    } else {
      dom.mistakesBadge.classList.add("hidden");
    }
  }

  function setFooterVisibility(showStickyFooter) {
    if (showStickyFooter) {
      dom.stickyFooter.classList.remove("hidden");
      dom.bottomNav.classList.add("hidden");
      dom.app.classList.add("has-sticky-footer");
    } else {
      dom.stickyFooter.classList.add("hidden");
      dom.stickyFooter.innerHTML = "";
      dom.bottomNav.classList.remove("hidden");
      dom.app.classList.remove("has-sticky-footer");
    }
  }

  function setHeader({ title, leftHtml = "", rightHtml = "", progressPct = null }) {
    dom.headerTitle.textContent = title;
    dom.headerLeft.innerHTML = leftHtml;
    dom.headerRight.innerHTML = rightHtml;

    if (typeof progressPct === "number") {
      dom.headerProgressWrap.classList.remove("hidden");
      dom.headerProgressBar.style.width = `${Math.max(0, Math.min(100, progressPct))}%`;
    } else {
      dom.headerProgressWrap.classList.add("hidden");
    }
  }

  function syncBottomNav() {
    const buttons = dom.bottomNav.querySelectorAll(".nav-btn");
    buttons.forEach((btn) => {
      const isActive = btn.dataset.tab === state.activeTab;
      btn.classList.toggle("active", isActive);
      if (isActive) {
        btn.setAttribute("aria-current", "page");
      } else {
        btn.removeAttribute("aria-current");
      }
    });
  }

  function scrollToTop() {
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  // =========================================================================
  // 7. Navigation Actions
  // =========================================================================
  function switchTab(tabName) {
    state.activeTab = tabName;
    state.view = "tab";
    state.quiz = null;
    syncBottomNav();
    render();
    scrollToTop();
  }

  async function openUnit(unitId) {
    try {
      dom.main.innerHTML = `
        <div class="loading-state">
          <div class="spinner" aria-hidden="true"></div>
          <p>載入單元內容中…</p>
        </div>`;
      const unitData = await loadUnitData(unitId);
      state.currentUnitId = unitId;
      state.lessonIndex = 0;

      if (Array.isArray(unitData.lessonCards) && unitData.lessonCards.length > 0) {
        state.view = "lesson";
      } else {
        startUnitQuiz(unitId);
        return;
      }
      render();
      scrollToTop();
    } catch (err) {
      showToast(err.message || "載入單元失敗");
      switchTab("units");
    }
  }

  function startUnitQuiz(unitId) {
    const unitData = state.unitCache[unitId];
    if (!unitData || !Array.isArray(unitData.questions) || unitData.questions.length === 0) {
      showToast("此單元目前沒有測驗題目");
      return;
    }

    const unitProg = ensureUnitProgress(unitId);
    unitProg.lessonCompleted = true;
    saveProgress();

    state.currentUnitId = unitId;
    state.view = "quiz";
    state.quiz = {
      mode: "unit",
      unitId,
      title: unitData.title,
      questions: unitData.questions.map((q) => ({
        ...q,
        _unitId: unitId,
        _unitTitle: unitData.title
      })),
      index: 0,
      selectedKey: null,
      results: []
    };
    render();
    scrollToTop();
  }

  async function startMistakesQuiz(startQuestionId = null) {
    await preloadAllUnits();

    const mistakeEntries = Object.values(state.mistakes).sort(
      (a, b) => (b.wrongCount || 0) - (a.wrongCount || 0)
    );

    const questions = [];
    mistakeEntries.forEach((m) => {
      const unitData = state.unitCache[m.unitId];
      if (!unitData || !Array.isArray(unitData.questions)) return;
      const found = unitData.questions.find((q) => q.id === m.questionId);
      if (found) {
        questions.push({
          ...found,
          _unitId: m.unitId,
          _unitTitle: unitData.title
        });
      }
    });

    if (questions.length === 0) {
      showToast("目前沒有可練習的錯題");
      return;
    }

    let ordered = questions;
    if (startQuestionId) {
      const idx = questions.findIndex((q) => q.id === startQuestionId);
      if (idx > 0) {
        ordered = [questions[idx], ...questions.slice(0, idx), ...questions.slice(idx + 1)];
      }
    }

    state.activeTab = "mistakes";
    state.view = "quiz";
    state.quiz = {
      mode: "mistakes",
      unitId: null,
      title: "錯題專刷模式",
      questions: ordered,
      index: 0,
      selectedKey: null,
      results: []
    };
    render();
    scrollToTop();
  }

  // =========================================================================
  // 8. View Renderers
  // =========================================================================
  function render() {
    updateMistakesBadge();

    if (state.view === "lesson") {
      renderLessonView();
      return;
    }
    if (state.view === "quiz") {
      renderQuizView();
      return;
    }
    if (state.view === "summary") {
      renderSummaryView();
      return;
    }

    setFooterVisibility(false);
    if (state.activeTab === "units") {
      renderUnitsTab();
    } else if (state.activeTab === "mistakes") {
      renderMistakesTab();
    } else {
      renderSettingsTab();
    }
  }

  // ---- Tab 1: Units List ----
  function renderUnitsTab() {
    const appTitle = state.catalog?.appTitle || "多益文法微課程";
    setHeader({ title: appTitle });

    const units = state.catalog?.units || [];
    const overall = getOverallStats();

    const accuracyText = overall.accuracy !== null ? `${overall.accuracy}%` : "--";

    const heroHtml = `
      <section class="hero-card">
        <div class="hero-top">
          <div>
            <div class="hero-eyebrow">TOEIC Part 5 先教再測</div>
            <h2 class="hero-title">3 分鐘速懂，立刻實戰秒殺</h2>
          </div>
        </div>
        <div class="hero-stats">
          <div class="hero-stat">
            <span class="hero-stat-val">${overall.completedUnits}/${overall.totalUnits}</span>
            <span class="hero-stat-lbl">完成單元</span>
          </div>
          <div class="hero-stat">
            <span class="hero-stat-val">${accuracyText}</span>
            <span class="hero-stat-lbl">平均正確率</span>
          </div>
          <div class="hero-stat">
            <span class="hero-stat-val">${overall.mistakeCount}</span>
            <span class="hero-stat-lbl">待刷錯題</span>
          </div>
        </div>
      </section>
    `;

    const unitCardsHtml = units
      .map((u) => {
        const stats = getUnitStats(u);
        const statusClass =
          stats.status === "已完成"
            ? "pill-success"
            : stats.status === "學習中"
            ? "pill-navy"
            : "pill-muted";
        const accLabel = stats.accuracy !== null ? `正確率 ${stats.accuracy}%` : "尚未作答";
        const lessonCount = u.lessonCount ? `${u.lessonCount} 張教學卡` : "微課程教學";

        return `
          <button type="button" class="unit-card" data-action="open-unit" data-unit-id="${escapeHtml(u.unitId)}">
            <div class="unit-card-top">
              <span class="pill pill-navy">${escapeHtml(u.tag || `單元 ${u.order || ""}`)}</span>
              <span class="pill ${statusClass}">${escapeHtml(stats.status)}</span>
            </div>
            <h3 class="unit-title">${escapeHtml(u.title)}</h3>
            <p class="unit-subtitle">${escapeHtml(u.subtitle || "")}</p>
            <div class="unit-meta-row">
              <span>${escapeHtml(lessonCount)} · ${stats.answeredUnique}/${stats.totalQuestions} 題</span>
              <span>${escapeHtml(accLabel)}</span>
            </div>
            <div class="progress-track">
              <div class="progress-fill ${stats.status === "已完成" ? "done" : ""}" style="width: ${stats.progressPct}%"></div>
            </div>
          </button>
        `;
      })
      .join("");

    dom.main.innerHTML = `
      ${heroHtml}
      <div class="section-heading">全部單元</div>
      ${unitCardsHtml || `<div class="empty-state"><p>尚未設定任何課程單元</p></div>`}
    `;
  }

  // ---- Lesson Cards View ----
  function renderLessonView() {
    const unitData = state.unitCache[state.currentUnitId];
    if (!unitData) {
      switchTab("units");
      return;
    }

    const cards = unitData.lessonCards || [];
    const idx = Math.max(0, Math.min(state.lessonIndex, cards.length - 1));
    state.lessonIndex = idx;
    const card = cards[idx];
    const isLast = idx === cards.length - 1;
    const progressPct = cards.length > 0 ? ((idx + 1) / cards.length) * 100 : 100;

    setHeader({
      title: "微課程教學",
      leftHtml: `<button type="button" class="header-btn" data-action="back-to-units">‹ 返回</button>`,
      rightHtml: `<button type="button" class="header-btn header-btn-subtle" data-action="skip-lesson">略過教學直接測驗</button>`,
      progressPct
    });

    const dotsHtml = cards
      .map((_, i) => `<span class="lesson-dot ${i === idx ? "active" : ""}"></span>`)
      .join("");

    const bulletsHtml = (card.bullets || [])
      .map((b) => `<li>${escapeHtml(b)}</li>`)
      .join("");

    const tipHtml = card.tip
      ? `<div class="lesson-tip"><span class="lesson-tip-icon" aria-hidden="true">💡</span><div>${escapeHtml(card.tip)}</div></div>`
      : "";

    dom.main.innerHTML = `
      <div class="lesson-meta-bar">
        <span class="lesson-step-text">${escapeHtml(unitData.title)}</span>
        <div class="lesson-dots" aria-label="第 ${idx + 1} 張，共 ${cards.length} 張">${dotsHtml}</div>
      </div>

      <article id="lesson-card-surface" class="lesson-card">
        <h2 class="lesson-card-title">${escapeHtml(card.cardTitle)}</h2>
        <p class="lesson-card-body">${escapeHtml(card.body || "")}</p>
        ${bulletsHtml ? `<ul class="lesson-bullets">${bulletsHtml}</ul>` : ""}
        ${tipHtml}
      </article>

      <p class="swipe-hint">第 ${idx + 1} / ${cards.length} 張 · 可左右滑動或點擊下方按鈕切換</p>
    `;

    setFooterVisibility(true);
    if (isLast) {
      dom.stickyFooter.innerHTML = `
        ${idx > 0 ? `<button type="button" class="btn btn-outline" data-action="lesson-prev">上一張</button>` : ""}
        <button type="button" class="btn btn-primary btn-flex" data-action="start-quiz">我懂了，開始實戰測驗</button>
      `;
    } else {
      dom.stickyFooter.innerHTML = `
        <button type="button" class="btn btn-outline" data-action="lesson-prev" ${idx === 0 ? "disabled" : ""}>上一張</button>
        <button type="button" class="btn btn-primary btn-flex" data-action="lesson-next">下一張 →</button>
      `;
    }

    bindLessonSwipe();
  }

  function bindLessonSwipe() {
    const surface = document.getElementById("lesson-card-surface");
    if (!surface) return;

    let startX = 0;
    let startY = 0;

    surface.addEventListener(
      "touchstart",
      (e) => {
        if (e.touches.length !== 1) return;
        startX = e.touches[0].clientX;
        startY = e.touches[0].clientY;
      },
      { passive: true }
    );

    surface.addEventListener(
      "touchend",
      (e) => {
        if (e.changedTouches.length !== 1) return;
        const dx = e.changedTouches[0].clientX - startX;
        const dy = e.changedTouches[0].clientY - startY;
        if (Math.abs(dx) < 48 || Math.abs(dx) < Math.abs(dy) * 1.3) return;

        const unitData = state.unitCache[state.currentUnitId];
        const total = unitData?.lessonCards?.length || 0;
        if (dx < 0 && state.lessonIndex < total - 1) {
          state.lessonIndex += 1;
          renderLessonView();
        } else if (dx > 0 && state.lessonIndex > 0) {
          state.lessonIndex -= 1;
          renderLessonView();
        }
      },
      { passive: true }
    );
  }

  // ---- Quiz View (Unit Quiz & Mistakes Review) ----
  function renderPlainSentence(sentence) {
    const escaped = escapeHtml(sentence);
    return escaped.replace(/_{3,}/g, `<span class="blank-slot" aria-label="空格">______</span>`);
  }

  function renderHighlightedSentence(questionObj) {
    const segments = questionObj.highlightedSegments;
    if (!Array.isArray(segments) || segments.length === 0) {
      const correctOpt = (questionObj.options || []).find((o) => o.key === questionObj.answer);
      const filled = escapeHtml(questionObj.question).replace(
        /_{3,}/g,
        `<span class="hl-token hl-answer"><span class="hl-word">${escapeHtml(correctOpt ? correctOpt.text : questionObj.answer)}</span><span class="hl-label">正確答案</span></span>`
      );
      return filled;
    }

    return segments
      .map((seg) => {
        if (seg.type === "clue") {
          return `<span class="hl-token hl-clue"><span class="hl-word">${escapeHtml(seg.text)}</span>${seg.label ? `<span class="hl-label">${escapeHtml(seg.label)}</span>` : ""}</span>`;
        }
        if (seg.type === "answer") {
          return `<span class="hl-token hl-answer"><span class="hl-word">${escapeHtml(seg.text)}</span>${seg.label ? `<span class="hl-label">${escapeHtml(seg.label)}</span>` : ""}</span>`;
        }
        return escapeHtml(seg.text);
      })
      .join("");
  }

  function renderQuizView() {
    const quiz = state.quiz;
    if (!quiz) {
      switchTab(state.activeTab);
      return;
    }

    const q = quiz.questions[quiz.index];
    const total = quiz.questions.length;
    const answered = quiz.selectedKey !== null;
    const isCorrect = answered && quiz.selectedKey === q.answer;
    const progressPct = ((quiz.index + (answered ? 1 : 0)) / total) * 100;

    const backAction = quiz.mode === "mistakes" ? "back-to-mistakes" : "back-to-units";
    const rightBtn =
      quiz.mode === "unit"
        ? `<button type="button" class="header-btn header-btn-subtle" data-action="review-lesson">看教學</button>`
        : `<span class="pill pill-danger">錯題專刷</span>`;

    setHeader({
      title: quiz.mode === "mistakes" ? "錯題複習" : "實戰測驗",
      leftHtml: `<button type="button" class="header-btn" data-action="${backAction}">‹ 退出</button>`,
      rightHtml: rightBtn,
      progressPct
    });

    const mistakeInfo = state.mistakes[q.id];
    const wrongCountPill =
      mistakeInfo && mistakeInfo.wrongCount > 0
        ? `<span class="pill pill-danger">累計答錯 ${mistakeInfo.wrongCount} 次</span>`
        : "";

    let sentenceBlockHtml = "";
    if (!answered) {
      sentenceBlockHtml = `
        <div class="question-card">
          <div class="question-label-row">
            <span class="question-tag">Part 5 單句填空</span>
            ${wrongCountPill}
          </div>
          <p class="sentence-plain">${renderPlainSentence(q.question)}</p>
        </div>
      `;
    } else {
      sentenceBlockHtml = `
        <div class="result-banner ${isCorrect ? "correct" : "wrong"}">
          <span>${isCorrect ? "✅ 答對了！秒殺成功" : "❌ 答錯了，已自動收錄至錯題本"}</span>
          <span>正解 (${escapeHtml(q.answer)})</span>
        </div>

        <div class="question-card">
          <div class="question-label-row">
            <span class="question-tag">線索色塊高亮解析</span>
            ${wrongCountPill}
          </div>
          <div class="highlight-legend">
            <span class="legend-item"><span class="legend-swatch clue"></span>關鍵線索</span>
            <span class="legend-item"><span class="legend-swatch answer"></span>正確答案位置</span>
          </div>
          <p class="sentence-highlighted">${renderHighlightedSentence(q)}</p>
          ${q.translation ? `<p class="sentence-translation">翻譯：${escapeHtml(q.translation)}</p>` : ""}
        </div>
      `;
    }

    let bodyBelowSentenceHtml = "";
    if (!answered) {
      const optionsHtml = (q.options || [])
        .map(
          (opt) => `
          <button type="button" class="option-btn" data-action="choose-option" data-key="${escapeHtml(opt.key)}">
            <span class="option-key">${escapeHtml(opt.key)}</span>
            <span class="option-text">${escapeHtml(opt.text)}</span>
          </button>
        `
        )
        .join("");

      bodyBelowSentenceHtml = `<div class="options-list">${optionsHtml}</div>`;
    } else {
      const optionsExplainHtml = (q.options || [])
        .map((opt) => {
          const isOptCorrect = opt.key === q.answer;
          const isUserWrong = opt.key === quiz.selectedKey && !isOptCorrect;
          const cls = isOptCorrect ? "is-correct" : isUserWrong ? "is-user-wrong" : "";
          const statusTag = isOptCorrect
            ? `<span class="status-tag correct">✓ 正解</span>`
            : isUserWrong
            ? `<span class="status-tag wrong">✗ 你選了這項</span>`
            : "";

          return `
            <div class="option-explain-item ${cls}">
              <div class="option-explain-head">
                <span class="option-explain-key">${escapeHtml(opt.key)}</span>
                <span class="option-explain-word">${escapeHtml(opt.text)}</span>
                <span class="pos-badge">${escapeHtml(opt.pos || "")}</span>
                ${statusTag}
              </div>
              <p class="option-explain-body">${escapeHtml(opt.explain || "")}</p>
            </div>
          `;
        })
        .join("");

      const showRemoveMistakeBtn = quiz.mode === "mistakes" && isCorrect;
      const stillInMistakes = Boolean(state.mistakes[q.id]);

      const removeMistakeHtml = showRemoveMistakeBtn
        ? stillInMistakes
          ? `<button type="button" class="btn btn-success btn-full" data-action="remove-mistake" data-qid="${escapeHtml(q.id)}">✓ 移出錯題本</button>`
          : `<button type="button" class="btn btn-outline btn-full" disabled>✓ 已移出錯題本</button>`
        : "";

      bodyBelowSentenceHtml = `
        <section class="explain-section">
          ${
            q.takeaway
              ? `<div class="takeaway-card">
                  <div class="takeaway-heading">🎯 一句話秒殺口訣</div>
                  <p class="takeaway-text">${escapeHtml(q.takeaway)}</p>
                </div>`
              : ""
          }

          <div class="section-heading">四個選項詞性與解析</div>
          <div class="option-explain-list">
            ${optionsExplainHtml}
          </div>

          <div class="post-answer-tools">
            ${removeMistakeHtml}
            <button type="button" id="copy-ai-btn" class="btn copy-ai-btn btn-full" data-action="copy-ask-ai">
              📋 複製這題去問 AI
            </button>
          </div>
        </section>
      `;
    }

    dom.main.innerHTML = `
      <div class="quiz-top-meta">
        <span class="quiz-counter">第 ${quiz.index + 1} / ${total} 題</span>
        <span class="mistake-unit">${escapeHtml(q._unitTitle || "")}</span>
      </div>
      ${sentenceBlockHtml}
      ${bodyBelowSentenceHtml}
    `;

    if (answered) {
      setFooterVisibility(true);
      const isLast = quiz.index === total - 1;
      dom.stickyFooter.innerHTML = `
        <button type="button" class="btn btn-primary btn-full" data-action="quiz-next">
          ${isLast ? "查看測驗結果" : "下一題 →"}
        </button>
      `;
    } else {
      setFooterVisibility(false);
    }
  }

  // ---- Quiz Summary View ----
  function renderSummaryView() {
    const quiz = state.quiz;
    if (!quiz) {
      switchTab(state.activeTab);
      return;
    }

    const total = quiz.results.length;
    const correctCount = quiz.results.filter((r) => r.isCorrect).length;
    const pct = total > 0 ? Math.round((correctCount / total) * 100) : 0;
    const isPerfect = total > 0 && correctCount === total;
    const wrongInSession = total - correctCount;

    setHeader({
      title: quiz.mode === "mistakes" ? "錯題複習完成" : "單元測驗結果",
      leftHtml: `<button type="button" class="header-btn" data-action="${quiz.mode === "mistakes" ? "back-to-mistakes" : "back-to-units"}">‹ 返回</button>`
    });

    setFooterVisibility(false);

    const headline = isPerfect
      ? "太強了！全部秒殺過關 🎉"
      : pct >= 60
      ? "表現不錯！再刷一下錯題就穩了 💪"
      : "剛上手很正常，看過線索解析會越做越快！";

    const extraBtn =
      quiz.mode === "unit"
        ? `<button type="button" class="btn btn-secondary btn-full" data-action="open-unit" data-unit-id="${escapeHtml(quiz.unitId)}">重看教學卡片</button>
           <button type="button" class="btn btn-outline btn-full" data-action="retry-unit-quiz">再測一次本單元</button>`
        : Object.keys(state.mistakes).length > 0
        ? `<button type="button" class="btn btn-primary btn-full" data-action="start-mistakes-quiz">繼續專刷剩餘錯題</button>`
        : "";

    const goMistakesBtn =
      quiz.mode === "unit" && wrongInSession > 0
        ? `<button type="button" class="btn btn-primary btn-full" data-action="go-mistakes-tab">前往錯題複習（${Object.keys(state.mistakes).length} 題）</button>`
        : "";

    dom.main.innerHTML = `
      <section class="card summary-card">
        <div class="summary-score-ring ${isPerfect ? "perfect" : ""}">
          <span class="summary-pct">${pct}%</span>
          <span class="summary-frac">${correctCount} / ${total} 題</span>
        </div>
        <h2 style="margin: 0 0 6px; font-size: 1.18rem;">${escapeHtml(headline)}</h2>
        <p style="margin: 0; font-size: 0.9rem; color: var(--text-secondary);">
          ${escapeHtml(quiz.title)}
        </p>

        <div class="summary-actions">
          ${goMistakesBtn}
          ${extraBtn}
          <button type="button" class="btn ${goMistakesBtn ? "btn-outline" : "btn-primary"} btn-full" data-action="${quiz.mode === "mistakes" ? "back-to-mistakes" : "back-to-units"}">
            ${quiz.mode === "mistakes" ? "返回錯題清單" : "返回單元課程"}
          </button>
        </div>
      </section>
    `;
  }

  // ---- Tab 2: Mistakes Review ----
  async function renderMistakesTab() {
    setHeader({ title: "錯題複習" });

    const mistakeList = Object.values(state.mistakes).sort(
      (a, b) => (b.wrongCount || 0) - (a.wrongCount || 0)
    );

    if (mistakeList.length === 0) {
      dom.main.innerHTML = `
        <div class="empty-state">
          <div class="empty-icon" aria-hidden="true">🎯</div>
          <h2>目前沒有錯題！</h2>
          <p>實戰測驗中答錯的題目會自動收錄到這裡，方便考前集中加強。</p>
          <button type="button" class="btn btn-primary" data-action="back-to-units">前往單元課程刷題</button>
        </div>
      `;
      return;
    }

    await preloadAllUnits();
    if (state.view !== "tab" || state.activeTab !== "mistakes") return;

    const cardsHtml = mistakeList
      .map((m) => {
        const unitData = state.unitCache[m.unitId];
        const q = unitData?.questions?.find((item) => item.id === m.questionId);
        const unitTitle = unitData?.title || m.unitId;
        const qText = q ? q.question : `題目 ${m.questionId}（請確認單元檔案）`;

        return `
          <div class="mistake-card">
            <div class="mistake-card-head">
              <span class="mistake-unit">${escapeHtml(unitTitle)}</span>
              <span class="pill pill-danger">答錯 ${m.wrongCount} 次</span>
            </div>
            <p class="mistake-question">${escapeHtml(qText)}</p>
            <div class="mistake-actions">
              <button type="button" class="btn btn-primary btn-sm btn-flex" data-action="practice-mistake" data-qid="${escapeHtml(m.questionId)}">
                立刻重刷這題
              </button>
            </div>
          </div>
        `;
      })
      .join("");

    dom.main.innerHTML = `
      <section class="card" style="margin-bottom: 14px;">
        <div style="display:flex; align-items:center; justify-content:space-between; gap:12px; margin-bottom:12px;">
          <div>
            <div style="font-size:0.82rem; color:var(--text-muted); font-weight:700;">待消滅錯題</div>
            <div style="font-size:1.35rem; font-weight:800; color:var(--navy);">${mistakeList.length} 題</div>
          </div>
          <span class="pill pill-navy">答對後可移出</span>
        </div>
        <button type="button" class="btn btn-primary btn-full" data-action="start-mistakes-quiz">
          開始專刷全部錯題（${mistakeList.length} 題）
        </button>
      </section>

      <div class="section-heading">錯題清單（依答錯次數排序）</div>
      ${cardsHtml}
    `;
  }

  // ---- Tab 3: Settings & Backup ----
  function renderSettingsTab() {
    setHeader({ title: "設定與備份" });

    const overall = getOverallStats();
    const units = state.catalog?.units || [];

    const unitRowsHtml = units
      .map((u) => {
        const s = getUnitStats(u);
        const accText = s.accuracy !== null ? `正確率 ${s.accuracy}%` : "尚無作答";
        return `
          <div class="unit-progress-row">
            <div class="unit-progress-head">
              <span class="unit-progress-name">${escapeHtml(u.title)}</span>
              <span class="unit-progress-stat">${s.answeredUnique}/${s.totalQuestions} 題 · ${escapeHtml(accText)}</span>
            </div>
            <div class="progress-track">
              <div class="progress-fill ${s.status === "已完成" ? "done" : ""}" style="width: ${s.progressPct}%"></div>
            </div>
          </div>
        `;
      })
      .join("");

    const exportBoxHtml = state.exportPreview
      ? `<textarea id="export-json-output" class="backup-textarea" readonly aria-label="匯出的學習紀錄 JSON">${escapeHtml(state.exportPreview)}</textarea>`
      : "";

    dom.main.innerHTML = `
      <div class="section-heading">學習數據總覽</div>
      <div class="stat-grid">
        <div class="stat-box">
          <span class="stat-box-val">${overall.answeredUnique}/${overall.totalQuestions}</span>
          <span class="stat-box-lbl">已練習題數</span>
        </div>
        <div class="stat-box">
          <span class="stat-box-val">${overall.accuracy !== null ? `${overall.accuracy}%` : "--"}</span>
          <span class="stat-box-lbl">總正確率</span>
        </div>
        <div class="stat-box">
          <span class="stat-box-val">${overall.completedUnits}/${overall.totalUnits}</span>
          <span class="stat-box-lbl">已完成單元</span>
        </div>
        <div class="stat-box">
          <span class="stat-box-val">${overall.mistakeCount}</span>
          <span class="stat-box-lbl">錯題本題數</span>
        </div>
      </div>

      <section class="card">
        <div class="section-heading" style="margin-top:0;">各單元完成進度</div>
        ${unitRowsHtml || "<p>尚無單元資料</p>"}
      </section>

      <div class="section-heading">學習紀錄備份與還原</div>
      <section class="card">
        <p class="backup-note">
          iOS Safari 若長時間未開啟網頁 App，系統可能自動清除本機資料。建議定期點下方按鈕匯出 JSON 文字並存到備忘錄，需要時貼上即可完整還原。
        </p>

        <button type="button" class="btn btn-primary btn-full" data-action="export-backup" style="margin-bottom:12px;">
          📤 匯出學習紀錄（複製 JSON 文字）
        </button>

        ${exportBoxHtml}

        <div style="border-top: 1px solid var(--border); margin: 14px 0; padding-top: 14px;">
          <label for="import-json-input" style="display:block; font-size:0.86rem; font-weight:700; margin-bottom:8px; color:var(--text);">
            匯入學習紀錄（貼上 JSON 還原）
          </label>
          <textarea
            id="import-json-input"
            class="backup-textarea"
            placeholder='在此貼上先前匯出的 JSON 文字…'
          ></textarea>
          <button type="button" class="btn btn-secondary btn-full" data-action="import-backup">
            📥 還原學習紀錄
          </button>
        </div>
      </section>

      <div class="section-heading">離線與儲存狀態</div>
      <section class="card">
        <div class="status-row">
          <span>網路連線狀態</span>
          <strong>
            <span class="status-dot ${state.isOnline ? "online" : "offline"}"></span>
            ${state.isOnline ? "已連線" : "離線模式"}
          </strong>
        </div>
        <div class="status-row">
          <span>離線快取 (SW)</span>
          <strong>${escapeHtml(state.swStatus)}</strong>
        </div>
        <div class="status-row">
          <span>資料隔離前綴</span>
          <code style="font-size:0.78rem; color:var(--navy);">${STORAGE_PREFIX}*</code>
        </div>
        <div style="margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--border);">
          <button type="button" class="btn btn-danger-outline btn-sm btn-full" data-action="reset-data">
            清除本 App 學習紀錄
          </button>
        </div>
      </section>
    `;
  }

  // =========================================================================
  // 9. Backup Export / Import Logic
  // =========================================================================
  async function handleExportBackup() {
    const payload = {
      app: "toeic-grammar-pwa",
      prefix: STORAGE_PREFIX,
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      data: {
        progress: state.progress,
        mistakes: state.mistakes
      }
    };
    const jsonText = JSON.stringify(payload, null, 2);
    state.exportPreview = jsonText;
    renderSettingsTab();

    const ok = await copyToClipboard(jsonText);
    if (ok) {
      showToast("已複製學習紀錄 JSON！");
    } else {
      showToast("已產生 JSON，請手動長按下方文字框複製");
    }
  }

  function handleImportBackup() {
    const input = document.getElementById("import-json-input");
    if (!input) return;
    const raw = input.value.trim();
    if (!raw) {
      showToast("請先貼上要還原的 JSON 文字");
      return;
    }

    try {
      const parsed = JSON.parse(raw);
      const dataNode = parsed && parsed.data ? parsed.data : parsed;

      if (
        !dataNode ||
        typeof dataNode !== "object" ||
        !dataNode.progress ||
        typeof dataNode.progress.units !== "object" ||
        !dataNode.mistakes ||
        typeof dataNode.mistakes !== "object"
      ) {
        throw new Error("格式不符");
      }

      state.progress = dataNode.progress;
      state.mistakes = dataNode.mistakes;
      saveProgress();
      saveMistakes();
      state.exportPreview = "";
      renderSettingsTab();
      showToast("學習紀錄已成功還原！");
    } catch (_) {
      showToast("JSON 格式無效，請確認貼上的文字完整無缺");
    }
  }

  // =========================================================================
  // 10. Event Delegation
  // =========================================================================
  async function handleAction(action, target) {
    switch (action) {
      case "open-unit": {
        const unitId = target.dataset.unitId;
        if (unitId) await openUnit(unitId);
        break;
      }

      case "back-to-units":
        switchTab("units");
        break;

      case "back-to-mistakes":
        switchTab("mistakes");
        break;

      case "go-mistakes-tab":
        switchTab("mistakes");
        break;

      case "skip-lesson":
      case "start-quiz":
        startUnitQuiz(state.currentUnitId);
        break;

      case "review-lesson":
        if (state.currentUnitId) {
          state.view = "lesson";
          state.lessonIndex = 0;
          render();
          scrollToTop();
        }
        break;

      case "lesson-prev":
        if (state.lessonIndex > 0) {
          state.lessonIndex -= 1;
          renderLessonView();
          scrollToTop();
        }
        break;

      case "lesson-next": {
        const total = state.unitCache[state.currentUnitId]?.lessonCards?.length || 0;
        if (state.lessonIndex < total - 1) {
          state.lessonIndex += 1;
          renderLessonView();
          scrollToTop();
        }
        break;
      }

      case "choose-option": {
        if (!state.quiz || state.quiz.selectedKey !== null) return;
        const chosenKey = target.dataset.key;
        const q = state.quiz.questions[state.quiz.index];
        const isCorrect = chosenKey === q.answer;

        state.quiz.selectedKey = chosenKey;
        state.quiz.results.push({
          questionId: q.id,
          selectedKey: chosenKey,
          isCorrect
        });

        recordAnswer(q._unitId, q.id, chosenKey, isCorrect);
        renderQuizView();
        scrollToTop();
        break;
      }

      case "quiz-next": {
        if (!state.quiz) return;
        if (state.quiz.index < state.quiz.questions.length - 1) {
          state.quiz.index += 1;
          state.quiz.selectedKey = null;
          renderQuizView();
          scrollToTop();
        } else {
          state.view = "summary";
          renderSummaryView();
          scrollToTop();
        }
        break;
      }

      case "retry-unit-quiz":
        if (state.currentUnitId) {
          startUnitQuiz(state.currentUnitId);
        }
        break;

      case "copy-ask-ai": {
        if (!state.quiz) return;
        const q = state.quiz.questions[state.quiz.index];
        const prompt = buildAskAiPrompt(q, state.quiz.selectedKey);
        const ok = await copyToClipboard(prompt);
        if (ok) {
          showToast("已複製");
          const btn = document.getElementById("copy-ai-btn");
          if (btn) {
            btn.classList.add("copied");
            btn.textContent = "✓ 已複製";
            setTimeout(() => {
              if (btn && btn.isConnected) {
                btn.classList.remove("copied");
                btn.textContent = "📋 複製這題去問 AI";
              }
            }, 2000);
          }
        } else {
          showToast("複製失敗，請確認瀏覽器剪貼簿權限");
        }
        break;
      }

      case "remove-mistake": {
        const qid = target.dataset.qid;
        if (qid && removeMistake(qid)) {
          showToast("已移出錯題本！");
          renderQuizView();
        }
        break;
      }

      case "start-mistakes-quiz":
        await startMistakesQuiz();
        break;

      case "practice-mistake": {
        const qid = target.dataset.qid;
        await startMistakesQuiz(qid);
        break;
      }

      case "export-backup":
        await handleExportBackup();
        break;

      case "import-backup":
        handleImportBackup();
        break;

      case "reset-data":
        if (window.confirm("確定要清除「多益文法」的所有學習進度與錯題紀錄嗎？此動作無法復原。")) {
          clearAppStorageOnly();
          renderSettingsTab();
          showToast("已清除本 App 學習紀錄");
        }
        break;

      default:
        break;
    }
  }

  document.addEventListener("click", (e) => {
    const navBtn = e.target.closest(".nav-btn[data-tab]");
    if (navBtn) {
      switchTab(navBtn.dataset.tab);
      return;
    }

    const actionEl = e.target.closest("[data-action]");
    if (actionEl && !actionEl.disabled) {
      handleAction(actionEl.dataset.action, actionEl);
    }
  });

  // Online / Offline indicators
  window.addEventListener("online", () => {
    state.isOnline = true;
    showToast("已恢復網路連線");
    if (state.view === "tab" && state.activeTab === "settings") {
      renderSettingsTab();
    }
  });

  window.addEventListener("offline", () => {
    state.isOnline = false;
    showToast("目前為離線模式，仍可正常離線學習");
    if (state.view === "tab" && state.activeTab === "settings") {
      renderSettingsTab();
    }
  });

  // =========================================================================
  // 11. Service Worker Registration (Isolated under "./")
  // =========================================================================
  async function registerServiceWorker() {
    if (!("serviceWorker" in navigator)) {
      state.swStatus = "此瀏覽器不支援";
      return;
    }

    try {
      const reg = await navigator.serviceWorker.register("./sw.js", { scope: "./" });
      if (reg.active || reg.waiting || reg.installing) {
        state.swStatus = "離線快取已就緒";
      }
      navigator.serviceWorker.ready.then(() => {
        state.swStatus = "離線快取已就緒";
        if (state.view === "tab" && state.activeTab === "settings") {
          renderSettingsTab();
        }
      });
    } catch (_) {
      state.swStatus = "未啟用（需 HTTPS 或 localhost）";
    }
  }

  // =========================================================================
  // 12. Bootstrap
  // =========================================================================
  async function init() {
    updateMistakesBadge();
    registerServiceWorker();

    try {
      await loadCatalog();
      await preloadAllUnits();
      render();
    } catch (err) {
      dom.main.innerHTML = `
        <div class="empty-state">
          <div class="empty-icon" aria-hidden="true">⚠️</div>
          <h2>無法載入課程資料</h2>
          <p>${escapeHtml(err.message || "請確認是透過 HTTP 伺服器或 GitHub Pages 開啟（非直接雙擊 file://）")}</p>
        </div>
      `;
    }
  }

  init();
})();
