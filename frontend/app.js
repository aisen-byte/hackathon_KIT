/*
 * LessonLens — клиентская логика.
 * Разделы файла: конфигурация, DOM, API, утилиты, рендер отчёта, история,
 * загрузка файла, запись с микрофона, навигация и инициализация.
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
    upload: 'LessonLens — анализ учебных занятий',
    report: 'LessonLens — отчёт о занятии',
    history: 'LessonLens — история разборов',
  };

  // API не отдаёт прогресс по шагам, поэтому этапы переключаются по таймеру.
  const LOADER_STAGES = [
    { label: 'Загрузка...', progress: 8, cap: 28 },
    { label: 'Распознавание речи...', progress: 34, cap: 64 },
    { label: 'Методический анализ...', progress: 70, cap: 94 },
  ];
  const LOADER_STAGE_DELAYS_MS = [1200, 11000];

  const RECORDING_FORMATS = [
    { mimeType: 'audio/webm;codecs=opus', extension: 'webm' },
    { mimeType: 'audio/webm', extension: 'webm' },
    { mimeType: 'audio/ogg;codecs=opus', extension: 'ogg' },
    { mimeType: 'audio/mp4', extension: 'm4a' },
  ];

  // ---------- DOM ----------

  const $ = (id) => document.getElementById(id);

  const dom = {
    navButtons: Array.from(document.querySelectorAll('[data-nav-view]')),
    views: {
      upload: $('view-upload'),
      report: $('view-report'),
      history: $('view-history'),
    },
    headings: {
      upload: $('upload-title'),
      report: $('report-title'),
      history: $('history-title'),
    },

    uploadForm: $('upload-form'),
    teacherName: $('teacher-name'),
    fileInput: $('file-input'),
    dropZone: $('drop-zone'),
    selectedFile: $('selected-file'),
    selectedFileName: $('selected-file-name'),
    selectedFileMeta: $('selected-file-meta'),
    clearFileBtn: $('clear-file-btn'),
    recordBtn: $('record-btn'),
    recordTimer: $('record-timer'),
    errorBox: $('error-box'),
    analyzeBtn: $('analyze-btn'),

    loader: $('loader'),
    loaderStatus: $('loader-status'),
    loaderProgress: $('loader-progress'),
    loaderSteps: Array.from(document.querySelectorAll('#loader-steps .loader__step')),

    reportContent: $('report-content'),
    reportStatus: $('report-status'),
    reportScoreBox: document.querySelector('.report-score'),
    reportTopic: $('report-title'),
    reportScore: $('report-score'),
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

    historyStatus: $('history-status'),
    historyList: $('history-list'),
  };

  // ---------- Состояние ----------

  const state = {
    view: 'upload',
    selectedFile: null, // { file: File, source: 'upload' | 'recording' }
    analyzing: false,
    historyRequest: 0,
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
    analyze: (formData) =>
      request(`${API_BASE}/analyze`, { method: 'POST', body: formData }),
    getHistory: () => request(`${API_BASE}/history`),
    getReport: (id) => request(`${API_BASE}/report/${encodeURIComponent(id)}`),
  };

  function errorMessage(error, fallback) {
    return error instanceof ApiError && error.message ? error.message : fallback;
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

  function padNumber(value) {
    return String(value).padStart(2, '0');
  }

  function formatClock(milliseconds) {
    const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000));
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    if (hours > 0) {
      return `${hours}:${padNumber(minutes)}:${padNumber(seconds)}`;
    }
    return `${padNumber(minutes)}:${padNumber(seconds)}`;
  }

  function formatFileStamp(date) {
    return (
      `${date.getFullYear()}${padNumber(date.getMonth() + 1)}${padNumber(date.getDate())}` +
      `-${padNumber(date.getHours())}${padNumber(date.getMinutes())}${padNumber(date.getSeconds())}`
    );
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

  function extensionForMime(mimeType) {
    const value = String(mimeType || '').toLowerCase();
    if (value.includes('ogg')) return 'ogg';
    if (value.includes('mp4') || value.includes('m4a')) return 'm4a';
    return 'webm';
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
      if (content.trim()) {
        section.append(createElement('p', 'panel-text', content));
      } else {
        section.append(createElement('p', 'muted', emptyText));
      }
      return section;
    }

    const items = Array.isArray(content)
      ? content.filter((item) => typeof item === 'string' && item.trim())
      : [];

    if (!items.length) {
      section.append(createElement('p', 'muted', emptyText));
      return section;
    }

    if (variant === 'quotes') {
      const list = createElement('ul', 'quote-list');
      items.forEach((item) => {
        const li = createElement('li');
        const quote = createElement('blockquote', 'quote');
        quote.append(createElement('p', '', item));
        li.append(quote);
        list.append(li);
      });
      section.append(list);
    } else {
      section.append(createList(items, `panel-list ${listClass}`.trim()));
    }
    return section;
  }

  function renderChecklist(checklist) {
    const data = checklist && typeof checklist === 'object' ? checklist : {};
    dom.reportChecklist.replaceChildren();

    CHECKLIST_STAGES.forEach(({ key, label }) => {
      const stage = data[key] && typeof data[key] === 'object' ? data[key] : {};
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

      if (typeof stage.comment === 'string' && stage.comment.trim()) {
        item.append(createElement('p', 'checklist-item__comment', stage.comment));
      }
      if (typeof stage.quote === 'string' && stage.quote.trim()) {
        const quote = createElement('blockquote', 'quote');
        quote.append(createElement('p', '', stage.quote));
        item.append(quote);
      }
      dom.reportChecklist.append(item);
    });
  }

  function renderSpeech(metrics) {
    const data = metrics && typeof metrics === 'object' ? metrics : {};
    const tempo = data.tempo && typeof data.tempo === 'object' ? data.tempo : {};
    dom.reportSpeech.replaceChildren();

    // Темп речи
    const tempoBlock = createElement('section', 'speech-block');
    tempoBlock.append(createElement('h3', 'speech-block__title', 'Темп речи'));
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
    const fillerBlock = createElement('section', 'speech-block');
    fillerBlock.append(createElement('h3', 'speech-block__title', 'Слова-паразиты'));
    const fillers = Array.isArray(data.filler_words)
      ? data.filler_words.filter((item) => item && typeof item === 'object')
      : [];

    if (!fillers.length) {
      fillerBlock.append(createElement('p', 'muted', 'Слова-паразиты не обнаружены.'));
    } else {
      const list = createElement('ul', 'filler-list');
      fillers.forEach((item) => {
        const li = createElement('li', 'filler-item');
        const head = createElement('div', 'filler-item__head');
        head.append(createElement('span', 'filler-item__word', item.word || '—'));

        const count = Number.isFinite(Number(item.count)) ? Math.max(0, Number(item.count)) : 0;
        head.append(
          createElement(
            'span',
            'filler-item__count',
            `${count} ${pluralize(count, ['раз', 'раза', 'раз'])}`,
          ),
        );
        li.append(head);

        const quotes = Array.isArray(item.quotes)
          ? item.quotes.filter((quote) => typeof quote === 'string' && quote.trim())
          : [];
        if (quotes.length) {
          const quoteList = createElement('ul', 'filler-item__quotes');
          quotes.forEach((quoteText) => {
            const quoteItem = createElement('li');
            const quote = createElement('blockquote', 'quote');
            quote.append(createElement('p', '', quoteText));
            quoteItem.append(quote);
            quoteList.append(quoteItem);
          });
          li.append(quoteList);
        }
        list.append(li);
      });
      fillerBlock.append(list);
    }
    dom.reportSpeech.append(fillerBlock);

    // Речевые недочёты
    const issuesBlock = createElement('section', 'speech-block');
    issuesBlock.append(createElement('h3', 'speech-block__title', 'Речевые недочёты'));
    const issues = Array.isArray(data.speech_issues)
      ? data.speech_issues.filter((item) => typeof item === 'string' && item.trim())
      : [];
    if (issues.length) {
      issuesBlock.append(createList(issues, 'issues-list'));
    } else {
      issuesBlock.append(createElement('p', 'muted', 'Речевых недочётов не выявлено.'));
    }
    dom.reportSpeech.append(issuesBlock);
  }

  function renderTeacherPanel(view) {
    const data = view && typeof view === 'object' ? view : {};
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
    const data = view && typeof view === 'object' ? view : {};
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
    const data = report && typeof report === 'object' ? report : {};

    dom.reportTopic.textContent =
      typeof data.topic === 'string' && data.topic.trim()
        ? data.topic
        : 'Тема не определена';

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

    dom.reportTeacher.textContent =
      typeof data.teacher_name === 'string' && data.teacher_name.trim()
        ? data.teacher_name
        : 'Не указан';
    dom.reportDate.textContent = formatDateTime(data.created_at);
    dom.reportFilename.textContent =
      typeof data.filename === 'string' && data.filename.trim()
        ? data.filename
        : '—';

    renderChecklist(data.checklist);
    renderSpeech(data.speech_metrics);
    renderTeacherPanel(data.teacher_view);
    renderMethodistPanel(data.methodist_view);

    dom.reportTranscript.open = false;
    dom.reportTranscriptText.textContent =
      typeof data.transcript === 'string' && data.transcript.trim()
        ? data.transcript
        : 'Транскрипт отсутствует.';

    setRole('teacher');
    setStatusMessage(dom.reportStatus, '');
    dom.reportContent.hidden = false;
  }

  // ---------- История и открытие отчёта ----------

  function renderHistory(items) {
    dom.historyList.replaceChildren();

    if (!Array.isArray(items) || items.length === 0) {
      const empty = createElement('div', 'empty-state');
      empty.append(
        createElement(
          'p',
          'empty-state__text',
          'Разборов пока нет. Загрузите первое занятие — сохранённые отчёты появятся здесь.',
        ),
      );
      const button = createElement('button', 'btn btn--primary', 'Загрузить занятие');
      button.type = 'button';
      button.dataset.action = 'go-upload';
      empty.append(button);
      dom.historyList.append(empty);
      return;
    }

    items.forEach((item) => {
      const card = createElement('button', 'history-card');
      card.type = 'button';
      card.dataset.reportId = String(item.id);

      const main = createElement('span', 'history-card__main');
      main.append(
        createElement('span', 'history-card__topic', item.topic || 'Тема не определена'),
      );
      const meta = createElement('span', 'history-card__meta');
      meta.append(
        createElement('span', 'history-card__meta-item', formatDateTime(item.created_at)),
      );
      meta.append(
        createElement(
          'span',
          'history-card__meta-item',
          typeof item.teacher_name === 'string' && item.teacher_name.trim()
            ? item.teacher_name
            : 'Педагог не указан',
        ),
      );
      main.append(meta);

      const score = createElement('span', 'history-card__score');
      score.append(createElement('span', 'history-card__score-value', item.score ?? '—'));
      score.append(createElement('span', 'history-card__score-label', 'из 10'));

      card.append(main, score);
      dom.historyList.append(card);
    });
  }

  function renderHistoryError(message) {
    dom.historyList.replaceChildren();
    const box = createElement('div', 'empty-state empty-state--error');
    box.setAttribute('role', 'alert');
    box.append(createElement('p', 'empty-state__text', message));
    const retry = createElement('button', 'btn btn--secondary', 'Повторить');
    retry.type = 'button';
    retry.dataset.action = 'retry-history';
    box.append(retry);
    dom.historyList.append(box);
  }

  async function loadHistory() {
    const requestId = ++state.historyRequest;
    setStatusMessage(dom.historyStatus, 'Загружаем историю...', 'loading');
    dom.historyList.replaceChildren();

    try {
      const items = await api.getHistory();
      if (requestId !== state.historyRequest) return;
      setStatusMessage(dom.historyStatus, '');
      renderHistory(items);
    } catch (error) {
      if (requestId !== state.historyRequest) return;
      setStatusMessage(dom.historyStatus, '');
      renderHistoryError(
        errorMessage(error, 'Не удалось загрузить историю разборов. Попробуйте ещё раз.'),
      );
    }
  }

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
      dom.reportContent.hidden = true;
      setStatusMessage(
        dom.reportStatus,
        errorMessage(error, 'Не удалось загрузить отчёт. Попробуйте ещё раз.'),
        'error',
      );
    }
  }

  // ---------- Экран загрузки: файл, анализ, микрофон ----------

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
    dom.analyzeBtn.disabled =
      !state.selectedFile || state.analyzing || recorder.state !== 'idle';
  }

  function renderSelectedFile() {
    if (!state.selectedFile) {
      dom.selectedFile.hidden = true;
      dom.selectedFileName.textContent = '';
      dom.selectedFileMeta.textContent = '';
      return;
    }
    const { file, source } = state.selectedFile;
    dom.selectedFileName.textContent = file.name;
    dom.selectedFileMeta.textContent =
      `${formatBytes(file.size)}${source === 'recording' ? ' · запись с микрофона' : ''}`;
    dom.selectedFile.hidden = false;
  }

  function setSelectedFile(file, source) {
    state.selectedFile = { file, source };
    renderSelectedFile();
    updateAnalyzeButton();
  }

  function clearSelectedFile() {
    state.selectedFile = null;
    dom.fileInput.value = '';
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
    setSelectedFile(file, 'upload');
  }

  function beginAnalysisUi() {
    state.analyzing = true;
    hideUploadError();
    dom.uploadForm.hidden = true;
    dom.loader.hidden = false;
    dom.navButtons.forEach((button) => {
      button.disabled = true;
    });
    updateRecorderUi();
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
    updateRecorderUi();
  }

  async function handleAnalyzeSubmit(event) {
    event.preventDefault();
    if (state.analyzing) return;

    if (recorder.state !== 'idle') {
      showUploadError('Сначала остановите запись с микрофона.');
      return;
    }
    if (!state.selectedFile) {
      showUploadError('Выберите аудиофайл или запишите занятие с микрофона.');
      return;
    }

    const formData = new FormData();
    formData.append('file', state.selectedFile.file, state.selectedFile.file.name);
    const teacherName = dom.teacherName.value.trim();
    if (teacherName) formData.append('teacher_name', teacherName);

    beginAnalysisUi();
    try {
      const report = await api.analyze(formData);
      endAnalysisUi();
      clearSelectedFile();
      state.reportRequest += 1;
      renderReport(report);
      showView('report', { focus: true });
    } catch (error) {
      endAnalysisUi();
      showUploadError(
        errorMessage(error, 'Не удалось проанализировать занятие. Попробуйте ещё раз.'),
      );
    }
  }

  const recorder = {
    state: 'idle', // idle | starting | recording | stopping
    mediaRecorder: null,
    stream: null,
    chunks: [],
    startedAt: 0,
    timerId: null,
    session: 0,
    extension: 'webm',
    discard: false,
  };

  function isFileSelectionLocked() {
    return state.analyzing || recorder.state !== 'idle';
  }

  function updateRecorderUi() {
    const recordState = recorder.state;
    const locked = isFileSelectionLocked();

    let label = 'Начать запись';
    if (recordState === 'starting') label = 'Запуск записи...';
    else if (recordState === 'recording') label = 'Остановить запись';
    else if (recordState === 'stopping') label = 'Сохранение...';

    dom.recordBtn.textContent = label;
    dom.recordBtn.disabled =
      state.analyzing || recordState === 'starting' || recordState === 'stopping';
    dom.recordBtn.setAttribute('aria-pressed', String(recordState === 'recording'));

    dom.recordTimer.classList.toggle('is-recording', recordState === 'recording');
    dom.recordTimer.dataset.recordingState = recordState;

    dom.fileInput.disabled = locked;
    dom.dropZone.classList.toggle('is-disabled', locked);
    dom.dropZone.setAttribute('aria-disabled', String(locked));
    dom.clearFileBtn.disabled = state.analyzing || recordState !== 'idle';

    updateAnalyzeButton();
  }

  function stopRecorderStream() {
    if (!recorder.stream) return;
    recorder.stream.getTracks().forEach((track) => track.stop());
    recorder.stream = null;
  }

  function stopRecordTimer() {
    if (recorder.timerId !== null) {
      window.clearInterval(recorder.timerId);
      recorder.timerId = null;
    }
  }

  function updateRecordTimer() {
    dom.recordTimer.textContent = formatClock(Date.now() - recorder.startedAt);
  }

  function resetRecorderState() {
    stopRecordTimer();
    stopRecorderStream();
    recorder.mediaRecorder = null;
    recorder.chunks = [];
    recorder.state = 'idle';
    recorder.discard = false;
  }

  function recordingErrorMessage(error) {
    switch (error && error.name) {
      case 'NotAllowedError':
      case 'SecurityError':
        return 'Доступ к микрофону запрещён. Разрешите доступ в настройках браузера и попробуйте снова.';
      case 'NotFoundError':
      case 'DevicesNotFoundError':
        return 'Микрофон не найден. Подключите устройство и попробуйте снова.';
      case 'NotReadableError':
        return 'Не удалось получить доступ к микрофону: устройство занято другим приложением.';
      default:
        return 'Не удалось начать запись с микрофона. Проверьте разрешения браузера.';
    }
  }

  function handleRecorderStop() {
    stopRecordTimer();
    stopRecorderStream();

    const discard = recorder.discard;
    const chunks = recorder.chunks;
    const extension = recorder.extension;

    recorder.mediaRecorder = null;
    recorder.chunks = [];
    recorder.discard = false;
    recorder.state = 'idle';
    updateRecorderUi();

    if (discard) return;

    if (!chunks.length) {
      showUploadError('Запись получилась пустой. Попробуйте ещё раз.');
      return;
    }

    const mimeType = (chunks[0] && chunks[0].type) || 'audio/webm';
    const blob = new Blob(chunks, { type: mimeType });
    if (blob.size === 0) {
      showUploadError('Запись получилась пустой. Попробуйте ещё раз.');
      return;
    }

    const file = new File(
      [blob],
      `zapis-${formatFileStamp(new Date())}.${extension || extensionForMime(mimeType)}`,
      { type: mimeType },
    );
    const validationError = validateFile(file);
    if (validationError) {
      showUploadError(validationError);
      return;
    }

    hideUploadError();
    setSelectedFile(file, 'recording');
  }

  async function startRecording() {
    if (state.analyzing || recorder.state !== 'idle') return;

    if (
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== 'function' ||
      typeof window.MediaRecorder === 'undefined'
    ) {
      showUploadError(
        'Запись с микрофона не поддерживается этим браузером. Загрузите аудиофайл.',
      );
      return;
    }

    hideUploadError();
    const session = ++recorder.session;
    recorder.state = 'starting';
    recorder.discard = false;
    updateRecorderUi();

    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (error) {
      if (session !== recorder.session) return;
      recorder.state = 'idle';
      updateRecorderUi();
      showUploadError(recordingErrorMessage(error));
      return;
    }

    if (session !== recorder.session || recorder.state !== 'starting') {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }

    let mediaRecorder;
    let format = null;
    try {
      format =
        RECORDING_FORMATS.find((item) =>
          window.MediaRecorder.isTypeSupported(item.mimeType),
        ) || null;
      mediaRecorder = format
        ? new window.MediaRecorder(stream, { mimeType: format.mimeType })
        : new window.MediaRecorder(stream);
    } catch {
      stream.getTracks().forEach((track) => track.stop());
      recorder.state = 'idle';
      updateRecorderUi();
      showUploadError('Не удалось запустить запись с микрофона. Попробуйте загрузить аудиофайл.');
      return;
    }

    recorder.stream = stream;
    recorder.mediaRecorder = mediaRecorder;
    recorder.chunks = [];
    recorder.extension = extensionForMime(
      mediaRecorder.mimeType || (format ? format.mimeType : ''),
    );

    mediaRecorder.addEventListener('dataavailable', (event) => {
      if (event.data && event.data.size > 0) recorder.chunks.push(event.data);
    });
    mediaRecorder.addEventListener('error', () => {
      recorder.discard = true;
      showUploadError('Во время записи произошла ошибка. Попробуйте ещё раз.');
    });
    mediaRecorder.addEventListener('stop', handleRecorderStop);

    try {
      mediaRecorder.start();
    } catch {
      resetRecorderState();
      updateRecorderUi();
      showUploadError('Не удалось запустить запись с микрофона. Попробуйте ещё раз.');
      return;
    }

    recorder.state = 'recording';
    recorder.startedAt = Date.now();
    dom.recordTimer.textContent = '00:00';
    stopRecordTimer();
    recorder.timerId = window.setInterval(updateRecordTimer, 250);
    updateRecorderUi();
  }

  function stopRecording() {
    if (recorder.state !== 'recording') return;
    const mediaRecorder = recorder.mediaRecorder;
    if (!mediaRecorder || mediaRecorder.state === 'inactive') {
      resetRecorderState();
      stopRecorderStream();
      updateRecorderUi();
      return;
    }

    recorder.state = 'stopping';
    stopRecordTimer();
    updateRecorderUi();

    try {
      mediaRecorder.stop();
    } catch {
      resetRecorderState();
      updateRecorderUi();
      showUploadError('Не удалось сохранить запись. Попробуйте ещё раз.');
    }
  }

  function cancelRecording() {
    if (recorder.state === 'idle') return;

    recorder.session += 1; // отменяет незавершённый запрос getUserMedia
    recorder.discard = true;
    stopRecordTimer();

    const mediaRecorder = recorder.mediaRecorder;
    if (mediaRecorder && mediaRecorder.state !== 'inactive') {
      recorder.state = 'stopping';
      try {
        mediaRecorder.stop();
      } catch {
        resetRecorderState();
        updateRecorderUi();
      }
      return;
    }

    resetRecorderState();
    updateRecorderUi();
  }

  // ---------- Навигация между экранами ----------

  function showView(name, { focus = false } = {}) {
    if (!dom.views[name]) return;

    if (state.view === 'upload' && name !== 'upload') {
      cancelRecording();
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

    document.title = VIEW_TITLES[name] || VIEW_TITLES.upload;
    window.scrollTo({ top: 0, left: 0 });

    if (name === 'history') {
      loadHistory();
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
        if (state.analyzing) return;
        const target = button.dataset.navView;
        if (target === state.view && target !== 'history') return;
        showView(target, { focus: true });
      });
    });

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
        if (isFileSelectionLocked()) {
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
      if (isFileSelectionLocked()) return;
      const file =
        event.dataTransfer && event.dataTransfer.files
          ? event.dataTransfer.files[0]
          : null;
      if (file) handlePickedFile(file);
    });

    dom.recordBtn.addEventListener('click', () => {
      if (recorder.state === 'idle') {
        startRecording();
      } else if (recorder.state === 'recording') {
        stopRecording();
      }
    });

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

    dom.historyList.addEventListener('click', (event) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target) return;

      const actionButton = target.closest('[data-action]');
      if (actionButton) {
        if (actionButton.dataset.action === 'go-upload') {
          showView('upload', { focus: true });
        } else if (actionButton.dataset.action === 'retry-history') {
          loadHistory();
        }
        return;
      }

      const card = target.closest('[data-report-id]');
      if (card) openReport(card.dataset.reportId);
    });

    dom.reportBackBtn.addEventListener('click', () => {
      showView('history', { focus: true });
    });

    dom.reportNewBtn.addEventListener('click', () => {
      showView('upload', { focus: true });
    });

    window.addEventListener('pagehide', cancelRecording);
  }

  function initTelegram() {
    const webApp = window.Telegram && window.Telegram.WebApp;
    if (!webApp) return;
    webApp.ready();
    webApp.expand();
  }

  function init() {
    initTelegram();
    bindEvents();
    setRole('teacher');
    updateRecorderUi();
    renderSelectedFile();
    showView('upload');
  }

  init();
})();
