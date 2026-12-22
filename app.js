(() => {
  'use strict';

  const DATA = window.LOGISTICS_DATA;
  if (!DATA || !Array.isArray(DATA.questions)) {
    alert('Không thể tải dữ liệu câu hỏi. Vui lòng kiểm tra file data/questions.js');
    return;
  }

  const STORAGE_KEY = 'logistics_quiz_app_v1';

  // ---------- Helpers ----------
  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  function stripAccents(str) {
    return (str || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/g, 'd')
      .replace(/Đ/g, 'D')
      .toLowerCase();
  }

  function shuffleArray(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  function formatTime(sec) {
    const s = Math.max(0, Math.floor(sec));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  }

  function formatDate(iso) {
    try {
      const d = new Date(iso);
      return d.toLocaleString('vi-VN', {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
    } catch {
      return iso;
    }
  }

  function todayKey() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function showToast(msg) {
    const container = $('#toastContainer');
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = msg;
    container.appendChild(el);
    setTimeout(() => el.remove(), 2600);
  }

  // ---------- State & LocalStorage ----------
  const DEFAULT_STATE = {
    theme: 'light',
    autoNext: false,
    progress: {}, // { [qId]: { lastStatus: 'correct'|'wrong', correctCount: 0, wrongCount: 0 } }
    bookmarks: [], // [qId, ...]
    history: [], // [{ id, title, mode, date, total, correct, wrong, skipped, durationSec, items }]
    activeSession: null,
    streak: { count: 0, lastDate: null },
  };

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return structuredClone(DEFAULT_STATE);
      const parsed = JSON.parse(raw);
      return {
        ...structuredClone(DEFAULT_STATE),
        ...parsed,
        progress: parsed.progress || {},
        bookmarks: Array.isArray(parsed.bookmarks) ? parsed.bookmarks : [],
        history: Array.isArray(parsed.history) ? parsed.history : [],
        streak: parsed.streak || { count: 0, lastDate: null },
      };
    } catch {
      return structuredClone(DEFAULT_STATE);
    }
  }

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (e) {
      console.warn('LocalStorage save failed:', e);
    }
  }

  function touchStreak() {
    const today = todayKey();
    if (state.streak.lastDate === today) return;
    if (state.streak.lastDate) {
      const prev = new Date(state.streak.lastDate);
      const cur = new Date(today);
      const diffDays = Math.round((cur - prev) / 86400000);
      state.streak.count = diffDays === 1 ? state.streak.count + 1 : 1;
    } else {
      state.streak.count = 1;
    }
    state.streak.lastDate = today;
  }

  let state = loadState();
  const questionMap = new Map(DATA.questions.map((q) => [q.id, q]));
  const partMap = new Map(DATA.parts.map((p) => [p.id, p]));

  // Runtime UI state
  let currentView = 'dashboard';
  let activeGroupFilter = 'ALL';
  let timerInterval = null;
  let lastFinishedResult = null;
  let bankPageSize = 30;
  let bankFilteredQuestions = [];

  // ---------- Theme ----------
  function applyTheme() {
    document.documentElement.setAttribute('data-theme', state.theme);
    $('#themeIcon').textContent = state.theme === 'dark' ? '☀️' : '🌙';
  }

  function toggleTheme() {
    state.theme = state.theme === 'dark' ? 'light' : 'dark';
    saveState();
    applyTheme();
  }

  // ---------- View Navigation ----------
  function switchView(viewName) {
    if (currentView === 'quiz' && viewName !== 'quiz') {
      stopTimer();
    }
    currentView = viewName;
    $$('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${viewName}`));
    $$('#mainNav .nav-tab, #mobileNav .mobile-nav-item').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.view === viewName);
    });
    window.scrollTo({ top: 0, behavior: 'instant' });

    if (viewName === 'dashboard') renderDashboard();
    if (viewName === 'builder') updateBuilderAvailability();
    if (viewName === 'bank') renderBank(true);
    if (viewName === 'formulas') renderFormulasPage();
    if (viewName === 'history') renderHistory();
  }

  // ---------- Dashboard ----------
  function getStats() {
    const total = DATA.questions.length;
    let attempted = 0;
    let correctLatest = 0;
    let wrongLatest = 0;
    let totalCorrectHits = 0;
    let totalHits = 0;

    for (const q of DATA.questions) {
      const p = state.progress[q.id];
      if (p) {
        attempted++;
        if (p.lastStatus === 'correct') correctLatest++;
        if (p.lastStatus === 'wrong') wrongLatest++;
        totalCorrectHits += p.correctCount || 0;
        totalHits += (p.correctCount || 0) + (p.wrongCount || 0);
      }
    }

    const accuracy = totalHits > 0 ? Math.round((totalCorrectHits / totalHits) * 100) : 0;
    const completionPct = Math.round((attempted / total) * 100);
    return {
      total,
      attempted,
      correctLatest,
      wrongLatest,
      accuracy,
      completionPct,
      bookmarked: state.bookmarks.length,
    };
  }

  function renderDashboard() {
    const st = getStats();
    $('#statAttempted').textContent = `${st.attempted} / ${st.total}`;
    $('#statAccuracy').textContent = `${st.accuracy}%`;
    $('#statWrong').textContent = st.wrongLatest;
    $('#statBookmarked').textContent = st.bookmarked;
    $('#heroWrongCount').textContent = st.wrongLatest;
    $('#heroBookmarkCount').textContent = st.bookmarked;
    $('#btnReviewWrong').disabled = st.wrongLatest === 0;
    $('#btnReviewBookmark').disabled = st.bookmarked === 0;

    // Progress ring
    $('#overallPct').textContent = `${st.completionPct}%`;
    const circumference = 2 * Math.PI * 52;
    const offset = circumference * (1 - st.completionPct / 100);
    $('#overallProgressCircle').style.strokeDashoffset = offset;
    $('#streakBadge').textContent = `🔥 Chuỗi học: ${state.streak.count || 0} ngày`;

    // Resume banner
    const sess = state.activeSession;
    if (sess && Array.isArray(sess.items) && sess.items.length > 0) {
      const answered = sess.items.filter((it) => it.userAnswer).length;
      $('#resumeTitle').textContent = sess.title;
      $('#resumeMeta').textContent = `${sess.mode === 'exam' ? 'Thi thử' : 'Luyện tập'} • Đã làm ${answered}/${sess.items.length} câu`;
      $('#resumeBanner').classList.remove('hidden');
    } else {
      $('#resumeBanner').classList.add('hidden');
    }

    renderPartsGrid();
  }

  function renderPartsGrid() {
    const grid = $('#partsGrid');
    const filteredParts =
      activeGroupFilter === 'ALL'
        ? DATA.parts
        : DATA.parts.filter((p) => p.group === activeGroupFilter);

    grid.innerHTML = filteredParts
      .map((part) => {
        const qs = DATA.questions.filter((q) => q.partId === part.id);
        let done = 0;
        let correct = 0;
        qs.forEach((q) => {
          const pr = state.progress[q.id];
          if (pr) {
            done++;
            if (pr.lastStatus === 'correct') correct++;
          }
        });
        const pct = qs.length ? Math.round((correct / qs.length) * 100) : 0;
        return `
          <div class="part-card">
            <div>
              <div class="part-card-top">
                <span class="part-group-tag">Phần ${part.id} • ${escapeHtml(part.group)}</span>
                <span class="part-count">${qs.length} câu</span>
              </div>
              <div class="part-title" style="margin-top:8px;">${escapeHtml(part.title)}</div>
            </div>
            <div>
              <div class="part-progress-bar">
                <div class="part-progress-fill" style="width:${pct}%"></div>
              </div>
              <div class="part-card-foot" style="margin-top:8px;">
                <span>Đúng ${correct}/${qs.length} (Đã làm ${done})</span>
                <button class="btn btn-sm btn-secondary" data-start-part="${part.id}">Luyện phần này →</button>
              </div>
            </div>
          </div>
        `;
      })
      .join('');
  }

  // ---------- Quiz Session Creation ----------
  function buildQuizItems(questions, shuffleQ, shuffleA) {
    let list = shuffleQ ? shuffleArray(questions) : questions.slice();
    return list.map((q) => {
      const origKeys = ['A', 'B', 'C', 'D'];
      const order = shuffleA ? shuffleArray(origKeys) : origKeys;
      const mappedOptions = {};
      let correctDisplayKey = 'A';
      order.forEach((origKey, idx) => {
        const displayKey = origKeys[idx];
        mappedOptions[displayKey] = q.options[origKey];
        if (origKey === q.answer) {
          correctDisplayKey = displayKey;
        }
      });
      return {
        qId: q.id,
        options: mappedOptions,
        correctKey: correctDisplayKey,
        userAnswer: null,
      };
    });
  }

  function startQuizSession({ title, mode, questions, timeLimitSec = 0, shuffleQ = true, shuffleA = true }) {
    if (!questions || questions.length === 0) {
      showToast('Không có câu hỏi nào phù hợp!');
      return;
    }
    const items = buildQuizItems(questions, shuffleQ, shuffleA);
    state.activeSession = {
      id: Date.now(),
      title,
      mode, // 'practice' | 'exam'
      items,
      currentIndex: 0,
      timeLimitSec,
      elapsedSec: 0,
      startedAt: new Date().toISOString(),
      shuffleQ,
      shuffleA,
    };
    touchStreak();
    saveState();
    openActiveQuiz();
  }

  function openActiveQuiz() {
    if (!state.activeSession) return;
    switchView('quiz');
    $('#optAutoNext').checked = !!state.autoNext;
    $('#autoNextWrap').classList.toggle('hidden', state.activeSession.mode === 'exam');
    $('#quizModeBadge').textContent = state.activeSession.mode === 'exam' ? '⏱️ Thi thử' : '💡 Luyện tập';
    $('#quizTitleText').textContent = state.activeSession.title;
    renderCurrentQuestion();
    renderNavGrid();
    startTimer();
  }

  function startTimer() {
    stopTimer();
    const sess = state.activeSession;
    if (!sess) return;
    const timerEl = $('#quizTimer');
    const hasLimit = sess.mode === 'exam' && sess.timeLimitSec > 0;
    timerEl.classList.remove('hidden', 'danger');

    const updateDisplay = () => {
      if (hasLimit) {
        const remaining = sess.timeLimitSec - sess.elapsedSec;
        timerEl.textContent = `⏱️ ${formatTime(remaining)}`;
        timerEl.classList.toggle('danger', remaining <= 120);
        if (remaining <= 0) {
          stopTimer();
          showToast('Hết giờ làm bài! Hệ thống tự động nộp bài.');
          finishQuizSession();
        }
      } else {
        timerEl.textContent = `⏱️ ${formatTime(sess.elapsedSec)}`;
      }
    };

    updateDisplay();
    timerInterval = setInterval(() => {
      if (!state.activeSession || currentView !== 'quiz') {
        stopTimer();
        return;
      }
      state.activeSession.elapsedSec++;
      if (state.activeSession.elapsedSec % 5 === 0) saveState();
      updateDisplay();
    }, 1000);
  }

  function stopTimer() {
    if (timerInterval) {
      clearInterval(timerInterval);
      timerInterval = null;
    }
  }

  function renderCurrentQuestion() {
    const sess = state.activeSession;
    if (!sess) return;
    const idx = sess.currentIndex;
    const item = sess.items[idx];
    const q = questionMap.get(item.qId);
    const part = partMap.get(q.partId);

    const answeredCount = sess.items.filter((it) => it.userAnswer).length;
    $('#quizAnsweredCount').textContent = `${answeredCount}/${sess.items.length}`;
    $('#quizProgressFill').style.width = `${Math.round((answeredCount / sess.items.length) * 100)}%`;

    $('#qNumberLabel').textContent = `Câu ${idx + 1} / ${sess.items.length}`;
    $('#qOriginLabel').textContent = `Câu #${q.id} • Phần ${part.id}`;
    $('#qText').textContent = q.question;

    const isBookmarked = state.bookmarks.includes(q.id);
    const bmBtn = $('#btnBookmarkQ');
    bmBtn.textContent = isBookmarked ? '★' : '☆';
    bmBtn.classList.toggle('bookmarked', isBookmarked);

    const isPractice = sess.mode === 'practice';
    const isAnswered = !!item.userAnswer;
    const lockOptions = isPractice && isAnswered;

    const optsHtml = ['A', 'B', 'C', 'D']
      .map((key) => {
        let cls = 'option-btn';
        if (isPractice && isAnswered) {
          if (key === item.correctKey) cls += ' correct';
          else if (key === item.userAnswer) cls += ' wrong';
        } else if (key === item.userAnswer) {
          cls += ' selected';
        }
        return `
          <button class="${cls}" data-opt="${key}" ${lockOptions ? 'disabled' : ''}>
            <span class="option-key">${key}</span>
            <span>${escapeHtml(item.options[key])}</span>
          </button>
        `;
      })
      .join('');
    $('#optionsList').innerHTML = optsHtml;

    // Explanation
    const expBox = $('#explanationBox');
    if (isPractice && isAnswered) {
      const isRight = item.userAnswer === item.correctKey;
      expBox.classList.remove('hidden', 'is-correct', 'is-wrong');
      expBox.classList.add(isRight ? 'is-correct' : 'is-wrong');
      $('#explanationHead').textContent = isRight
        ? `✅ Chính xác! Đáp án đúng là ${item.correctKey}.`
        : `❌ Chưa đúng. Đáp án đúng là ${item.correctKey}.`;
      $('#explanationText').textContent = q.explanation;
    } else {
      expBox.classList.add('hidden');
    }

    $('#btnPrevQ').disabled = idx === 0;
    $('#btnNextQ').textContent = idx === sess.items.length - 1 ? 'Nộp bài ✓' : 'Câu tiếp theo →';
  }

  function renderNavGrid() {
    const sess = state.activeSession;
    if (!sess) return;
    const isPractice = sess.mode === 'practice';
    $('#qNavGrid').innerHTML = sess.items
      .map((it, i) => {
        let cls = 'q-nav-btn';
        if (i === sess.currentIndex) cls += ' current';
        if (it.userAnswer) {
          if (isPractice) {
            cls += it.userAnswer === it.correctKey ? ' correct' : ' wrong';
          } else {
            cls += ' answered';
          }
        }
        if (state.bookmarks.includes(it.qId)) cls += ' flagged';
        return `<button class="${cls}" data-jump="${i}">${i + 1}</button>`;
      })
      .join('');
  }

  function recordQuestionProgress(qId, isCorrect) {
    const prev = state.progress[qId] || { lastStatus: null, correctCount: 0, wrongCount: 0 };
    prev.lastStatus = isCorrect ? 'correct' : 'wrong';
    if (isCorrect) prev.correctCount++;
    else prev.wrongCount++;
    state.progress[qId] = prev;
  }

  function selectOption(key) {
    const sess = state.activeSession;
    if (!sess) return;
    const item = sess.items[sess.currentIndex];
    if (sess.mode === 'practice' && item.userAnswer) return;

    item.userAnswer = key;
    if (sess.mode === 'practice') {
      const isRight = key === item.correctKey;
      recordQuestionProgress(item.qId, isRight);
      touchStreak();
      saveState();
      renderCurrentQuestion();
      renderNavGrid();

      if (isRight && state.autoNext && sess.currentIndex < sess.items.length - 1) {
        setTimeout(() => {
          if (state.activeSession === sess && currentView === 'quiz') {
            sess.currentIndex++;
            saveState();
            renderCurrentQuestion();
            renderNavGrid();
          }
        }, 650);
      }
    } else {
      saveState();
      renderCurrentQuestion();
      renderNavGrid();
    }
  }

  function toggleBookmark(qId) {
    const idx = state.bookmarks.indexOf(qId);
    if (idx >= 0) {
      state.bookmarks.splice(idx, 1);
      showToast('Đã bỏ đánh dấu câu hỏi');
    } else {
      state.bookmarks.push(qId);
      showToast('Đã lưu câu hỏi vào danh sách đánh dấu ⭐');
    }
    saveState();
  }

  function finishQuizSession() {
    const sess = state.activeSession;
    if (!sess) return;
    stopTimer();

    let correct = 0;
    let wrong = 0;
    let skipped = 0;

    sess.items.forEach((it) => {
      if (!it.userAnswer) {
        skipped++;
      } else if (it.userAnswer === it.correctKey) {
        correct++;
        if (sess.mode === 'exam') recordQuestionProgress(it.qId, true);
      } else {
        wrong++;
        if (sess.mode === 'exam') recordQuestionProgress(it.qId, false);
      }
    });

    const resultRecord = {
      id: sess.id,
      title: sess.title,
      mode: sess.mode,
      date: new Date().toISOString(),
      total: sess.items.length,
      correct,
      wrong,
      skipped,
      durationSec: sess.elapsedSec,
      items: sess.items,
    };

    state.history.unshift(resultRecord);
    if (state.history.length > 50) state.history = state.history.slice(0, 50);
    state.activeSession = null;
    touchStreak();
    saveState();

    lastFinishedResult = resultRecord;
    renderResultView(resultRecord, 'all');
    switchView('result');
  }

  // ---------- Result View ----------
  function renderResultView(res, filter = 'all') {
    const pct = res.total ? Math.round((res.correct / res.total) * 100) : 0;
    $('#resultScorePct').textContent = `${pct}%`;
    $('#resultScoreRatio').textContent = `${res.correct}/${res.total} đúng`;
    $('#resultModeBadge').textContent = res.mode === 'exam' ? '⏱️ Kết quả Thi thử' : '💡 Kết quả Luyện tập';
    $('#resultHeadline').textContent =
      pct >= 85 ? 'Xuất sắc! Bạn nắm rất chắc kiến thức 🎉' :
      pct >= 65 ? 'Khá tốt! Ôn thêm các câu sai để đạt điểm tối đa 💪' :
      'Cần ôn tập thêm! Xem kỹ giải thích bên dưới nhé 📚';
    $('#resultSubline').textContent = `${res.title} • Hoàn thành lúc ${formatDate(res.date)}`;

    const circle = $('#resultScoreCircle');
    circle.style.borderColor = pct >= 80 ? 'var(--green)' : pct >= 50 ? 'var(--primary)' : 'var(--red)';

    $('#resCorrect').textContent = res.correct;
    $('#resWrong').textContent = res.wrong;
    $('#resSkipped').textContent = res.skipped;
    $('#resTime').textContent = formatTime(res.durationSec);
    $('#btnRetryWrongFromResult').disabled = res.wrong + res.skipped === 0;

    $$('#resultFilterChips .chip').forEach((c) => c.classList.toggle('active', c.dataset.filter === filter));

    const filteredItems = res.items.filter((it) => {
      if (filter === 'correct') return it.userAnswer === it.correctKey;
      if (filter === 'wrong') return it.userAnswer && it.userAnswer !== it.correctKey;
      if (filter === 'skipped') return !it.userAnswer;
      return true;
    });

    if (filteredItems.length === 0) {
      $('#resultReviewList').innerHTML = `<div class="card muted" style="text-align:center;">Không có câu hỏi nào trong mục lọc này.</div>`;
      return;
    }

    $('#resultReviewList').innerHTML = filteredItems
      .map((it) => {
        const q = questionMap.get(it.qId);
        const origIdx = res.items.indexOf(it) + 1;
        const status = !it.userAnswer ? 'skipped' : it.userAnswer === it.correctKey ? 'correct' : 'wrong';
        const statusBadge =
          status === 'correct'
            ? '<span class="badge badge-green">Đúng</span>'
            : status === 'wrong'
              ? '<span class="badge badge-red">Sai</span>'
              : '<span class="badge badge-amber">Bỏ trống</span>';

        const optsHtml = ['A', 'B', 'C', 'D']
          .map((k) => {
            let cls = 'review-opt';
            if (k === it.correctKey) cls += ' is-right';
            else if (k === it.userAnswer) cls += ' is-user-wrong';
            const tag =
              k === it.correctKey ? ' ✓' : k === it.userAnswer ? ' (Bạn chọn)' : '';
            return `<div class="${cls}"><strong>${k}.</strong> ${escapeHtml(it.options[k])}${tag}</div>`;
          })
          .join('');

        return `
          <div class="review-card status-${status}">
            <div class="review-top">
              <strong>Câu ${origIdx} <span class="muted">(Gốc #${q.id} • Phần ${q.partId})</span></strong>
              ${statusBadge}
            </div>
            <div class="review-q">${escapeHtml(q.question)}</div>
            <div class="review-opts">${optsHtml}</div>
            <div class="review-exp"><strong>Giải thích:</strong> ${escapeHtml(q.explanation)}</div>
          </div>
        `;
      })
      .join('');
  }

  // ---------- Builder ----------
  function initBuilder() {
    $('#builderPartsList').innerHTML = DATA.parts
      .map(
        (p) => `
        <label class="part-check-item">
          <input type="checkbox" class="builder-part-cb" value="${p.id}" checked />
          <span><strong>Phần ${p.id}:</strong> ${escapeHtml(p.title)}</span>
          <span class="part-check-count">${p.count} câu</span>
        </label>
      `
      )
      .join('');

    // Populate bank part filter too
    $('#bankPartFilter').innerHTML =
      `<option value="ALL">Tất cả 23 phần (329 câu)</option>` +
      DATA.parts
        .map((p) => `<option value="${p.id}">Phần ${p.id}: ${escapeHtml(p.title)} (${p.count})</option>`)
        .join('');
  }

  function getBuilderMatchingQuestions() {
    const selectedParts = new Set(
      $$('.builder-part-cb:checked').map((cb) => Number(cb.value))
    );
    const source = $('#builderSource').value;

    return DATA.questions.filter((q) => {
      if (!selectedParts.has(q.partId)) return false;
      const pr = state.progress[q.id];
      if (source === 'unanswered') return !pr;
      if (source === 'wrong') return pr && pr.lastStatus === 'wrong';
      if (source === 'bookmarked') return state.bookmarks.includes(q.id);
      return true;
    });
  }

  function updateBuilderAvailability() {
    const list = getBuilderMatchingQuestions();
    $('#builderAvailableCount').textContent = list.length;
    $('#btnStartCustomQuiz').disabled = list.length === 0;
  }

  // ---------- Question Bank ----------
  function renderBank(resetLimit = false) {
    if (resetLimit) bankPageSize = 30;
    const query = stripAccents($('#bankSearch').value.trim());
    const partVal = $('#bankPartFilter').value;
    const statusVal = $('#bankStatusFilter').value;
    const showAns = $('#bankShowAnswers').checked;

    bankFilteredQuestions = DATA.questions.filter((q) => {
      if (partVal !== 'ALL' && q.partId !== Number(partVal)) return false;
      const pr = state.progress[q.id];
      if (statusVal === 'unanswered' && pr) return false;
      if (statusVal === 'correct' && (!pr || pr.lastStatus !== 'correct')) return false;
      if (statusVal === 'wrong' && (!pr || pr.lastStatus !== 'wrong')) return false;
      if (statusVal === 'bookmarked' && !state.bookmarks.includes(q.id)) return false;

      if (query) {
        const hay = stripAccents(
          `cau ${q.id} ${q.question} ${Object.values(q.options).join(' ')} ${q.explanation}`
        );
        if (!hay.includes(query)) return false;
      }
      return true;
    });

    $('#bankResultCount').textContent = `Tìm thấy ${bankFilteredQuestions.length} câu hỏi`;
    $('#btnPracticeFilteredBank').disabled = bankFilteredQuestions.length === 0;

    const slice = bankFilteredQuestions.slice(0, bankPageSize);
    if (slice.length === 0) {
      $('#bankList').innerHTML = `<div class="card muted" style="text-align:center;">Không tìm thấy câu hỏi nào khớp với bộ lọc.</div>`;
      $('#bankLoadMoreWrap').classList.add('hidden');
      return;
    }

    $('#bankList').innerHTML = slice
      .map((q) => {
        const isBm = state.bookmarks.includes(q.id);
        const pr = state.progress[q.id];
        const statusBadge = !pr
          ? '<span class="badge badge-primary">Chưa làm</span>'
          : pr.lastStatus === 'correct'
            ? '<span class="badge badge-green">Đã đúng</span>'
            : '<span class="badge badge-red">Từng sai</span>';

        const optsHtml = ['A', 'B', 'C', 'D']
          .map((k) => {
            const isRight = showAns && k === q.answer;
            return `<div class="review-opt ${isRight ? 'is-right' : ''}"><strong>${k}.</strong> ${escapeHtml(q.options[k])}${isRight ? ' ✓' : ''}</div>`;
          })
          .join('');

        return `
          <div class="review-card">
            <div class="review-top">
              <strong>Câu #${q.id} <span class="muted">• Phần ${q.partId}</span></strong>
              <div style="display:flex;align-items:center;gap:8px;">
                ${statusBadge}
                <button class="icon-btn-sm ${isBm ? 'bookmarked' : ''}" data-bank-bm="${q.id}" title="Đánh dấu">${isBm ? '★' : '☆'}</button>
              </div>
            </div>
            <div class="review-q">${escapeHtml(q.question)}</div>
            <div class="review-opts">${optsHtml}</div>
            ${showAns ? `<div class="review-exp"><strong>Đáp án ${q.answer}:</strong> ${escapeHtml(q.explanation)}</div>` : ''}
          </div>
        `;
      })
      .join('');

    $('#bankLoadMoreWrap').classList.toggle('hidden', bankFilteredQuestions.length <= bankPageSize);
  }

  // ---------- Formulas & Calculator ----------
  function buildFormulasMarkup() {
    const items = DATA.formulas
      .map(
        (f) => `
        <div class="formula-item">
          <strong>${escapeHtml(f.name)}</strong>
          <code>${escapeHtml(f.formula)}</code>
        </div>
      `
      )
      .join('');
    return `
      <div class="formula-grid">${items}</div>
      <div class="formula-legend">${escapeHtml(DATA.formulaLegend)}</div>
    `;
  }

  let currentCalc = 'eoq';
  function renderCalculator(type) {
    currentCalc = type;
    $$('#calcTabs .chip').forEach((c) => c.classList.toggle('active', c.dataset.calc === type));
    const body = $('#calcBody');

    if (type === 'eoq') {
      body.innerHTML = `
        <div class="form-group"><label>Nhu cầu năm (D)</label><input type="number" id="cD" class="input" placeholder="VD: 10000" /></div>
        <div class="form-group"><label>Chi phí 1 lần đặt hàng (S)</label><input type="number" id="cS" class="input" placeholder="VD: 50" /></div>
        <div class="form-group"><label>Chi phí lưu kho 1 đv/năm (H)</label><input type="number" id="cH" class="input" placeholder="VD: 2" /></div>
        <button class="btn btn-primary" id="btnCalcRun">Tính EOQ</button>
        <div class="calc-result hidden" id="calcResult"></div>
      `;
    } else if (type === 'rop') {
      body.innerHTML = `
        <div class="form-group"><label>Mức dùng bình quân ngày (d)</label><input type="number" id="c_d" class="input" placeholder="VD: 40" /></div>
        <div class="form-group"><label>Thời gian chờ hàng (L - ngày)</label><input type="number" id="c_L" class="input" placeholder="VD: 5" /></div>
        <div class="form-group"><label>Dự trữ bảo hiểm (SS, mặc định 0)</label><input type="number" id="c_SS" class="input" value="0" /></div>
        <button class="btn btn-primary" id="btnCalcRun">Tính ROP</button>
        <div class="calc-result hidden" id="calcResult"></div>
      `;
    } else if (type === 'poq') {
      body.innerHTML = `
        <div class="form-row">
          <div class="form-group"><label>Nhu cầu năm (D)</label><input type="number" id="pD" class="input" /></div>
          <div class="form-group"><label>Chi phí chuẩn bị (S)</label><input type="number" id="pS" class="input" /></div>
        </div>
        <div class="form-row">
          <div class="form-group"><label>Chi phí lưu kho (H)</label><input type="number" id="pH" class="input" /></div>
          <div class="form-group"><label>Mức dùng/ngày (d)</label><input type="number" id="pd" class="input" /></div>
        </div>
        <div class="form-group"><label>Mức sản xuất/ngày (p)</label><input type="number" id="pp" class="input" /></div>
        <button class="btn btn-primary" id="btnCalcRun">Tính POQ & Qmax</button>
        <div class="calc-result hidden" id="calcResult"></div>
      `;
    } else if (type === 'transit') {
      body.innerHTML = `
        <div class="form-row">
          <div class="form-group"><label>Tỷ lệ chi phí dự trữ (I, vd 0.2)</label><input type="number" step="0.01" id="tI" class="input" /></div>
          <div class="form-group"><label>Giá 1 sản phẩm (C)</label><input type="number" id="tC" class="input" /></div>
        </div>
        <div class="form-row">
          <div class="form-group"><label>Nhu cầu năm (D)</label><input type="number" id="tD" class="input" /></div>
          <div class="form-group"><label>Số ngày vận chuyển (T)</label><input type="number" id="tT" class="input" /></div>
        </div>
        <button class="btn btn-primary" id="btnCalcRun">Tính Dự trữ trên đường</button>
        <div class="calc-result hidden" id="calcResult"></div>
      `;
    }

    $('#btnCalcRun').addEventListener('click', runCalculation);
  }

  function runCalculation() {
    const out = $('#calcResult');
    out.classList.remove('hidden');
    if (currentCalc === 'eoq') {
      const D = Number($('#cD').value), S = Number($('#cS').value), H = Number($('#cH').value);
      if (D <= 0 || S <= 0 || H <= 0) { out.textContent = 'Vui lòng nhập D, S, H > 0.'; return; }
      const q = Math.sqrt((2 * D * S) / H);
      const orders = D / q;
      const tc = orders * S + (q / 2) * H;
      out.innerHTML = `Q* = ${q.toFixed(2)} đv<br>Số lần đặt/năm ≈ ${orders.toFixed(2)}<br>Tổng CP đặt & lưu kho = ${tc.toFixed(2)}`;
    } else if (currentCalc === 'rop') {
      const d = Number($('#c_d').value), L = Number($('#c_L').value), ss = Number($('#c_SS').value || 0);
      if (d <= 0 || L < 0) { out.textContent = 'Vui lòng nhập d > 0 và L ≥ 0.'; return; }
      out.textContent = `ROP = ${(d * L + ss).toFixed(2)} đơn vị`;
    } else if (currentCalc === 'poq') {
      const D = Number($('#pD').value), S = Number($('#pS').value), H = Number($('#pH').value);
      const d = Number($('#pd').value), p = Number($('#pp').value);
      if (D <= 0 || S <= 0 || H <= 0 || d <= 0 || p <= d) {
        out.textContent = 'Vui lòng nhập số dương và p > d.';
        return;
      }
      const factor = 1 - d / p;
      const q = Math.sqrt((2 * D * S) / (H * factor));
      const qmax = q * factor;
      out.innerHTML = `Q* (POQ) = ${q.toFixed(2)} đv<br>Tồn kho tối đa (Qmax) = ${qmax.toFixed(2)} đv`;
    } else if (currentCalc === 'transit') {
      const I = Number($('#tI').value), C = Number($('#tC').value), D = Number($('#tD').value), T = Number($('#tT').value);
      if (I <= 0 || C <= 0 || D <= 0 || T <= 0) { out.textContent = 'Vui lòng nhập đầy đủ số > 0.'; return; }
      const val = (I * C * D * T) / 365;
      out.textContent = `Chi phí dự trữ trên đường = ${val.toLocaleString('vi-VN', { maximumFractionDigits: 2 })}`;
    }
  }

  function renderFormulasPage() {
    $('#formulaGrid').innerHTML = DATA.formulas
      .map((f) => `<div class="formula-item"><strong>${escapeHtml(f.name)}</strong><code>${escapeHtml(f.formula)}</code></div>`)
      .join('');
    $('#formulaLegendBox').textContent = DATA.formulaLegend;
    $('#notesList').innerHTML = DATA.notes
      .map((n) => `<div class="note-item"><strong>${escapeHtml(n.title)}</strong>${escapeHtml(n.content)}</div>`)
      .join('');
    renderCalculator(currentCalc);
  }

  // ---------- History ----------
  function renderHistory() {
    const container = $('#historyList');
    if (state.history.length === 0) {
      container.innerHTML = `<p class="muted" style="text-align:center;padding:20px 0;">Chưa có bài làm nào được lưu. Hãy bắt đầu luyện tập ngay!</p>`;
      return;
    }
    container.innerHTML = state.history
      .map((h) => {
        const pct = h.total ? Math.round((h.correct / h.total) * 100) : 0;
        const badgeCls = pct >= 80 ? 'badge-green' : pct >= 50 ? 'badge-primary' : 'badge-red';
        return `
          <div class="history-item">
            <div class="history-left">
              <h4>${escapeHtml(h.title)}</h4>
              <div class="history-meta">
                ${h.mode === 'exam' ? '⏱️ Thi thử' : '💡 Luyện tập'} • ${formatDate(h.date)} • Thời gian: ${formatTime(h.durationSec)}
              </div>
            </div>
            <div style="display:flex;align-items:center;gap:10px;">
              <span class="history-score ${badgeCls}">${h.correct}/${h.total} (${pct}%)</span>
              <button class="btn btn-sm btn-outline" data-view-history="${h.id}">Xem lại</button>
            </div>
          </div>
        `;
      })
      .join('');
  }

  // ---------- Modals ----------
  function openModal(id) {
    if (id === 'formulaModal') {
      $('#formulaModalBody').innerHTML = buildFormulasMarkup();
    }
    $(`#${id}`).classList.remove('hidden');
  }

  function closeModal(id) {
    $(`#${id}`).classList.add('hidden');
  }

  // ---------- Event Listeners ----------
  function bindEvents() {
    // Nav
    $('#btnHomeLogo').addEventListener('click', () => switchView('dashboard'));
    $$('#mainNav .nav-tab, #mobileNav .mobile-nav-item').forEach((btn) => {
      btn.addEventListener('click', () => switchView(btn.dataset.view));
    });

    // Topbar actions
    $('#btnThemeToggle').addEventListener('click', toggleTheme);
    $('#btnQuickFormula').addEventListener('click', () => openModal('formulaModal'));
    $('#btnQuizFormula').addEventListener('click', () => openModal('formulaModal'));
    $('#btnDataModal').addEventListener('click', () => openModal('dataModal'));

    // Close modals
    $$('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
    });
    $$('.modal-backdrop').forEach((bd) => {
      bd.addEventListener('click', (e) => {
        if (e.target === bd) bd.classList.add('hidden');
      });
    });

    // Dashboard CTAs
    $('#btnResumeSession').addEventListener('click', openActiveQuiz);
    $('#btnDiscardSession').addEventListener('click', () => {
      if (confirm('Bạn có chắc muốn hủy phiên làm bài đang dở?')) {
        state.activeSession = null;
        saveState();
        renderDashboard();
      }
    });

    $('#btnQuickPractice').addEventListener('click', () => {
      const qs = shuffleArray(DATA.questions).slice(0, 20);
      startQuizSession({
        title: 'Luyện tập nhanh (20 câu ngẫu nhiên)',
        mode: 'practice',
        questions: qs,
        shuffleQ: true,
        shuffleA: true,
      });
    });

    $('#btnMockExam').addEventListener('click', () => {
      const qs = shuffleArray(DATA.questions).slice(0, 50);
      startQuizSession({
        title: 'Thi thử chuẩn Logistics (50 câu)',
        mode: 'exam',
        questions: qs,
        timeLimitSec: 45 * 60,
        shuffleQ: true,
        shuffleA: true,
      });
    });

    $('#btnReviewWrong').addEventListener('click', () => {
      const wrongQs = DATA.questions.filter((q) => state.progress[q.id]?.lastStatus === 'wrong');
      startQuizSession({
        title: `Ôn tập câu làm sai (${wrongQs.length} câu)`,
        mode: 'practice',
        questions: wrongQs,
        shuffleQ: true,
        shuffleA: true,
      });
    });

    $('#btnReviewBookmark').addEventListener('click', () => {
      const bmQs = DATA.questions.filter((q) => state.bookmarks.includes(q.id));
      startQuizSession({
        title: `Ôn tập câu đã đánh dấu (${bmQs.length} câu)`,
        mode: 'practice',
        questions: bmQs,
        shuffleQ: true,
        shuffleA: true,
      });
    });

    // Group filter chips & Part cards
    $('#groupFilterChips').addEventListener('click', (e) => {
      const chip = e.target.closest('.chip');
      if (!chip) return;
      activeGroupFilter = chip.dataset.group;
      $$('#groupFilterChips .chip').forEach((c) => c.classList.toggle('active', c === chip));
      renderPartsGrid();
    });

    $('#partsGrid').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-start-part]');
      if (!btn) return;
      const partId = Number(btn.dataset.startPart);
      const part = partMap.get(partId);
      const qs = DATA.questions.filter((q) => q.partId === partId);
      startQuizSession({
        title: `Phần ${part.id}: ${part.title}`,
        mode: 'practice',
        questions: qs,
        shuffleQ: false,
        shuffleA: false,
      });
    });

    // Builder
    $$('.mode-card').forEach((card) => {
      card.addEventListener('click', () => {
        $$('.mode-card').forEach((c) => c.classList.remove('active'));
        card.classList.add('active');
        card.querySelector('input').checked = true;
        const isExam = card.dataset.mode === 'exam';
        $('#examTimeRow').classList.toggle('hidden', !isExam);
      });
    });
    $('#examTimeRow').classList.add('hidden');

    $('#builderSource').addEventListener('change', updateBuilderAvailability);
    $('#builderPartsList').addEventListener('change', updateBuilderAvailability);
    $('#btnSelectAllParts').addEventListener('click', () => {
      $$('.builder-part-cb').forEach((cb) => (cb.checked = true));
      updateBuilderAvailability();
    });
    $('#btnClearAllParts').addEventListener('click', () => {
      $$('.builder-part-cb').forEach((cb) => (cb.checked = false));
      updateBuilderAvailability();
    });

    $('#btnStartCustomQuiz').addEventListener('click', () => {
      const pool = getBuilderMatchingQuestions();
      if (pool.length === 0) return;
      const mode = document.querySelector('input[name="quizMode"]:checked').value;
      const count = Number($('#builderCount').value);
      const shuffleQ = $('#optShuffleQ').checked;
      const shuffleA = $('#optShuffleA').checked;
      const timeMin = mode === 'exam' ? Number($('#builderTime').value) : 0;

      const selected = (shuffleQ ? shuffleArray(pool) : pool).slice(0, count);
      startQuizSession({
        title: mode === 'exam' ? `Đề thi tùy chỉnh (${selected.length} câu)` : `Luyện tập tùy chỉnh (${selected.length} câu)`,
        mode,
        questions: selected,
        timeLimitSec: timeMin * 60,
        shuffleQ: false, // already shuffled above if requested
        shuffleA,
      });
    });

    // Quiz Runner
    $('#btnExitQuiz').addEventListener('click', () => {
      saveState();
      showToast('Đã tự động lưu phiên làm bài. Bạn có thể tiếp tục bất cứ lúc nào!');
      switchView('dashboard');
    });

    $('#optionsList').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-opt]');
      if (!btn || btn.disabled) return;
      selectOption(btn.dataset.opt);
    });

    $('#btnPrevQ').addEventListener('click', () => {
      const sess = state.activeSession;
      if (!sess || sess.currentIndex <= 0) return;
      sess.currentIndex--;
      saveState();
      renderCurrentQuestion();
      renderNavGrid();
    });

    $('#btnNextQ').addEventListener('click', () => {
      const sess = state.activeSession;
      if (!sess) return;
      if (sess.currentIndex < sess.items.length - 1) {
        sess.currentIndex++;
        saveState();
        renderCurrentQuestion();
        renderNavGrid();
      } else {
        $('#btnSubmitQuiz').click();
      }
    });

    $('#optAutoNext').addEventListener('change', (e) => {
      state.autoNext = e.target.checked;
      saveState();
    });

    $('#btnBookmarkQ').addEventListener('click', () => {
      const sess = state.activeSession;
      if (!sess) return;
      toggleBookmark(sess.items[sess.currentIndex].qId);
      renderCurrentQuestion();
      renderNavGrid();
    });

    $('#qNavGrid').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-jump]');
      if (!btn || !state.activeSession) return;
      state.activeSession.currentIndex = Number(btn.dataset.jump);
      saveState();
      renderCurrentQuestion();
      renderNavGrid();
      $('#quizSidebar').classList.remove('open');
    });

    $('#btnOpenNavDrawer').addEventListener('click', () => $('#quizSidebar').classList.add('open'));
    $('#btnCloseNavDrawer').addEventListener('click', () => $('#quizSidebar').classList.remove('open'));

    $('#btnSubmitQuiz').addEventListener('click', () => {
      const sess = state.activeSession;
      if (!sess) return;
      const unanswered = sess.items.filter((it) => !it.userAnswer).length;
      const msg =
        unanswered > 0
          ? `Bạn còn ${unanswered} câu chưa chọn đáp án. Bạn vẫn muốn nộp bài?`
          : 'Xác nhận nộp bài và xem kết quả chi tiết?';
      if (confirm(msg)) {
        finishQuizSession();
      }
    });

    // Result actions
    $('#resultFilterChips').addEventListener('click', (e) => {
      const chip = e.target.closest('.chip');
      if (!chip || !lastFinishedResult) return;
      renderResultView(lastFinishedResult, chip.dataset.filter);
    });

    $('#btnRetryWrongFromResult').addEventListener('click', () => {
      if (!lastFinishedResult) return;
      const wrongQs = lastFinishedResult.items
        .filter((it) => it.userAnswer !== it.correctKey)
        .map((it) => questionMap.get(it.qId));
      startQuizSession({
        title: `Làm lại câu sai (${wrongQs.length} câu)`,
        mode: 'practice',
        questions: wrongQs,
        shuffleQ: true,
        shuffleA: true,
      });
    });

    $('#btnRetrySameQuiz').addEventListener('click', () => {
      if (!lastFinishedResult) return;
      const qs = lastFinishedResult.items.map((it) => questionMap.get(it.qId));
      startQuizSession({
        title: lastFinishedResult.title,
        mode: lastFinishedResult.mode,
        questions: qs,
        timeLimitSec: lastFinishedResult.mode === 'exam' ? Math.max(15, Math.ceil(qs.length * 0.9)) * 60 : 0,
        shuffleQ: true,
        shuffleA: true,
      });
    });

    $('#btnBackDashboard').addEventListener('click', () => switchView('dashboard'));

    // Bank
    $('#bankSearch').addEventListener('input', () => renderBank(true));
    $('#bankPartFilter').addEventListener('change', () => renderBank(true));
    $('#bankStatusFilter').addEventListener('change', () => renderBank(true));
    $('#bankShowAnswers').addEventListener('change', () => renderBank(false));
    $('#btnBankLoadMore').addEventListener('click', () => {
      bankPageSize += 40;
      renderBank(false);
    });
    $('#btnPracticeFilteredBank').addEventListener('click', () => {
      startQuizSession({
        title: `Luyện bộ câu đã lọc (${bankFilteredQuestions.length} câu)`,
        mode: 'practice',
        questions: bankFilteredQuestions,
        shuffleQ: false,
        shuffleA: false,
      });
    });
    $('#bankList').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-bank-bm]');
      if (!btn) return;
      toggleBookmark(Number(btn.dataset.bankBm));
      renderBank(false);
    });

    // Calculator tabs
    $('#calcTabs').addEventListener('click', (e) => {
      const chip = e.target.closest('.chip');
      if (!chip) return;
      renderCalculator(chip.dataset.calc);
    });

    // History
    $('#historyList').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-view-history]');
      if (!btn) return;
      const rec = state.history.find((h) => String(h.id) === btn.dataset.viewHistory);
      if (!rec) return;
      lastFinishedResult = rec;
      renderResultView(rec, 'all');
      switchView('result');
    });

    $('#btnClearHistory').addEventListener('click', () => {
      if (confirm('Xóa toàn bộ lịch sử các bài thi? (Tiến độ câu đúng/sai vẫn giữ nguyên)')) {
        state.history = [];
        saveState();
        renderHistory();
        showToast('Đã xóa lịch sử bài làm');
      }
    });

    // Data Export / Import / Reset
    $('#btnExportData').addEventListener('click', () => {
      const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `logistics-quiz-backup-${todayKey()}.json`;
      a.click();
      URL.revokeObjectURL(url);
      showToast('Đã tải xuống file sao lưu!');
    });

    $('#inputImportData').addEventListener('change', (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const imported = JSON.parse(reader.result);
          if (!imported || typeof imported !== 'object') throw new Error('Invalid');
          state = {
            ...structuredClone(DEFAULT_STATE),
            ...imported,
          };
          saveState();
          applyTheme();
          closeModal('dataModal');
          switchView('dashboard');
          showToast('Đã khôi phục dữ liệu thành công!');
        } catch {
          showToast('File sao lưu không hợp lệ!');
        }
      };
      reader.readAsText(file);
      e.target.value = '';
    });

    $('#btnResetAllData').addEventListener('click', () => {
      if (confirm('CẢNH BÁO: Toàn bộ tiến độ, câu sai, đánh dấu và lịch sử sẽ bị xóa vĩnh viễn. Bạn chắc chắn chứ?')) {
        const themeKeep = state.theme;
        state = structuredClone(DEFAULT_STATE);
        state.theme = themeKeep;
        saveState();
        closeModal('dataModal');
        switchView('dashboard');
        showToast('Đã đặt lại toàn bộ dữ liệu học tập');
      }
    });

    // Keyboard Shortcuts
    document.addEventListener('keydown', (e) => {
      if (e.target.matches('input, textarea, select')) return;
      if (e.key.toLowerCase() === 'f') {
        e.preventDefault();
        const modal = $('#formulaModal');
        if (modal.classList.contains('hidden')) openModal('formulaModal');
        else closeModal('formulaModal');
        return;
      }
      if (e.key === 'Escape') {
        $$('.modal-backdrop').forEach((m) => m.classList.add('hidden'));
        $('#quizSidebar').classList.remove('open');
        return;
      }
      if (currentView !== 'quiz' || !state.activeSession) return;

      const k = e.key.toUpperCase();
      if (['A', 'B', 'C', 'D'].includes(k)) {
        selectOption(k);
      } else if (['1', '2', '3', '4'].includes(k)) {
        selectOption(['A', 'B', 'C', 'D'][Number(k) - 1]);
      } else if (e.key === 'ArrowRight') {
        $('#btnNextQ').click();
      } else if (e.key === 'ArrowLeft') {
        $('#btnPrevQ').click();
      } else if (k === 'B') {
        $('#btnBookmarkQ').click();
      }
    });
  }

  // ---------- Init ----------
  applyTheme();
  initBuilder();
  bindEvents();
  renderDashboard();
})();
