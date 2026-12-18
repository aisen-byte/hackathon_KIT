/*
 * LessonLens — клиентская логика.
 * Разделы файла: конфигурация, DOM, API, утилиты, рендер отчёта, личный кабинет,
 * загрузка файла и визуализатор, конспект видео, навигация и инициализация.
 */
(() => {
  'use strict';

  // ---------- Конфигурация ----------

  const API_BASE = '/api';
  const MAX_FILE_BYTES = 25 * 1024 * 1024;
  const ALLOWED_EXTENSIONS = ['.mp3', '.wav', '.ogg', '.m4a', '.webm'];

  const CHECKLIST_STAGES = [
    { key: 'greeting', label: 'Приветствие' },
    { key: 'goal_setting', label: 'Постановка цели' },
    { key: 'explanation', label: 'Объяснение нового материала' },
    { key: 'qa_interaction', label: 'Вопросы и диалог' },
    { key: 'summary_wrapup', label: 'Подведение итогов' },
  ];

  const STATUS_LABELS = {
    passed: 'Выполнено',
    partial: 'Частично',
    failed: 'Не выполнено',
  };

  const VIEW_TITLES = {
    login: 'LessonLens — вход',
    cabinet: 'LessonLens — личный кабинет',
    upload: 'LessonLens — анализ учебных занятий',
    video: 'LessonLens — конспект видео',
    report: 'LessonLens — отчёт о занятии',
  };

  const ROLE_LABELS = {
    teacher: 'Педагог',
    methodist: 'Методист',
  };

  const TOTAL_CHECKLIST_POINTS = 10;

  const PLATFORM_LABELS = {
    youtube: 'YouTube',
    vk: 'VK Video',
    rutube: 'RuTube',
  };

  // API не отдаёт прогресс по шагам, поэтому этапы переключаются по таймеру.
  const LOADER_STAGES = [
    { label: 'Загрузка...', progress: 8, cap: 28 },
    { label: 'Распознавание речи...', progress: 34, cap: 64 },
    { label: 'Методический анализ...', progress: 70, cap: 94 },
  ];
  const LOADER_STAGE_DELAYS_MS = [1200, 11000];

  // ---------- DOM ----------

  const $ = (id) => document.getElementById(id);

  const dom = {
    nav: $('app-nav'),
    navButtons: Array.from(document.querySelectorAll('[data-nav-view]')),
    userBox: $('user-box'),
    userName: $('user-name'),
    userRole: $('user-role'),
    logoutBtn: $('logout-btn'),

    views: {
      login: $('view-login'),
      cabinet: $('view-cabinet'),
      upload: $('view-upload'),
      video: $('view-video'),
      report: $('view-report'),
    },
    headings: {
      login: $('login-title'),
      cabinet: $('methodist-title'),
      upload: $('upload-title'),
      video: $('video-title'),
      report: $('report-title'),
    },

    loginForm: $('login-form'),
    loginUsername: $('login-username'),
    loginPassword: $('login-password'),
    loginBtn: $('login-btn'),
    loginError: $('login-error'),

    methodistTeachers: $('methodist-teachers'),
    teachersStatus: $('teachers-status'),
    teachersList: $('teachers-list'),
    teacherPanel: $('teacher-panel'),
    teacherPanelToolbar: $('teacher-panel-toolbar'),
    teacherBackBtn: $('teacher-back-btn'),
    cabinetEyebrow: $('cabinet-eyebrow'),
    cabinetTitle: $('cabinet-title'),
    cabinetLead: $('cabinet-lead'),
    cabinetStatus: $('cabinet-status'),
    cabinetContent: $('cabinet-content'),
    cabinetStats: $('cabinet-stats'),
    cabinetProblems: $('cabinet-problems'),
    cabinetComparison: $('cabinet-comparison'),
    cabinetRecommendations: $('cabinet-recommendations'),
    cabinetLessonsTitle: $('cabinet-lessons-title'),
    lessonsList: $('lessons-list'),

    uploadForm: $('upload-form'),
    uploadTeacherField: $('upload-teacher-field'),
    uploadTeacher: $('upload-teacher'),
    fileInput: $('file-input'),
    dropZone: $('drop-zone'),
    selectedFile: $('selected-file'),
    selectedFileName: $('selected-file-name'),
    selectedFileMeta: $('selected-file-meta'),
    clearFileBtn: $('clear-file-btn'),
    audioPreview: $('audio-preview'),
    audioPlayer: $('audio-player'),
    audioVisualizer: $('audio-visualizer'),
    errorBox: $('error-box'),
    analyzeBtn: $('analyze-btn'),

    videoForm: $('video-form'),
    videoUrl: $('video-url'),
    videoSubmitBtn: $('video-submit-btn'),
    videoError: $('video-error'),
    videoStatus: $('video-status'),
    videoResult: $('video-result'),
    videoPlatform: $('video-platform'),
    videoResultTitle: $('video-result-title'),
    videoMeta: $('video-meta'),
    videoSummary: $('video-summary'),
    videoKeyPoints: $('video-key-points'),
    videoChapters: $('video-chapters'),
    videoCopyBtn: $('video-copy-btn'),
    videoCopyStatus: $('video-copy-status'),

    loader: $('loader'),
    loaderStatus: $('loader-status'),
    loaderProgress: $('loader-progress'),
    loaderSteps: Array.from(document.querySelectorAll('#loader-steps .loader__step')),

    reportContent: $('report-content'),
    reportStatus: $('report-status'),
    reportScoreBox: document.querySelector('.report-score'),
    reportChecklistScoreBox: document.querySelector('.report-score--secondary'),
    reportTopic: $('report-title'),
    reportScore: $('report-score'),
    reportChecklistScore: $('report-checklist-score'),
    reportTeacher: $('report-teacher'),
    reportDate: $('report-date'),
    reportFilename: $('report-filename'),
    reportChecklist: $('report-checklist'),
    reportSpeech: $('report-speech'),
    roleSwitcher: $('role-switcher'),
    roleButtons: Array.from(document.querySelectorAll('#role-switcher [data-role]')),
    panels: {
      teacher: $('panel-teacher'),
      methodist: $('panel-methodist'),
    },
    reportTranscript: $('report-transcript'),
    reportTranscriptText: $('report-transcript-text'),
    reportBackBtn: $('report-back-btn'),
    reportNewBtn: $('report-new-btn'),
  };

  // ---------- Состояние ----------

  const state = {
    view: 'login',
    user: null,
    teachers: [],
    selectedTeacherId: null,
    selectedFile: null,
    analyzing: false,
    videoBusy: false,
    videoResult: null,
    cabinetRequest: 0,
    reportRequest: 0,
  };

  let activeRole = 'teacher';

  // ---------- API ----------

  class ApiError extends Error {
    constructor(message, status = 0) {
      super(message);
      this.name = 'ApiError';
      this.status = status;
    }
  }

  function httpFallbackMessage(status) {
    if (status === 400) return 'Проверьте файл и параметры запроса.';
    if (status === 404) return 'Данные не найдены.';
    if (status === 413) return 'Файл слишком большой. Максимальный размер — 25 МБ.';
    if (status === 422) return 'Проверьте введённые данные.';
    if (status === 429) return 'Слишком много запросов. Попробуйте позже.';
    if (status === 502 || status === 503 || status === 504) {
      return 'Сервис анализа временно недоступен. Попробуйте позже.';
    }
    if (status >= 500) return 'Ошибка сервера. Попробуйте позже.';
    return `Не удалось выполнить запрос (код ${status}).`;
  }

  async function request(url, options = {}) {
    let response;
    try {
      response = await fetch(url, {
        ...options,
        headers: { Accept: 'application/json', ...(options.headers || {}) },
      });
    } catch {
      throw new ApiError(
        'Не удалось связаться с сервером. Проверьте подключение и попробуйте ещё раз.',
      );
    }

    const raw = await response.text();
    let payload = null;
    if (raw) {
      try {
        payload = JSON.parse(raw);
      } catch {
        payload = null;
      }
    }

    if (!response.ok) {
      let message = httpFallbackMessage(response.status);
      const detail = payload && payload.detail;
      if (typeof detail === 'string' && detail.trim()) {
        message = detail;
      } else if (Array.isArray(detail) && detail.length) {
        const first = detail[0];
        if (first && typeof first.msg === 'string') {
          message = `Проверьте данные: ${first.msg}`;
        }
      }
      throw new ApiError(message, response.status);
    }

    if (payload === null) {
      throw new ApiError('Сервер вернул некорректный ответ. Попробуйте ещё раз.', response.status);
    }
    return payload;
  }

  const api = {
    login: (credentials) =>
      request(`${API_BASE}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(credentials),
      }),
    logout: () => request(`${API_BASE}/auth/logout`, { method: 'POST' }),
    me: () => request(`${API_BASE}/auth/me`),
    getTeachers: () => request(`${API_BASE}/teachers`),
    getInsights: (teacherId) =>
      request(
        `${API_BASE}/insights${
          teacherId !== null && teacherId !== undefined
            ? `?teacher_id=${encodeURIComponent(teacherId)}`
            : ''
        }`,
      ),
    analyze: (formData) =>
      request(`${API_BASE}/analyze`, { method: 'POST', body: formData }),
    summarizeVideo: (url) =>
      request(`${API_BASE}/video-summary`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url }),
      }),
    getHistory: (teacherId) =>
      request(
        `${API_BASE}/history${
          teacherId !== null && teacherId !== undefined
            ? `?teacher_id=${encodeURIComponent(teacherId)}`
            : ''
        }`,
      ),
    getReport: (id) => request(`${API_BASE}/report/${encodeURIComponent(id)}`),
  };

  function errorMessage(error, fallback) {
    return error instanceof ApiError && error.message ? error.message : fallback;
  }

  function isUnauthorized(error) {
    return error instanceof ApiError && error.status === 401;
  }

  // ---------- Утилиты и общие DOM-помощники ----------

  function createElement(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function createList(items, className) {
    const list = createElement('ul', className);
    items.forEach((item) => list.append(createElement('li', '', item)));
    return list;
  }

  function asObject(value) {
    return value && typeof value === 'object' ? value : {};
  }

  function stringList(value) {
    return Array.isArray(value)
      ? value.filter((item) => typeof item === 'string' && item.trim())
      : [];
  }

  function objectList(value) {
    return Array.isArray(value)
      ? value.filter((item) => item && typeof item === 'object')
      : [];
  }

  function textOr(value, fallback) {
    return typeof value === 'string' && value.trim() ? value : fallback;
  }

  function createQuote(text) {
    const quote = createElement('blockquote', 'quote');
    quote.append(createElement('p', '', text));
    return quote;
  }

  function createQuoteList(quotes, className) {
    const list = createElement('ul', className);
    quotes.forEach((text) => {
      const item = createElement('li');
      item.append(createQuote(text));
      list.append(item);
    });
    return list;
  }

  function padNumber(value) {
    return String(value).padStart(2, '0');
  }

  function formatTimestamp(totalSeconds) {
    const safeSeconds = Math.max(0, Math.floor(Number(totalSeconds) || 0));
    const hours = Math.floor(safeSeconds / 3600);
    const minutes = Math.floor((safeSeconds % 3600) / 60);
    const seconds = safeSeconds % 60;
    if (hours > 0) {
      return `${hours}:${padNumber(minutes)}:${padNumber(seconds)}`;
    }
    return `${padNumber(minutes)}:${padNumber(seconds)}`;
  }

  function formatDateTime(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '—';
    return new Intl.DateTimeFormat('ru-RU', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(date);
  }

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes)) return '';
    if (bytes < 1024) return `${bytes} Б`;
    const formatter = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 });
    if (bytes < 1024 * 1024) return `${formatter.format(bytes / 1024)} КБ`;
    return `${formatter.format(bytes / (1024 * 1024))} МБ`;
  }

  function pluralize(count, forms) {
    const mod10 = count % 10;
    const mod100 = count % 100;
    if (mod10 === 1 && mod100 !== 11) return forms[0];
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return forms[1];
    return forms[2];
  }

  function getExtension(name) {
    const match = /\.[^.]+$/.exec(String(name || '').toLowerCase());
    return match ? match[0] : '';
  }

  async function copyText(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        // Ниже — запасной способ для браузеров без Clipboard API.
      }
    }
    const textarea = createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.append(textarea);
    textarea.select();
    let copied = false;
    try {
      copied = document.execCommand('copy');
    } catch {
      copied = false;
    }
    textarea.remove();
    return copied;
  }

  function setStatusMessage(node, text, status = 'loading') {
    if (!text) {
      node.hidden = true;
      node.textContent = '';
      node.removeAttribute('data-state');
      return;
    }
    node.hidden = false;
    node.textContent = text;
    node.dataset.state = status;
    node.setAttribute('role', status === 'error' ? 'alert' : 'status');
  }

  // ---------- Ошибки на экране входа ----------

  function showLoginError(message) {
    dom.loginError.textContent = message;
    dom.loginError.hidden = false;
  }

  function hideLoginError() {
    dom.loginError.hidden = true;
    dom.loginError.textContent = '';
  }

  // ---------- Ошибки на экране загрузки ----------

  function showUploadError(message) {
    dom.errorBox.textContent = message;
    dom.errorBox.hidden = false;
  }

  function hideUploadError() {
    dom.errorBox.hidden = true;
    dom.errorBox.textContent = '';
  }

  // ---------- Индикатор анализа ----------

  const loaderState = {
    stage: 0,
    timeouts: [],
    ticker: null,
  };

  function clearLoaderTimers() {
    loaderState.timeouts.forEach((id) => window.clearTimeout(id));
    loaderState.timeouts = [];
    if (loaderState.ticker !== null) {
      window.clearInterval(loaderState.ticker);
      loaderState.ticker = null;
    }
  }

  function setLoaderStage(index) {
    const stage = LOADER_STAGES[index];
    if (!stage) return;
    loaderState.stage = index;
    dom.loaderStatus.textContent = stage.label;
    dom.loaderProgress.value = stage.progress;

    dom.loaderSteps.forEach((step, stepIndex) => {
      step.classList.toggle('is-active', stepIndex === index);
      step.classList.toggle('is-done', stepIndex < index);
      if (stepIndex === index) step.setAttribute('aria-current', 'step');
      else step.removeAttribute('aria-current');
    });
  }

  function startLoader() {
    clearLoaderTimers();
    dom.loaderProgress.value = 0;
    dom.loaderSteps.forEach((step) => {
      step.classList.remove('is-active', 'is-done');
      step.removeAttribute('aria-current');
    });
    setLoaderStage(0);

    LOADER_STAGE_DELAYS_MS.forEach((delay, index) => {
      loaderState.timeouts.push(
        window.setTimeout(() => setLoaderStage(index + 1), delay),
      );
    });

    loaderState.ticker = window.setInterval(() => {
      const cap = LOADER_STAGES[loaderState.stage].cap;
      const current = Number(dom.loaderProgress.value);
      if (current < cap) {
        dom.loaderProgress.value = Math.min(cap, current + 0.8);
      }
    }, 500);
  }

  function stopLoader() {
    clearLoaderTimers();
    dom.loader.hidden = true;
  }

  // ---------- Рендер отчёта ----------

  function createPanelSection(title, content, options = {}) {
    const { emptyText = 'Нет данных.', variant = 'list', listClass = '' } = options;
    const section = createElement('section', 'panel-section');
    section.append(createElement('h3', 'panel-section__title', title));

    if (typeof content === 'string') {
      section.append(
        content.trim()
          ? createElement('p', 'panel-text', content)
          : createElement('p', 'muted', emptyText),
      );
      return section;
    }

    const items = stringList(content);
    if (!items.length) {
      section.append(createElement('p', 'muted', emptyText));
      return section;
    }

    section.append(
      variant === 'quotes'
        ? createQuoteList(items, 'quote-list')
        : createList(items, `panel-list ${listClass}`.trim()),
    );
    return section;
  }

  function renderChecklist(checklist) {
    const data = asObject(checklist);
    dom.reportChecklist.replaceChildren();

    CHECKLIST_STAGES.forEach(({ key, label }) => {
      const stage = asObject(data[key]);
      const status = STATUS_LABELS[stage.status] ? stage.status : 'failed';
      const item = createElement('article', 'checklist-item');
      item.dataset.stage = key;
      item.dataset.status = status;

      const header = createElement('div', 'checklist-item__header');
      header.append(createElement('h3', 'checklist-item__title', label));
      const badge = createElement(
        'span',
        'badge',
        STATUS_LABELS[stage.status] || 'Нет оценки',
      );
      badge.dataset.status = status;
      header.append(badge);
      item.append(header);

      if (textOr(stage.comment, '')) {
        item.append(createElement('p', 'checklist-item__comment', stage.comment));
      }
      if (textOr(stage.quote, '')) item.append(createQuote(stage.quote));
      dom.reportChecklist.append(item);
    });
  }

  function renderSpeech(metrics) {
    const data = asObject(metrics);
    const tempo = asObject(data.tempo);
    dom.reportSpeech.replaceChildren();

    const createSpeechBlock = (title) => {
      const block = createElement('section', 'speech-block');
      block.append(createElement('h3', 'speech-block__title', title));
      return block;
    };

    // Темп речи
    const tempoBlock = createSpeechBlock('Темп речи');
    const tempoRow = createElement('div', 'tempo');
    const rawRate = Number(tempo.words_per_minute);
    tempoRow.append(
      createElement('span', 'tempo__value', Number.isFinite(rawRate) ? rawRate : '—'),
    );
    tempoRow.append(createElement('span', 'tempo__unit', 'слов/мин'));
    const rating = typeof tempo.rating === 'string' ? tempo.rating : '';
    const ratingBadge = createElement('span', 'badge', rating || 'Нет оценки');
    ratingBadge.dataset.tone = !rating
      ? 'neutral'
      : rating === 'нормальный'
        ? 'success'
        : 'warning';
    tempoRow.append(ratingBadge);
    tempoBlock.append(tempoRow);
    dom.reportSpeech.append(tempoBlock);

    // Слова-паразиты
    const fillerBlock = createSpeechBlock('Слова-паразиты');
    const fillers = objectList(data.filler_words);
    if (!fillers.length) {
      fillerBlock.append(createElement('p', 'muted', 'Слова-паразиты не обнаружены.'));
    } else {
      const list = createElement('ul', 'filler-list');
      fillers.forEach((item) => {
        const li = createElement('li', 'filler-item');
        const head = createElement('div', 'filler-item__head');
        head.append(createElement('span', 'filler-item__word', item.word || '—'));
        const count = Number.isFinite(Number(item.count))
          ? Math.max(0, Number(item.count))
          : 0;
        head.append(
          createElement(
            'span',
            'filler-item__count',
            `${count} ${pluralize(count, ['раз', 'раза', 'раз'])}`,
          ),
        );
        li.append(head);
        const quotes = stringList(item.quotes);
        if (quotes.length) {
          li.append(createQuoteList(quotes, 'filler-item__quotes'));
        }
        list.append(li);
      });
      fillerBlock.append(list);
    }
    dom.reportSpeech.append(fillerBlock);

    // Речевые недочёты
    const issuesBlock = createSpeechBlock('Речевые недочёты');
    const issues = stringList(data.speech_issues);
    issuesBlock.append(
      issues.length
        ? createList(issues, 'issues-list')
        : createElement('p', 'muted', 'Речевых недочётов не выявлено.'),
    );
    dom.reportSpeech.append(issuesBlock);
  }

  function renderTeacherPanel(view) {
    const data = asObject(view);
    dom.panels.teacher.replaceChildren(
      createPanelSection('Что получилось хорошо', data.strengths, {
        listClass: 'panel-list--positive',
      }),
      createPanelSection('Над чем поработать', data.recommendations, {
        listClass: 'panel-list--attention',
      }),
    );
  }

  function renderMethodistPanel(view) {
    const data = asObject(view);
    dom.panels.methodist.replaceChildren(
      createPanelSection('Соблюдение методики', data.methodology_compliance),
      createPanelSection('Слабые места', data.weak_points, {
        listClass: 'panel-list--attention',
      }),
      createPanelSection('Цитаты-проблемы', data.problem_quotes, {
        variant: 'quotes',
        emptyText: 'Проблемных цитат не найдено.',
      }),
      createPanelSection('Вовлечённость обучающихся', data.engagement_assessment),
    );
  }

  function setRole(role, shouldFocus = false) {
    const nextRole = role === 'methodist' ? 'methodist' : 'teacher';
    activeRole = nextRole;

    Object.entries(dom.panels).forEach(([key, panel]) => {
      panel.hidden = key !== nextRole;
    });
    dom.roleButtons.forEach((button) => {
      const selected = button.dataset.role === nextRole;
      button.setAttribute('aria-selected', String(selected));
      button.tabIndex = selected ? 0 : -1;
      if (selected && shouldFocus) button.focus();
    });
  }

  function renderReport(report) {
    const data = asObject(report);

    dom.reportTopic.textContent = textOr(data.topic, 'Тема не определена');

    const hasScore =
      data.overall_score !== null &&
      data.overall_score !== undefined &&
      data.overall_score !== '';
    const rawScore = hasScore ? Number(data.overall_score) : NaN;
    const score = Number.isFinite(rawScore) ? rawScore : null;
    dom.reportScore.textContent = score === null ? '—' : String(score);
    if (dom.reportScoreBox) {
      dom.reportScoreBox.setAttribute(
        'aria-label',
        score === null ? 'Общая оценка не определена' : `Общая оценка: ${score} из 10`,
      );
    }

    const hasChecklistScore =
      data.checklist_score !== null &&
      data.checklist_score !== undefined &&
      data.checklist_score !== '';
    const rawChecklistScore = hasChecklistScore ? Number(data.checklist_score) : NaN;
    const checklistScore = Number.isFinite(rawChecklistScore)
      ? rawChecklistScore
      : null;
    dom.reportChecklistScore.textContent =
      checklistScore === null ? '—' : String(checklistScore);
    if (dom.reportChecklistScoreBox) {
      dom.reportChecklistScoreBox.setAttribute(
        'aria-label',
        checklistScore === null
          ? 'Оценка по чек-листу не определена'
          : `Оценка по чек-листу: ${checklistScore} из ${TOTAL_CHECKLIST_POINTS}`,
      );
    }

    dom.reportTeacher.textContent = textOr(data.teacher_name, 'Не указан');
    dom.reportDate.textContent = formatDateTime(data.created_at);
    dom.reportFilename.textContent = textOr(data.filename, '—');

    renderChecklist(data.checklist);
    renderSpeech(data.speech_metrics);
    renderTeacherPanel(data.teacher_view);
    renderMethodistPanel(data.methodist_view);

    dom.reportTranscript.open = false;
    dom.reportTranscriptText.textContent = textOr(
      data.transcript,
      'Транскрипт отсутствует.',
    );

    setRole('teacher');
    setStatusMessage(dom.reportStatus, '');
    dom.reportContent.hidden = false;
  }

  // ---------- Личный кабинет ----------

  function formatAverage(value) {
    if (value === null || value === undefined || value === '') return '—';
    const number = Number(value);
    return Number.isFinite(number) ? String(Math.round(number * 10) / 10) : '—';
  }

  function stageLabel(key) {
    const stage = CHECKLIST_STAGES.find((item) => item.key === key);
    return stage ? stage.label : key;
  }

  function createStatCard(label, value, hint) {
    const card = createElement('div', 'stat-card');
    card.append(createElement('span', 'stat-card__value', value));
    card.append(createElement('span', 'stat-card__label', label));
    if (hint) card.append(createElement('span', 'stat-card__hint', hint));
    return card;
  }

  function renderCabinetError(container, message, retryAction) {
    container.replaceChildren();
    const box = createElement('div', 'empty-state empty-state--error');
    box.setAttribute('role', 'alert');
    box.append(createElement('p', 'empty-state__text', message));
    const retry = createElement('button', 'btn btn--secondary', 'Повторить');
    retry.type = 'button';
    retry.dataset.action = retryAction;
    box.append(retry);
    container.append(box);
  }

  function renderTeacherCards(teachers) {
    dom.teachersList.replaceChildren();
    if (!Array.isArray(teachers) || teachers.length === 0) {
      const box = createElement('div', 'empty-state');
      box.append(createElement('p', 'empty-state__text', 'Педагоги пока не заведены.'));
      dom.teachersList.append(box);
      return;
    }

    teachers.forEach((teacher) => {
      const card = createElement('button', 'history-card');
      card.type = 'button';
      card.dataset.teacherId = String(teacher.id);

      const main = createElement('span', 'history-card__main');
      main.append(
        createElement(
          'span',
          'history-card__topic',
          textOr(teacher.full_name, teacher.login),
        ),
      );
      const meta = createElement('span', 'history-card__meta');
      meta.append(createElement('span', '', `Логин: ${teacher.login}`));
      const count = Number(teacher.lesson_count) || 0;
      meta.append(
        createElement(
          'span',
          '',
          `${count} ${pluralize(count, ['урок', 'урока', 'уроков'])}`,
        ),
      );
      meta.append(
        createElement(
          'span',
          '',
          teacher.last_lesson_at
            ? `Последний: ${formatDateTime(teacher.last_lesson_at)}`
            : 'Уроков пока нет',
        ),
      );
      main.append(meta);

      const score = createElement('span', 'history-card__score');
      score.append(
        createElement('span', 'history-card__score-value', formatAverage(teacher.average_score)),
      );
      score.append(createElement('span', 'history-card__score-label', 'средний балл'));

      card.append(main, score);
      dom.teachersList.append(card);
    });
  }

  function renderLessonCards(items) {
    dom.lessonsList.replaceChildren();
    if (!Array.isArray(items) || items.length === 0) {
      const empty = createElement('div', 'empty-state');
      empty.append(createElement('p', 'empty-state__text', 'Здесь появятся разборы занятий.'));
      if (state.user && state.user.role === 'teacher') {
        const button = createElement('button', 'btn btn--primary', 'Загрузить занятие');
        button.type = 'button';
        button.dataset.action = 'go-upload';
        empty.append(button);
      }
      dom.lessonsList.append(empty);
      return;
    }

    const showTeacher = state.user && state.user.role === 'methodist';
    items.forEach((item) => {
      const card = createElement('button', 'history-card');
      card.type = 'button';
      card.dataset.reportId = String(item.id);

      const main = createElement('span', 'history-card__main');
      main.append(
        createElement('span', 'history-card__topic', textOr(item.topic, 'Тема не определена')),
      );
      const meta = createElement('span', 'history-card__meta');
      meta.append(createElement('span', '', formatDateTime(item.created_at)));
      if (showTeacher) {
        meta.append(
          createElement('span', '', textOr(item.teacher_name, 'Педагог не указан')),
        );
      }
      main.append(meta);

      const score = createElement('span', 'history-card__score');
      score.append(createElement('span', 'history-card__score-value', item.score ?? '—'));
      score.append(createElement('span', 'history-card__score-label', 'из 10'));

      card.append(main, score);
      dom.lessonsList.append(card);
    });
  }

  function renderInsights(insights) {
    const data = asObject(insights);
    dom.cabinetStats.replaceChildren(
      createStatCard('Уроков в базе', data.lesson_count ?? 0),
      createStatCard('Средний балл ИИ', formatAverage(data.average_score), 'из 10'),
      createStatCard(
        'Средняя оценка по чек-листу',
        formatAverage(data.average_checklist_score),
        'из 10',
      ),
    );

    // Показатели и проблемы
    dom.cabinetProblems.replaceChildren();
    const createBlock = (title) => {
      const block = createElement('section', 'speech-block');
      block.append(createElement('h3', 'speech-block__title', title));
      return block;
    };

    const stagesBlock = createBlock('Этапы занятия');
    const stages = objectList(data.stages);
    if (!stages.length) {
      stagesBlock.append(createElement('p', 'muted', 'Пока нет данных по этапам.'));
    } else {
      const list = createElement('ul', 'stage-list');
      stages.forEach((stage) => {
        const row = createElement('li', 'stage-stat');
        row.append(createElement('span', 'stage-stat__name', stageLabel(stage.stage)));
        const badges = createElement('span', 'stage-stat__badges');
        [
          ['passed', 'Выполнено'],
          ['partial', 'Частично'],
          ['failed', 'Не выполнено'],
        ].forEach(([status, title]) => {
          const badge = createElement(
            'span',
            'badge',
            `${title}: ${Number(stage[status]) || 0}`,
          );
          badge.dataset.status = status;
          badges.append(badge);
        });
        row.append(badges);
        list.append(row);
      });
      stagesBlock.append(list);
    }
    dom.cabinetProblems.append(stagesBlock);

    const fillersBlock = createBlock('Слова-паразиты');
    const fillers = objectList(data.filler_words);
    if (!fillers.length) {
      fillersBlock.append(createElement('p', 'muted', 'Слова-паразиты не обнаружены.'));
    } else {
      const rows = fillers.map((item) => {
        const count = Number(item.count) || 0;
        return `${textOr(item.word, '—')} — ${count} ${pluralize(count, ['раз', 'раза', 'раз'])}`;
      });
      fillersBlock.append(createList(rows, 'issues-list'));
    }
    dom.cabinetProblems.append(fillersBlock);

    const issuesBlock = createBlock('Речевые недочёты');
    const issues = stringList(data.speech_issues);
    issuesBlock.append(
      issues.length
        ? createList(issues, 'issues-list')
        : createElement('p', 'muted', 'Речевых недочётов не выявлено.'),
    );
    dom.cabinetProblems.append(issuesBlock);

    const weakBlock = createBlock('Слабые места уроков');
    const weakPoints = stringList(data.weak_points);
    weakBlock.append(
      weakPoints.length
        ? createList(weakPoints, 'issues-list')
        : createElement('p', 'muted', 'Слабые места не отмечены.'),
    );
    dom.cabinetProblems.append(weakBlock);

    // Динамика за период
    dom.cabinetComparison.replaceChildren();
    const comparison = asObject(data.comparison);
    const current = asObject(comparison.current);
    const previous = asObject(comparison.previous);
    const comparisonBlock = createBlock('Последние 30 дней vs предыдущие 30 дней');
    if (comparison.delta === null || comparison.delta === undefined) {
      comparisonBlock.append(
        createElement(
          'p',
          'muted',
          `За последние 30 дней: ${Number(current.lessons) || 0} уроков. ` +
            'Для сравнения нужны уроки в двух соседних периодах.',
        ),
      );
    } else {
      const delta = Number(comparison.delta);
      const sign = delta > 0 ? '+' : '';
      comparisonBlock.append(
        createElement(
          'p',
          'panel-text',
          `Сейчас: ${Number(current.lessons) || 0} уроков, средний балл ${formatAverage(current.average_score)}. ` +
            `Ранее: ${Number(previous.lessons) || 0} уроков, средний балл ${formatAverage(previous.average_score)}. ` +
            `Изменение: ${sign}${delta}.`,
        ),
      );
    }
    dom.cabinetComparison.append(comparisonBlock);

    const trendBlock = createBlock('Оценки по урокам');
    const trend = objectList(data.trend);
    if (!trend.length) {
      trendBlock.append(createElement('p', 'muted', 'Оценок пока нет.'));
    } else {
      const rows = trend
        .map((item) => `${formatDateTime(item.created_at)} — ${item.score} из 10`)
        .reverse();
      trendBlock.append(createList(rows, 'issues-list'));
    }
    dom.cabinetComparison.append(trendBlock);

    // Рекомендации
    const recommendations = stringList(data.recommendations);
    dom.cabinetRecommendations.replaceChildren(
      recommendations.length
        ? createList(recommendations, 'panel-list panel-list--positive')
        : createElement('p', 'muted', 'Рекомендации появятся после первых разборов.'),
    );
  }

  function showTeacherPanel(teacher) {
    dom.methodistTeachers.hidden = true;
    dom.teacherPanel.hidden = false;
    dom.views.cabinet.setAttribute('aria-labelledby', 'cabinet-title');
    const isMethodist = state.user && state.user.role === 'methodist';
    dom.teacherPanelToolbar.hidden = !isMethodist;
    dom.cabinetEyebrow.textContent = isMethodist ? 'Кабинет методиста' : 'Личный кабинет';
    dom.cabinetTitle.textContent = isMethodist
      ? textOr(teacher && teacher.full_name, 'Педагог')
      : 'Кабинет педагога';
    dom.cabinetLead.textContent = isMethodist
      ? `Отчёты, показатели и рекомендации педагога ${textOr(teacher && teacher.login, '')}.`
      : `${textOr(state.user && state.user.full_name, 'Педагог')}: ваши уроки, показатели, динамика и рекомендации.`;
    dom.cabinetLessonsTitle.textContent = isMethodist ? 'Уроки педагога' : 'Мои уроки';
  }

  async function loadTeacherCabinet(teacherId) {
    const requestId = ++state.cabinetRequest;
    const isMethodist = state.user && state.user.role === 'methodist';
    const teacher = isMethodist
      ? state.teachers.find((item) => item.id === teacherId) || null
      : state.user;
    showTeacherPanel(teacher);
    dom.cabinetContent.hidden = true;
    setStatusMessage(dom.cabinetStatus, 'Загружаем данные кабинета...', 'loading');

    try {
      const [insights, lessons] = await Promise.all([
        api.getInsights(isMethodist ? teacherId : null),
        api.getHistory(isMethodist ? teacherId : null),
      ]);
      if (requestId !== state.cabinetRequest) return;
      renderInsights(insights);
      renderLessonCards(lessons);
      setStatusMessage(dom.cabinetStatus, '');
      dom.cabinetContent.hidden = false;
    } catch (error) {
      if (requestId !== state.cabinetRequest) return;
      if (isUnauthorized(error)) {
        handleSignedOut();
        return;
      }
      setStatusMessage(
        dom.cabinetStatus,
        errorMessage(error, 'Не удалось загрузить кабинет. Попробуйте ещё раз.'),
        'error',
      );
      const retry = createElement('button', 'btn btn--secondary btn--small', 'Повторить');
      retry.type = 'button';
      retry.dataset.action = 'retry-cabinet';
      dom.cabinetStatus.append(retry);
      dom.cabinetContent.hidden = true;
    }
  }

  function populateUploadTeachers(teachers) {
    dom.uploadTeacher.replaceChildren();
    teachers.forEach((teacher) => {
      const option = createElement('option', '', `${teacher.full_name} (${teacher.login})`);
      option.value = String(teacher.id);
      dom.uploadTeacher.append(option);
    });
    if (
      state.selectedTeacherId !== null &&
      teachers.some((teacher) => teacher.id === state.selectedTeacherId)
    ) {
      dom.uploadTeacher.value = String(state.selectedTeacherId);
    }
  }

  async function ensureUploadTeachers() {
    const requestUser = state.user;
    try {
      const teachers = await api.getTeachers();
      if (state.user !== requestUser) return;
      state.teachers = Array.isArray(teachers) ? teachers : [];
      populateUploadTeachers(state.teachers);
    } catch (error) {
      if (state.user !== requestUser) return;
      if (isUnauthorized(error)) handleSignedOut();
    }
  }

  async function loadTeachers() {
    const requestId = ++state.cabinetRequest;
    state.selectedTeacherId = null;
    dom.teacherPanel.hidden = true;
    dom.methodistTeachers.hidden = false;
    dom.views.cabinet.setAttribute('aria-labelledby', 'methodist-title');
    dom.teachersList.replaceChildren();
    setStatusMessage(dom.teachersStatus, 'Загружаем педагогов...', 'loading');

    try {
      const teachers = await api.getTeachers();
      if (requestId !== state.cabinetRequest) return;
      state.teachers = Array.isArray(teachers) ? teachers : [];
      renderTeacherCards(state.teachers);
      populateUploadTeachers(state.teachers);
      setStatusMessage(dom.teachersStatus, '');
    } catch (error) {
      if (requestId !== state.cabinetRequest) return;
      if (isUnauthorized(error)) {
        handleSignedOut();
        return;
      }
      setStatusMessage(dom.teachersStatus, '');
      renderCabinetError(
        dom.teachersList,
        errorMessage(error, 'Не удалось загрузить список педагогов. Попробуйте ещё раз.'),
        'retry-teachers',
      );
    }
  }

  function loadCabinet() {
    if (!state.user) return;
    if (state.user.role === 'teacher') {
      loadTeacherCabinet(state.user.id);
      return;
    }
    if (state.selectedTeacherId !== null) {
      loadTeacherCabinet(state.selectedTeacherId);
    } else {
      loadTeachers();
    }
  }

  function setUser(user) {
    state.user = user;
    dom.userBox.hidden = !user;
    dom.nav.hidden = !user;
    if (!user) {
      state.teachers = [];
      state.selectedTeacherId = null;
      dom.uploadTeacher.replaceChildren();
      dom.uploadTeacherField.hidden = true;
      return;
    }
    dom.userName.textContent = textOr(user.full_name, user.login);
    dom.userRole.textContent = ROLE_LABELS[user.role] || user.role || '';
    dom.userRole.dataset.tone = user.role === 'methodist' ? 'success' : 'neutral';
    dom.uploadTeacherField.hidden = user.role !== 'methodist';
  }

  function handleSignedOut() {
    state.cabinetRequest += 1;
    state.reportRequest += 1;
    if (state.analyzing) endAnalysisUi();
    setVideoBusy(false);
    setUser(null);
    clearSelectedFile();
    hideUploadError();
    hideVideoError();
    dom.reportContent.hidden = true;
    dom.cabinetContent.hidden = true;
    dom.cabinetStats.replaceChildren();
    dom.cabinetProblems.replaceChildren();
    dom.cabinetComparison.replaceChildren();
    dom.cabinetRecommendations.replaceChildren();
    dom.lessonsList.replaceChildren();
    dom.teachersList.replaceChildren();
    dom.videoResult.hidden = true;
    state.videoResult = null;
    setStatusMessage(dom.reportStatus, '');
    setStatusMessage(dom.cabinetStatus, '');
    setStatusMessage(dom.teachersStatus, '');
    setStatusMessage(dom.videoStatus, '');
    showView('login', { focus: true });
  }

  async function handleLoginSubmit(event) {
    event.preventDefault();
    if (dom.loginBtn.disabled) return;
    const login = dom.loginUsername.value.trim();
    const password = dom.loginPassword.value;
    if (!login || !password) {
      showLoginError('Введите логин и пароль.');
      return;
    }

    hideLoginError();
    dom.loginBtn.disabled = true;
    try {
      const user = await api.login({ login, password });
      dom.loginPassword.value = '';
      setUser(user);
      showView('cabinet', { focus: true });
    } catch (error) {
      showLoginError(errorMessage(error, 'Не удалось войти. Попробуйте ещё раз.'));
    } finally {
      dom.loginBtn.disabled = false;
    }
  }

  async function handleLogout() {
    try {
      await api.logout();
    } catch {
      // Сессия могла уже истечь — всё равно возвращаем экран входа.
    }
    handleSignedOut();
  }

  // ---------- Открытие отчёта ----------

  async function openReport(id) {
    if (!id) return;

    const requestId = ++state.reportRequest;
    dom.reportContent.hidden = true;
    setStatusMessage(dom.reportStatus, 'Загружаем отчёт...', 'loading');
    showView('report', { focus: true });

    try {
      const report = await api.getReport(id);
      if (requestId !== state.reportRequest) return;
      renderReport(report);
      dom.headings.report.focus({ preventScroll: true });
    } catch (error) {
      if (requestId !== state.reportRequest) return;
      if (isUnauthorized(error)) {
        handleSignedOut();
        return;
      }
      dom.reportContent.hidden = true;
      setStatusMessage(
        dom.reportStatus,
        errorMessage(error, 'Не удалось загрузить отчёт. Попробуйте ещё раз.'),
        'error',
      );
    }
  }

  // ---------- Экран загрузки: файл и визуализатор ----------

  function validateFile(file) {
    if (!file) return 'Файл не выбран.';
    if (!ALLOWED_EXTENSIONS.includes(getExtension(file.name))) {
      return 'Неподдерживаемый формат. Выберите MP3, WAV, OGG, M4A или WEBM.';
    }
    if (file.size === 0) return 'Файл пустой. Выберите другой файл.';
    if (file.size > MAX_FILE_BYTES) {
      return 'Файл больше 25 МБ. Загрузите запись меньшего размера.';
    }
    return null;
  }

  function updateAnalyzeButton() {
    dom.analyzeBtn.disabled = !state.selectedFile || state.analyzing;
  }

  function updateUploadControls() {
    const locked = state.analyzing;
    dom.fileInput.disabled = locked;
    dom.dropZone.classList.toggle('is-disabled', locked);
    dom.dropZone.setAttribute('aria-disabled', String(locked));
    dom.clearFileBtn.disabled = locked;
    updateAnalyzeButton();
  }

  function renderSelectedFile() {
    if (!state.selectedFile) {
      dom.selectedFile.hidden = true;
      dom.selectedFileName.textContent = '';
      dom.selectedFileMeta.textContent = '';
      return;
    }
    dom.selectedFileName.textContent = state.selectedFile.name;
    dom.selectedFileMeta.textContent = formatBytes(state.selectedFile.size);
    dom.selectedFile.hidden = false;
  }

  function setSelectedFile(file) {
    state.selectedFile = file;
    renderSelectedFile();
    updateAnalyzeButton();
  }

  function clearSelectedFile() {
    state.selectedFile = null;
    dom.fileInput.value = '';
    hideAudioPreview();
    renderSelectedFile();
    updateAnalyzeButton();
  }

  function handlePickedFile(file) {
    if (!file) return;
    const validationError = validateFile(file);
    if (validationError) {
      clearSelectedFile();
      showUploadError(validationError);
      return;
    }
    hideUploadError();
    setSelectedFile(file);
    showAudioPreview(file);
  }

  const visualizer = {
    audioContext: null,
    analyser: null,
    source: null,
    frequencyData: null,
    rafId: null,
    objectUrl: null,
  };

  function ensureAudioGraph() {
    if (visualizer.analyser || visualizer.unavailable) return;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) {
      visualizer.unavailable = true;
      return;
    }
    try {
      const context = new AudioCtx();
      const source = context.createMediaElementSource(dom.audioPlayer);
      const analyser = context.createAnalyser();
      analyser.fftSize = 128;
      analyser.smoothingTimeConstant = 0.78;
      source.connect(analyser);
      analyser.connect(context.destination);
      visualizer.audioContext = context;
      visualizer.analyser = analyser;
      visualizer.source = source;
      visualizer.frequencyData = new Uint8Array(analyser.frequencyBinCount);
    } catch {
      visualizer.unavailable = true;
      visualizer.audioContext = null;
      visualizer.analyser = null;
      visualizer.source = null;
      visualizer.frequencyData = null;
    }
  }

  function drawVisualizer() {
    const canvas = dom.audioVisualizer;
    const ctx = canvas.getContext && canvas.getContext('2d');
    if (!ctx) return;

    const rect = canvas.getBoundingClientRect();
    const width = Math.max(1, Math.round(rect.width));
    const height = Math.max(1, Math.round(rect.height));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (
      canvas.width !== Math.round(width * dpr) ||
      canvas.height !== Math.round(height * dpr)
    ) {
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const styles = window.getComputedStyle(document.documentElement);
    ctx.fillStyle = styles.getPropertyValue('--color-primary').trim() || '#1f5eff';

    const data = visualizer.frequencyData;
    if (data && visualizer.analyser) {
      visualizer.analyser.getByteFrequencyData(data);
    }

    const bars = 40;
    const gap = 2;
    const barWidth = Math.max(2, (width - gap * (bars - 1)) / bars);
    const maxHeight = height - 4;

    for (let index = 0; index < bars; index += 1) {
      let magnitude = 0;
      if (data && data.length) {
        const usable = Math.max(1, Math.floor(data.length * 0.75));
        const start = Math.floor((index / bars) * usable);
        const end = Math.max(start + 1, Math.floor(((index + 1) / bars) * usable));
        let sum = 0;
        let count = 0;
        for (let bin = start; bin < Math.min(end, usable); bin += 1) {
          sum += data[bin];
          count += 1;
        }
        if (count > 0) magnitude = sum / count / 255;
      }
      const barHeight = Math.max(2, Math.round(magnitude * maxHeight));
      const x = index * (barWidth + gap);
      ctx.globalAlpha = 0.3 + magnitude * 0.7;
      ctx.fillRect(x, height - barHeight, barWidth, barHeight);
    }
    ctx.globalAlpha = 1;
  }

  function drawVisualizerIdle() {
    if (visualizer.frequencyData) visualizer.frequencyData.fill(0);
    drawVisualizer();
  }

  function stopVisualizerLoop() {
    if (visualizer.rafId !== null) {
      window.cancelAnimationFrame(visualizer.rafId);
      visualizer.rafId = null;
    }
  }

  function startVisualizerLoop() {
    ensureAudioGraph();
    if (!visualizer.analyser) return;
    if (visualizer.audioContext && visualizer.audioContext.state === 'suspended') {
      visualizer.audioContext.resume().catch(() => {});
    }
    if (visualizer.rafId !== null) return;
    const frame = () => {
      drawVisualizer();
      visualizer.rafId = window.requestAnimationFrame(frame);
    };
    visualizer.rafId = window.requestAnimationFrame(frame);
  }

  function showAudioPreview(file) {
    if (visualizer.objectUrl) {
      pauseAudioPreview();
      URL.revokeObjectURL(visualizer.objectUrl);
      visualizer.objectUrl = null;
    }
    visualizer.objectUrl = URL.createObjectURL(file);
    dom.audioPlayer.src = visualizer.objectUrl;
    dom.audioPreview.hidden = false;
    ensureAudioGraph();
    dom.audioVisualizer.hidden = !visualizer.analyser;
    drawVisualizerIdle();
  }

  function pauseAudioPreview() {
    dom.audioPlayer.pause();
    stopVisualizerLoop();
    drawVisualizerIdle();
  }

  function hideAudioPreview() {
    pauseAudioPreview();
    if (visualizer.objectUrl) {
      URL.revokeObjectURL(visualizer.objectUrl);
      visualizer.objectUrl = null;
    }
    dom.audioPlayer.removeAttribute('src');
    dom.audioPlayer.load();
    dom.audioPreview.hidden = true;
  }

  function beginAnalysisUi() {
    state.analyzing = true;
    hideUploadError();
    pauseAudioPreview();
    dom.uploadForm.hidden = true;
    dom.loader.hidden = false;
    dom.navButtons.forEach((button) => {
      button.disabled = true;
    });
    dom.logoutBtn.disabled = true;
    updateUploadControls();
    startLoader();
  }

  function endAnalysisUi() {
    state.analyzing = false;
    stopLoader();
    dom.uploadForm.hidden = false;
    dom.loader.hidden = true;
    dom.navButtons.forEach((button) => {
      button.disabled = false;
    });
    dom.logoutBtn.disabled = false;
    updateUploadControls();
  }

  async function handleAnalyzeSubmit(event) {
    event.preventDefault();
    if (state.analyzing) return;

    if (!state.selectedFile) {
      showUploadError('Выберите аудиофайл занятия.');
      return;
    }

    const isMethodist = state.user && state.user.role === 'methodist';
    const formData = new FormData();
    formData.append('file', state.selectedFile, state.selectedFile.name);
    if (isMethodist) {
      if (!dom.uploadTeacher.value) {
        showUploadError('Выберите педагога для разбора.');
        return;
      }
      formData.append('teacher_id', dom.uploadTeacher.value);
    }

    const requestUser = state.user;
    beginAnalysisUi();
    try {
      const report = await api.analyze(formData);
      endAnalysisUi();
      clearSelectedFile();
      if (state.user !== requestUser) return;
      state.reportRequest += 1;
      if (isMethodist && report && report.teacher_id !== null && report.teacher_id !== undefined) {
        state.selectedTeacherId = report.teacher_id;
      }
      renderReport(report);
      showView('report', { focus: true });
    } catch (error) {
      endAnalysisUi();
      if (isUnauthorized(error)) {
        handleSignedOut();
        return;
      }
      showUploadError(
        errorMessage(error, 'Не удалось проанализировать занятие. Попробуйте ещё раз.'),
      );
    }
  }

  // ---------- Конспект видео ----------

  function showVideoError(message) {
    dom.videoError.textContent = message;
    dom.videoError.hidden = false;
  }

  function hideVideoError() {
    dom.videoError.textContent = '';
    dom.videoError.hidden = true;
  }

  function setVideoBusy(busy) {
    state.videoBusy = busy;
    dom.videoSubmitBtn.disabled = busy;
    dom.videoSubmitBtn.textContent = busy ? 'Составляем конспект...' : 'Сделать конспект';
    dom.videoUrl.disabled = busy;
  }

  function renderVideoSummary(data) {
    const report = asObject(data);
    state.videoResult = report;

    const platform = PLATFORM_LABELS[report.platform] || report.platform || 'Видео';
    dom.videoPlatform.textContent = platform;
    dom.videoPlatform.dataset.tone = 'success';
    dom.videoResultTitle.textContent = textOr(report.title, 'Конспект видео');

    const metaParts = [platform];
    const durationSeconds = Number(report.duration_seconds);
    if (Number.isFinite(durationSeconds) && durationSeconds > 0) {
      metaParts.push(`Длительность ${formatTimestamp(durationSeconds)}`);
    }
    if (report.is_demo) metaParts.push('демо-режим');
    dom.videoMeta.textContent = metaParts.join(' · ');

    dom.videoSummary.textContent = textOr(
      report.summary,
      'Краткое содержание отсутствует.',
    );

    const points = stringList(report.key_points);
    dom.videoKeyPoints.replaceChildren();
    if (points.length) {
      points.forEach((point) => dom.videoKeyPoints.append(createElement('li', '', point)));
    } else {
      dom.videoKeyPoints.append(createElement('li', '', 'Тезисы не найдены.'));
    }

    dom.videoChapters.replaceChildren();
    objectList(report.chapters).forEach((chapter) => {
      const item = createElement('li', 'video-chapter');
      item.append(
        createElement('span', 'video-chapter__time', formatTimestamp(chapter.start_seconds)),
      );
      const body = createElement('div', 'video-chapter__body');
      body.append(
        createElement('h3', 'video-chapter__title', textOr(chapter.title, 'Глава')),
      );
      if (textOr(chapter.summary, '')) {
        body.append(createElement('p', 'video-chapter__summary', chapter.summary));
      }
      item.append(body);
      dom.videoChapters.append(item);
    });

    dom.videoCopyStatus.hidden = true;
    dom.videoCopyStatus.textContent = '';
    dom.videoResult.hidden = false;
  }

  function buildVideoDescription(data) {
    const report = asObject(data);
    const lines = [
      textOr(report.title, 'Конспект видео'),
      '',
      typeof report.summary === 'string' ? report.summary : '',
      '',
    ];

    const points = stringList(report.key_points);
    if (points.length) {
      lines.push('Ключевые тезисы:', ...points.map((point) => `• ${point}`), '');
    }

    const chapters = objectList(report.chapters);
    if (chapters.length) {
      lines.push('Таймкоды:');
      chapters.forEach((chapter) => {
        lines.push(
          `${formatTimestamp(chapter.start_seconds)} — ${textOr(chapter.title, 'Глава')}`,
        );
      });
    }
    return lines.join('\n').trim();
  }

  async function handleVideoSubmit(event) {
    event.preventDefault();
    if (state.videoBusy) return;

    const url = dom.videoUrl.value.trim();
    if (!url) {
      showVideoError('Вставьте ссылку на видео YouTube, VK Video или RuTube.');
      dom.videoUrl.focus();
      return;
    }

    hideVideoError();
    dom.videoResult.hidden = true;
    dom.videoCopyStatus.hidden = true;
    setVideoBusy(true);
    setStatusMessage(
      dom.videoStatus,
      'Загружаем видео, распознаём речь и составляем конспект...',
      'loading',
    );

    const requestUser = state.user;
    try {
      const data = await api.summarizeVideo(url);
      if (state.user !== requestUser) return;
      renderVideoSummary(data);
      setStatusMessage(dom.videoStatus, '');
    } catch (error) {
      if (state.user !== requestUser) return;
      setStatusMessage(dom.videoStatus, '');
      if (isUnauthorized(error)) {
        handleSignedOut();
        return;
      }
      showVideoError(
        errorMessage(error, 'Не удалось составить конспект видео. Попробуйте ещё раз.'),
      );
    } finally {
      if (state.user === requestUser) setVideoBusy(false);
    }
  }

  async function handleVideoCopy() {
    if (!state.videoResult) return;
    const copied = await copyText(buildVideoDescription(state.videoResult));
    dom.videoCopyStatus.hidden = false;
    dom.videoCopyStatus.dataset.state = copied ? 'success' : 'error';
    dom.videoCopyStatus.textContent = copied
      ? 'Конспект скопирован — вставьте его в описание ролика.'
      : 'Не удалось скопировать. Выделите текст конспекта вручную.';
  }

  // ---------- Навигация между экранами ----------

  function showView(name, { focus = false } = {}) {
    if (!dom.views[name]) return;

    if (state.view === 'upload' && name !== 'upload') {
      pauseAudioPreview();
    }
    if (name !== 'report') {
      state.reportRequest += 1; // отменяет устаревший ответ открытия отчёта
    }

    state.view = name;
    Object.entries(dom.views).forEach(([key, section]) => {
      section.hidden = key !== name;
    });
    dom.navButtons.forEach((button) => {
      if (button.dataset.navView === name) {
        button.setAttribute('aria-current', 'page');
      } else {
        button.removeAttribute('aria-current');
      }
    });

    document.title = VIEW_TITLES[name] || VIEW_TITLES.cabinet;
    window.scrollTo({ top: 0, left: 0 });

    if (name === 'cabinet' && state.user) {
      loadCabinet();
    }

    if (name === 'upload' && state.user && state.user.role === 'methodist') {
      if (!state.teachers.length) {
        ensureUploadTeachers();
      } else if (
        state.selectedTeacherId !== null &&
        state.teachers.some((teacher) => teacher.id === state.selectedTeacherId)
      ) {
        dom.uploadTeacher.value = String(state.selectedTeacherId);
      }
    }

    if (focus) {
      const heading = dom.headings[name];
      const headingIsVisible = heading && !heading.closest('[hidden]');
      const target = headingIsVisible ? heading : dom.views[name];
      if (target) target.focus({ preventScroll: true });
    }
  }

  // ---------- События ----------

  function bindEvents() {
    dom.navButtons.forEach((button) => {
      button.addEventListener('click', () => {
        if (state.analyzing || !state.user) return;
        const target = button.dataset.navView;
        if (target === state.view) return;
        showView(target, { focus: true });
      });
    });

    dom.loginForm.addEventListener('submit', handleLoginSubmit);
    dom.logoutBtn.addEventListener('click', handleLogout);

    dom.uploadForm.addEventListener('submit', handleAnalyzeSubmit);

    dom.fileInput.addEventListener('change', () => {
      const file = dom.fileInput.files && dom.fileInput.files[0];
      handlePickedFile(file);
    });

    dom.clearFileBtn.addEventListener('click', () => {
      clearSelectedFile();
      hideUploadError();
    });

    ['dragenter', 'dragover'].forEach((eventName) => {
      dom.dropZone.addEventListener(eventName, (event) => {
        event.preventDefault();
        if (state.analyzing) {
          if (event.dataTransfer) event.dataTransfer.dropEffect = 'none';
          return;
        }
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
        dom.dropZone.classList.add('is-dragover');
      });
    });

    dom.dropZone.addEventListener('dragleave', (event) => {
      if (event.relatedTarget && dom.dropZone.contains(event.relatedTarget)) return;
      dom.dropZone.classList.remove('is-dragover');
    });

    dom.dropZone.addEventListener('drop', (event) => {
      event.preventDefault();
      dom.dropZone.classList.remove('is-dragover');
      if (state.analyzing) return;
      const file =
        event.dataTransfer && event.dataTransfer.files
          ? event.dataTransfer.files[0]
          : null;
      if (file) handlePickedFile(file);
    });

    dom.audioPlayer.addEventListener('play', startVisualizerLoop);
    dom.audioPlayer.addEventListener('pause', () => {
      stopVisualizerLoop();
      drawVisualizerIdle();
    });
    dom.audioPlayer.addEventListener('ended', () => {
      stopVisualizerLoop();
      drawVisualizerIdle();
    });
    dom.audioPlayer.addEventListener('loadedmetadata', () => {
      if (dom.audioPlayer.paused) drawVisualizerIdle();
    });
    window.addEventListener('resize', () => {
      if (!dom.audioPreview.hidden && dom.audioPlayer.paused) drawVisualizerIdle();
    });

    dom.videoForm.addEventListener('submit', handleVideoSubmit);
    dom.videoCopyBtn.addEventListener('click', handleVideoCopy);

    dom.roleSwitcher.addEventListener('click', (event) => {
      const target = event.target instanceof Element ? event.target : null;
      const button = target ? target.closest('[data-role]') : null;
      if (!button || !dom.roleSwitcher.contains(button)) return;
      setRole(button.dataset.role);
    });

    dom.roleSwitcher.addEventListener('keydown', (event) => {
      const roles = ['teacher', 'methodist'];
      const currentIndex = roles.indexOf(activeRole);
      let nextIndex = null;

      if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
        nextIndex = (currentIndex + 1) % roles.length;
      } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
        nextIndex = (currentIndex - 1 + roles.length) % roles.length;
      } else if (event.key === 'Home') {
        nextIndex = 0;
      } else if (event.key === 'End') {
        nextIndex = roles.length - 1;
      }

      if (nextIndex === null) return;
      event.preventDefault();
      setRole(roles[nextIndex], true);
    });

    dom.teachersList.addEventListener('click', (event) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target) return;

      const actionButton = target.closest('[data-action]');
      if (actionButton) {
        if (actionButton.dataset.action === 'retry-teachers') loadTeachers();
        return;
      }

      const card = target.closest('[data-teacher-id]');
      if (!card) return;
      const teacherId = Number(card.dataset.teacherId);
      if (!Number.isFinite(teacherId)) return;
      state.selectedTeacherId = teacherId;
      showView('cabinet', { focus: true });
    });

    dom.teacherBackBtn.addEventListener('click', () => {
      state.selectedTeacherId = null;
      showView('cabinet', { focus: true });
    });

    dom.cabinetStatus.addEventListener('click', (event) => {
      const target = event.target instanceof Element ? event.target : null;
      if (target && target.closest('[data-action="retry-cabinet"]')) {
        loadCabinet();
      }
    });

    dom.lessonsList.addEventListener('click', (event) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target) return;

      const actionButton = target.closest('[data-action]');
      if (actionButton) {
        if (actionButton.dataset.action === 'go-upload') {
          showView('upload', { focus: true });
        }
        return;
      }

      const card = target.closest('[data-report-id]');
      if (card) openReport(card.dataset.reportId);
    });

    dom.reportBackBtn.addEventListener('click', () => {
      showView('cabinet', { focus: true });
    });

    dom.reportNewBtn.addEventListener('click', () => {
      showView('upload', { focus: true });
    });

    window.addEventListener('pagehide', () => {
      pauseAudioPreview();
    });
  }

  function initTelegram() {
    const webApp = window.Telegram && window.Telegram.WebApp;
    if (!webApp) return;
    webApp.ready();
    webApp.expand();
  }

  async function init() {
    initTelegram();
    bindEvents();
    setRole('teacher');
    updateUploadControls();
    renderSelectedFile();
    try {
      const user = await api.me();
      setUser(user);
      showView('cabinet');
    } catch {
      showView('login');
    }
  }

  init();
})();
