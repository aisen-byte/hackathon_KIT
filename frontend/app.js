/*
 * LessonLens — клиентская логика.
 * Разделы файла: конфигурация, DOM, API, утилиты, рендер отчёта, история,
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
    upload: 'LessonLens — анализ учебных занятий',
    video: 'LessonLens — конспект видео',
    report: 'LessonLens — отчёт о занятии',
    history: 'LessonLens — история разборов',
  };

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
    navButtons: Array.from(document.querySelectorAll('[data-nav-view]')),
    views: {
      upload: $('view-upload'),
      video: $('view-video'),
      report: $('view-report'),
      history: $('view-history'),
    },
    headings: {
      upload: $('upload-title'),
      video: $('video-title'),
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
    selectedFile: null,
    analyzing: false,
    videoBusy: false,
    videoResult: null,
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
    summarizeVideo: (url) =>
      request(`${API_BASE}/video-summary`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url }),
      }),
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

  function isFileSelectionLocked() {
    return state.analyzing;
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
    updateUploadControls();
  }

  async function handleAnalyzeSubmit(event) {
    event.preventDefault();
    if (state.analyzing) return;

    if (!state.selectedFile) {
      showUploadError('Выберите аудиофайл занятия.');
      return;
    }

    const formData = new FormData();
    formData.append('file', state.selectedFile, state.selectedFile.name);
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
    const report = data && typeof data === 'object' ? data : {};
    state.videoResult = report;

    const platform = PLATFORM_LABELS[report.platform] || report.platform || 'Видео';
    dom.videoPlatform.textContent = platform;
    dom.videoPlatform.dataset.tone = 'success';
    dom.videoResultTitle.textContent =
      typeof report.title === 'string' && report.title.trim()
        ? report.title
        : 'Конспект видео';

    const metaParts = [platform];
    const durationSeconds = Number(report.duration_seconds);
    if (Number.isFinite(durationSeconds) && durationSeconds > 0) {
      metaParts.push(`Длительность ${formatTimestamp(durationSeconds)}`);
    }
    if (report.is_demo) metaParts.push('демо-режим');
    dom.videoMeta.textContent = metaParts.join(' · ');

    dom.videoSummary.textContent =
      typeof report.summary === 'string' && report.summary.trim()
        ? report.summary
        : 'Краткое содержание отсутствует.';

    const points = Array.isArray(report.key_points)
      ? report.key_points.filter((item) => typeof item === 'string' && item.trim())
      : [];
    dom.videoKeyPoints.replaceChildren();
    if (points.length) {
      points.forEach((point) => dom.videoKeyPoints.append(createElement('li', '', point)));
    } else {
      dom.videoKeyPoints.append(createElement('li', '', 'Тезисы не найдены.'));
    }

    dom.videoChapters.replaceChildren();
    const chapters = Array.isArray(report.chapters)
      ? report.chapters.filter((chapter) => chapter && typeof chapter === 'object')
      : [];
    chapters.forEach((chapter) => {
      const item = createElement('li', 'video-chapter');
      item.append(
        createElement('span', 'video-chapter__time', formatTimestamp(chapter.start_seconds)),
      );
      const body = createElement('div', 'video-chapter__body');
      body.append(
        createElement(
          'h3',
          'video-chapter__title',
          typeof chapter.title === 'string' && chapter.title.trim()
            ? chapter.title
            : 'Глава',
        ),
      );
      if (typeof chapter.summary === 'string' && chapter.summary.trim()) {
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
    const report = data && typeof data === 'object' ? data : {};
    const lines = [];
    lines.push(
      typeof report.title === 'string' && report.title.trim() ? report.title : 'Конспект видео',
      '',
      typeof report.summary === 'string' ? report.summary : '',
      '',
    );

    const points = Array.isArray(report.key_points)
      ? report.key_points.filter((item) => typeof item === 'string' && item.trim())
      : [];
    if (points.length) {
      lines.push('Ключевые тезисы:');
      points.forEach((point) => lines.push(`• ${point}`));
      lines.push('');
    }

    const chapters = Array.isArray(report.chapters)
      ? report.chapters.filter((chapter) => chapter && typeof chapter === 'object')
      : [];
    if (chapters.length) {
      lines.push('Таймкоды:');
      chapters.forEach((chapter) => {
        const title =
          typeof chapter.title === 'string' && chapter.title.trim() ? chapter.title : 'Глава';
        lines.push(`${formatTimestamp(chapter.start_seconds)} — ${title}`);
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

    try {
      const data = await api.summarizeVideo(url);
      renderVideoSummary(data);
      setStatusMessage(dom.videoStatus, '');
    } catch (error) {
      setStatusMessage(dom.videoStatus, '');
      showVideoError(
        errorMessage(error, 'Не удалось составить конспект видео. Попробуйте ещё раз.'),
      );
    } finally {
      setVideoBusy(false);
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

  function init() {
    initTelegram();
    bindEvents();
    setRole('teacher');
    updateUploadControls();
    renderSelectedFile();
    showView('upload');
  }

  init();
})();
