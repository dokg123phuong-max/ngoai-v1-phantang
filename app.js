(() => {
  'use strict';

  const DATA = window.CDHA_DATA;
  const TOPICS = DATA.topics;
  const TIERS = DATA.tiers;
  const ALL_QS = DATA.questions;
  const Q_BY_ID = new Map(ALL_QS.map(q => [q.id, q]));
  const TOPIC_MAP = Object.fromEntries(TOPICS.map(t => [t.id, t.name]));
  const TIER_MAP = Object.fromEntries(TIERS.map(t => [t.id, t]));
  const LABELS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];

  const STORE_KEY = 'ngoai_v1_phantang_state_v1';

  const emptyState = () => ({
    done: new Set(),
    wrong: new Set(),
    star: new Set(),
    answered: {},        // { [qid]: { chosen: string[], correct: boolean } }
    scopeCursor: {},     // { [scopeKey]: number }
    activeSession: null,
    homeTierFilter: 0,   // 0 = all, 1..4 = specific tier for topic list
    shuffleQ: false,
    shuffleOpt: false,
    autoExplain: true,
    updatedAt: 0,
  });

  const loadState = () => {
    try {
      const raw = JSON.parse(localStorage.getItem(STORE_KEY) || '{}');
      return {
        done: new Set(raw.done || []),
        wrong: new Set(raw.wrong || []),
        star: new Set(raw.star || []),
        answered: (raw.answered && typeof raw.answered === 'object') ? { ...raw.answered } : {},
        scopeCursor: (raw.scopeCursor && typeof raw.scopeCursor === 'object') ? { ...raw.scopeCursor } : {},
        activeSession: (raw.activeSession && Array.isArray(raw.activeSession.itemIds)) ? raw.activeSession : null,
        homeTierFilter: [0, 1, 2, 3, 4].includes(Number(raw.homeTierFilter)) ? Number(raw.homeTierFilter) : 0,
        shuffleQ: !!raw.shuffleQ,
        shuffleOpt: !!raw.shuffleOpt,
        autoExplain: raw.autoExplain !== false,
        updatedAt: Number(raw.updatedAt) || 0,
      };
    } catch {
      return emptyState();
    }
  };

  let state = loadState();
  let session = null;
  let gridFilterUndone = false;
  let resetConfirmArmed = false;
  let resetScopeConfirmArmed = false;
  let pushedQuizHistory = false;

  const $ = (id) => document.getElementById(id);
  const appMain = $('appMain');
  const bottomBar = $('quizBottomBar');
  const topProgressWrap = $('topProgressWrap');
  const topProgressFill = $('topProgressFill');
  const timerPill = $('timerPill');
  const topSubtitle = $('topSubtitle');
  const btnBackHomeTop = $('btnBackHomeTop');
  const btnHome = $('btnHome');

  const syncActiveSnapshot = () => {
    if (!session || (session.mode === 'exam' && session.submitted)) return;
    const answersObj = {};
    for (const [qid, rec] of session.answers.entries()) {
      answersObj[qid] = { c: rec.chosen, r: rec.revealed ? 1 : 0, ok: rec.correct };
    }
    const optOrders = {};
    for (const it of session.items) {
      if (it.isShuffled) optOrders[it.q.id] = it.opts.map(o => o.k);
    }
    state.activeSession = {
      mode: session.mode,
      scopeKey: session.scopeKey || null,
      title: session.title,
      itemIds: session.items.map(it => it.q.id),
      optOrders: Object.keys(optOrders).length ? optOrders : null,
      idx: session.idx,
      answers: answersObj,
      secsLeft: session.secsLeft,
      submitted: !!session.submitted,
      savedAt: Date.now(),
    };
    if (session.scopeKey) {
      state.scopeCursor[session.scopeKey] = session.idx;
    }
  };

  const saveState = (syncSession = true) => {
    if (syncSession && session && !(session.mode === 'exam' && session.submitted)) {
      syncActiveSnapshot();
    }
    const payload = {
      done: [...state.done],
      wrong: [...state.wrong],
      star: [...state.star],
      answered: state.answered,
      scopeCursor: state.scopeCursor,
      activeSession: state.activeSession,
      homeTierFilter: state.homeTierFilter,
      shuffleQ: state.shuffleQ,
      shuffleOpt: state.shuffleOpt,
      autoExplain: state.autoExplain,
      updatedAt: state.updatedAt || Date.now(),
    };
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(payload));
    } catch {
      try {
        payload.activeSession = state.activeSession ? { ...state.activeSession, optOrders: null } : null;
        localStorage.setItem(STORE_KEY, JSON.stringify(payload));
      } catch {}
    }
    if (typeof scheduleCloudPush === 'function') scheduleCloudPush();
  };

  const BC_APP_ID = 'phantang';
  let cloudPushTimer = null;
  let suppressCloudPush = false;

  function buildCloudPayload() {
    const cursorObj = state.scopeCursor;
    return {
      answered: state.answered,
      star: [...state.star],
      cursor: cursorObj,
      updatedAt: Number(state.updatedAt) || Date.now(),
    };
  }

  function scheduleCloudPush() {
    if (suppressCloudPush || !window.BC_AUTH?.pushProgress) return;
    clearTimeout(cloudPushTimer);
    cloudPushTimer = setTimeout(() => {
      state.updatedAt = Date.now();
      window.BC_AUTH.pushProgress(BC_APP_ID, buildCloudPayload());
    }, 1500);
  }

  async function pullAndMergeCloudProgress() {
    if (!window.BC_AUTH?.pullProgress) return;
    const remote = await window.BC_AUTH.pullProgress(BC_APP_ID);
    if (!remote || !remote.ok) return;
    const localUpdated = Number(state.updatedAt) || 0;
    const remoteResetAt = Number(remote.resetAt) || 0;

    if (remoteResetAt > localUpdated) {
      suppressCloudPush = true;
      state = {
        ...emptyState(),
        shuffleQ: state.shuffleQ,
        shuffleOpt: state.shuffleOpt,
        autoExplain: state.autoExplain,
        updatedAt: remoteResetAt,
      };
      saveState(false);
      suppressCloudPush = false;
      if (!session) renderHome();
      return;
    }

    const rp = remote.payload;
    if (!rp || typeof rp !== 'object') {
      if (Object.keys(state.answered).length > 0) scheduleCloudPush();
      return;
    }

    let changed = false;
    const rAns = rp.answered && typeof rp.answered === 'object' ? rp.answered : {};
    for (const [qidStr, rRec] of Object.entries(rAns)) {
      if (!rRec || typeof rRec !== 'object') continue;
      const qid = Number(qidStr);
      const lRec = state.answered[qid];
      const rTs = Number(rRec.ts) || Number(remote.updatedAt) || 0;
      const lTs = Number(lRec?.ts) || 0;
      if (!lRec || rTs > lTs) {
        state.answered[qid] = { chosen: Array.isArray(rRec.chosen) ? rRec.chosen.slice() : [], correct: !!rRec.correct, ts: rTs };
        if (rRec.correct) { state.done.add(qid); state.wrong.delete(qid); }
        else { state.done.delete(qid); state.wrong.add(qid); }
        changed = true;
      }
    }
    if (Array.isArray(rp.star)) {
      for (const sid of rp.star) {
        if (!state.star.has(sid)) { state.star.add(sid); changed = true; }
      }
    }
    if (changed) {
      state.updatedAt = Math.max(localUpdated, Number(remote.updatedAt) || 0);
      suppressCloudPush = true;
      saveState(false);
      suppressCloudPush = false;
      if (!session) renderHome();
    } else if (Object.keys(state.answered).length > Object.keys(rAns).length) {
      scheduleCloudPush();
    }
  }

  const esc = (s) => String(s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const md = (s) => esc(s)
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*]+)\*/g, '<em>$1</em>')
    .replace(/`([^`]+)`/g, '<code>$1</code>');

  const shuffle = (arr) => {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  };

  const remapExpText = (exp, origToDisp, isShuffled) => {
    if (!exp || !isShuffled) return exp;
    return exp.replace(
      /((?:Đáp án(?:\s+đúng(?:\s+là)?)?|chọn(?:\s+đáp án|\s+phương án|\s+mục|\s+ý)?|phương án|mục|ứng\s+mục|key(?:\s+gốc|\s+chuẩn)?(?:\s+ghi|\s+là)?)\s+)([A-H])\b/gi,
      (full, prefix, key) => {
        const mapped = origToDisp[key.toUpperCase()];
        return mapped ? `${prefix}${mapped}` : full;
      }
    );
  };

  // --- Theme ---
  const colorMeta = document.querySelector('meta[name="color-scheme"]');
  const applyThemeUI = () => {
    let val = 'system';
    try { val = localStorage.getItem('color-scheme') || 'system'; } catch {}
    if (val === 'dark' || val === 'light') {
      colorMeta.content = val;
      document.documentElement.dataset.theme = val;
    } else {
      colorMeta.content = 'light dark';
      delete document.documentElement.dataset.theme;
    }
    document.querySelectorAll('.seg-btn[data-theme]').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.theme === val);
    });
  };
  document.querySelectorAll('.seg-btn[data-theme]').forEach(btn => {
    btn.addEventListener('click', () => {
      const t = btn.dataset.theme;
      try {
        if (t === 'system') localStorage.removeItem('color-scheme');
        else localStorage.setItem('color-scheme', t);
      } catch {}
      applyThemeUI();
    });
  });
  window.addEventListener('storage', (e) => {
    if (e.key === 'color-scheme') applyThemeUI();
  });

  // --- Dialog light-dismiss fallback ---
  const initDialogs = () => {
    document.querySelectorAll('dialog').forEach(d => {
      d.addEventListener('close', () => { d.returnValue = ''; });
    });
    if (!('closedBy' in HTMLDialogElement.prototype)) {
      const outside = (e, dialog) => {
        const r = dialog.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      for (const dialog of document.querySelectorAll('dialog[closedby="any"]')) {
        let pressedOutside = false;
        dialog.addEventListener('pointerdown', (e) => { pressedOutside = outside(e, dialog); });
        dialog.addEventListener('pointerup', (e) => { if (pressedOutside && outside(e, dialog)) dialog.close(); });
      }
    }
  };

  // --- Timer ---
  const stopTimer = () => {
    if (session && session.timerId) {
      clearInterval(session.timerId);
      session.timerId = null;
    }
    timerPill.hidden = true;
  };
  const fmtTime = (s) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;

  const enterQuizChrome = () => {
    btnBackHomeTop.hidden = false;
    btnHome.hidden = true;
    bottomBar.hidden = false;
    topProgressWrap.hidden = false;
    if (!pushedQuizHistory) {
      try {
        history.pushState({ view: 'quiz' }, '');
        pushedQuizHistory = true;
      } catch {}
    }
  };

  const exitQuizChrome = () => {
    btnBackHomeTop.hidden = true;
    btnHome.hidden = false;
    bottomBar.hidden = true;
    topProgressWrap.hidden = true;
    timerPill.hidden = true;
  };

  const startTimerIfExam = () => {
    if (session.mode === 'exam' && !session.submitted) {
      timerPill.hidden = false;
      timerPill.textContent = fmtTime(Math.max(0, session.secsLeft));
      session.timerId = setInterval(() => {
        if (!session || session.submitted) return stopTimer();
        session.secsLeft--;
        timerPill.textContent = fmtTime(Math.max(0, session.secsLeft));
        if (session.secsLeft % 5 === 0) saveState();
        if (session.secsLeft <= 0) submitExam();
      }, 1000);
    }
  };

  const countGroupStats = (qs) => {
    let ok = 0, err = 0;
    for (const q of qs) {
      const a = state.answered[q.id];
      if (a) { if (a.correct) ok++; else err++; }
    }
    return { total: ok + err, ok, err, max: qs.length };
  };

  const buildItems = (qs, doShuffleOpt, savedOrders = null) => {
    return qs.map(q => {
      let opts = q.opts.slice();
      let isShuffled = false;
      const saved = savedOrders && savedOrders[q.id];
      if (Array.isArray(saved) && saved.length === opts.length) {
        const byK = new Map(opts.map(o => [o.k, o]));
        const restored = saved.map(k => byK.get(k)).filter(Boolean);
        if (restored.length === opts.length) {
          opts = restored;
          isShuffled = restored.some((o, i) => o.k !== q.opts[i].k);
        }
      } else if (doShuffleOpt && opts.length > 1 && !q.noShuffle) {
        opts = shuffle(opts);
        isShuffled = opts.some((o, i) => o.k !== q.opts[i].k);
      }
      return { q, opts, isShuffled };
    });
  };

  // --- Start Session ---
  const startSession = ({ mode, scopeKey = null, title, qs, examMinutes = 30, restoreProgress = false }) => {
    stopTimer();
    if (!qs.length) return;
    const ordered = (mode === 'exam' || (state.shuffleQ && !restoreProgress)) ? shuffle(qs) : qs.slice();
    const doShuffleOpt = (mode === 'exam' || state.shuffleOpt);
    const items = buildItems(ordered, doShuffleOpt);
    const answers = new Map();

    if (restoreProgress) {
      for (const it of items) {
        const prev = state.answered[it.q.id];
        if (prev) {
          answers.set(it.q.id, {
            chosen: Array.isArray(prev.chosen) ? prev.chosen.slice() : [],
            revealed: true,
            correct: !!prev.correct,
          });
        }
      }
    }

    let initialIdx = 0;
    if (restoreProgress) {
      const firstUndone = items.findIndex(it => !state.answered[it.q.id]);
      if (firstUndone !== -1) {
        initialIdx = firstUndone;
      } else if (scopeKey && typeof state.scopeCursor[scopeKey] === 'number') {
        initialIdx = Math.max(0, Math.min(items.length - 1, state.scopeCursor[scopeKey]));
      }
    }

    session = {
      mode,
      scopeKey,
      title,
      items,
      idx: initialIdx,
      answers,
      timerId: null,
      secsLeft: examMinutes * 60,
      submitted: false,
      revealExplainId: null,
    };

    topSubtitle.textContent = title;
    enterQuizChrome();
    startTimerIfExam();
    saveState();
    renderQuestion();
  };

  const resumeActiveSession = () => {
    const snap = state.activeSession;
    if (!snap || !Array.isArray(snap.itemIds) || !snap.itemIds.length) return false;
    const qs = snap.itemIds.map(id => Q_BY_ID.get(id)).filter(Boolean);
    if (!qs.length) {
      state.activeSession = null;
      saveState(false);
      return false;
    }
    const items = buildItems(qs, false, snap.optOrders || null);
    const answers = new Map();
    if (snap.answers && typeof snap.answers === 'object') {
      for (const [k, v] of Object.entries(snap.answers)) {
        const qid = Number(k);
        if (Q_BY_ID.has(qid) && v) {
          answers.set(qid, {
            chosen: Array.isArray(v.c) ? v.c.slice() : [],
            revealed: !!v.r,
            correct: v.ok ?? null,
          });
        }
      }
    }
    session = {
      mode: snap.mode === 'exam' ? 'exam' : 'practice',
      scopeKey: snap.scopeKey || null,
      title: snap.title || 'Phiên đang làm',
      items,
      idx: Math.max(0, Math.min(items.length - 1, Number(snap.idx) || 0)),
      answers,
      timerId: null,
      secsLeft: typeof snap.secsLeft === 'number' ? snap.secsLeft : 30 * 60,
      submitted: !!snap.submitted,
      revealExplainId: null,
    };
    topSubtitle.textContent = session.title;
    enterQuizChrome();
    startTimerIfExam();
    renderQuestion();
    return true;
  };

  // --- Render Home ---
  const renderHome = (fromPopState = false) => {
    if (session && !(session.mode === 'exam' && session.submitted)) {
      saveState(true);
    }
    stopTimer();
    session = null;
    if (!fromPopState && pushedQuizHistory) {
      pushedQuizHistory = false;
      try {
        if (history.state && history.state.view === 'quiz') {
          history.replaceState({ view: 'home' }, '');
        }
      } catch {}
    } else if (fromPopState) {
      pushedQuizHistory = false;
    }

    exitQuizChrome();
    topSubtitle.textContent = `BeanChaos • 4 cấp độ • ${TOPICS.length} mục`;

    const overall = countGroupStats(ALL_QS);
    const wrongCount = state.wrong.size;
    const noteCount = ALL_QS.filter(q => q.note).length;
    const starCount = state.star.size;
    const undoneCount = ALL_QS.length - overall.total;
    const pct = ALL_QS.length ? Math.round((overall.total / ALL_QS.length) * 100) : 0;
    const lv34Qs = ALL_QS.filter(q => q.lv >= 3);

    const snap = state.activeSession;
    const hasResume = snap && Array.isArray(snap.itemIds) && snap.itemIds.length > 0 && !snap.submitted;
    const resumeIdx = hasResume ? Math.min(snap.itemIds.length, (Number(snap.idx) || 0) + 1) : 1;

    const filterLv = state.homeTierFilter;
    const orderedTiers = TIERS.slice().sort((a, b) => b.id - a.id); // 4 -> 3 -> 2 -> 1

    appMain.innerHTML = `
      <section class="hero-card">
        <div class="hero-head-row">
          <h1 class="hero-title">Tiến độ ôn tập</h1>
          <span class="hero-pct">${pct}%</span>
        </div>
        <div class="overall-bar" aria-label="Tiến độ tổng thể">
          <div class="overall-bar-fill" style="width:${pct}%"></div>
        </div>
        <div class="stats-row">
          <div class="stat-box"><strong>${overall.total}/${ALL_QS.length}</strong><span>Đã làm</span></div>
          <div class="stat-box ok"><strong>${overall.ok}</strong><span>Đúng</span></div>
          <div class="stat-box err"><strong>${overall.err}</strong><span>Sai</span></div>
          <div class="stat-box"><strong>${starCount}</strong><span>Gắn sao</span></div>
        </div>
      </section>

      ${hasResume ? `
      <div class="resume-card">
        <button type="button" class="resume-main" id="btnResume">
          <strong>Tiếp tục đang làm →</strong>
          <span>${esc(snap.title || 'Phiên trước')} • Câu ${resumeIdx}/${snap.itemIds.length}</span>
        </button>
        <button type="button" class="resume-close" id="btnDismissResume" aria-label="Bỏ phiên đang dở">✕</button>
      </div>` : ''}

      <h2 class="section-heading">Ôn theo 4 Cấp độ</h2>
      <div class="tier-list">
        ${orderedTiers.map(t => {
          const tQs = ALL_QS.filter(q => q.lv === t.id);
          const st = countGroupStats(tQs);
          const okPct = st.max ? (st.ok / st.max) * 100 : 0;
          const errPct = st.max ? (st.err / st.max) * 100 : 0;
          return `
            <button type="button" class="tier-item lv-${t.id}" data-lv="${t.id}">
              <div class="tier-top">
                <div class="tier-info">
                  <strong>${esc(t.name)}</strong>
                  <small>Đã làm ${st.total}/${st.max} • Đúng ${st.ok} • Sai ${st.err}</small>
                </div>
                <span class="tier-pill lv-${t.id}">${st.total < st.max ? (st.total > 0 ? 'Tiếp →' : `${st.max} câu`) : 'Xong ✓'}</span>
              </div>
              <div class="topic-bar">
                <div class="topic-bar-ok" style="width:${okPct}%"></div>
                <div class="topic-bar-err" style="width:${errPct}%"></div>
              </div>
            </button>
          `;
        }).join('')}
      </div>

      <div class="quick-actions">
        <button type="button" class="action-card hot" id="actLv34">
          <strong>Ôn gấp Cấp 3 + 4</strong>
          <span>${lv34Qs.length} câu</span>
        </button>
        <button type="button" class="action-card primary" id="actExam50">
          <strong>Thi thử 50 câu</strong>
          <span>30 phút</span>
        </button>
        <button type="button" class="action-card" id="actUndone" ${undoneCount ? '' : 'disabled'}>
          <strong>Câu chưa làm</strong>
          <span>${undoneCount} câu</span>
        </button>
        <button type="button" class="action-card warn-card" id="actWrong" ${wrongCount ? '' : 'disabled'}>
          <strong>Câu làm sai</strong>
          <span>${wrongCount} câu</span>
        </button>
        <button type="button" class="action-card" id="actNotes">
          <strong>Câu lệch đáp án</strong>
          <span>${noteCount} câu</span>
        </button>
        <button type="button" class="action-card" id="actCheat">
          <strong>Bảng Con số Vàng</strong>
          <span>${TOPICS.length} khoa</span>
        </button>
        <button type="button" class="action-card" id="actAll">
          <strong>Tất cả câu hỏi</strong>
          <span>${ALL_QS.length} câu</span>
        </button>
        ${starCount ? `
        <button type="button" class="action-card" id="actStar">
          <strong>Đã gắn sao</strong>
          <span>${starCount} câu</span>
        </button>` : ''}
      </div>

      <h2 class="section-heading">Theo chuyên khoa</h2>
      <div class="filter-chips" role="tablist" aria-label="Lọc cấp độ theo chuyên khoa">
        <button type="button" class="chip-btn ${filterLv === 0 ? 'active' : ''}" data-filter-lv="0">Tất cả</button>
        ${[4, 3, 2, 1].map(lv => `
          <button type="button" class="chip-btn lv-${lv} ${filterLv === lv ? 'active' : ''}" data-filter-lv="${lv}">Cấp ${lv}</button>
        `).join('')}
      </div>
      <div class="topic-list">
        ${TOPICS.map(t => {
          const tQs = ALL_QS.filter(q => q.cd === t.id && (filterLv === 0 || q.lv === filterLv));
          const st = countGroupStats(tQs);
          const okPct = st.max ? (st.ok / st.max) * 100 : 0;
          const errPct = st.max ? (st.err / st.max) * 100 : 0;
          return `
            <button type="button" class="topic-item" data-topic="${t.id}" ${st.max ? '' : 'disabled'}>
              <div class="topic-top">
                <div class="topic-info">
                  <strong>Chương ${t.id}: ${esc(t.name)}</strong>
                  <small>Đã làm ${st.total}/${st.max} • Đúng ${st.ok} • Sai ${st.err}</small>
                </div>
                <span class="topic-pill">${st.max ? (st.total < st.max ? (st.total > 0 ? 'Tiếp →' : `${st.max} câu`) : 'Xong ✓') : '0 câu'}</span>
              </div>
              <div class="topic-bar">
                <div class="topic-bar-ok" style="width:${okPct}%"></div>
                <div class="topic-bar-err" style="width:${errPct}%"></div>
              </div>
            </button>
          `;
        }).join('')}
      </div>
    `;

    if ($('btnResume')) $('btnResume').onclick = () => resumeActiveSession();
    if ($('btnDismissResume')) {
      $('btnDismissResume').onclick = () => {
        state.activeSession = null;
        saveState(false);
        renderHome();
      };
    }

    appMain.querySelectorAll('.tier-item').forEach(btn => {
      btn.onclick = () => {
        const lv = Number(btn.dataset.lv);
        const t = TIER_MAP[lv];
        startSession({
          mode: 'practice',
          scopeKey: `lv:${lv}`,
          title: t.name,
          qs: ALL_QS.filter(q => q.lv === lv),
          restoreProgress: true,
        });
      };
    });

    $('actLv34').onclick = () => startSession({
      mode: 'practice',
      scopeKey: 'lv:34',
      title: 'Ôn gấp Cấp 3 + 4',
      qs: ALL_QS.filter(q => q.lv >= 3).sort((a, b) => b.lv - a.lv || a.id - b.id),
      restoreProgress: true,
    });
    $('actExam50').onclick = () => startSession({
      mode: 'exam',
      title: 'Thi thử 50 câu',
      qs: shuffle(ALL_QS).slice(0, 50),
      examMinutes: 30,
    });
    $('actUndone').onclick = () => {
      const list = ALL_QS.filter(q => !state.answered[q.id]);
      if (list.length) startSession({ mode: 'practice', scopeKey: 'undone', title: 'Câu chưa làm', qs: list });
    };
    $('actAll').onclick = () => startSession({ mode: 'practice', scopeKey: 'all', title: 'Tất cả câu hỏi', qs: ALL_QS, restoreProgress: true });
    $('actWrong').onclick = () => {
      const list = ALL_QS.filter(q => state.wrong.has(q.id));
      if (list.length) startSession({ mode: 'practice', scopeKey: 'wrong', title: 'Câu làm sai', qs: list });
    };
    $('actNotes').onclick = () => startSession({ mode: 'practice', scopeKey: 'notes', title: 'Câu lệch đáp án', qs: ALL_QS.filter(q => q.note), restoreProgress: true });
    $('actCheat').onclick = () => {
      const sheets = DATA.cheatsheets || [];
      $('cheatBody').innerHTML = sheets.map(s => `
        <section class="cheat-chapter">
          <h2>Chương ${s.cd}: ${esc(s.name)}</h2>
          ${s.rows.map(r => `<div class="cheat-row"><strong>${esc(r.topic)}</strong><span>${md(r.content)}</span></div>`).join('')}
        </section>
      `).join('');
      $('cheatDialog').showModal();
    };
    if ($('actStar')) {
      $('actStar').onclick = () => startSession({ mode: 'practice', scopeKey: 'star', title: 'Đã gắn sao', qs: ALL_QS.filter(q => state.star.has(q.id)) });
    }

    appMain.querySelectorAll('.chip-btn[data-filter-lv]').forEach(btn => {
      btn.onclick = () => {
        state.homeTierFilter = Number(btn.dataset.filterLv);
        saveState(false);
        renderHome();
      };
    });

    appMain.querySelectorAll('.topic-item').forEach(btn => {
      btn.onclick = () => {
        const id = Number(btn.dataset.topic);
        const lv = state.homeTierFilter;
        const qs = ALL_QS.filter(q => q.cd === id && (lv === 0 || q.lv === lv));
        if (!qs.length) return;
        const title = lv === 0
          ? `Chương ${id}: ${TOPIC_MAP[id]}`
          : `Chương ${id} • Cấp ${lv}: ${TOPIC_MAP[id]}`;
        startSession({
          mode: 'practice',
          scopeKey: lv === 0 ? `ch:${id}` : `ch:${id}:lv:${lv}`,
          title,
          qs,
          restoreProgress: true,
        });
      };
    });
    window.scrollTo({ top: 0, behavior: 'instant' });
  };

  // --- Record Answer ---
  const recordPracticeResult = (qid, chosen, ok) => {
    state.answered[qid] = { chosen: chosen.slice(), correct: !!ok, ts: Date.now() };
    if (ok) {
      state.done.add(qid);
      state.wrong.delete(qid);
    } else {
      state.done.delete(qid);
      state.wrong.add(qid);
    }
    saveState();
  };

  const isCorrectAnswer = (q, chosen) => {
    if (chosen.length !== q.ans.length) return false;
    const s = new Set(chosen);
    return q.ans.every(k => s.has(k));
  };

  // --- Render Question ---
  const renderQuestion = () => {
    if (!session) return;
    const item = session.items[session.idx];
    const q = item.q;
    const rec = session.answers.get(q.id) || { chosen: [], revealed: false, correct: null };
    const showResult = (session.mode === 'practice' && rec.revealed) || (session.mode === 'exam' && session.submitted);
    const total = session.items.length;

    topProgressFill.style.width = `${((session.idx + 1) / total) * 100}%`;
    $('gridCounter').textContent = `${session.idx + 1} / ${total}`;
    $('btnPrev').disabled = session.idx === 0;
    const isLast = session.idx === total - 1;
    $('btnNext').textContent = isLast
      ? (session.mode === 'exam' && !session.submitted ? 'Nộp bài ✓' : 'Xong ✓')
      : 'Tiếp →';

    const origToDisp = {};
    item.opts.forEach((o, i) => { origToDisp[o.k] = LABELS[i] || o.k; });
    const dispAnsKeys = q.ans.map(k => origToDisp[k] || k).sort();
    const correctOptLines = item.opts
      .filter(o => q.ans.includes(o.k))
      .map(o => `<strong>${origToDisp[o.k] || o.k}.</strong> ${md(o.t)}`);
    const displayExp = remapExpText(q.exp, origToDisp, item.isShuffled);
    const showExplainBox = showResult && (state.autoExplain || session.mode === 'exam' || session.revealExplainId === q.id);

    const statusBadge = showResult
      ? (rec.correct === true ? '<span class="badge badge-ok">Đúng</span>' : (rec.correct === false ? '<span class="badge badge-err">Sai</span>' : ''))
      : '';
    const tierInfo = TIER_MAP[q.lv];

    const optsHtml = `
      <div class="opts-list">
        ${item.opts.map((o, i) => {
          const dispK = LABELS[i] || o.k;
          const isSel = rec.chosen.includes(o.k);
          const isAns = q.ans.includes(o.k);
          let cls = 'opt-btn';
          if (showResult) {
            if (isAns) cls += ' correct';
            else if (isSel && !isAns) cls += ' wrong';
          } else if (isSel) {
            cls += ' selected';
          }
          return `
            <button type="button" class="${cls}" data-k="${o.k}" ${showResult ? 'disabled' : ''}>
              <span class="opt-key">${dispK}</span>
              <span>${md(o.t)}</span>
            </button>
          `;
        }).join('')}
      </div>
      ${q.type === 'multi' && !showResult ? `
        <div class="multi-submit">
          <button type="button" id="btnMultiCheck" class="btn-primary btn-full" ${rec.chosen.length ? '' : 'disabled'}>
            Chốt đáp án (${rec.chosen.length})
          </button>
        </div>` : ''}
    `;

    appMain.innerHTML = `
      <article class="quiz-card">
        <div class="q-meta">
          <div class="q-badges">
            <span class="badge badge-lv-${q.lv}">${esc(tierInfo ? tierInfo.short : `Cấp ${q.lv}`)}</span>
            <span class="badge badge-accent">Chương ${q.cd} • Câu ${q.num}</span>
            ${q.type === 'multi' ? '<span class="badge badge-warn">Chọn nhiều</span>' : ''}
            ${q.note ? '<span class="badge badge-warn">⚠️ Lệch đáp án</span>' : ''}
            ${statusBadge}
          </div>
          <button type="button" id="btnStar" class="star-btn ${state.star.has(q.id) ? 'active' : ''}">
            ${state.star.has(q.id) ? '★ Đã lưu' : '☆ Lưu'}
          </button>
        </div>

        <p class="q-stem">${md(q.q)}</p>

        ${optsHtml}

        ${showResult && !showExplainBox ? `
          <div class="explain-toggle-wrap">
            <button type="button" id="btnShowExplain" class="btn-secondary btn-full">Xem đáp án &amp; giải thích</button>
          </div>` : ''}

        ${showExplainBox ? `
          <div class="explain-box">
            <span class="exp-title">Đáp án đúng: ${esc(dispAnsKeys.join(', '))}</span>
            <div class="exp-correct-text">${correctOptLines.join('<br>')}</div>
            ${displayExp ? `<div class="exp-body">${md(displayExp)}</div>` : ''}
          </div>
          ${q.note ? `<div class="note-box"><strong>Lưu ý:</strong> ${md(q.note)}</div>` : ''}
        ` : ''}
      </article>
    `;

    $('btnStar').onclick = () => {
      if (state.star.has(q.id)) state.star.delete(q.id);
      else state.star.add(q.id);
      saveState();
      renderQuestion();
    };

    if ($('btnShowExplain')) {
      $('btnShowExplain').onclick = () => {
        session.revealExplainId = q.id;
        renderQuestion();
      };
    }

    if (!showResult) {
      appMain.querySelectorAll('.opt-btn').forEach(btn => {
        btn.onclick = () => {
          const k = btn.dataset.k;
          if (q.type === 'single') {
            const ok = isCorrectAnswer(q, [k]);
            session.answers.set(q.id, { chosen: [k], revealed: session.mode === 'practice', correct: ok });
            if (session.mode === 'practice') recordPracticeResult(q.id, [k], ok);
            else saveState();
            renderQuestion();
          } else {
            const next = new Set(rec.chosen);
            if (next.has(k)) next.delete(k); else next.add(k);
            session.answers.set(q.id, { chosen: [...next], revealed: false, correct: null });
            saveState();
            renderQuestion();
          }
        };
      });
      if ($('btnMultiCheck')) {
        $('btnMultiCheck').onclick = () => {
          const cur = session.answers.get(q.id) || { chosen: [] };
          const ok = isCorrectAnswer(q, cur.chosen);
          session.answers.set(q.id, { chosen: cur.chosen, revealed: session.mode === 'practice', correct: ok });
          if (session.mode === 'practice') recordPracticeResult(q.id, cur.chosen, ok);
          else saveState();
          renderQuestion();
        };
      }
    }
    window.scrollTo({ top: 0, behavior: 'instant' });
  };

  const submitExam = () => {
    stopTimer();
    session.submitted = true;
    state.activeSession = null;
    let right = 0;
    for (const item of session.items) {
      const q = item.q;
      const rec = session.answers.get(q.id) || { chosen: [] };
      const ok = isCorrectAnswer(q, rec.chosen);
      session.answers.set(q.id, { chosen: rec.chosen, revealed: true, correct: ok });
      state.answered[q.id] = { chosen: rec.chosen.slice(), correct: ok, ts: Date.now() };
      if (ok) { right++; state.done.add(q.id); state.wrong.delete(q.id); }
      else { state.done.delete(q.id); state.wrong.add(q.id); }
    }
    saveState(false);
    const total = session.items.length;
    const pct = Math.round((right / total) * 100);
    bottomBar.hidden = true;
    appMain.innerHTML = `
      <section class="result-card">
        <span class="badge badge-accent">${esc(session.title)}</span>
        <div class="result-score">${right}/${total}</div>
        <p class="result-sub">Đạt ${pct}% • Sai ${total - right} câu</p>
        <div class="result-actions">
          <button type="button" id="btnReviewAll" class="btn-primary">Xem lại chi tiết</button>
          <button type="button" id="btnBackHome" class="btn-secondary">← Trang chủ</button>
        </div>
      </section>
    `;
    $('btnReviewAll').onclick = () => {
      session.idx = 0;
      bottomBar.hidden = false;
      renderQuestion();
    };
    $('btnBackHome').onclick = () => renderHome();
  };

  const goNext = () => {
    if (!session) return;
    if (session.idx < session.items.length - 1) {
      session.idx++;
      session.revealExplainId = null;
      saveState();
      renderQuestion();
    } else if (session.mode === 'exam' && !session.submitted) {
      submitExam();
    } else {
      state.activeSession = null;
      saveState(false);
      renderHome();
    }
  };

  const goPrev = () => {
    if (!session || session.idx <= 0) return;
    session.idx--;
    session.revealExplainId = null;
    saveState();
    renderQuestion();
  };

  btnHome.onclick = () => renderHome();
  btnBackHomeTop.onclick = () => renderHome();
  $('btnPrev').onclick = goPrev;
  $('btnNext').onclick = goNext;

  // Grid dialog
  const renderGridCells = () => {
    if (!session) return;
    const grid = $('gridCells');
    const html = [];
    for (let i = 0; i < session.items.length; i++) {
      const item = session.items[i];
      const rec = session.answers.get(item.q.id);
      const isAnswered = rec && (session.mode === 'practice' ? rec.revealed : rec.chosen.length > 0);
      if (gridFilterUndone && isAnswered && i !== session.idx) continue;
      let cls = 'q-cell';
      if (i === session.idx) cls += ' cur';
      else if (rec && (session.mode === 'practice' || session.submitted)) {
        if (rec.correct === true) cls += ' ok';
        else if (rec.correct === false) cls += ' err';
      } else if (rec && rec.chosen.length) {
        cls += ' ans';
      }
      html.push(`<button type="button" class="${cls}" data-i="${i}">${i + 1}</button>`);
    }
    grid.innerHTML = html.length ? html.join('') : '<p class="result-sub">Đã làm hết các câu trong danh sách.</p>';
    grid.querySelectorAll('.q-cell').forEach(btn => {
      btn.onclick = () => {
        session.idx = Number(btn.dataset.i);
        session.revealExplainId = null;
        saveState();
        $('gridDialog').close();
        renderQuestion();
      };
    });
    const curCell = grid.querySelector('.q-cell.cur');
    if (curCell) curCell.scrollIntoView({ block: 'center', behavior: 'instant' });
  };

  $('btnGrid').onclick = () => {
    if (!session) return;
    gridFilterUndone = false;
    resetScopeConfirmArmed = false;
    $('btnGridFilterUndone').classList.remove('active');
    const btnResetScope = $('btnGridResetScope');
    if (session.mode === 'practice' && session.scopeKey) {
      btnResetScope.hidden = false;
      btnResetScope.textContent = 'Làm lại mục này';
    } else {
      btnResetScope.hidden = true;
    }
    $('gridSubmitWrap').hidden = !(session.mode === 'exam' && !session.submitted);
    renderGridCells();
    $('gridDialog').showModal();
  };

  $('btnGridFilterUndone').onclick = () => {
    gridFilterUndone = !gridFilterUndone;
    $('btnGridFilterUndone').classList.toggle('active', gridFilterUndone);
    renderGridCells();
  };

  $('btnGridResetScope').onclick = () => {
    if (!session || !session.scopeKey) return;
    if (!resetScopeConfirmArmed) {
      resetScopeConfirmArmed = true;
      $('btnGridResetScope').textContent = 'Bấm lần nữa để xóa';
      return;
    }
    for (const it of session.items) {
      delete state.answered[it.q.id];
      state.done.delete(it.q.id);
      state.wrong.delete(it.q.id);
      session.answers.delete(it.q.id);
    }
    state.scopeCursor[session.scopeKey] = 0;
    session.idx = 0;
    resetScopeConfirmArmed = false;
    saveState();
    $('gridDialog').close();
    renderQuestion();
  };

  $('btnGridHome').onclick = () => {
    $('gridDialog').close();
    renderHome();
  };
  $('btnSubmitExamFromGrid').onclick = () => { $('gridDialog').close(); submitExam(); };

  // Settings
  $('btnSettings').onclick = () => {
    resetConfirmArmed = false;
    $('btnResetProgress').textContent = 'Xóa toàn bộ tiến độ (Reset trắng)';
    $('chkShuffleQ').checked = state.shuffleQ;
    $('chkShuffleOpt').checked = state.shuffleOpt;
    $('chkAutoExplain').checked = state.autoExplain;
    applyThemeUI();
    window.BC_AUTH?.updateAccountUI?.();
    $('settingsDialog').showModal();
  };
  $('chkShuffleQ').onchange = (e) => { state.shuffleQ = e.target.checked; saveState(); };
  $('chkShuffleOpt').onchange = (e) => { state.shuffleOpt = e.target.checked; saveState(); };
  $('chkAutoExplain').onchange = (e) => {
    state.autoExplain = e.target.checked;
    saveState();
    if (session) renderQuestion();
  };
  $('btnResetProgress').onclick = () => {
    if (!resetConfirmArmed) {
      resetConfirmArmed = true;
      $('btnResetProgress').textContent = 'Bấm lần nữa để xác nhận xóa trắng';
      return;
    }
    state = {
      ...emptyState(),
      shuffleQ: state.shuffleQ,
      shuffleOpt: state.shuffleOpt,
      autoExplain: state.autoExplain,
    };
    resetConfirmArmed = false;
    stopTimer();
    session = null;
    state.updatedAt = Date.now();
    suppressCloudPush = true;
    saveState(false);
    suppressCloudPush = false;
    window.BC_AUTH?.clearProgress?.(BC_APP_ID);
    $('settingsDialog').close();
    renderHome();
  };

  // Search
  const renderSearch = (kw) => {
    const q = kw.trim().toLowerCase();
    const hits = q
      ? ALL_QS.filter(item =>
          item.q.toLowerCase().includes(q) ||
          item.exp.toLowerCase().includes(q) ||
          item.opts.some(o => o.t.toLowerCase().includes(q))
        ).slice(0, 30)
      : ALL_QS.slice(0, 12);
    $('searchResults').innerHTML = hits.length
      ? hits.map(item => `
          <button type="button" class="search-hit" data-id="${item.id}">
            <strong>Cấp ${item.lv} • Chương ${item.cd} • Câu ${item.num} (Đáp án: ${esc(item.ansText)})</strong>
            <span>${esc(item.q.slice(0, 120))}${item.q.length > 120 ? '…' : ''}</span>
          </button>
        `).join('')
      : '<p class="result-sub">Không tìm thấy câu hỏi phù hợp.</p>';
    $('searchResults').querySelectorAll('.search-hit').forEach(btn => {
      btn.onclick = () => {
        const id = Number(btn.dataset.id);
        const found = Q_BY_ID.get(id);
        $('searchDialog').close();
        if (found) {
          startSession({ mode: 'practice', title: `Chương ${found.cd} • Câu ${found.num}`, qs: [found] });
          session.answers.set(found.id, { chosen: found.ans.slice(), revealed: true, correct: true });
          session.revealExplainId = found.id;
          renderQuestion();
        }
      };
    });
  };
  $('btnSearchOpen').onclick = () => {
    $('searchInput').value = '';
    renderSearch('');
    $('searchDialog').showModal();
  };
  $('searchInput').addEventListener('input', (e) => renderSearch(e.target.value));

  // Keyboard shortcuts
  document.addEventListener('keydown', (e) => {
    if (!session || document.querySelector('dialog[open]')) return;
    if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
    if (e.key === 'ArrowLeft') goPrev();
    else if (e.key === 'ArrowRight') goNext();
    else if (/^[1-8]$/.test(e.key)) {
      const idx = Number(e.key) - 1;
      const btns = appMain.querySelectorAll('.opt-btn:not(:disabled)');
      if (btns[idx]) btns[idx].click();
    }
  });

  // Mobile Back button returns to Home instead of exiting app
  window.addEventListener('popstate', () => {
    const openDialog = document.querySelector('dialog[open]');
    if (openDialog) { openDialog.close(); return; }
    if (session) renderHome(true);
  });

  // Persist progress on background / close
  window.addEventListener('pagehide', () => saveState(true));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') saveState(true);
  });

  if ($('btnLogoutDevice')) $('btnLogoutDevice').onclick = () => { $('btnLogoutDevice').disabled = true; window.BC_AUTH?.logout?.(); };
  initDialogs();
  applyThemeUI();
  renderHome();
  pullAndMergeCloudProgress();

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
})();
