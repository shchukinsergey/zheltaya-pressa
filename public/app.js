'use strict';

/* ===== «Жёлтая пресса» — клиент ===== */

const $ = s => document.querySelector(s);
const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));

const MONTHS_RU = [
  'января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
  'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря',
];

let S = null;                // состояние с сервера
let authTab = 'reg';         // активная вкладка на экране входа
let openDetails = new Set(); // раскрытые <details> (Штаб, правила, спойлеры фактов и т.д.)
let dirtyForms = false;      // есть несохранённый ввод в формах
let envRevealTimer = null;   // таймер показа карточки жертвы после анимации конверта
let pollTimer = null;        // адаптивный таймер опроса
let pollInFlight = false;
let stateEpoch = 0;          // защита от устаревших ответов опроса
let lastStateSig = null;
let lastShownEditorId = null;
let animateStage = false;    // анимация появления карточки нового выступающего

const openedEnvFallback = new Set();
function isEnvOpened(id) {
  try { return localStorage.getItem('env-opened-' + id) === '1'; }
  catch { return openedEnvFallback.has(id); }
}
function markEnvOpened(id) {
  openedEnvFallback.add(id);
  try { localStorage.setItem('env-opened-' + id, '1'); } catch { /* приватный режим */ }
}

function snapshotOpenDetails() {
  document.querySelectorAll('#app details[data-details-key]').forEach(el => {
    if (el.open) openDetails.add(el.dataset.detailsKey);
    else openDetails.delete(el.dataset.detailsKey);
  });
}

function restoreOpenDetails() {
  document.querySelectorAll('#app details[data-details-key]').forEach(el => {
    if (openDetails.has(el.dataset.detailsKey)) el.open = true;
  });
}

// ---------- API ----------

async function api(path, body) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 15000);
  const opts = {
    signal: ctl.signal,
    ...(body
      ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
      : {}),
  };
  try {
    const res = await fetch(path, opts);
    let data = {};
    try { data = await res.json(); } catch { /* пустой ответ */ }
    if (!res.ok || data.error) throw new Error(data.error || 'HTTP ' + res.status);
    return data;
  } catch (err) {
    if (err.name === 'AbortError') throw new Error('Сервер не отвечает уже 15 секунд — обнови страницу');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function updateLiveCounters() {
  if (!S) return;
  document.querySelectorAll('[data-live="participants"]').forEach(el => {
    const cls = el.dataset.cls ? ' class="' + el.dataset.cls + '"' : '';
    const form = el.dataset.form === 'emp'
      ? plural(S.participantsCount, 'сотрудник', 'сотрудника', 'сотрудников')
      : plural(S.participantsCount, 'человек', 'человека', 'человек');
    el.innerHTML = '<b' + cls + '>' + S.participantsCount + '</b> ' + form;
  });
  if (S.show) {
    document.querySelectorAll('[data-live="rated"]').forEach(el => {
      el.innerHTML = '<b class="spark">' + S.show.ratedCount + '</b> из <b>' + S.show.expectedRaters + '</b> ' +
        plural(S.show.expectedRaters, 'зрителя', 'зрителей', 'зрителей');
    });
    document.querySelectorAll('[data-live="hq-rated"]').forEach(el => {
      el.innerHTML = '<b class="spark">' + S.show.ratedCount + '</b> из ' + S.show.expectedRaters;
    });
  }
}

function rateStatusText(myRatings) {
  const total = (S.noms || []).length;
  const done = (S.noms || []).filter(n => myRatings && Number.isInteger(myRatings[n.key])).length;
  if (done >= total && total > 0) {
    return 'Оценки приняты. До конца выступления их можно изменить.';
  }
  return 'Оценено номинаций: ' + done + ' из ' + total + '. Нажми на звёзды — сохраняется сразу.';
}

function schedulePoll() {
  clearTimeout(pollTimer);
  const delay = S && S.phase === 'show' ? 2500 : 5000;
  pollTimer = setTimeout(async () => {
    await pollState();
    schedulePoll();
  }, delay);
}

async function boot() {
  const epoch = ++stateEpoch;
  let next;
  try {
    next = await api('/api/state');
  } catch (e) {
    if (epoch !== stateEpoch) return;
    $('#app').innerHTML = '<div class="card err-note">Сервер недоступен: ' + esc(e.message) + '</div>';
    schedulePoll();
    return;
  }
  if (epoch !== stateEpoch) return;
  const prevUserId = S && S.me ? S.me.id : null;
  const nextUserId = next && next.me ? next.me.id : null;
  const nextEditorId = next && next.show && next.show.current ? next.show.current.editorId : null;
  if (prevUserId !== nextUserId) {
    openDetails.clear();
    clearTimeout(envRevealTimer);
    envRevealTimer = null;
    lastShownEditorId = null;
  }
  animateStage = Boolean(nextEditorId && nextEditorId !== lastShownEditorId);
  lastShownEditorId = nextEditorId;
  S = next;
  lastStateSig = JSON.stringify(next);
  dirtyForms = false;
  try {
    render();
  } catch (e) {
    console.error('Ошибка отрисовки:', e);
    $('#app').innerHTML = '<div class="card err-note">Экран сломался: ' + esc(e.message) +
      '<br>Обнови страницу — данные не пострадали.</div>';
  }
  animateStage = false;
  schedulePoll();
}

async function pollState() {
  if (document.hidden || pollInFlight || !S) return;
  pollInFlight = true;
  const epoch = stateEpoch;
  try {
    const next = await api('/api/state');
    if (epoch !== stateEpoch) return;
    const sig = JSON.stringify(next);
    if (sig === lastStateSig) return;

    const prevPhase = S.phase;
    const prevUserId = S.me ? S.me.id : null;
    const nextUserId = next.me ? next.me.id : null;
    const prevEditorId = S.show && S.show.current ? S.show.current.editorId : null;
    const nextEditorId = next.show && next.show.current ? next.show.current.editorId : null;
    const phaseChanged = prevPhase !== next.phase;
    const userChanged = prevUserId !== nextUserId;
    const speakerChanged = !phaseChanged && !userChanged && next.phase === 'show' && prevEditorId !== nextEditorId;

    S = next;
    lastStateSig = sig;

    if (phaseChanged || userChanged || speakerChanged) {
      clearTimeout(envRevealTimer);
      envRevealTimer = null;
      dirtyForms = false;
      if (userChanged) openDetails.clear();
      animateStage = Boolean(nextEditorId && nextEditorId !== lastShownEditorId);
      lastShownEditorId = nextEditorId;
      render();
      animateStage = false;

      if (!userChanged && S.me) {
        if (prevPhase === 'registration' && S.phase === 'preparation') {
          toast('Жеребьёвка проведена — открывай конверт!');
        } else if (prevPhase !== 'show' && S.phase === 'show') {
          toast('Начинаем выступления!');
        } else if (speakerChanged && S.show && S.show.current) {
          toast(S.show.current.editorId === S.me.id
            ? 'Твой выход! Рассказывай теорию!'
            : 'На сцене: ' + S.show.current.editorName);
        } else if (S.phase === 'results') {
          toast('Итоги выпуска подведены!');
        }
      }
      return;
    }

    const active = document.activeElement;
    const editingField = active && $('#app').contains(active) &&
      (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.tagName === 'SELECT');
    if (dirtyForms || editingField || envRevealTimer) {
      updateLiveCounters();
      return;
    }

    render();
  } catch {
    // Фоновый опрос не спамит ошибками при кратком обрыве связи.
  } finally {
    pollInFlight = false;
  }
}

// ---------- Тост ----------

let toastTimer = null;
function toast(msg, isErr) {
  const t = $('#toast');
  if (!t) { console.warn('toast (нет элемента #toast):', msg); return; }
  t.textContent = msg;
  t.className = 'show' + (isErr ? ' err' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = ''; }, 3200);
}

window.addEventListener('unhandledrejection', e => {
  const msg = e.reason && e.reason.message ? e.reason.message : 'неизвестная ошибка';
  toast('Что-то пошло не так: ' + msg, true);
});

// ---------- Экраны ----------

function render() {
  snapshotOpenDetails();
  renderHeader();
  const app = $('#app');
  app.dataset.page = S.me ? S.phase : 'auth';
  if (!S.me) app.innerHTML = authView();
  else if (S.phase === 'registration') app.innerHTML = lobbyView();
  else if (S.phase === 'preparation') app.innerHTML = envelopeView();
  else if (S.phase === 'show') app.innerHTML = showView();
  else app.innerHTML = resultsView();
  restoreOpenDetails();
}

function renderHeader() {
  $('.edition span').textContent = S.eventDate ? 'Встреча ' + postalDate(S.eventDate) : 'Новогодний выпуск';
  $('#phase-badge').textContent = S.phaseTitle || '';
  $('#userbox').innerHTML = S.me
    ? ' <span class="who">' + esc(S.me.name) + '</span>' +
      (S.me.isAdmin ? ' <span class="tag">редактор штаба</span>' : '') +
      ' · <button class="btn small ghost" data-act="logout">выйти</button>'
    : '';
}

function rulesBlock() {
  return `<details class="rules" data-details-key="rules"><summary>Как играть</summary>
    <div class="rules-body">
      <ol>
        <li>Напиши <b>два правдивых факта о себе</b>. Выбирай то, чем готов поделиться со всей командой.</li>
        <li>После жеребьёвки открой конверт на сайте. Внутри будут имя коллеги и два факта о нём. До выступления никому не говори, кто тебе достался.</li>
        <li>Придумай, как связать оба факта в одну смешную теорию заговора. Подготовь презентацию на <b>3–5 минут</b>. Слайдов может быть сколько угодно.</li>
        <li>Используй в презентации скриншоты переписок, фрагменты писем из электронной почты и фото из соцсетей. Можешь обвести важные детали и соединить их <b>красными стрелками</b>, чтобы все поняли, как одно связано с другим. Личные данные и рабочую информацию, которую нельзя показывать, закрой.</li>
        <li>На встрече выступаем по очереди. После твоего рассказа коллега, о котором шла речь, сможет прокомментировать твою версию.</li>
        <li>За каждое чужое выступление поставь <b>от 1 до 5 звёзд</b> в трёх номинациях — «Самое правдоподобное», «Самое смешное» и «Тотальная паранойя».</li>
      </ol>
      <p>В конце узнаем, кто победил в каждой номинации. За самый высокий средний балл по всем трём вручаем «Жёлтый Пулитцер».</p>
    </div></details>`;
}

function postage() {
  return `<span class="stamp" aria-hidden="true">
            <svg viewBox="-50 -50 100 100" fill="none" stroke="white" stroke-width="3">
              ${Array.from({length:6}, (_, i) => `<path transform="rotate(${i*60})" d="M0 0V-46 M-12 -32L0 -21L12 -32 M-7 -40L0 -33L7 -40 M0 -22L12 -7L0 0"/>`).join('')}
            </svg>РОССИЯ
          </span>`;
}

function letterhead(label, title) {
  return `<div class="letterhead">
    <div class="serial">Legal Collection · ${label}</div>
    <h2 class="card-title">${title}</h2>
    ${postage()}
  </div>`;
}

function authView() {
  const closed = S.phase !== 'registration';
  let html = '';



  html += '<div class="card stationery">' +
    letterhead('Форма 01', !closed && authTab === 'reg' ? 'Анкета корреспондента' : 'Вход в редакцию') +
    '<p class="intro">Ты расскажешь свою версию того, что скрывает коллега. Кто-то из команды придумает историю про тебя.</p>' + rulesBlock();

  if (closed) {
    html += '<div class="err-note">Набор закрыт: жеребьёвка уже проведена. Если у тебя есть аккаунт — входи, редакция ждёт.</div>';
    authTab = 'login';
  } else {
    html += '<div class="tabs">' +
      '<button class="tab' + (authTab === 'reg' ? ' active' : '') + '" data-act="tab" data-tab="reg">Регистрация</button>' +
      '<button class="tab' + (authTab === 'login' ? ' active' : '') + '" data-act="tab" data-tab="login">Войти</button>' +
      '</div>';
  }

  if (authTab === 'reg' && !closed) {
    html +=
      '<form data-act="reg">' +
      '<div class="field"><label class="f" for="name">Имя для публикации</label><input class="f" id="name" name="name" maxlength="40" required placeholder="Пушкин Александр"></div>' +
      '<div class="field"><label class="f" for="login">Логин</label><input class="f" id="login" name="login" minlength="3" maxlength="40" required autocomplete="username" placeholder="a.pushkin"></div>' +
      '<div class="field"><label class="f" for="pass1">Пароль</label><input class="f" id="pass1" type="password" name="pass1" minlength="6" maxlength="128" required autocomplete="new-password"></div>' +
      '<div class="field"><label class="f" for="pass2">Пароль ещё раз</label><input class="f" id="pass2" type="password" name="pass2" minlength="6" maxlength="128" required autocomplete="new-password"></div>' +
      '<div class="field"><label class="f" for="fact1">Первый факт о себе</label><textarea class="f" id="fact1" name="fact1" maxlength="400" required placeholder="Например: купил(а) на Авито странный старинный стул"></textarea></div>' +
      '<div class="field"><label class="f" for="fact2">Второй факт о себе</label><textarea class="f" id="fact2" name="fact2" maxlength="400" required placeholder="Например: улетел(а) в путешествие, взяв 0 рублей"></textarea></div>' +
      '<div class="field"><label class="f" for="adminCode">Код организатора · только для ведущего</label><input class="f" id="adminCode" name="adminCode" maxlength="40" autocomplete="off"></div>' +
      '<div class="warn-plaque"><span class="big">Сохрани пароль</span>' +
      'У редакции нет доступа к почте или телефону для восстановления пароля.</div>' +
      '<button class="btn">Отправить анкету →</button>' +
      '</form>';
  } else {
    html +=
      '<form data-act="login">' +
      '<div class="field"><label class="f" for="login">Логин</label><input class="f" id="login" name="login" minlength="3" maxlength="40" required autocomplete="username"></div>' +
      '<div class="field"><label class="f" for="pass1">Пароль</label><input class="f" id="pass1" type="password" name="pass1" required autocomplete="current-password"></div>' +
      '<button class="btn">Войти</button>' +
      '<p class="muted small">Восстановление пароля недоступно.</p>' +
      '</form>';
  }

  html += '<p class="muted small center">Зарегистрировалось: <span data-live="participants"><b>' + S.participantsCount + '</b> ' +
    plural(S.participantsCount, 'человек', 'человека', 'человек') + '</span></p>';
  html += '</div>';
  return html;
}

function lobbyView() {
  let html = '';

  html += '<div class="card stationery">' +
    letterhead('Уведомление', 'Анкета принята') +
    '<p>Зарегистрировалось: <span data-live="participants" data-cls="spark" data-form="emp"><b class="spark">' + S.participantsCount + '</b> ' +
    plural(S.participantsCount, 'сотрудник', 'сотрудника', 'сотрудников') + '</span>.</p>' +
    '<p class="muted small">После жеребьёвки здесь появится заказное письмо с заданием.</p>' +
    (S.eventDate ? '<div class="countdown" id="cd"></div>' : '') +
    '</div>';

  html += '<div class="card">' +
    '<h2 class="card-title">Моя анкета</h2>' +
    '<p class="small muted">Имя: <b style="color:var(--text)">' + esc(S.me.name) + '</b> · логин: ' + esc(S.me.login) + '</p>' +
    '<form data-act="facts">' +
    '<div class="field"><label class="f" for="fact1">Первый факт о себе</label><textarea class="f" id="fact1" name="fact1" maxlength="400" required>' + esc(S.me.facts[0] || '') + '</textarea></div>' +
    '<div class="field"><label class="f" for="fact2">Второй факт о себе</label><textarea class="f" id="fact2" name="fact2" maxlength="400" required>' + esc(S.me.facts[1] || '') + '</textarea></div>' +
    '<p class="small muted">Изменения попадут в письмо, если сохранить их до жеребьёвки.</p>' +
    '<button class="btn">Сохранить факты</button>' +
    '</form>' +
    '</div>';

  html += adminSection();
  return html;
}

function envelopeView() {
  const opened = isEnvOpened(S.me.id);
  let html = '';

  if (!S.envelope) {
    return '<div class="card center"><h2 class="card-title">Конверт задержался…</h2>' +
      '<p>Твоего конверта нет в тираже. Скорее всего, ты зарегистрировался после жеребьёвки — напиши организатору.</p></div>' +
      adminSection();
  }

  if (!opened) {
    html += `<section class="post">
      <div class="writ" aria-hidden="true">Исполнительный лист
        <small>Серия НГ &nbsp; № 00003012</small>
      </div>
      <button class="mail" data-act="open-env">
        <span class="envelope">
          <span class="sender">
            <span class="row">От кого <i>Редакция Legal Collection</i></span>
            <span class="row">Откуда <i>Москва</i></span>
          </span>
          ${postage()}
          <span class="postmark" aria-hidden="true">ПОЧТА<b>${postalDate(S.eventDate)}</b>✳</span>
          <svg class="waves" viewBox="0 0 160 50" fill="none" stroke="currentColor" aria-hidden="true">
            ${[8,19,30,41].map(y => `<path d="M0 ${y}q20 -8 40 0t40 0t40 0t40 0"/>`).join('')}
          </svg>
          <span class="address">
            <span class="row">Кому <i>${esc(S.me.name)}</i></span>
            <span class="row">Куда <i>Новогодний выпуск</i></span>
          </span>
          <span class="index" aria-hidden="true">${postalDate(S.eventDate).replaceAll('.', '').replace(/^(....)../,'$1').split('').map(d => `<span>${d}</span>`).join('')}</span>
        </span>
        <span class="tear">Вскрыть конверт &nbsp; →</span>
      </button>
      <p id="env-caption">Открывай, когда экран видишь только ты.</p>
    </section>`;
  }

  if (opened) {
    html += '<div class="card stationery">' +
      letterhead('Письмо 02', 'Редакционное задание') +
      '<p class="small muted">Герой публикации</p>' +
      '<div class="victim-name">' + esc(S.envelope.victimName) + '</div>' +
      '<p class="small muted">Два факта для твоей статьи</p>' +
      '<ul class="facts-list">' +
      S.envelope.facts.map(f => '<li>' + esc(f) + '</li>').join('') +
      '</ul>' +
      '</div>';

    html += '<div class="card">' +
      '<h2 class="card-title">Советы редакции</h2>' +
      '<p>Свяжи оба факта в одну теорию заговора. На рассказ у тебя <b>3–5 минут</b>.</p>' +
      '<p>Скриншоты переписок, фрагменты писем и фото из соцсетей можно распределить по всей презентации. Можешь обвести важные детали и соединить их красными стрелками. Личные данные и конфиденциальную информацию закрой.</p>' +
      '<p>До выступления держи в секрете, кто тебе достался.</p>' +
      '</div>';

    html += '<div class="card center">' +
      '<h2 class="card-title">До новогодней встречи</h2>' +
      (S.eventDate ? '<div class="countdown" id="cd"></div>' : '<p class="muted">Дата уточняется у организатора.</p>') +
      (S.drawAt ? '<p class="muted small">Жеребьёвка проведена ' + esc(fmtDate(S.drawAt)) + '</p>' : '') +
      '</div>';
  }

  html += adminSection();
  return html;
}

function showView() {
  const sh = S.show;
  if (!sh || !sh.current) {
    return '<div class="card center"><h2 class="card-title">Эфир готовится…</h2>' +
      '<p class="muted">Ожидаем первого выступающего.</p></div>' + adminSection();
  }

  const cur = sh.current;
  const isMine = cur.editorId === S.me.id;
  const num = sh.currentIdx + 1;
  const pct = Math.round((num / Math.max(1, sh.total)) * 100);
  const myRatings = sh.myRatings || {};
  let html = '';

  html += '<div class="card stationery stage-card' + (animateStage ? ' enter' : '') + '">' +
    '<div class="progress-track"><div class="progress-fill" style="width:' + pct + '%"></div></div>' +
    postage() + '<div class="stage-meta">Выступление ' + num + ' из ' + sh.total + '</div>' +
    (isMine ? '<div class="mine-badge">Твой выход!</div>' : '<div class="stage-label">сейчас выступает</div>') +
    '<div class="speaker-name">' + esc(cur.editorName) + '</div>' +
    '<div class="stage-vs">Герой выпуска — <b>' + esc(cur.victimName) + '</b></div>' +
    '<p class="small muted stage-rated">Оценили полностью: <span data-live="rated"><b class="spark">' +
    sh.ratedCount + '</b> из <b>' + sh.expectedRaters + '</b> ' +
    plural(sh.expectedRaters, 'зрителя', 'зрителей', 'зрителей') + '</span></p>' +
    '</div>';

  if (isMine) {
    html += '<div class="card center">' +
      '<h2 class="card-title">Зрители выставляют оценки </h2>' +
      '<p class="muted small">За своё выступление ставить звёзды нельзя. Рассказывай теорию заговора — мы все смотрим!</p>';
    if (cur.victimFacts && cur.victimFacts.length) {
      html += '<div class="left-align"><p class="small muted" style="margin:12px 0 4px">Шпаргалка по фактам коллеги (видна только тебе):</p>' +
        '<ul class="facts-list">' +
        cur.victimFacts.map(f => '<li>' + esc(f) + '</li>').join('') +
        '</ul></div>';
    }
    html += '</div>';
  } else {
    html += '<div class="card stationery">' +
      letterhead('Бюллетень 03', 'Оценка выступления');
    (S.noms || []).forEach(nom => {
      const val = Number.isInteger(myRatings[nom.key]) ? myRatings[nom.key] : 0;
      html += '<div class="nom-block">' +
        '<div class="nom-head">' +
        '<div><div class="nom-title">' + esc(nom.title) + '</div>' +
        '<div class="nom-hint">' + esc(nom.hint) + '</div></div>' +
        '<div class="nom-score" data-score="' + esc(nom.key) + '">' + (val ? val + ' / 5' : '—') + '</div>' +
        '</div>' +
        '<div class="stars" data-nom="' + esc(nom.key) + '" role="radiogroup" aria-label="' + esc(nom.title) + '">';
      for (let star = 1; star <= 5; star++) {
        html += '<button type="button" role="radio" class="star' + (star <= val ? ' on' : '') + '"' +
          ' data-act="star" data-editor="' + esc(cur.editorId) + '"' +
          ' data-nom="' + esc(nom.key) + '" data-val="' + star + '"' +
          ' aria-label="' + star + ' из 5" aria-checked="' + (star === val ? 'true' : 'false') + '">★</button>';
      }
      html += '</div></div>';
    });
    html += '<p class="small muted center" id="rate-status" style="margin:10px 0 2px">' + esc(rateStatusText(myRatings)) + '</p>' +
      '</div>';
  }

  if (S.me.isAdmin) {
    const isFirst = sh.currentIdx <= 0;
    const isLast = sh.currentIdx >= sh.total - 1;
    html += '<div class="card host-bar">' +
      '<div class="host-title">Пульт ведущего · <span data-live="hq-rated"><b class="spark">' +
      sh.ratedCount + '</b> из ' + sh.expectedRaters + '</span> оценили</div>' +
      '<div class="host-btns">' +
      '<button class="btn ghost small" data-act="step" data-dir="prev"' + (isFirst ? ' disabled' : '') + '>← Предыдущий</button>' +
      (isLast
        ? '<button class="btn small" data-act="phase" data-target="results">Подвести итоги!</button>'
        : '<button class="btn small" data-act="step" data-dir="next">Следующий выступающий →</button>') +
      '</div></div>';
  }

  if (sh.queue && sh.queue.length) {
    html += '<details class="rules" data-details-key="queue"><summary>Очередь выступлений (' + num + ' / ' + sh.total + ')</summary>' +
      '<div class="rules-body"><ul class="queue-list">';
    sh.queue.forEach(item => {
      const icon = item.status === 'current' ? '▶' : (item.status === 'done' ? '✓' : '·');
      let note = '';
      if (item.status === 'done' || item.status === 'current') {
        note = ' <span class="q-vic">→ ' + esc(item.victimName) + '</span>';
      } else {
        note = ' <span class="q-vic muted">· имя пока в секрете</span>';
      }
      let badge = '';
      if (item.status !== 'pending' && item.myDone === false) {
        badge = ' <span class="tag warn">не оценено</span>';
      } else if (item.status !== 'pending' && item.myDone === true) {
        badge = ' <span class="tag green">оценено</span>';
      }
      const cls = 'q-row ' + item.status;
      if (S.me.isAdmin) {
        html += '<li class="' + cls + '"><button type="button" class="q-jump" data-act="step" data-index="' + item.idx + '">' +
          '<span>' + icon + ' ' + (item.idx + 1) + '. <b>' + esc(item.editorName) + '</b>' + note + '</span>' + badge + '</button></li>';
      } else {
        html += '<li class="' + cls + '"><span>' + icon + ' ' + (item.idx + 1) + '. <b>' + esc(item.editorName) + '</b>' + note + '</span>' + badge + '</li>';
      }
    });
    html += '</ul></div></details>';
  }

  html += adminSection();
  return html;
}

function fmtAvg(v) {
  return Number(v).toFixed(2).replace(/\.00$/, '').replace(/(\.\d)0$/, '$1');
}

function resultsView() {
  const R = S.results;
  let html = '';

  if (!R) {
    return '<div class="card center"><h2 class="card-title">Итоги</h2><p>Ещё считаем звёзды…</p></div>' + adminSection();
  }

  if (R.pulitzer && R.pulitzer.winners.length) {
    html += '<div class="pulitzer stationery">' +
      letterhead('Итоги выпуска', 'Жёлтый Пулитцер') +
      R.pulitzer.winners.map(w => '<div class="p-name">' + esc(w.name) + '</div>').join('') +
      '<div class="small muted">средний балл: <b class="spark">' + fmtAvg(R.pulitzer.avg) + ' ★</b>' +
      ' · сумма звёзд: ' + R.pulitzer.sum + ' (' + R.pulitzer.count + ' ' +
      plural(R.pulitzer.count, 'оценка', 'оценки', 'оценок') + ')</div></div>';
  }

  (R.perNomination || []).forEach(nom => {
    html += '<div class="card"><h2 class="card-title">' + esc(nom.title) + '</h2>' +
      '<p class="small muted">' + esc(nom.hint) + '</p>';
    if (!nom.entries.length) {
      html += '<p class="muted">Оценок нет.</p>';
    } else {
      html += '<ul class="tally-list" style="list-style:none;padding:0;margin:8px 0 4px">';
      const topEntry = nom.entries[0];
      nom.entries.forEach(e => {
        const top = e.sum * topEntry.count === topEntry.sum * e.count;
        html += '<li class="winner-row' + (top ? ' top' : '') + '"><span>' +
          (top ? '★ ' : '') + esc(e.name) + '</span><span class="votes">' +
          fmtAvg(e.avg) + ' ★ <span class="votes-sub">(' + e.sum + ' ★ · ' + e.count + ')</span></span></li>';
      });
      html += '</ul>';
    }
    html += '</div>';
  });

  if (R.totalEntries && R.totalEntries.length) {
    html += '<details class="rules" data-details-key="stats"><summary>Полная статистика по звёздам</summary><div class="rules-body">' +
      R.totalEntries.map(e => '<p><b>' + esc(e.name) + '</b> — ' + fmtAvg(e.avg) + ' ★ в среднем (' +
        e.sum + ' ★ за ' + e.count + ' ' + plural(e.count, 'оценку', 'оценки', 'оценок') + ')</p>').join('') +
      '</div></details>';
  }

  if (S.investigations && S.investigations.length) {
    html += '<details class="rules" data-details-key="inv"><summary>Кто о ком писал</summary><div class="rules-body">' +
      S.investigations.map(i => '<p><b>' + esc(i.editorName) + '</b> → ' + esc(i.victimName) + '</p>').join('') +
      '</div></details>';
  }

  if (S.order && S.order.length) {
    html += '<details class="rules" data-details-key="order"><summary>Порядок выступлений</summary><div class="rules-body"><ol class="order-list">' +
      S.order.map(n => '<li>' + esc(n) + '</li>').join('') +
      '</ol></div></details>';
  }

  html += '<div class="card center"><h2 class="card-title">С наступающим! </h2>' +
    '<p>Спасибо каждому редактору за грязные приёмы и шикарные заголовки. До следующего выпуска!</p></div>';

  html += adminSection();
  return html;
}

// ---------- Селектор даты ----------

function daysInMonth(year, monthIdx) {
  return new Date(year, monthIdx + 1, 0).getDate();
}

function dateSelectorHtml(iso) {
  const now = new Date();
  const cur = iso ? new Date(iso.length === 10 ? iso + 'T19:00' : iso) : null;
  const defYear = cur ? cur.getFullYear() : now.getFullYear();
  const defMonth = cur ? cur.getMonth() : 11; // декабрь по умолчанию
  const maxDay = daysInMonth(defYear, defMonth);
  const defDay = cur ? cur.getDate() : Math.min(25, maxDay);
  const defHour = cur ? cur.getHours() : 19;
  const defMin = cur ? cur.getMinutes() : 0;

  const years = [...new Set([now.getFullYear(), now.getFullYear() + 1, defYear])].sort((a, b) => a - b);
  const mins = [...new Set([0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, defMin])].sort((a, b) => a - b);
  const pad = n => String(n).padStart(2, '0');

  let daysOpts = '';
  for (let d = 1; d <= maxDay; d++) {
    daysOpts += '<option value="' + d + '"' + (d === defDay ? ' selected' : '') + '>' + d + '</option>';
  }
  const monthOpts = MONTHS_RU.map((m, i) =>
    '<option value="' + i + '"' + (i === defMonth ? ' selected' : '') + '>' + m + '</option>'
  ).join('');
  const yearOpts = years.map(y =>
    '<option value="' + y + '"' + (y === defYear ? ' selected' : '') + '>' + y + '</option>'
  ).join('');
  const hourOpts = Array.from({ length: 24 }, (_, h) =>
    '<option value="' + h + '"' + (h === defHour ? ' selected' : '') + '>' + pad(h) + '</option>'
  ).join('');
  const minOpts = mins.map(m =>
    '<option value="' + m + '"' + (m === defMin ? ' selected' : '') + '>' + pad(m) + '</option>'
  ).join('');

  return '<div class="date-current small muted">Сейчас: ' +
    (cur ? '<b style="color:var(--text)">' + esc(fmtDate(iso)) + '</b>' : 'пока не выбрана') + '</div>' +
    '<div class="date-grid">' +
    '<select class="f" name="day" aria-label="День">' + daysOpts + '</select>' +
    '<select class="f" name="month" aria-label="Месяц">' + monthOpts + '</select>' +
    '<select class="f" name="year" aria-label="Год">' + yearOpts + '</select>' +
    '<span class="date-sep">в</span>' +
    '<select class="f" name="hour" aria-label="Час">' + hourOpts + '</select>' +
    '<span class="date-sep">:</span>' +
    '<select class="f" name="minute" aria-label="Минуты">' + minOpts + '</select>' +
    '</div>';
}

// ---------- Штаб (админ-панель) ----------

function adminSection() {
  if (!S.me || !S.me.isAdmin || !S.admin) return '';
  const A = S.admin;
  const canEdit = S.phase === 'registration';

  let html = '<details class="hq" data-details-key="hq"><summary>Штаб редакции · организатор</summary><div class="hq-body">';

  // Дата встречи
  html += '<div><h3>Дата новогодней встречи</h3>' +
    '<form data-act="event-date">' +
    dateSelectorHtml(S.eventDate) +
    '<div class="hq-controls">' +
    '<button class="btn small">Сохранить дату</button>' +
    (S.eventDate ? '<button type="button" class="btn small ghost" data-act="clear-date">Сбросить дату</button>' : '') +
    '</div></form></div><hr class="sep">';

  // Управление фазами
  html += '<div><h3>Ход выпуска</h3><div class="hq-controls">';
  if (S.phase === 'registration') {
    html += '<button class="btn" data-act="draw">Провести жеребьёвку</button>';
  }
  if (S.phase === 'preparation') {
    html += '<button class="btn" data-act="phase" data-target="show">Начать выступления</button>';
  }
  if (S.phase === 'show') {
    html += '<button class="btn" data-act="phase" data-target="results">Завершить и показать итоги</button>';
    html += '<button class="btn ghost" data-act="phase" data-target="preparation">← Вернуть к подготовке</button>';
  }
  if (S.phase === 'results') {
    html += '<button class="btn ghost" data-act="phase" data-target="show">Вернуться к выступлениям</button>';
  }
  html += '</div>';

  if (S.phase === 'registration') {
    html += '<p class="small muted">Жеребьёвка необратима: факты уйдут в конверты, регистрация закроется.</p>';
  }
  if (S.phase === 'preparation') {
    html += '<p class="small muted">Когда все соберутся, жми «Начать выступления» — выступающие будут по очереди открываться у всех на экране со звёздочками.</p>';
  }
  if (S.phase === 'show' && S.show) {
    html += '<p class="small">Текущего оценили: <span data-live="hq-rated"><b class="spark">' +
      S.show.ratedCount + '</b> из ' + S.show.expectedRaters + '</span></p>';
  }

  // Порядок выступлений (в preparation — можно перемешать)
  if (S.phase === 'preparation') {
    html += '<hr class="sep"><h3>Порядок выступлений</h3><div class="hq-controls">' +
      '<button class="btn small ghost" data-act="gen-order">' +
      (A.orderNames && A.orderNames.length ? 'Перемешать заново' : 'Сгенерировать порядок') + '</button></div>';
    if (A.orderNames && A.orderNames.length) {
      html += '<ol class="order-list">' + A.orderNames.map(n => '<li>' + esc(n) + '</li>').join('') + '</ol>';
    } else {
      html += '<p class="small muted">Если не генерировать заранее, порядок перемешается сам при запуске выступлений.</p>';
    }
  }
  html += '</div>';

  // Участники (факты скрыты под спойлером!)
  html += '<hr class="sep"><h3>Участники (' + A.users.length + ')</h3>';
  A.users.forEach(u => {
    const isSelf = u.id === S.me.id;
    let statusTag = '';
    if (S.phase === 'show') {
      if (u.ratedCurrent === null) statusTag = '<span class="tag yellow">выступает</span>';
      else if (u.ratedCurrent) statusTag = '<span class="tag green">оценил</span>';
      else statusTag = '<span class="tag">ещё оценивает</span>';
    }
    const spoilerLabel = isSelf
      ? 'Показать свои факты'
      : (canEdit ? 'Показать факты (спойлер — не подсматривай!)' : 'Показать факты (спойлер!)');

    html += '<div class="user-row"><div class="u-head">' +
      '<span><span class="u-name">' + esc(u.name) + '</span> ' +
      '<span class="u-login">@' + esc(u.login) + '</span></span>' +
      '<span>' + (u.isAdmin ? '<span class="tag">штаб</span> ' : '') +
      statusTag +
      (canEdit && !isSelf ? ' <button class="btn small danger" data-act="del-user" data-id="' + esc(u.id) + '">удалить</button>' : '') +
      '</span></div>' +
      '<details class="facts-spoiler" data-details-key="u-facts-' + esc(u.id) + '">' +
      '<summary>' + spoilerLabel + '</summary><div class="facts-spoiler-body">';

    if (canEdit) {
      html += '<form data-act="user-facts" data-id="' + esc(u.id) + '">' +
        '<textarea class="f" name="fact1" maxlength="400" required placeholder="Факт №1">' + esc(u.facts[0] || '') + '</textarea>' +
        '<textarea class="f" name="fact2" maxlength="400" required placeholder="Факт №2">' + esc(u.facts[1] || '') + '</textarea>' +
        '<button class="btn small">Сохранить</button></form>';
    } else {
      html += '<ul class="facts-list">' + u.facts.map(f => '<li>' + esc(f) + '</li>').join('') + '</ul>';
    }
    html += '</div></details></div>';
  });

  // Сброс
  html += '<hr class="sep"><h3>Сброс выпуска</h3>' +
    '<p class="small muted">Полный сброс: удалит всех участников, конверты и оценки. Нужно, если хочешь сыграть репетицию заново.</p>' +
    '<button class="btn danger small" data-act="reset">Сбросить всё</button>';

  html += '</div></details>';
  return html;
}

// ---------- События ----------

document.addEventListener('input', e => {
  if (e.target.closest('#app form[data-act]')) dirtyForms = true;
});

document.addEventListener('change', e => {
  const f = e.target.closest('#app form[data-act]');
  if (!f) return;
  dirtyForms = true;
  if (f.dataset.act === 'event-date' && (e.target.name === 'month' || e.target.name === 'year')) {
    const y = parseInt(f.elements.year.value, 10);
    const m = parseInt(f.elements.month.value, 10);
    const daySel = f.elements.day;
    const prevDay = parseInt(daySel.value, 10) || 1;
    const maxDay = daysInMonth(y, m);
    let opts = '';
    for (let d = 1; d <= maxDay; d++) {
      opts += '<option value="' + d + '"' + (d === Math.min(prevDay, maxDay) ? ' selected' : '') + '>' + d + '</option>';
    }
    daySel.innerHTML = opts;
  }
});

// Подсветка звёзд при наведении
document.addEventListener('pointerover', e => {
  const btn = e.target.closest('.star[data-act="star"]');
  if (!btn) return;
  const wrap = btn.closest('.stars');
  if (!wrap) return;
  const hoverVal = parseInt(btn.dataset.val, 10);
  wrap.querySelectorAll('.star').forEach(s => {
    s.classList.toggle('hov', parseInt(s.dataset.val, 10) <= hoverVal);
  });
});

document.addEventListener('pointerout', e => {
  const wrap = e.target.closest('.stars');
  if (!wrap) return;
  if (e.relatedTarget && wrap.contains(e.relatedTarget)) return;
  wrap.querySelectorAll('.star').forEach(s => s.classList.remove('hov'));
});

function paintNomStars(nom, val) {
  const wrap = document.querySelector('.stars[data-nom="' + nom + '"]');
  if (wrap) {
    wrap.querySelectorAll('.star').forEach(s => {
      const sv = parseInt(s.dataset.val, 10);
      s.classList.toggle('on', sv <= val);
      s.setAttribute('aria-checked', sv === val ? 'true' : 'false');
    });
  }
  const scoreEl = document.querySelector('[data-score="' + nom + '"]');
  if (scoreEl) scoreEl.textContent = val ? val + ' / 5' : '—';
}

document.addEventListener('click', async e => {
  const t = e.target.closest('[data-act]');
  if (!t || t.disabled) return;
  const act = t.dataset.act;
  const lockBtn = t.tagName === 'BUTTON' && act !== 'tab' && act !== 'star';
  if (lockBtn) t.disabled = true;
  try {
    if (act === 'tab') { authTab = t.dataset.tab; dirtyForms = false; render(); }
    else if (act === 'logout') { await api('/api/logout', {}); location.reload(); }
    else if (act === 'open-env') {
      if (t.classList.contains('open')) return;
      const myId = S.me.id;
      markEnvOpened(myId);
      t.classList.add('open');
      t.removeAttribute('data-act');
      clearTimeout(envRevealTimer);
      envRevealTimer = setTimeout(() => {
        envRevealTimer = null;
        if (S && S.me && S.me.id === myId && S.phase === 'preparation') render();
      }, matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 500);
    }
    else if (act === 'star') {
      const editorId = t.dataset.editor;
      const nom = t.dataset.nom;
      const stars = parseInt(t.dataset.val, 10);
      if (!S || !S.show) return;
      const prevVal = Number.isInteger(S.show.myRatings[nom]) ? S.show.myRatings[nom] : 0;
      stateEpoch += 1;
      S.show.myRatings[nom] = stars;
      paintNomStars(nom, stars);
      t.classList.remove('pop');
      void t.offsetWidth;
      t.classList.add('pop');
      const status = $('#rate-status');
      if (status) status.textContent = rateStatusText(S.show.myRatings);
      try {
        const res = await api('/api/rate', { editorId, nom, stars });
        if (S && S.show && S.show.current && S.show.current.editorId === editorId) {
          S.show.myRatings = res.myRatings || S.show.myRatings;
          S.show.ratedCount = res.ratedCount;
          S.show.expectedRaters = res.expectedRaters;
          const qItem = (S.show.queue || []).find(q => q.editorId === editorId);
          if (qItem && qItem.myDone !== null) {
            qItem.myDone = (S.noms || []).every(n => Number.isInteger(S.show.myRatings[n.key]));
          }
          lastStateSig = JSON.stringify(S);
          updateLiveCounters();
          const st2 = $('#rate-status');
          if (st2) st2.textContent = rateStatusText(S.show.myRatings);
        }
      } catch (err) {
        if (S && S.show && S.show.current && S.show.current.editorId === editorId) {
          if (prevVal) S.show.myRatings[nom] = prevVal;
          else delete S.show.myRatings[nom];
          paintNomStars(nom, prevVal);
          const st2 = $('#rate-status');
          if (st2) st2.textContent = rateStatusText(S.show.myRatings);
        }
        throw err;
      }
    }
    else if (act === 'step') {
      const payload = t.dataset.dir
        ? { dir: t.dataset.dir }
        : { index: parseInt(t.dataset.index, 10) };
      await api('/api/admin/step', payload);
      await boot();
    }
    else if (act === 'clear-date') {
      await api('/api/admin/event-date', { date: null });
      dirtyForms = false;
      toast('Дата встречи сброшена');
      await boot();
    }
    else if (act === 'del-user') {
      if (!confirm('Удалить участника? Он сможет зарегистрироваться заново до жеребьёвки.')) return;
      await api('/api/admin/delete-user', { userId: t.dataset.id });
      toast('Участник удалён');
      await boot();
    }
    else if (act === 'draw') {
      if (!confirm('Провести жеребьёвку? Это необратимо: регистрация закроется, факты разойдутся по конвертам.')) return;
      await api('/api/admin/draw', {});
      toast('Жеребьёвка проведена! Конверты разосланы.');
      await boot();
    }
    else if (act === 'phase') {
      const labels = {
        show: 'начать выступления (у всех откроется первый участник)',
        results: 'завершить выступления и показать итоги',
        preparation: 'вернуть к подготовке',
      };
      if (!confirm('Точно ' + labels[t.dataset.target] + '?')) return;
      await api('/api/admin/phase', { phase: t.dataset.target });
      await boot();
    }
    else if (act === 'gen-order') {
      await api('/api/admin/order', {});
      toast('Порядок выступлений обновлён');
      await boot();
    }
    else if (act === 'reset') {
      const w = prompt('Это удалит ВСЁ: участников, конверты, оценки.\nДля подтверждения напиши: СБРОС', '');
      if (w === null) return;
      await api('/api/admin/reset', { confirm: w });
      location.reload();
    }
  } catch (err) {
    toast(err.message, true);
  } finally {
    if (lockBtn && t.isConnected) t.disabled = false;
  }
});

document.addEventListener('submit', async e => {
  const f = e.target.closest('form[data-act]');
  if (!f) return;
  e.preventDefault();
  const act = f.dataset.act;
  const btn = f.querySelector('button.btn');
  if (btn) btn.disabled = true;
  try {
    const val = name => (f.elements[name] ? f.elements[name].value.trim() : '');
    if (act === 'reg') {
      if (f.elements.pass1.value !== f.elements.pass2.value) throw new Error('Пароли не совпадают');
      const facts = [val('fact1'), val('fact2')];
      await api('/api/register', {
        name: val('name'), login: val('login'), password: f.elements.pass1.value,
        facts, adminCode: val('adminCode'),
      });
      dirtyForms = false;
      await boot();
      toast('Добро пожаловать в редакцию 🎉');
    }
    else if (act === 'login') {
      await api('/api/login', { login: val('login'), password: f.elements.pass1.value });
      dirtyForms = false;
      await boot();
    }
    else if (act === 'facts') {
      const facts = [val('fact1'), val('fact2')];
      await api('/api/me/facts', { facts });
      dirtyForms = false;
      toast('Факты сохранены ');
      await boot();
    }
    else if (act === 'user-facts') {
      const facts = [val('fact1'), val('fact2')];
      await api('/api/admin/facts', { userId: f.dataset.id, facts });
      dirtyForms = false;
      toast('Анкета участника обновлена');
      await boot();
    }
    else if (act === 'event-date') {
      const y = parseInt(f.elements.year.value, 10);
      const m = parseInt(f.elements.month.value, 10);
      const d = parseInt(f.elements.day.value, 10);
      const h = parseInt(f.elements.hour.value, 10);
      const min = parseInt(f.elements.minute.value, 10);
      const dt = new Date(y, m, d, h, min, 0, 0);
      await api('/api/admin/event-date', { date: dt.toISOString() });
      dirtyForms = false;
      toast('Дата встречи сохранена ');
      await boot();
    }
  } catch (err) {
    toast(err.message, true);
  } finally {
    if (btn && btn.isConnected) btn.disabled = false;
  }
});

// ---------- Отсчёт до новогодней встречи ----------

setInterval(() => {
  const el = $('#cd');
  if (!el || !S || !S.eventDate) return;
  if (S.eventDate.length === 10) {
    el.textContent = 'Встреча — ' + fmtDate(S.eventDate);
    return;
  }
  const diff = new Date(S.eventDate).getTime() - Date.now();
  if (diff <= 0) { el.textContent = '🔥 Встреча идёт прямо сейчас!'; return; }
  const d = Math.floor(diff / 86400000);
  const h = Math.floor(diff / 3600000) % 24;
  const m = Math.floor(diff / 60000) % 60;
  el.textContent = '⏳ До встречи: ' +
    (d > 0 ? d + ' ' + plural(d, 'день', 'дня', 'дней') + ' ' : '') +
    h + ' ' + plural(h, 'час', 'часа', 'часов') + ' ' +
    m + ' ' + plural(m, 'минута', 'минуты', 'минут');
}, 1000);

// ---------- Всякая ерунда: гирлянда, снег, утилиты ----------

function plural(n, one, few, many) {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}

function postalDate(iso) {
  if (!iso) return '';
  return iso.length === 10 ? iso.split('-').reverse().join('.') : new Date(iso).toLocaleDateString('ru-RU');
}

function fmtDate(iso) {
  if (iso.length === 10) return new Date(iso + 'T12:00').toLocaleDateString('ru-RU', {dateStyle:'long'});
  const d = new Date(iso);
  return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' }) +
    ', ' + d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
}


function addSnow() {
  const layer = document.createElement('div');
  layer.className = 'snow';
  layer.setAttribute('aria-hidden', 'true');
  const count = Math.min(150, Math.ceil(innerWidth / 11));
  for (let i = 0; i < count; i++) {
    const flake = document.createElement('i');
    const depth = Math.random();
    const duration = 22 - depth * 12 + Math.random() * 4;
    flake.style.left = Math.random() * 100 + '%';
    flake.style.width = flake.style.height = 1.5 + depth * 3.5 + 'px';
    flake.style.opacity = 0.3 + depth * 0.55;
    flake.style.setProperty('--drift', (Math.random() - 0.35) * 70 + 'px');
    flake.style.animationDuration = duration + 's';
    flake.style.animationDelay = -Math.random() * duration + 's';
    layer.append(flake);
  }
  document.body.prepend(layer);
}
addSnow();

const headlines = [
  'Дима Милютин закрыл Legal за нетрадиционное предъявление ИД',
  'Нотариус заверил, что мандарины без косточек',
  'Исполнительный лист нашёлся в рюкзаке представителя. В отделе объявили новогоднее чудо.',
  'ФССП установила местонахождение Деда Мороза. На момент выезда он уже был в другом часовом поясе.',
  'Граждане России остались без новогодних подарков. Все деньги с Ozon и Wildberries списал Тбанк 🍯',
  'В Collection объявлены дни без созвонов. С 31 декабря по 10 января'
];
const strip = document.createElement('span');
strip.textContent = headlines.join('     ✳     ') + '     ✳     ';
const copy = strip.cloneNode(true);
copy.setAttribute('aria-hidden', 'true');
$('#news').append(strip, copy);
function setPaused(paused) {
  $('#news').style.animationPlayState = paused ? 'paused' : 'running';
  $('#pause').textContent = paused ? '▶' : 'Ⅱ';
  $('#pause').ariaLabel = paused ? 'Продолжить строку' : 'Остановить строку';
}
setPaused(matchMedia('(prefers-reduced-motion: reduce)').matches);
$('#pause').onclick = () => setPaused($('#news').style.animationPlayState !== 'paused');

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) pollState();
});

boot();
