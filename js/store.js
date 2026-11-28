(() => {
  "use strict";

  const KEY = "macau-law-practice:v1";
  const APP_ID = "macau-law-practice";
  const VERSION = 1;
  let lastError = "";

  function nowISO() {
    return new Date().toISOString();
  }

  function createDefault() {
    return {
      app: APP_ID,
      version: VERSION,
      createdAt: null,
      updatedAt: null,
      settings: {
        fontScale: "normal",
        lastInstallHint: 0
      },
      study: {
        scope: "all",
        currentId: null
      },
      practiced: {},
      mastery: {},
      favorites: {},
      wrong: {},
      test: {
        active: null,
        lastResult: null,
        history: []
      },
      lastActivity: {
        kind: null,
        at: null
      }
    };
  }

  function isObject(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
  }

  function asString(value, fallback = "") {
    return typeof value === "string" ? value : fallback;
  }

  function asNumber(value, fallback = 0) {
    return Number.isFinite(Number(value)) ? Number(value) : fallback;
  }

  function normalizeMap(raw, valueFactory) {
    const output = {};
    if (!isObject(raw)) return output;
    Object.entries(raw).forEach(([key, value]) => {
      if (!key || typeof key !== "string") return;
      const normalized = valueFactory(value);
      if (normalized !== null && normalized !== undefined) output[key] = normalized;
    });
    return output;
  }

  function normalizePractice(value) {
    if (!isObject(value)) return null;
    return {
      count: Math.max(0, Math.floor(asNumber(value.count, 0))),
      correctCount: Math.max(0, Math.floor(asNumber(value.correctCount, 0))),
      lastAt: asString(value.lastAt),
      lastCorrect: typeof value.lastCorrect === "boolean" ? value.lastCorrect : null
    };
  }

  function normalizeWrong(value) {
    if (!isObject(value)) return null;
    return {
      count: Math.max(1, Math.floor(asNumber(value.count, 1))),
      lastAt: asString(value.lastAt)
    };
  }

  function normalizeActiveTest(value) {
    if (!isObject(value)) return null;
    if (!Array.isArray(value.ids) || value.ids.length === 0) return null;
    const ids = [...new Set(value.ids.filter((id) => typeof id === "string" && id))];
    if (!ids.length) return null;
    const answers = {};
    if (isObject(value.answers)) {
      ids.forEach((id) => {
        const answer = value.answers[id];
        if (Number.isInteger(answer) && answer >= 0 && answer <= 3) answers[id] = answer;
      });
    }
    const currentIndex = Math.min(ids.length - 1, Math.max(0, Math.floor(asNumber(value.currentIndex, 0))));
    return {
      id: asString(value.id) || makeId(),
      createdAt: asString(value.createdAt) || nowISO(),
      scope: asString(value.scope, "all"),
      scopeName: asString(value.scopeName, "全部法例"),
      order: value.order === "random" ? "random" : "sequence",
      requestedCount: Math.max(1, Math.floor(asNumber(value.requestedCount, ids.length))),
      kind: value.kind === "wrong" ? "wrong" : "normal",
      ids,
      answers,
      currentIndex,
      elapsedMs: Math.max(0, Math.floor(asNumber(value.elapsedMs, 0)))
    };
  }

  function normalizeResult(value) {
    if (!isObject(value)) return null;
    if (!Array.isArray(value.ids) || value.ids.length === 0) return null;
    const ids = value.ids.filter((id) => typeof id === "string" && id);
    if (!ids.length) return null;
    const answers = {};
    if (isObject(value.answers)) {
      ids.forEach((id) => {
        const answer = value.answers[id];
        if (Number.isInteger(answer) && answer >= 0 && answer <= 3) answers[id] = answer;
      });
    }
    const wrongIds = Array.isArray(value.wrongIds)
      ? value.wrongIds.filter((id) => ids.includes(id))
      : [];
    const unansweredIds = Array.isArray(value.unansweredIds)
      ? value.unansweredIds.filter((id) => ids.includes(id))
      : [];
    return {
      id: asString(value.id) || makeId(),
      submittedAt: asString(value.submittedAt) || nowISO(),
      scope: asString(value.scope, "all"),
      scopeName: asString(value.scopeName, "全部法例"),
      order: value.order === "random" ? "random" : "sequence",
      kind: value.kind === "wrong" ? "wrong" : "normal",
      requestedCount: Math.max(1, Math.floor(asNumber(value.requestedCount, ids.length))),
      ids,
      answers,
      correct: Math.max(0, Math.floor(asNumber(value.correct, 0))),
      wrongIds,
      unansweredIds,
      score: Math.min(100, Math.max(0, Math.floor(asNumber(value.score, 0)))),
      elapsedMs: Math.max(0, Math.floor(asNumber(value.elapsedMs, 0))),
      total: ids.length
    };
  }

  function normalizeHistoryItem(value) {
    if (!isObject(value)) return null;
    if (typeof value.id !== "string" || !value.id) return null;
    return {
      id: value.id,
      submittedAt: asString(value.submittedAt) || nowISO(),
      scope: asString(value.scope, "all"),
      scopeName: asString(value.scopeName, "全部法例"),
      order: value.order === "random" ? "random" : "sequence",
      kind: value.kind === "wrong" ? "wrong" : "normal",
      total: Math.max(1, Math.floor(asNumber(value.total, 1))),
      correct: Math.max(0, Math.floor(asNumber(value.correct, 0))),
      wrong: Math.max(0, Math.floor(asNumber(value.wrong, 0))),
      unanswered: Math.max(0, Math.floor(asNumber(value.unanswered, 0))),
      score: Math.min(100, Math.max(0, Math.floor(asNumber(value.score, 0)))),
      elapsedMs: Math.max(0, Math.floor(asNumber(value.elapsedMs, 0)))
    };
  }

  function normalize(raw) {
    const base = createDefault();
    if (!isObject(raw)) return base;
    if (raw.app && raw.app !== APP_ID) return base;

    const settings = isObject(raw.settings) ? raw.settings : {};
    base.settings.fontScale = settings.fontScale === "large" ? "large" : "normal";
    base.settings.lastInstallHint = Math.max(0, Math.floor(asNumber(settings.lastInstallHint, 0)));

    const study = isObject(raw.study) ? raw.study : {};
    base.study.scope = asString(study.scope, "all") || "all";
    base.study.currentId = typeof study.currentId === "string" ? study.currentId : null;

    base.practiced = normalizeMap(raw.practiced, normalizePractice);
    base.wrong = normalizeMap(raw.wrong, normalizeWrong);
    base.favorites = normalizeMap(raw.favorites, (value) => {
      if (value === true) return nowISO();
      return typeof value === "string" && value ? value : null;
    });
    base.mastery = normalizeMap(raw.mastery, (value) => (
      value === "mastered" || value === "unfamiliar" ? value : null
    ));

    const test = isObject(raw.test) ? raw.test : {};
    base.test.active = normalizeActiveTest(test.active);
    base.test.lastResult = normalizeResult(test.lastResult);
    if (Array.isArray(test.history)) {
      base.test.history = test.history
        .map(normalizeHistoryItem)
        .filter(Boolean)
        .slice(0, 30);
    }

    const lastActivity = isObject(raw.lastActivity) ? raw.lastActivity : {};
    base.lastActivity.kind = lastActivity.kind === "test" || lastActivity.kind === "study"
      ? lastActivity.kind
      : null;
    base.lastActivity.at = typeof lastActivity.at === "string" ? lastActivity.at : null;

    base.createdAt = typeof raw.createdAt === "string" ? raw.createdAt : null;
    base.updatedAt = typeof raw.updatedAt === "string" ? raw.updatedAt : null;

    return base;
  }

  function makeId() {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }

  function load() {
    lastError = "";
    try {
      const raw = localStorage.getItem(KEY);
      if (!raw) return createDefault();
      return normalize(JSON.parse(raw));
    } catch (error) {
      lastError = "現有學習記錄無法讀取，已使用空白記錄。";
      return createDefault();
    }
  }

  function save(state) {
    if (!isObject(state)) return false;
    lastError = "";
    try {
      state.updatedAt = nowISO();
      if (!state.createdAt) state.createdAt = state.updatedAt;
      localStorage.setItem(KEY, JSON.stringify(normalize(state)));
      return true;
    } catch (error) {
      lastError = error && error.name === "QuotaExceededError"
        ? "瀏覽器儲存空間不足，未能保存記錄。"
        : "未能保存學習記錄，請檢查瀏覽器設定。";
      return false;
    }
  }

  function clear() {
    try {
      localStorage.removeItem(KEY);
      return true;
    } catch (error) {
      lastError = "未能清除本機記錄，請檢查瀏覽器設定。";
      return false;
    }
  }

  function exportBackup(state, questionCount) {
    return {
      app: APP_ID,
      backupVersion: VERSION,
      exportedAt: nowISO(),
      questionCount: asNumber(questionCount, 0),
      state: normalize(state)
    };
  }

  function parseBackup(raw) {
    let parsed;
    try {
      parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    } catch (error) {
      throw new Error("檔案不是有效的 JSON 備份。");
    }
    if (!isObject(parsed) || parsed.app !== APP_ID) {
      throw new Error("這不是「澳門法例選擇題」的備份檔案。");
    }
    if (parsed.backupVersion !== VERSION) {
      throw new Error("備份版本與目前網站版本不相容。");
    }
    if (!isObject(parsed.state)) {
      throw new Error("備份內容不完整。");
    }
    return {
      exportedAt: asString(parsed.exportedAt),
      questionCount: Math.floor(asNumber(parsed.questionCount, 0)),
      state: normalize(parsed.state)
    };
  }

  window.PracticeStore = {
    KEY,
    APP_ID,
    VERSION,
    createDefault,
    normalize,
    load,
    save,
    clear,
    exportBackup,
    parseBackup,
    makeId,
    getLastError: () => lastError
  };
})();
