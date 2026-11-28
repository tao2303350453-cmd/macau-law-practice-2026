(() => {
  "use strict";

  const LETTERS = ["A", "B", "C", "D"];
  const ORDER_LABELS = { sequence: "順序測試", random: "亂序測試" };
  const VIEWS = new Set(["home", "study", "test-setup", "test", "result", "records", "settings"]);

  let bank = [];
  let byId = new Map();
  let chapters = [];
  let progress = null;
  let currentView = "home";
  let recordsTab = "overview";
  let studyUi = { choice: null, revealed: true, graded: false };
  let setupState = { scope: "all", order: "sequence", count: 20 };
  let confirmCallback = null;
  let lastFocusedElement = null;
  let toastTimer = null;
  let deferredInstallPrompt = null;
  let timerTick = 0;
  let timerHandle = null;
  let testFocusIndex = null;
  let initialized = false;

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const app = $("#app");
  const modalBackdrop = $("#modalBackdrop");
  const modal = $("#modal");
  const toastEl = $("#toast");

  function icon(name, className = "icon") {
    return `<svg class="${className}" aria-hidden="true"><use href="#i-${name}"></use></svg>`;
  }

  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>'"]/g, (character) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      "'": "&#39;",
      '"': "&quot;"
    })[character]);
  }

  function formatNumber(value) {
    return new Intl.NumberFormat("zh-Hant").format(value);
  }

  function formatPercent(value) {
    return `${Math.round(value)}%`;
  }

  function formatDate(value, includeTime = true) {
    if (!value) return "尚未記錄";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "尚未記錄";
    return new Intl.DateTimeFormat("zh-Hant", includeTime
      ? { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }
      : { year: "numeric", month: "short", day: "numeric" }
    ).format(date);
  }

  function formatDuration(milliseconds) {
    const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000));
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    if (hours > 0) {
      return `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
    }
    return `${minutes}:${String(seconds).padStart(2, "0")}`;
  }

  function formatShortDuration(milliseconds) {
    const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000));
    if (totalSeconds < 60) return `${totalSeconds} 秒`;
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return seconds ? `${minutes} 分 ${seconds} 秒` : `${minutes} 分鐘`;
  }

  function chapterFor(scope) {
    return chapters.find((chapter) => chapter.id === scope) || null;
  }

  function scopeName(scope) {
    if (scope === "all") return "全部法例";
    if (scope === "wrong") return "錯題重練";
    return chapterFor(scope)?.shortTitle || "全部法例";
  }

  function poolFor(scope) {
    if (scope === "all" || scope === "wrong") return bank;
    return bank.filter((question) => question.chapterId === scope);
  }

  function validScope(scope) {
    return scope === "all" || chapters.some((chapter) => chapter.id === scope);
  }

  function knownQuestionIds(ids) {
    return ids.filter((id) => byId.has(id));
  }

  function getStudyPool() {
    const scope = validScope(progress?.study.scope) ? progress.study.scope : "all";
    return poolFor(scope);
  }

  function currentStudyQuestion() {
    const pool = getStudyPool();
    if (!pool.length) return null;
    return pool.find((question) => question.id === progress.study.currentId) || pool[0];
  }

  function practicedCount() {
    return Object.keys(progress.practiced).filter((id) => byId.has(id)).length;
  }

  function masteryCount(value) {
    return Object.entries(progress.mastery)
      .filter(([id, status]) => byId.has(id) && status === value)
      .length;
  }

  function wrongIds() {
    return Object.keys(progress.wrong).filter((id) => byId.has(id));
  }

  function favoriteIds() {
    return Object.keys(progress.favorites).filter((id) => byId.has(id));
  }

  function activeTest() {
    return progress?.test?.active || null;
  }

  function answeredCount(test) {
    if (!test) return 0;
    return test.ids.filter((id) => Number.isInteger(test.answers[id])).length;
  }

  function applyFontScale() {
    document.body.classList.toggle("font-large", progress?.settings?.fontScale === "large");
  }

  function reconcileProgressWithBank() {
    ["practiced", "mastery", "favorites", "wrong"].forEach((key) => {
      Object.keys(progress[key] || {}).forEach((id) => {
        if (!byId.has(id)) delete progress[key][id];
      });
    });

    if (progress.study.currentId && !byId.has(progress.study.currentId)) {
      progress.study.currentId = null;
    }
    if (!validScope(progress.study.scope)) progress.study.scope = "all";

    const test = progress.test.active;
    if (test) {
      const ids = test.ids.filter((id) => byId.has(id));
      if (!ids.length) {
        progress.test.active = null;
      } else {
        test.ids = ids;
        Object.keys(test.answers).forEach((id) => {
          if (!byId.has(id)) delete test.answers[id];
        });
        test.currentIndex = Math.min(test.currentIndex, ids.length - 1);
      }
    }

    const result = progress.test.lastResult;
    if (result) {
      const validIds = result.ids.every((id) => byId.has(id));
      if (!validIds) progress.test.lastResult = null;
    }
  }

  function persist(quiet = false) {
    const ok = window.PracticeStore.save(progress);
    if (!ok && !quiet) showToast(window.PracticeStore.getLastError());
    return ok;
  }

  function setActivity(kind) {
    progress.lastActivity = { kind, at: new Date().toISOString() };
  }

  function recordPractice(id, correct = null) {
    if (!byId.has(id)) return;
    const timestamp = new Date().toISOString();
    const previous = progress.practiced[id] || { count: 0, correctCount: 0 };
    const next = {
      count: Math.max(0, Number(previous.count) || 0) + 1,
      correctCount: Math.max(0, Number(previous.correctCount) || 0),
      lastAt: timestamp,
      lastCorrect: typeof correct === "boolean" ? correct : null
    };
    if (correct === true) {
      next.correctCount += 1;
      delete progress.wrong[id];
    } else if (correct === false) {
      const priorWrong = progress.wrong[id];
      progress.wrong[id] = {
        count: Math.max(1, Number(priorWrong?.count) || 0) + 1,
        lastAt: timestamp
      };
    }
    progress.practiced[id] = next;
  }

  function questionOption(question, index) {
    return `${LETTERS[index]}. ${question.options[index]}`;
  }

  function studyOptionHtml(question, option, index) {
    const selected = studyUi.choice === index;
    const revealed = studyUi.revealed;
    const correct = question.answerIndex === index;
    const classes = ["option"];
    let state = "";

    if (revealed) {
      if (correct) classes.push("is-correct");
      if (selected && !correct) classes.push("is-wrong");
      if (selected && correct) classes.push("is-correct");
      if (correct) state = selected ? "你的選擇 · 正確" : "正確答案";
      else if (selected) state = "你的選擇";
    } else if (selected) {
      classes.push("is-selected");
      state = "已選";
    }

    return `
      <button class="${classes.join(" ")}" type="button"
        role="radio" aria-checked="${selected}" data-action="study-option" data-index="${index}"
        ${revealed ? "disabled" : ""}>
        <span class="option-letter" aria-hidden="true">${LETTERS[index]}</span>
        <span class="option-copy">${escapeHtml(option)}</span>
        <span class="option-state">${state}</span>
      </button>`;
  }

  function answerPanelHtml(question) {
    if (!studyUi.revealed) return "";
    const selected = studyUi.choice;
    const isCorrect = selected !== null && selected === question.answerIndex;
    const tone = selected === null ? "neutral" : (isCorrect ? "good" : "bad");
    const directAnswer = selected === null;
    const head = directAnswer
      ? `${icon("info")}<span><strong>正確答案：</strong>${escapeHtml(questionOption(question, question.answerIndex))}</span>`
      : isCorrect
        ? `${icon("check")}<span>答對了</span>`
        : `${icon("x")}<span>這題答錯了</span>`;
    const selectedText = selected === null ? "" : `
      <p class="answer-choice"><strong>你的選擇：</strong>${escapeHtml(questionOption(question, selected))}</p>`;
    const correctText = directAnswer ? "" : `
      <p class="answer-choice"><strong>正確答案：</strong>${escapeHtml(questionOption(question, question.answerIndex))}</p>`;
    const source = question.reference
      ? `<p class="source-note"><b>PDF 條文依據</b>${escapeHtml(question.reference)}</p>`
      : question.explanation
        ? `<p class="source-note"><b>PDF 說明</b>${escapeHtml(question.explanation)}</p>`
        : `<p class="source-note"><b>解析</b>PDF 未提供此題的解析文字。</p>`;

    return `
      <div class="answer-panel ${tone}" tabindex="-1" aria-live="polite" id="studyAnswer">
        <p class="answer-head">${head}</p>
        ${correctText}
        ${selectedText}
        ${source}
      </div>`;
  }

  function focusHeadHtml({ backAction = "home", kicker, title, actions = "", headingId = "", headingTag = "h1" }) {
    const tag = headingTag === "div" ? "div" : "h1";
    return `
      <div class="focus-head">
        <div class="focus-head-left">
          <button class="back-button" type="button" data-action="${backAction}" aria-label="返回">
            ${icon("arrow-left")}
          </button>
          <div class="focus-title">
            <span>${escapeHtml(kicker)}</span>
            <${tag} class="focus-title-heading" ${headingId ? `id="${headingId}" ` : ""}tabindex="-1">${escapeHtml(title)}</${tag}>
          </div>
        </div>
        <div class="focus-actions">${actions}</div>
      </div>`;
  }

  /* ---------- Home ---------- */

  function renderHome() {
    const practiced = practicedCount();
    const mastered = masteryCount("mastered");
    const active = activeTest();
    const currentQuestion = currentStudyQuestion();
    const hasStudyPosition = Boolean(progress.study.currentId && currentQuestion);
    const studyPool = getStudyPool();
    const studyIndex = currentQuestion ? studyPool.findIndex((question) => question.id === currentQuestion.id) : 0;
    const answered = active ? answeredCount(active) : 0;
    const lastResult = progress.test.lastResult;
    const latestScore = lastResult ? `${lastResult.score}%` : "—";
    const wrong = wrongIds().length;
    const basicLawCount = chapterFor("basic-law")?.count || 0;

    let resume;
    let secondary = "";
    if (active) {
      const pct = active.ids.length ? answered / active.ids.length * 100 : 0;
      resume = {
        kicker: "測試進行中",
        title: "繼續上次測試",
        meta: `${escapeHtml(active.scopeName || scopeName(active.scope))} · ${ORDER_LABELS[active.order]} · 已答 ${answered} / ${active.ids.length} 題`,
        count: answered,
        countUnit: `共 ${active.ids.length} 題`,
        progress: pct,
        action: "resume-test",
        button: "繼續測試"
      };
      if (hasStudyPosition) {
        secondary = `<button class="resume-secondary" type="button" data-action="resume-study">或繼續上次背題 ${icon("arrow-right")}</button>`;
      }
    } else if (hasStudyPosition) {
      const pct = studyPool.length ? (studyIndex + 1) / studyPool.length * 100 : 0;
      resume = {
        kicker: "繼續學習",
        title: "回到上次的題目",
        meta: `${escapeHtml(scopeName(progress.study.scope))} · ${escapeHtml(currentQuestion.chapter)}第 ${currentQuestion.sourceNo} 題 · 總第 ${currentQuestion.globalNo} 題`,
        count: studyIndex + 1,
        countUnit: `共 ${studyPool.length} 題`,
        progress: pct,
        action: "resume-study",
        button: "繼續背題"
      };
    } else {
      resume = {
        kicker: "由第一題開始",
        title: "開始今天的練習",
        meta: `全部 ${bank.length} 題 · 答案直接顯示、逐題對照條文`,
        count: 1,
        countUnit: `共 ${bank.length} 題`,
        progress: 0,
        action: "quick-study",
        scope: "all",
        button: "開始背題"
      };
    }

    const recentResult = lastResult ? `
      <button class="recent-strip" type="button" data-action="view-last-result">
        <span class="recent-strip-icon">${icon("chart")}</span>
        <span class="recent-strip-copy">
          <small>上次測試 · ${escapeHtml(formatDate(lastResult.submittedAt))}</small>
          <strong>${lastResult.correct} / ${lastResult.total} 題正確 · 用時 ${formatDuration(lastResult.elapsedMs)}</strong>
        </span>
        <span class="recent-strip-score">${lastResult.score}<small>分</small></span>
        ${icon("chevron", "icon recent-chevron")}
      </button>` : "";

    $("#view-home").innerHTML = `
      <section class="hero" aria-labelledby="home-title">
        <div>
          <p class="eyebrow">2026 綜合能力評估</p>
          <h1 id="home-title" tabindex="-1">法例選擇題<span><em>一題一題練熟。</em></span></h1>
          <p class="hero-copy">《基本法》與公共行政法例，全部 ${bank.length} 題按原文整理。先理解，再測試，把錯題留到真正掌握為止。</p>
          <div class="quick-row" aria-label="快速開始">
            <button class="quick-pill" type="button" data-action="quick-study" data-scope="all"><strong>全部</strong> ${bank.length} 題</button>
            <button class="quick-pill" type="button" data-action="quick-study" data-scope="basic-law"><strong>基本法</strong> ${basicLawCount} 題</button>
          </div>
        </div>
        <div class="hero-seal" aria-hidden="true"><span>法</span></div>
      </section>

      <section class="resume-card" aria-labelledby="resume-title">
        <div class="resume-top">
          <div>
            <p class="resume-kicker">${icon(active ? "clock" : "book")}${resume.kicker}</p>
            <h2 id="resume-title">${resume.title}</h2>
            <p class="resume-meta">${resume.meta}</p>
          </div>
          <div class="resume-count">
            <b>${formatNumber(resume.count)}</b>
            <span>${resume.countUnit}</span>
          </div>
        </div>
        <div class="resume-footer">
          <div class="progress" aria-hidden="true"><span style="width:${Math.min(100, Math.max(0, resume.progress))}%"></span></div>
          <button class="btn-on-dark" type="button" data-action="${resume.action}" ${resume.scope ? `data-scope="${resume.scope}"` : ""}>${resume.button}</button>
        </div>
        ${secondary}
      </section>

      ${recentResult}

      <div class="stats-card" aria-label="學習概況">
        <div class="stat"><b>${bank.length}</b><span>總題數</span></div>
        <div class="stat"><b>${practiced}</b><span>已完成</span></div>
        <div class="stat"><b>${latestScore}</b><span>最近成績</span></div>
      </div>

      <div class="section-head">
        <h2>選擇練習方式</h2>
        <p>進度會自動保存在本機</p>
      </div>
      <div class="mode-grid">
        <button class="mode-card featured" type="button" data-action="resume-study">
          <span class="mode-icon">${icon("book")}</span>
          <h3>背題模式</h3>
          <p>答案直接顯示，逐題對照條文與標記。</p>
          <span class="mode-count">${escapeHtml(scopeName(progress.study.scope))}</span>
          <span class="mode-arrow">${icon("arrow-right")}</span>
        </button>
        <button class="mode-card" type="button" data-action="open-test-setup">
          <span class="mode-icon">${icon("target")}</span>
          <h3>測試模式</h3>
          <p>順序或亂序抽題，交卷後統一評分。</p>
          <span class="mode-count">全卷模式</span>
          <span class="mode-arrow">${icon("arrow-right")}</span>
        </button>
        <button class="mode-card" type="button" data-action="open-records" data-tab="wrong">
          <span class="mode-icon">${icon("refresh")}</span>
          <h3>錯題重練</h3>
          <p>集中處理最近答錯的題目。</p>
          <span class="mode-count">${wrong} 題錯題</span>
          <span class="mode-arrow">${icon("arrow-right")}</span>
        </button>
        <button class="mode-card" type="button" data-action="open-records">
          <span class="mode-icon">${icon("chart")}</span>
          <h3>學習記錄</h3>
          <p>進度、收藏、測試成績與備份。</p>
          <span class="mode-count">${mastered} 題已掌握</span>
          <span class="mode-arrow">${icon("arrow-right")}</span>
        </button>
      </div>

      <div class="home-note">
        ${icon("info")}
        <p>題目保留 PDF 原文的繁體字與選項次序；答案及條文依據取自同一份 PDF 答案表，沒有自行補寫答案。</p>
      </div>`;
  }

  /* ---------- Study ---------- */

  function renderStudy() {
    const pool = getStudyPool();
    if (!pool.length) {
      $("#view-study").innerHTML = emptyView("study-title", "背題模式", "目前沒有可用題目。", "home");
      return;
    }
    let question = pool.find((item) => item.id === progress.study.currentId);
    if (!question) {
      question = pool[0];
      progress.study.currentId = question.id;
      persist(true);
    }
    const index = pool.findIndex((item) => item.id === question.id);
    if (!progress.practiced[question.id]) {
      recordPractice(question.id, null);
      persist(true);
    }
    const mastery = progress.mastery[question.id] || "";
    const isFavorite = Boolean(progress.favorites[question.id]);
    const favoriteLabel = isFavorite ? "取消收藏" : "加入收藏";
    const pct = (index + 1) / pool.length * 100;
    const answerHtml = answerPanelHtml(question);
    const revealLabel = studyUi.revealed ? "隱藏答案" : "顯示答案";
    const progressText = `第 ${index + 1} 題／共 ${pool.length} 題`;

    $("#view-study").innerHTML = `
      <div class="focus-shell">
        ${focusHeadHtml({
          kicker: "背題模式",
          title: question.chapter,
          headingId: "study-title",
          actions: `
            <button class="icon-button" type="button" data-action="open-search" aria-label="搜尋題目">${icon("search")}</button>
            <button class="icon-button" type="button" data-action="study-reveal" aria-label="${revealLabel}" title="${revealLabel}">${icon(studyUi.revealed ? "eye-off" : "eye")}</button>
            <button class="icon-button favorite-button ${isFavorite ? "is-active" : ""}" type="button" data-action="study-favorite" aria-label="${favoriteLabel}" aria-pressed="${isFavorite}">${icon("star")}</button>`
        })}
        <div class="study-toolbar">
          <button class="scope-button" type="button" data-action="study-scope" aria-label="更改背題範圍">
            ${icon("grid")}<span>${escapeHtml(scopeName(progress.study.scope))}</span>${icon("chevron")}
          </button>
          <span class="study-position"><b>${progressText}</b></span>
        </div>
        <div class="progress study-progress" aria-hidden="true"><span style="width:${pct}%"></span></div>

        <article class="study-card" aria-labelledby="study-question-title">
          <div class="question-meta">
            <span class="question-number">總第 ${question.globalNo} 題</span>
            <span class="pill">${escapeHtml(question.chapter)} · 本章第 ${question.sourceNo} 題</span>
            <span class="pill question-type">單選題</span>
            ${mastery === "mastered" ? `<span class="pill accent">${icon("check")}已掌握</span>` : ""}
            ${mastery === "unfamiliar" ? `<span class="pill gold">還不熟</span>` : ""}
          </div>
          <h2 class="question-title" id="study-question-title">${escapeHtml(question.text)}</h2>
          <div class="options" role="radiogroup" aria-labelledby="study-question-title">
            ${question.options.map((option, optionIndex) => studyOptionHtml(question, option, optionIndex)).join("")}
          </div>
          ${!studyUi.revealed ? `
            <div class="study-primary-action">
              <button class="btn btn-primary btn-block" type="button" data-action="study-reveal">
                ${icon("eye")} 顯示答案
              </button>
            </div>` : ""}
          ${answerHtml}
          <div class="mark-row" aria-label="標記這題的掌握程度">
            <button class="mark-button unfamiliar ${mastery === "unfamiliar" ? "is-active" : ""}" type="button" data-action="study-mastery" data-value="unfamiliar" aria-pressed="${mastery === "unfamiliar"}">
              ${mastery === "unfamiliar" ? icon("check") : icon("info")} 還不熟
            </button>
            <button class="mark-button ${mastery === "mastered" ? "is-active" : ""}" type="button" data-action="study-mastery" data-value="mastered" aria-pressed="${mastery === "mastered"}">
              ${mastery === "mastered" ? icon("check") : icon("check")} 已掌握
            </button>
          </div>
        </article>

        <nav class="study-nav" aria-label="題目導覽">
          <button class="nav-button" type="button" data-action="study-prev" ${index === 0 ? "disabled" : ""}>
            ${icon("arrow-left")}上一題
          </button>
          <button class="nav-position" type="button" data-action="study-jump" aria-label="跳轉題號">${index + 1} / ${pool.length}</button>
          <button class="nav-button" type="button" data-action="study-next" ${index === pool.length - 1 ? "disabled" : ""}>
            下一題${icon("arrow-right")}
          </button>
        </nav>
        <p class="keyboard-hint">鍵盤：1–4 選擇，←／→ 換題，R 顯示或隱藏答案</p>
      </div>`;
  }

  function renderStudySelection() {
    const question = currentStudyQuestion();
    if (!question) return;
    $$("#view-study [data-action='study-option']").forEach((button) => {
      const index = Number(button.dataset.index);
      const selected = studyUi.choice === index;
      button.classList.toggle("is-selected", selected);
      button.setAttribute("aria-checked", String(selected));
      const state = button.querySelector(".option-state");
      if (state) state.textContent = selected ? "已選" : "";
    });
  }

  function updateStudyMasteryUi() {
    const question = currentStudyQuestion();
    if (!question) return;
    const mastery = progress.mastery[question.id] || "";
    $$("#view-study [data-action='study-mastery']").forEach((button) => {
      const active = button.dataset.value === mastery;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-pressed", String(active));
      const iconSvg = button.querySelector(".icon");
      if (iconSvg) {
        iconSvg.innerHTML = `<use href="#i-${active ? "check" : button.dataset.value === "unfamiliar" ? "info" : "check"}"></use>`;
      }
    });
    const favorite = $("#view-study .favorite-button");
    if (favorite) {
      const isFavorite = Boolean(progress.favorites[question.id]);
      favorite.classList.toggle("is-active", isFavorite);
      favorite.setAttribute("aria-pressed", String(isFavorite));
      favorite.setAttribute("aria-label", isFavorite ? "取消收藏" : "加入收藏");
    }
  }

  function revealStudyAnswer() {
    const question = currentStudyQuestion();
    if (!question) return;
    if (studyUi.revealed) {
      studyUi.revealed = false;
      renderStudy();
      return;
    }
    studyUi.revealed = true;
    if (!studyUi.graded && studyUi.choice !== null) {
      studyUi.graded = true;
      const correct = studyUi.choice === question.answerIndex;
      recordPractice(question.id, correct);
      persist(true);
    }
    const scrollY = window.scrollY;
    renderStudy();
    window.scrollTo(0, scrollY);
    requestAnimationFrame(() => {
      const panel = $("#studyAnswer");
      if (panel) panel.focus({ preventScroll: true });
    });
  }

  function changeStudyQuestion(direction) {
    const pool = getStudyPool();
    const current = currentStudyQuestion();
    if (!current) return;
    const index = pool.findIndex((question) => question.id === current.id);
    const nextIndex = index + direction;
    if (nextIndex < 0 || nextIndex >= pool.length) return;
    progress.study.currentId = pool[nextIndex].id;
    setActivity("study");
    persist(true);
    studyUi = { choice: null, revealed: true, graded: false };
    renderStudy();
    window.scrollTo({ top: 0, behavior: "auto" });
  }

  function setStudyScope(scope) {
    if (!validScope(scope)) return;
    const pool = poolFor(scope);
    if (!pool.length) return;
    const existing = byId.get(progress.study.currentId);
    const keepExisting = existing && pool.some((question) => question.id === existing.id);
    progress.study.scope = scope;
    progress.study.currentId = keepExisting ? existing.id : pool[0].id;
    setActivity("study");
    persist(true);
    studyUi = { choice: null, revealed: true, graded: false };
    closeModal();
    go("study");
  }

  function jumpToStudyQuestion(globalNo) {
    const question = bank.find((item) => item.globalNo === globalNo);
    if (!question) return false;
    const inScope = poolFor(progress.study.scope).some((item) => item.id === question.id);
    if (!inScope) progress.study.scope = "all";
    progress.study.currentId = question.id;
    setActivity("study");
    persist(true);
    studyUi = { choice: null, revealed: true, graded: false };
    closeModal();
    go("study");
    showToast(`已跳到總第 ${question.globalNo} 題`);
    return true;
  }

  /* ---------- Test setup ---------- */

  function renderTestSetup() {
    if (!validScope(setupState.scope)) setupState.scope = "all";
    const available = poolFor(setupState.scope).length;
    if (setupState.count !== "all" && setupState.count > available) setupState.count = "all";
    const countOptions = [10, 20, 50].map((count) => `
      <button class="count-button ${setupState.count === count ? "is-active" : ""}" type="button" data-action="test-count" data-count="${count}" ${count > available ? "disabled" : ""} aria-pressed="${setupState.count === count}">${count} 題</button>`).join("");
    const allActive = setupState.count === "all";
    const actualCount = allActive ? available : Math.min(Number(setupState.count) || 10, available);
    const warning = activeTest()
      ? `<div class="warning-note">${icon("info")}<span>你有一份未完成的測試。開始新測試後，舊進度會被取代。</span></div>`
      : "";

    $("#view-test-setup").innerHTML = `
      <div class="focus-shell">
        ${focusHeadHtml({
          kicker: "組建本次試卷",
          title: "測試模式",
          headingId: "test-setup-title"
        })}
        <p class="setup-intro">答題期間不會顯示正確答案；可以返回修改，交卷後統一評分。</p>

        ${warning}

        <section class="setup-card" aria-labelledby="scope-field-label">
          <h2 id="scope-field-label">1. 出題範圍</h2>
          <p class="field-help">可選全部法例，或集中練習其中一個法例範圍。</p>
          <div class="select-wrap">
            <select id="testScopeSelect" aria-label="出題範圍">
              <option value="all" ${setupState.scope === "all" ? "selected" : ""}>全部法例（${bank.length} 題）</option>
              ${chapters.map((chapter) => `<option value="${chapter.id}" ${setupState.scope === chapter.id ? "selected" : ""}>${escapeHtml(chapter.shortTitle)}（${chapter.count} 題）</option>`).join("")}
            </select>
            ${icon("chevron")}
          </div>
        </section>

        <section class="setup-card" aria-labelledby="order-field-label">
          <h2 id="order-field-label">2. 出題順序</h2>
          <p class="field-help">亂序測試每次重新洗牌，同一次測試不會重複出題。</p>
          <div class="order-grid" role="group" aria-label="出題順序">
            <button class="order-option ${setupState.order === "sequence" ? "is-active" : ""}" type="button" data-action="test-order" data-order="sequence" aria-pressed="${setupState.order === "sequence"}">
              <strong>順序測試</strong>
              <span>按題庫原有次序出題</span>
            </button>
            <button class="order-option ${setupState.order === "random" ? "is-active" : ""}" type="button" data-action="test-order" data-order="random" aria-pressed="${setupState.order === "random"}">
              <strong>亂序測試</strong>
              <span>每次開始時重新隨機排列</span>
            </button>
          </div>
        </section>

        <section class="setup-card" aria-labelledby="count-field-label">
          <h2 id="count-field-label">3. 題量</h2>
          <p class="field-help">目前範圍有 ${available} 題可選。</p>
          <div class="count-row" role="group" aria-label="題量">
            ${countOptions}
            <button class="count-button ${allActive ? "is-active" : ""}" type="button" data-action="test-count" data-count="all" aria-pressed="${allActive}">全部 ${available} 題</button>
          </div>
        </section>

        <div class="test-summary">
          ${icon("target")}
          <div>本次共 <strong>${actualCount}</strong> 題 · ${ORDER_LABELS[setupState.order]}</div>
        </div>
        <button class="btn btn-primary btn-block" type="button" data-action="start-test" ${available === 0 ? "disabled" : ""}>
          ${icon("arrow-right")} 開始測試
        </button>
      </div>`;
  }

  function createTest({ scope, scopeName: customScopeName, order, count, kind = "normal", ids = null }) {
    let pool = ids ? knownQuestionIds(ids) : poolFor(scope);
    if (!pool.length) return false;
    let questionIds;
    if (order === "random") {
      questionIds = shuffle([...pool]);
    } else {
      questionIds = pool.map((question) => question.id);
    }
    const requested = count === "all" ? questionIds.length : Math.min(Number(count) || 10, questionIds.length);
    questionIds = questionIds.slice(0, requested);
    if (!questionIds.length) return false;

    progress.test.active = {
      id: window.PracticeStore.makeId(),
      createdAt: new Date().toISOString(),
      scope,
      scopeName: customScopeName || scopeName(scope),
      order,
      requestedCount: requested,
      kind,
      ids: questionIds,
      answers: {},
      currentIndex: 0,
      elapsedMs: 0
    };
    setActivity("test");
    persist(true);
    studyUi = { choice: null, revealed: true, graded: false };
    go("test");
    return true;
  }

  function startTestFromSetup() {
    const run = () => {
      createTest({
        scope: setupState.scope,
        order: setupState.order,
        count: setupState.count,
        kind: "normal"
      });
    };
    if (activeTest()) {
      openConfirm({
        title: "開始新的測試？",
        message: "目前未完成的測試進度會被新試卷取代。已作答內容不會保留。",
        confirmLabel: "開始新測試",
        onConfirm: run
      });
    } else {
      run();
    }
  }

  function startWrongTest(sourceIds = null) {
    const ids = sourceIds ? knownQuestionIds(sourceIds) : wrongIds();
    if (!ids.length) {
      showToast("目前沒有可重練的錯題。");
      return;
    }
    const run = () => {
      createTest({
        scope: "wrong",
        scopeName: "錯題重練",
        order: "random",
        count: ids.length,
        kind: "wrong",
        ids
      });
    };
    if (activeTest()) {
      openConfirm({
        title: "開始錯題重練？",
        message: "目前未完成的測試進度會被這份錯題試卷取代。",
        confirmLabel: "開始重練",
        onConfirm: run
      });
    } else {
      run();
    }
  }

  /* ---------- Test runner ---------- */

  function renderTest(options = {}) {
    const test = activeTest();
    if (!test) {
      go("home", { replace: true });
      return;
    }
    const question = byId.get(test.ids[test.currentIndex]);
    if (!question) {
      go("home", { replace: true });
      return;
    }
    const total = test.ids.length;
    const answered = answeredCount(test);
    const index = test.currentIndex;
    const selected = test.answers[question.id];
    const submitHint = answered === total
      ? "已答完全部題目，可提交試卷。"
      : `尚有 ${total - answered} 題未作答；提交前仍可返回修改。`;
    const focusAttr = options.focusIndex !== undefined && options.focusIndex !== null
      ? `data-focus-index="${options.focusIndex}"`
      : "";

    $("#view-test").innerHTML = `
      <div class="focus-shell">
        ${focusHeadHtml({
          backAction: "exit-test",
          kicker: "測試模式",
          title: test.scopeName || scopeName(test.scope),
          headingId: "test-title",
          actions: `<button class="icon-button" type="button" data-action="test-sheet" aria-label="開啟答題卡">${icon("grid")}</button>`
        })}
        <div class="test-status">
          <span>第 <b>${index + 1}</b> / ${total} 題</span>
          <span class="test-timer">${icon("clock")}<span id="testTimer">${formatDuration(test.elapsedMs)}</span></span>
        </div>
        <div class="progress study-progress" aria-hidden="true"><span id="testProgressBar" style="width:${answered / total * 100}%"></span></div>

        <article class="study-card test-card" aria-labelledby="test-question-title">
          <div class="question-meta">
            <span class="question-number">第 ${index + 1} 題</span>
            <span class="pill">${escapeHtml(question.chapter)} · 總第 ${question.globalNo} 題</span>
            <span class="pill ${selected !== undefined ? "accent" : ""}" id="testAnsweredPill">${selected !== undefined ? "已作答" : "未作答"}</span>
          </div>
          <h2 class="question-title" id="test-question-title">${escapeHtml(question.text)}</h2>
          <div class="options" id="testOptions" role="radiogroup" aria-labelledby="test-question-title" ${focusAttr}>
            ${question.options.map((option, optionIndex) => {
              const isSelected = selected === optionIndex;
              return `
                <button class="option ${isSelected ? "is-selected" : ""}" type="button" role="radio"
                  aria-checked="${isSelected}" data-action="test-option" data-index="${optionIndex}" data-focus="${optionIndex}">
                  <span class="option-letter" aria-hidden="true">${LETTERS[optionIndex]}</span>
                  <span class="option-copy">${escapeHtml(option)}</span>
                  <span class="option-state">${isSelected ? "已選" : ""}</span>
                </button>`;
            }).join("")}
          </div>
          <p class="test-note">答案會即時暫存在本機，交卷前可隨時修改。</p>
        </article>

        <div class="submit-zone">
          <p id="submitHint">${submitHint}</p>
          <button class="btn btn-primary" type="button" data-action="submit-test">${icon("check")} 提交試卷</button>
        </div>

        <nav class="test-footer" aria-label="測試題目導覽">
          <button class="nav-button" type="button" data-action="test-prev" ${index === 0 ? "disabled" : ""}>
            ${icon("arrow-left")}上一題
          </button>
          <button class="nav-position" type="button" data-action="test-sheet">${index + 1} / ${total}</button>
          <button class="nav-button" type="button" data-action="test-next" ${index === total - 1 ? "disabled" : ""}>
            下一題${icon("arrow-right")}
          </button>
        </nav>
      </div>`;

    updateTimerText();
    if (options.focusIndex !== undefined && options.focusIndex !== null) {
      requestAnimationFrame(() => {
        const target = $(`#testOptions [data-focus="${options.focusIndex}"]`);
        if (target) target.focus({ preventScroll: true });
      });
    }
  }

  function selectTestOption(optionIndex) {
    const test = activeTest();
    if (!test) return;
    const question = byId.get(test.ids[test.currentIndex]);
    if (!question || optionIndex < 0 || optionIndex > 3) return;
    test.answers[question.id] = optionIndex;
    persist(true);

    const scrollY = window.scrollY;
    $$("#testOptions .option").forEach((button) => {
      const index = Number(button.dataset.index);
      const selected = index === optionIndex;
      button.classList.toggle("is-selected", selected);
      button.setAttribute("aria-checked", String(selected));
      const state = button.querySelector(".option-state");
      if (state) state.textContent = selected ? "已選" : "";
    });
    const pill = $("#testAnsweredPill");
    if (pill) {
      pill.textContent = "已作答";
      pill.classList.add("accent");
    }
    const total = test.ids.length;
    const answered = answeredCount(test);
    const bar = $("#testProgressBar");
    if (bar) bar.style.width = `${answered / total * 100}%`;
    const hint = $("#submitHint");
    if (hint) {
      hint.textContent = answered === total
        ? "已答完全部題目，可提交試卷。"
        : `尚有 ${total - answered} 題未作答；提交前仍可返回修改。`;
    }
    window.scrollTo(0, scrollY);
  }

  function changeTestQuestion(direction) {
    const test = activeTest();
    if (!test) return;
    const next = test.currentIndex + direction;
    if (next < 0 || next >= test.ids.length) return;
    test.currentIndex = next;
    persist(true);
    renderTest();
    window.scrollTo({ top: 0, behavior: "auto" });
  }

  function updateTimerText() {
    const timer = $("#testTimer");
    const test = activeTest();
    if (timer && test) timer.textContent = formatDuration(test.elapsedMs);
  }

  function startTimer() {
    if (timerHandle) clearInterval(timerHandle);
    timerHandle = window.setInterval(() => {
      const test = activeTest();
      if (!test || currentView !== "test" || document.visibilityState !== "visible") return;
      test.elapsedMs += 1000;
      timerTick += 1;
      updateTimerText();
      if (timerTick % 5 === 0) persist(true);
    }, 1000);
  }

  function exitTest() {
    persist(true);
    go("home");
    showToast("測試進度已暫存，可從首頁繼續。");
  }

  function completeTest() {
    const test = activeTest();
    if (!test) return;
    const timestamp = new Date().toISOString();
    let correct = 0;
    const wrong = [];
    const unanswered = [];

    test.ids.forEach((id) => {
      const question = byId.get(id);
      const selected = test.answers[id];
      if (!question) return;
      if (!Number.isInteger(selected)) {
        unanswered.push(id);
        return;
      }
      const isCorrect = selected === question.answerIndex;
      if (isCorrect) correct += 1;
      else wrong.push(id);
      recordPractice(id, isCorrect);
    });

    const result = {
      id: test.id,
      submittedAt: timestamp,
      scope: test.scope,
      scopeName: test.scopeName || scopeName(test.scope),
      order: test.order,
      kind: test.kind,
      requestedCount: test.requestedCount,
      ids: [...test.ids],
      answers: { ...test.answers },
      correct,
      wrongIds: wrong,
      unansweredIds: unanswered,
      score: test.ids.length ? Math.round(correct / test.ids.length * 100) : 0,
      elapsedMs: test.elapsedMs,
      total: test.ids.length
    };

    progress.test.lastResult = result;
    progress.test.active = null;
    progress.test.history.unshift({
      id: result.id,
      submittedAt: result.submittedAt,
      scope: result.scope,
      scopeName: result.scopeName,
      order: result.order,
      kind: result.kind,
      total: result.total,
      correct: result.correct,
      wrong: result.wrongIds.length,
      unanswered: result.unansweredIds.length,
      score: result.score,
      elapsedMs: result.elapsedMs
    });
    progress.test.history = progress.test.history.slice(0, 30);
    setActivity("test");
    persist(true);
    go("result", { replace: true });
    showToast("已提交並保存本次成績。");
  }

  function requestSubmitTest() {
    const test = activeTest();
    if (!test) return;
    const remaining = test.ids.length - answeredCount(test);
    const message = remaining > 0
      ? `還有 <strong>${remaining} 題</strong>未作答。提交後將立即評分，答案不可再修改。`
      : "所有題目已作答。提交後將立即評分，答案不可再修改。";
    openConfirm({
      title: "提交試卷？",
      message,
      confirmLabel: "提交並評分",
      onConfirm: completeTest
    });
  }

  /* ---------- Result ---------- */

  function renderResult() {
    const result = progress.test.lastResult;
    if (!result) {
      go("home", { replace: true });
      return;
    }
    const total = result.total;
    const wrongCount = result.wrongIds.length;
    const unansweredCount = result.unansweredIds.length;
    const copy = result.score >= 90
      ? "掌握得很穩，保持這個節奏。"
      : result.score >= 75
        ? "基礎穩固，重點再看錯題。"
        : result.score >= 60
          ? "已掌握一部分，建議逐題檢視錯題。"
          : "先回到背題模式理解條文，再重新測試。";
    const firstWrong = result.ids.findIndex((id) => result.wrongIds.includes(id) || result.unansweredIds.includes(id));

    $("#view-result").innerHTML = `
      <div class="focus-shell">
        ${focusHeadHtml({
          backAction: "home",
          kicker: "成績已保存",
          title: "測試結果",
          headingTag: "div",
          actions: `<button class="icon-button" type="button" data-action="retry-result" aria-label="再測一次">${icon("refresh")}</button>`
        })}
        <section class="result-hero" aria-labelledby="result-title">
          <div class="score-ring" style="--score:${result.score}">
            <div class="score-ring-content"><b>${result.score}</b><span>分 / 100</span></div>
          </div>
          <h1 id="result-title" tabindex="-1">${result.score >= 75 ? "本次表現不錯" : result.score >= 60 ? "再鞏固一下" : "先理解，再重測"}</h1>
          <p class="result-copy">${copy} 用時 ${formatShortDuration(result.elapsedMs)} · ${escapeHtml(result.scopeName)} · ${ORDER_LABELS[result.order]}</p>
          <div class="result-stats">
            <div class="result-stat"><b>${total}</b><span>總題數</span></div>
            <div class="result-stat"><b>${result.correct}</b><span>正確</span></div>
            <div class="result-stat"><b>${wrongCount}</b><span>錯誤</span></div>
            <div class="result-stat"><b>${unansweredCount}</b><span>未答</span></div>
          </div>
        </section>

        <div class="result-actions">
          <button class="btn btn-primary" type="button" data-action="practice-result-wrong" ${wrongCount === 0 ? "disabled" : ""}>
            ${icon("refresh")} 錯題重練${wrongCount ? `（${wrongCount}）` : ""}
          </button>
          <button class="btn btn-secondary" type="button" data-action="retry-result">${icon("target")} 再測一次</button>
          <button class="btn btn-secondary" type="button" data-action="home">${icon("home")} 返回首頁</button>
        </div>

        <div class="review-head">
          <h2>逐題檢視</h2>
          <p>點開每題查看正確答案、你的選擇及 PDF 條文依據。</p>
        </div>
        <div class="review-list">
          ${result.ids.map((id, index) => renderReviewItem(result, id, index, firstWrong === index)).join("")}
        </div>
      </div>`;
  }

  function renderReviewItem(result, id, index, open) {
    const question = byId.get(id);
    if (!question) return "";
    const selected = result.answers[id];
    const isUnanswered = !Number.isInteger(selected);
    const isCorrect = !isUnanswered && selected === question.answerIndex;
    const status = isUnanswered
      ? `<span class="review-status skipped">未作答</span>`
      : isCorrect
        ? `<span class="review-status good">${icon("check")}正確</span>`
        : `<span class="review-status bad">${icon("x")}錯誤</span>`;
    const source = question.reference
      ? `<p class="source-note"><b>PDF 條文依據</b>${escapeHtml(question.reference)}</p>`
      : question.explanation
        ? `<p class="source-note"><b>PDF 說明</b>${escapeHtml(question.explanation)}</p>`
        : "";
    const answerLine = isUnanswered
      ? `<b>你的答案：</b>未作答<br><b>正確答案：</b>${escapeHtml(questionOption(question, question.answerIndex))}`
      : `<b>你的答案：</b>${escapeHtml(questionOption(question, selected))}<br><b>正確答案：</b>${escapeHtml(questionOption(question, question.answerIndex))}`;

    return `
      <details class="review-item" ${open ? "open" : ""}>
        <summary>
          <span class="review-no">${index + 1}</span>
          <span class="review-summary-text">${escapeHtml(question.text)}</span>
          ${status}
        </summary>
        <div class="review-body">
          <p class="review-question">${escapeHtml(question.text)}</p>
          <div class="review-options">
            ${question.options.map((option, optionIndex) => {
              const isRight = optionIndex === question.answerIndex;
              const isPicked = selected === optionIndex;
              const classes = ["review-option"];
              if (isRight) classes.push("is-correct");
              if (isPicked && !isRight) classes.push("is-wrong");
              let mini = "";
              if (isRight && isPicked) mini = "正確答案 · 你的選擇";
              else if (isRight) mini = "正確答案";
              else if (isPicked) mini = "你的選擇";
              return `
                <div class="${classes.join(" ")}">
                  <span class="option-letter">${LETTERS[optionIndex]}</span>
                  <span>${escapeHtml(option)}</span>
                  <span class="mini-state">${mini}</span>
                </div>`;
            }).join("")}
          </div>
          <div class="review-answer">${answerLine}</div>
          ${source}
        </div>
      </details>`;
  }

  function retryResultTest() {
    const result = progress.test.lastResult;
    if (!result) {
      go("test-setup");
      return;
    }
    const run = () => {
      if (result.scope === "wrong" || result.kind === "wrong") {
        startWrongTest();
        return;
      }
      createTest({
        scope: result.scope,
        scopeName: result.scopeName,
        order: result.order,
        count: result.requestedCount,
        kind: "normal"
      });
    };
    if (activeTest()) {
      openConfirm({
        title: "開始新測試？",
        message: "目前未完成的測試進度會被取代。",
        confirmLabel: "開始新測試",
        onConfirm: run
      });
    } else {
      run();
    }
  }

  /* ---------- Records ---------- */

  function renderRecords() {
    const practiced = practicedCount();
    const mastered = masteryCount("mastered");
    const unfamiliar = masteryCount("unfamiliar");
    const wrong = wrongIds().length;
    const favorites = favoriteIds().length;
    const latest = progress.test.lastResult;
    const tabs = [
      ["overview", "概覽"],
      ["wrong", `錯題 ${wrong}`],
      ["favorites", `收藏 ${favorites}`],
      ["tests", "測試記錄"]
    ];

    $("#view-records").innerHTML = `
      <div class="focus-shell">
        <div class="records-head">
          <div>
            <p class="eyebrow">本機學習記錄</p>
            <h1 id="records-title" tabindex="-1">學習記錄</h1>
            <p>進度、錯題與收藏只保存在這部裝置。</p>
          </div>
          <button class="back-button" type="button" data-action="home" aria-label="返回首頁">${icon("arrow-left")}</button>
        </div>
        <div class="records-stats">
          <div class="record-stat"><b>${practiced}</b><span>已完成</span></div>
          <div class="record-stat"><b>${mastered}</b><span>已掌握</span></div>
          <div class="record-stat"><b>${wrong}</b><span>錯題</span></div>
        </div>
        <div class="tab-bar" role="tablist" aria-label="學習記錄分類">
          ${tabs.map(([id, label]) => `<button class="tab-button ${recordsTab === id ? "is-active" : ""}" type="button" role="tab" aria-selected="${recordsTab === id}" data-action="records-tab" data-tab="${id}">${label}</button>`).join("")}
        </div>
        <div id="recordsContent">${renderRecordsContent({ practiced, mastered, unfamiliar, wrong, favorites, latest })}</div>
        <button class="btn btn-secondary btn-block" type="button" data-action="open-settings">${icon("settings")} 備份與設定</button>
        <div class="records-note">${icon("info")}<span>沒有帳戶，也不會自動跨裝置同步。換手機或清除瀏覽器資料前，請先到「設定」匯出備份。</span></div>
      </div>`;
  }

  function renderRecordsContent({ practiced, mastered, unfamiliar, wrong, favorites, latest }) {
    if (recordsTab === "wrong") {
      const items = wrongIds()
        .map((id) => ({ question: byId.get(id), wrong: progress.wrong[id] }))
        .filter((item) => item.question)
        .sort((a, b) => String(b.wrong?.lastAt || "").localeCompare(String(a.wrong?.lastAt || "")));
      if (!items.length) {
        return emptyState("目前沒有錯題", "在背題或測試中答錯的題目，會自動記錄在這裡。", "book");
      }
      return `
        <button class="btn btn-primary btn-block" type="button" data-action="start-wrong-test">${icon("refresh")} 開始錯題重練（${wrong}）</button>
        <div style="height:10px"></div>
        <div class="record-list">
          ${items.map(({ question }) => `
            <article class="record-item">
              <div class="record-item-top">
                <span class="pill">${escapeHtml(question.chapter)} · 總第 ${question.globalNo} 題</span>
                <span class="pill wrong">答錯</span>
              </div>
              <h3>${escapeHtml(question.text)}</h3>
              <div class="record-item-foot">
                <span>正確答案 ${LETTERS[question.answerIndex]}</span>
                <button class="text-button" type="button" data-action="open-question" data-id="${question.id}">查看題目</button>
              </div>
            </article>`).join("")}
        </div>`;
    }

    if (recordsTab === "favorites") {
      const items = favoriteIds()
        .map((id) => ({ question: byId.get(id), at: progress.favorites[id] }))
        .filter((item) => item.question)
        .sort((a, b) => String(b.at || "").localeCompare(String(a.at || "")));
      if (!items.length) {
        return emptyState("還沒有收藏題目", "在背題模式按星號，就能把想再看的題目留在這裡。", "star");
      }
      return `
        <div class="record-list">
          ${items.map(({ question }) => `
            <article class="record-item">
              <div class="record-item-top">
                <span class="pill">${escapeHtml(question.chapter)} · 總第 ${question.globalNo} 題</span>
                <span class="pill gold">${icon("star")}收藏</span>
              </div>
              <h3>${escapeHtml(question.text)}</h3>
              <div class="record-item-foot">
                <span>${progress.mastery[question.id] === "mastered" ? "已掌握" : progress.mastery[question.id] === "unfamiliar" ? "還不熟" : "未標記"}</span>
                <button class="text-button" type="button" data-action="open-question" data-id="${question.id}">查看題目</button>
              </div>
            </article>`).join("")}
        </div>`;
    }

    if (recordsTab === "tests") {
      const history = progress.test.history;
      if (!history.length) {
        return emptyState("還沒有測試記錄", "完成一次測試後，分數、用時和正確題數會保存在這裡。", "target");
      }
      return `
        <div class="record-list">
          ${history.map((item) => `
            <article class="test-history-card">
              <div class="test-history-top">
                <div>
                  <h3>${escapeHtml(item.scopeName)} · ${ORDER_LABELS[item.order]}</h3>
                  <p>${escapeHtml(formatDate(item.submittedAt))}</p>
                </div>
                <div class="test-history-score">${item.score}<small>分</small></div>
              </div>
              <div class="test-history-meta">
                <span>正確 ${item.correct} / ${item.total}</span>
                <span>錯誤 ${item.wrong}</span>
                <span>未答 ${item.unanswered}</span>
                <span>用時 ${formatShortDuration(item.elapsedMs)}</span>
              </div>
              ${latest && latest.id === item.id ? `<div class="test-history-actions"><button class="text-button" type="button" data-action="view-last-result">查看逐題結果 ${icon("arrow-right")}</button></div>` : ""}
            </article>`).join("")}
        </div>`;
    }

    const percent = practiced / bank.length * 100;
    return `
      <section class="overview-card">
        <h2>整體進度</h2>
        <div class="overview-progress-head"><span>已完成 ${practiced} / ${bank.length} 題</span><b>${formatPercent(percent)}</b></div>
        <div class="progress"><span style="width:${percent}%"></span></div>
        <div class="overview-list">
          <div class="overview-line"><span>已掌握</span><b>${mastered} 題</b></div>
          <div class="overview-line"><span>還不熟</span><b>${unfamiliar} 題</b></div>
          <div class="overview-line"><span>收藏題目</span><b>${favorites} 題</b></div>
          <div class="overview-line"><span>待處理錯題</span><b>${wrong} 題</b></div>
          <div class="overview-line"><span>測試記錄</span><b>${progress.test.history.length} 次</b></div>
        </div>
      </section>
      ${latest ? `
        <section class="overview-card">
          <h2>最近一次測試</h2>
          <div class="test-history-top">
            <div><h3>${escapeHtml(latest.scopeName)} · ${ORDER_LABELS[latest.order]}</h3><p>${escapeHtml(formatDate(latest.submittedAt))}</p></div>
            <div class="test-history-score">${latest.score}<small>分</small></div>
          </div>
          <div class="test-history-meta"><span>正確 ${latest.correct} / ${latest.total}</span><span>用時 ${formatShortDuration(latest.elapsedMs)}</span></div>
          <div class="test-history-actions"><button class="text-button" type="button" data-action="view-last-result">查看逐題結果 ${icon("arrow-right")}</button></div>
        </section>` : ""}`;
  }

  /* ---------- Settings ---------- */

  function renderSettings() {
    const lastSaved = progress.updatedAt ? formatDate(progress.updatedAt) : "尚未保存";
    const fileSupported = typeof File !== "undefined" && typeof FileReader !== "undefined";
    $("#view-settings").innerHTML = `
      <div class="focus-shell">
        <div class="records-head">
          <div>
            <p class="eyebrow">本機資料</p>
            <h1 id="settings-title" tabindex="-1">設定與備份</h1>
            <p>管理字體大小、備份及本機學習記錄。</p>
          </div>
          <button class="back-button" type="button" data-action="home" aria-label="返回首頁">${icon("arrow-left")}</button>
        </div>

        <section class="settings-group">
          <h2>閱讀大小</h2>
          <p>題目文字在手機上會跟隨這個設定放大。</p>
          <div class="text-size-row" role="group" aria-label="字體大小">
            <button class="text-size-button ${progress.settings.fontScale !== "large" ? "is-active" : ""}" type="button" data-action="set-font" data-size="normal" aria-pressed="${progress.settings.fontScale !== "large"}">標準字體</button>
            <button class="text-size-button ${progress.settings.fontScale === "large" ? "is-active" : ""}" type="button" data-action="set-font" data-size="large" aria-pressed="${progress.settings.fontScale === "large"}">大字體</button>
          </div>
        </section>

        <section class="settings-group">
          <h2>備份與還原</h2>
          <p>換手機或清除瀏覽器資料前，先下載備份。匯入備份會取代目前這部裝置上的學習記錄。</p>
          <div class="settings-action-row">
            <button class="settings-action" type="button" data-action="export-backup">
              ${icon("download")}
              <span><strong>匯出備份</strong><small>下載 JSON 檔案，內含進度、錯題、收藏及測試記錄</small></span>
            </button>
            <button class="settings-action" type="button" data-action="import-backup-trigger" ${fileSupported ? "" : "disabled"}>
              ${icon("upload")}
              <span><strong>匯入備份</strong><small>從先前下載的 JSON 檔案還原</small></span>
            </button>
            <input type="file" id="importFile" accept="application/json,.json" hidden>
          </div>
          <div class="storage-facts">
            <span><span>保存位置</span><b>此瀏覽器的 localStorage</b></span>
            <span><span>最近保存</span><b>${escapeHtml(lastSaved)}</b></span>
          </div>
        </section>

        <section class="settings-group">
          <h2>加到手機主畫面</h2>
          <p>以獨立視窗開啟，載入後可離線翻看已快取的題庫。</p>
          <button class="settings-action" type="button" data-action="install-app">
            ${icon("phone")}
            <span><strong>安裝練習網站</strong><small>iPhone 用 Safari「加入主畫面」；Android 用 Chrome 安裝</small></span>
          </button>
          <p class="install-help">若按鈕沒有反應，可依瀏覽器選單指示手動加入。加到主畫面不會把學習記錄上傳到雲端。</p>
        </section>

        <section class="settings-group">
          <h2>清除記錄</h2>
          <p>會刪除背題進度、測試記錄、錯題、收藏及掌握標記。此操作無法復原。</p>
          <button class="btn btn-danger btn-block" type="button" data-action="clear-records">${icon("trash")} 清除全部學習記錄</button>
        </section>

        <p class="settings-footnote">練習網站版本 1.0 · 題庫 ${bank.length} 題<br>沒有帳戶與雲端同步；備份檔案只由你自行保存。</p>
      </div>`;
  }

  /* ---------- Common view helpers ---------- */

  function emptyState(title, message, iconName = "book") {
    return `<div class="empty-state">${icon(iconName)}<h3>${escapeHtml(title)}</h3><p>${escapeHtml(message)}</p></div>`;
  }

  function emptyView(id, title, message, action = "home") {
    return `<div class="focus-shell"><div class="empty-state">${icon("info")}<h3 id="${id}" tabindex="-1">${escapeHtml(title)}</h3><p>${escapeHtml(message)}</p><button class="btn btn-secondary" type="button" data-action="${action}">返回</button></div></div>`;
  }

  function renderCurrent() {
    $("#bootScreen").hidden = true;
    document.body.dataset.view = currentView;
    $$(".view").forEach((section) => {
      section.hidden = section.id !== `view-${currentView}`;
    });
    if (currentView === "home") renderHome();
    else if (currentView === "study") renderStudy();
    else if (currentView === "test-setup") renderTestSetup();
    else if (currentView === "test") renderTest();
    else if (currentView === "result") renderResult();
    else if (currentView === "records") renderRecords();
    else if (currentView === "settings") renderSettings();

    const titleMap = {
      home: "澳門法例選擇題｜基本法與公共行政法例",
      study: "背題模式｜澳門法例選擇題",
      "test-setup": "測試模式｜澳門法例選擇題",
      test: "測試進行中｜澳門法例選擇題",
      result: "測試結果｜澳門法例選擇題",
      records: "學習記錄｜澳門法例選擇題",
      settings: "設定與備份｜澳門法例選擇題"
    };
    document.title = titleMap[currentView] || titleMap.home;
  }

  function go(view, options = {}) {
    let target = VIEWS.has(view) ? view : "home";
    if (target === "test" && !activeTest()) target = "test-setup";
    if (target === "result" && !progress.test.lastResult) target = "home";

    if (target === "test-setup") {
      if (!validScope(setupState.scope)) setupState.scope = "all";
    }
    currentView = target;
    const hash = `#${target}`;
    if (options.replace) {
      history.replaceState({ view: target }, "", hash);
    } else if (location.hash !== hash) {
      history.pushState({ view: target }, "", hash);
    }
    renderCurrent();
    window.scrollTo({ top: 0, behavior: "auto" });
    const heading = $(`#view-${target} h1`);
    if (heading) requestAnimationFrame(() => heading.focus({ preventScroll: true }));
  }

  function routeFromHash() {
    const raw = location.hash.replace(/^#/, "");
    let target = VIEWS.has(raw) ? raw : "home";
    if (target === "test" && !activeTest()) target = "test-setup";
    if (target === "result" && !progress.test.lastResult) target = "home";
    currentView = target;
    if (raw !== target) history.replaceState({ view: target }, "", `#${target}`);
    renderCurrent();
    window.scrollTo({ top: 0, behavior: "auto" });
  }

  /* ---------- Modals ---------- */

  function openModal(html, options = {}) {
    lastFocusedElement = document.activeElement;
    confirmCallback = null;
    if (toastTimer) clearTimeout(toastTimer);
    toastEl.hidden = true;
    modal.className = `modal${options.tall ? " is-tall" : ""}${options.className ? ` ${options.className}` : ""}`;
    modal.innerHTML = html;
    modalBackdrop.hidden = false;
    document.body.style.overflow = "hidden";
    requestAnimationFrame(() => {
      const preferred = options.focus ? $(options.focus, modal) : null;
      const fallback = $("input, button, select, [tabindex='0']", modal);
      (preferred || fallback || modal).focus?.({ preventScroll: true });
    });
  }

  function closeModal() {
    modalBackdrop.hidden = true;
    document.body.style.overflow = "";
    modal.innerHTML = "";
    confirmCallback = null;
    if (lastFocusedElement && typeof lastFocusedElement.focus === "function") {
      lastFocusedElement.focus({ preventScroll: true });
    }
    lastFocusedElement = null;
  }

  function modalHeader(title, subtitle = "") {
    return `
      <div class="modal-head">
        <div>
          <h2 id="modalTitle">${escapeHtml(title)}</h2>
          ${subtitle ? `<p>${escapeHtml(subtitle)}</p>` : ""}
        </div>
        <button class="modal-close" type="button" data-action="modal-close" aria-label="關閉">${icon("x")}</button>
      </div>`;
  }

  function openConfirm({ title, message, confirmLabel = "確定", cancelLabel = "取消", onConfirm }) {
    openModal(`
      ${modalHeader(title)}
      <p class="modal-message">${message}</p>
      <div class="modal-actions">
        <button class="btn btn-secondary" type="button" data-action="modal-cancel">${escapeHtml(cancelLabel)}</button>
        <button class="btn btn-primary" type="button" data-action="modal-confirm">${escapeHtml(confirmLabel)}</button>
      </div>`, { focus: "[data-action='modal-confirm']" });
    confirmCallback = onConfirm;
  }

  function openScopeModal() {
    const options = [
      { id: "all", title: "全部法例", count: bank.length },
      ...chapters.map((chapter) => ({ id: chapter.id, title: chapter.shortTitle, count: chapter.count }))
    ];
    openModal(`
      ${modalHeader("選擇背題範圍", "切換後會保留你已標記的進度。")}
      <div class="scope-list">
        ${options.map((option) => `
          <button class="scope-option ${progress.study.scope === option.id ? "is-active" : ""}" type="button" data-action="choose-scope" data-scope="${option.id}">
            <span>${escapeHtml(option.title)}${option.id === "basic-law" ? "<small>《中華人民共和國澳門特別行政區基本法》</small>" : ""}</span>
            <b>${option.count} 題</b>
          </button>`).join("")}
      </div>`, { tall: true, focus: ".scope-option.is-active" });
  }

  function openJumpModal() {
    const pool = getStudyPool();
    const index = currentStudyQuestion() ? pool.findIndex((question) => question.id === progress.study.currentId) : 0;
    openModal(`
      ${modalHeader("跳轉題號", "輸入總題號，會跳到對應題目。")}
      <form class="modal-form" id="jumpForm">
        <label for="jumpInput">總題號（1–${bank.length}）</label>
        <input class="text-input" id="jumpInput" name="jump" type="number" inputmode="numeric" min="1" max="${bank.length}" step="1" value="${index >= 0 ? currentStudyQuestion()?.globalNo || 1 : 1}" required>
        <p class="form-hint">目前：${escapeHtml(scopeName(progress.study.scope))} · 第 ${index + 1} / ${pool.length} 題</p>
        <p class="form-error" id="jumpError" hidden></p>
        <div class="modal-actions single">
          <button class="btn btn-primary" type="submit">跳到該題</button>
        </div>
      </form>`, { focus: "#jumpInput" });
  }

  function openSearchModal() {
    openModal(`
      ${modalHeader("搜尋題目", "可用總題號，或輸入題幹關鍵詞。")}
      <form class="search-form" id="searchForm">
        <input class="text-input" id="searchInput" name="query" type="search" inputmode="search" autocomplete="off" placeholder="例如：基本法 或 123" aria-label="搜尋題目">
        <button class="btn btn-primary" type="submit">${icon("search")}搜尋</button>
      </form>
      <div class="search-results" id="searchResults">
        <p class="search-empty">輸入題號或關鍵詞後按搜尋。</p>
      </div>`, { tall: true, focus: "#searchInput" });
  }

  function runSearch(query) {
    const resultsEl = $("#searchResults");
    if (!resultsEl) return;
    const raw = String(query || "").trim();
    if (!raw) {
      resultsEl.innerHTML = `<p class="search-empty">請輸入題號或關鍵詞。</p>`;
      return;
    }
    if (/^\d+$/.test(raw)) {
      const number = Number(raw);
      if (number < 1 || number > bank.length) {
        resultsEl.innerHTML = `<p class="search-empty">總題號應介乎 1 至 ${bank.length}。</p>`;
        return;
      }
      const question = bank[number - 1];
      resultsEl.innerHTML = `
        <button class="search-result" type="button" data-action="open-search-result" data-id="${question.id}">
          <div class="search-result-meta"><b>總第 ${question.globalNo} 題</b><span>${escapeHtml(question.chapter)} · 本章第 ${question.sourceNo} 題</span></div>
          <p>${escapeHtml(question.text)}</p>
        </button>`;
      return;
    }

    const normalized = raw.toLocaleLowerCase("zh-Hant");
    const matches = bank.filter((question) => question.text.toLocaleLowerCase("zh-Hant").includes(normalized)).slice(0, 30);
    if (!matches.length) {
      resultsEl.innerHTML = `<p class="search-empty">找不到包含「${escapeHtml(raw)}」的題目。可改試較短關鍵詞。</p>`;
      return;
    }
    resultsEl.innerHTML = `
      <p class="form-hint">顯示 ${matches.length} 題${matches.length === 30 ? "（最多顯示 30 題）" : ""}，點選即可前往。</p>
      ${matches.map((question) => `
        <button class="search-result" type="button" data-action="open-search-result" data-id="${question.id}">
          <div class="search-result-meta"><b>總第 ${question.globalNo} 題</b><span>${escapeHtml(question.chapter)} · 本章第 ${question.sourceNo} 題</span></div>
          <p>${escapeHtml(question.text)}</p>
        </button>`).join("")}`;
  }

  function openAnswerSheet() {
    const test = activeTest();
    if (!test) return;
    const answered = answeredCount(test);
    openModal(`
      ${modalHeader("答題卡", `已答 ${answered} / ${test.ids.length} 題`)}
      <div class="answer-sheet-summary">
        <span><b>${answered}</b> 已答</span>
        <span><b>${test.ids.length - answered}</b> 未答</span>
      </div>
      <div class="answer-grid">
        ${test.ids.map((id, index) => {
          const isAnswered = Number.isInteger(test.answers[id]);
          return `<button class="answer-cell ${isAnswered ? "is-answered" : ""} ${index === test.currentIndex ? "is-current" : ""}" type="button" data-action="sheet-jump" data-index="${index}" aria-label="第 ${index + 1} 題，${isAnswered ? "已作答" : "未作答"}${index === test.currentIndex ? "，目前題目" : ""}" ${index === test.currentIndex ? 'aria-current="true"' : ""}>${index + 1}</button>`;
        }).join("")}
      </div>
      <div class="answer-sheet-legend">
        <span><i class="legend-swatch answered"></i>已作答</span>
        <span><i class="legend-swatch"></i>未作答</span>
        <span>金框為目前題目</span>
      </div>`, { tall: true, focus: ".answer-cell.is-current" });
  }

  function openInstallHelp() {
    openModal(`
      ${modalHeader("加到手機主畫面", "加到主畫面後可像 App 一樣開啟，但記錄仍只保存在本機。")}
      <div class="modal-message">
        <p><strong>iPhone / iPad（Safari）</strong><br>點下方「分享」按鈕，再選「加入主畫面」。</p>
        <p><strong>Android（Chrome）</strong><br>打開右上角選單，選「安裝應用程式」或「加到主畫面」。</p>
        <p>此功能需要以 HTTPS 或 localhost 開啟；直接雙擊 HTML 檔案時不會完整支援離線快取。</p>
      </div>
      <div class="modal-actions single"><button class="btn btn-secondary" type="button" data-action="modal-close">知道了</button></div>`);
  }

  function trapFocus(event) {
    if (event.key !== "Tab" || modalBackdrop.hidden) return;
    const focusable = $$("button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex='0']", modal)
      .filter((element) => element.offsetParent !== null);
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  /* ---------- Backup ---------- */

  function exportBackup() {
    try {
      const backup = window.PracticeStore.exportBackup(progress, bank.length);
      const blob = new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      const date = new Date();
      const stamp = `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, "0")}${String(date.getDate()).padStart(2, "0")}-${String(date.getHours()).padStart(2, "0")}${String(date.getMinutes()).padStart(2, "0")}`;
      anchor.href = url;
      anchor.download = `澳門法例練習-備份-${stamp}.json`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1500);
      showToast("備份已下載。");
    } catch (error) {
      showToast("未能建立備份檔案。");
    }
  }

  async function handleImportFile(file) {
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      showToast("備份檔案過大，未能匯入。");
      return;
    }
    try {
      const text = await file.text();
      const parsed = window.PracticeStore.parseBackup(text);
      const countNote = parsed.questionCount && parsed.questionCount !== bank.length
        ? `<br><br>備份題庫數為 ${parsed.questionCount} 題，目前網站為 ${bank.length} 題；舊題目編號若已不存在，相關記錄會被忽略。`
        : "";
      openConfirm({
        title: "匯入這份備份？",
        message: `匯入後會<strong>取代</strong>目前這部裝置的背題進度、錯題、收藏及測試記錄。${countNote}`,
        confirmLabel: "匯入並取代",
        onConfirm: () => {
          progress = window.PracticeStore.normalize(parsed.state);
          reconcileProgressWithBank();
          persist(true);
          applyFontScale();
          setupState.scope = validScope(progress.study.scope) ? progress.study.scope : "all";
          recordsTab = "overview";
          closeModal();
          go("home", { replace: true });
          showToast("備份已匯入，學習記錄已還原。");
        }
      });
    } catch (error) {
      openModal(`
        ${modalHeader("未能匯入備份")}
        <p class="modal-message">${escapeHtml(error.message || "備份內容無法讀取。")}</p>
        <div class="modal-actions single"><button class="btn btn-secondary" type="button" data-action="modal-close">關閉</button></div>`);
    }
  }

  /* ---------- Toast / helpers ---------- */

  function showToast(message) {
    if (!message) return;
    if (toastTimer) clearTimeout(toastTimer);
    toastEl.textContent = message;
    toastEl.hidden = false;
    toastTimer = window.setTimeout(() => {
      toastEl.hidden = true;
    }, 2400);
  }

  function shuffle(array) {
    const copy = [...array];
    for (let i = copy.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  function focusCurrentStudyHeading() {
    const heading = $("#study-question-title");
    if (heading) heading.focus?.({ preventScroll: true });
  }

  /* ---------- Actions ---------- */

  function handleAction(action, element) {
    switch (action) {
      case "home":
        go("home");
        break;
      case "retry-load":
        window.location.reload();
        break;
      case "open-settings":
        go("settings");
        break;
      case "open-records":
        recordsTab = element.dataset.tab || "overview";
        go("records");
        break;
      case "open-test-setup":
        go("test-setup");
        break;
      case "quick-study":
        startStudy(element.dataset.scope || "all");
        break;
      case "resume-study":
        startStudy(progress.study.scope, progress.study.currentId, true);
        break;
      case "resume-test":
        go("test");
        break;
      case "view-last-result":
        go("result");
        break;
      case "open-search":
        openSearchModal();
        break;
      case "study-scope":
        openScopeModal();
        break;
      case "choose-scope":
        setStudyScope(element.dataset.scope);
        break;
      case "study-option": {
        if (studyUi.revealed) return;
        const index = Number(element.dataset.index);
        if (!Number.isInteger(index)) return;
        studyUi.choice = index;
        renderStudySelection();
        break;
      }
      case "study-reveal":
        revealStudyAnswer();
        break;
      case "study-prev":
        changeStudyQuestion(-1);
        break;
      case "study-next":
        changeStudyQuestion(1);
        break;
      case "study-jump":
        openJumpModal();
        break;
      case "study-favorite": {
        const question = currentStudyQuestion();
        if (!question) return;
        if (progress.favorites[question.id]) delete progress.favorites[question.id];
        else progress.favorites[question.id] = new Date().toISOString();
        persist(true);
        updateStudyMasteryUi();
        showToast(progress.favorites[question.id] ? "已加入收藏。" : "已取消收藏。");
        break;
      }
      case "study-mastery": {
        const question = currentStudyQuestion();
        if (!question) return;
        const value = element.dataset.value;
        if (progress.mastery[question.id] === value) delete progress.mastery[question.id];
        else progress.mastery[question.id] = value;
        if (!progress.practiced[question.id]) recordPractice(question.id, null);
        persist(true);
        updateStudyMasteryUi();
        showToast(progress.mastery[question.id] === "mastered" ? "已標記為掌握。" : progress.mastery[question.id] === "unfamiliar" ? "已標記為還不熟。" : "已取消標記。");
        break;
      }
      case "test-order":
        setupState.order = element.dataset.order === "random" ? "random" : "sequence";
        renderTestSetup();
        break;
      case "test-count": {
        const raw = element.dataset.count;
        setupState.count = raw === "all" ? "all" : Number(raw);
        renderTestSetup();
        break;
      }
      case "start-test":
        startTestFromSetup();
        break;
      case "test-option":
        selectTestOption(Number(element.dataset.index));
        break;
      case "test-prev":
        changeTestQuestion(-1);
        break;
      case "test-next":
        changeTestQuestion(1);
        break;
      case "test-sheet":
        openAnswerSheet();
        break;
      case "sheet-jump":
        jumpWithinTest(Number(element.dataset.index));
        break;
      case "submit-test":
        requestSubmitTest();
        break;
      case "exit-test":
        exitTest();
        break;
      case "practice-result-wrong": {
        const result = progress.test.lastResult;
        if (result && result.wrongIds.length) startWrongTest(result.wrongIds);
        break;
      }
      case "retry-result":
        retryResultTest();
        break;
      case "records-tab":
        recordsTab = element.dataset.tab || "overview";
        renderRecords();
        break;
      case "start-wrong-test":
        startWrongTest();
        break;
      case "open-question": {
        const id = element.dataset.id;
        if (id && byId.has(id)) {
          progress.study.scope = "all";
          progress.study.currentId = id;
          setActivity("study");
          persist(true);
          studyUi = { choice: null, revealed: true, graded: false };
          go("study");
        }
        break;
      }
      case "set-font":
        progress.settings.fontScale = element.dataset.size === "large" ? "large" : "normal";
        applyFontScale();
        persist(true);
        renderSettings();
        showToast(progress.settings.fontScale === "large" ? "已切換為大字體。" : "已切換為標準字體。");
        break;
      case "export-backup":
        exportBackup();
        break;
      case "import-backup-trigger": {
        const input = $("#importFile");
        if (input) input.click();
        break;
      }
      case "install-app":
        invokeInstall();
        break;
      case "clear-records":
        openConfirm({
          title: "清除全部學習記錄？",
          message: "背題進度、已掌握標記、收藏、錯題和所有測試記錄都會從這部裝置永久刪除，無法復原。建議先匯出備份。",
          confirmLabel: "確定清除",
          onConfirm: () => {
            window.PracticeStore.clear();
            progress = window.PracticeStore.createDefault();
            applyFontScale();
            setupState = { scope: "all", order: "sequence", count: 20 };
            recordsTab = "overview";
            closeModal();
            go("home", { replace: true });
            showToast("本機學習記錄已清除。");
          }
        });
        break;
      case "modal-close":
      case "modal-cancel":
        closeModal();
        break;
      case "modal-confirm": {
        const callback = confirmCallback;
        if (!callback) return;
        closeModal();
        try {
          callback();
        } catch (error) {
          showToast("操作未能完成，請再試一次。");
        }
        break;
      }
      case "open-search-result": {
        const id = element.dataset.id;
        if (id && byId.has(id)) {
          closeModal();
          progress.study.scope = "all";
          progress.study.currentId = id;
          setActivity("study");
          persist(true);
          studyUi = { choice: null, revealed: true, graded: false };
          go("study");
        }
        break;
      }
      default:
        break;
    }
  }

  function jumpWithinTest(index) {
    const test = activeTest();
    if (!test || !Number.isInteger(index) || index < 0 || index >= test.ids.length) return;
    test.currentIndex = index;
    persist(true);
    closeModal();
    renderTest();
    window.scrollTo({ top: 0, behavior: "auto" });
  }

  function startStudy(scope = "all", id = null, resume = false) {
    if (!validScope(scope)) scope = "all";
    const pool = poolFor(scope);
    if (!pool.length) {
      showToast("目前沒有可用題目。");
      return;
    }
    progress.study.scope = scope;
    if (id && byId.has(id) && pool.some((item) => item.id === id)) {
      progress.study.currentId = id;
    } else if (!resume || !progress.study.currentId || !pool.some((item) => item.id === progress.study.currentId)) {
      progress.study.currentId = pool[0].id;
    }
    setActivity("study");
    persist(true);
    studyUi = { choice: null, revealed: true, graded: false };
    go("study");
  }

  function invokeInstall() {
    if (window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true) {
      showToast("已以獨立視窗開啟。");
      return;
    }
    if (deferredInstallPrompt) {
      deferredInstallPrompt.prompt();
      deferredInstallPrompt.userChoice.finally(() => {
        deferredInstallPrompt = null;
      });
      return;
    }
    openInstallHelp();
  }

  /* ---------- Data / boot ---------- */

  async function loadQuestionBank() {
    const response = await fetch("./data/questions.json", { cache: "no-store" });
    if (!response.ok) throw new Error(`題庫載入失敗（HTTP ${response.status}）`);
    const payload = await response.json();
    if (!payload || !Array.isArray(payload.questions)) throw new Error("題庫格式不正確。");
    const questions = payload.questions;
    if (!questions.length) throw new Error("題庫沒有題目。");
    const seen = new Set();
    questions.forEach((question, index) => {
      if (!question || typeof question.id !== "string" || seen.has(question.id)) {
        throw new Error("題庫有重複或無效編號。");
      }
      seen.add(question.id);
      if (!Array.isArray(question.options) || question.options.length !== 4
        || question.options.some((option) => typeof option !== "string" || !option.trim())) {
        throw new Error(`題目 ${question.id} 的選項不完整。`);
      }
      if (!Number.isInteger(question.answerIndex) || question.answerIndex < 0 || question.answerIndex > 3) {
        throw new Error(`題目 ${question.id} 的答案不正確。`);
      }
      if (!Number.isInteger(question.globalNo)) question.globalNo = index + 1;
    });
    bank = questions;
    byId = new Map(questions.map((question) => [question.id, question]));
    chapters = payload.meta?.chapters || [];
    if (!chapters.length) throw new Error("題庫缺少章節資料。");
  }

  function bindEvents() {
    document.querySelector(".skip-link")?.addEventListener("click", (event) => {
      event.preventDefault();
      app.focus({ preventScroll: true });
      app.scrollIntoView({ block: "start" });
    });

    document.addEventListener("click", (event) => {
      const actionElement = event.target.closest("[data-action]");
      if (!actionElement) return;
      const action = actionElement.dataset.action;
      if (!action) return;
      event.preventDefault();
      handleAction(action, actionElement);
    });

    document.addEventListener("change", (event) => {
      if (event.target.id === "testScopeSelect") {
        setupState.scope = event.target.value;
        const available = poolFor(setupState.scope).length;
        if (setupState.count !== "all" && setupState.count > available) setupState.count = "all";
        renderTestSetup();
      }
      if (event.target.id === "importFile") {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (file) handleImportFile(file);
      }
    });

    document.addEventListener("submit", (event) => {
      if (event.target.id === "jumpForm") {
        event.preventDefault();
        const value = Number(new FormData(event.target).get("jump"));
        const error = $("#jumpError");
        if (!Number.isInteger(value) || value < 1 || value > bank.length) {
          if (error) {
            error.textContent = `請輸入 1 至 ${bank.length} 的整數題號。`;
            error.hidden = false;
          }
          return;
        }
        if (!jumpToStudyQuestion(value) && error) {
          error.textContent = "找不到這個題號。";
          error.hidden = false;
        }
      }
      if (event.target.id === "searchForm") {
        event.preventDefault();
        runSearch(new FormData(event.target).get("query"));
      }
    });

    modalBackdrop.addEventListener("click", (event) => {
      if (event.target === modalBackdrop) closeModal();
    });

    document.addEventListener("keydown", (event) => {
      trapFocus(event);
      if (event.key === "Escape" && !modalBackdrop.hidden) {
        closeModal();
        return;
      }
      if (!modalBackdrop.hidden) return;
      const tag = document.activeElement?.tagName;
      const typing = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || document.activeElement?.isContentEditable;
      if (typing) return;

      if (currentView === "study") {
        if (["1", "2", "3", "4"].includes(event.key) && !studyUi.revealed) {
          event.preventDefault();
          studyUi.choice = Number(event.key) - 1;
          renderStudySelection();
        } else if (event.key === "ArrowLeft") {
          event.preventDefault();
          changeStudyQuestion(-1);
        } else if (event.key === "ArrowRight") {
          event.preventDefault();
          changeStudyQuestion(1);
        } else if (event.key.toLowerCase() === "r") {
          event.preventDefault();
          revealStudyAnswer();
        }
      } else if (currentView === "test") {
        if (["1", "2", "3", "4"].includes(event.key)) {
          event.preventDefault();
          selectTestOption(Number(event.key) - 1);
        }
      }
    });

    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden" && activeTest()) persist(true);
    });

    window.addEventListener("beforeunload", () => {
      if (progress) persist(true);
    });

    window.addEventListener("popstate", routeFromHash);

    window.addEventListener("beforeinstallprompt", (event) => {
      event.preventDefault();
      deferredInstallPrompt = event;
    });

    window.addEventListener("appinstalled", () => {
      deferredInstallPrompt = null;
      showToast("已加到主畫面。");
    });
  }

  function showFatalError(message) {
    $("#bootScreen").hidden = true;
    app.insertAdjacentHTML("afterbegin", `
      <div class="empty-state" style="margin-top:36px">
        ${icon("info")}
        <h3>題庫未能載入</h3>
        <p>${escapeHtml(message)}<br>如果是直接開啟 HTML 檔案，請改用本地伺服器或部署到網站後再開啟。</p>
        <button class="btn btn-secondary" type="button" data-action="retry-load">重新載入</button>
      </div>`);
  }

  async function init() {
    if (initialized) return;
    progress = window.PracticeStore.load();
    applyFontScale();
    bindEvents();
    try {
      await loadQuestionBank();
      reconcileProgressWithBank();
      setupState.scope = validScope(progress.study.scope) ? progress.study.scope : "all";
      if (progress.test.lastResult && !progress.test.lastResult.total) {
        progress.test.lastResult.total = progress.test.lastResult.ids.length;
      }
      initialized = true;
      const rawHash = location.hash.replace(/^#/, "");
      if (VIEWS.has(rawHash)) {
        routeFromHash();
      } else {
        go("home", { replace: true });
      }
      startTimer();
      if ("serviceWorker" in navigator && location.protocol !== "file:") {
        navigator.serviceWorker.register("./sw.js").catch(() => {});
      }
    } catch (error) {
      showFatalError(error.message || "未知錯誤。");
    }
  }

  document.addEventListener("DOMContentLoaded", init);
})();
