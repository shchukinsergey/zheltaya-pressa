'use strict';

/* ===== «Жёлтая пресса» — клиент ===== */

const $ = s => document.querySelector(s);
const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));

let S = null;          // состояние с сервера
let authTab = 'reg';   // активная вкладка на экране входа
let draft = {};        // черновик бюллетеня { plausible: id, funny: id, paranoia: id }

// ---------- API ----------

async function api(path, body) {
  // Таймаут: если сеть молчит 15 секунд — показываем ошибку, а не крутим «бесконечную загрузку».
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

async function boot() {
  try {
    S = await api('/api/state');
  } catch (e) {
    $('#app').innerHTML = '<div class="card err-note">Сервер недоступен: ' + esc(e.message) + '</div>';
    return;
  }
  try {
    render();
  } catch (e) {
    console.error('Ошибка отрисовки:', e);
    $('#app').innerHTML = '<div class="card err-note">Экран сломался: ' + esc(e.message) +
      '<br>Обнови страницу — данные не пострадали.</div>';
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

// Сеть молчит или JS споткнулся — молчание хуже ошибки: любой непойманный сбой показываем.
window.addEventListener('unhandledrejection', e => {
  const msg = e.reason && e.reason.message ? e.reason.message : 'неизвестная ошибка';
  toast('Что-то пошло не так: ' + msg, true);
});

// ---------- Экраны ----------

function render() {
  renderHeader();
  const app = $('#app');
  if (!S.me) { app.innerHTML = authView(); return; }
  if (S.phase === 'registration') app.innerHTML = lobbyView();
  else if (S.phase === 'preparation') app.innerHTML = envelopeView();
  else if (S.phase === 'voting') app.innerHTML = votingView();
  else app.innerHTML = resultsView();
}

function renderHeader() {
  $('#phase-badge').textContent = S.phaseTitle || '';
  $('#userbox').innerHTML = S.me
    ? '✒️ <span class="who">' + esc(S.me.name) + '</span>' +
      (S.me.isAdmin ? ' <span class="tag">редактор штаба</span>' : '') +
      ' · <button class="btn small ghost" data-act="logout">выйти</button>'
    : '';
}

function rulesBlock() {
  return '<details class="rules"><summary>📜 Правила номера</summary><div class="rules-body">' +
    '<ol>' +
    '<li>Каждый регистрируется сам и оставляет <b>1–2 реальных факта о себе</b>. Чем страннее факт — тем вкуснее заголовок.</li>' +
    '<li>Организатор проводит <b>жеребьёвку</b>: каждый редактор тайно получает «жертву» — коллегу — и её факты.</li>' +
    '<li>Неделя на подготовку: собрать «улики» (обрезанные фото, скриншоты, стрелочки на доске) и раздуть из фактов <b>теорию заговора</b>. Презентация 3–5 минут.</li>' +
    '<li>На планёрке после каждого выступления «жертва» даёт официальный комментарий пресс-службы.</li>' +
    '<li>В конце зал голосует по номинациям: самое правдоподобное, самое смешное, тотальная паранойя.</li>' +
    '</ol>' +
    '<p class="muted small">Совет: цель — не правда, а убедительность. Улики притягиваются за уши, совесть редакции не страдает.</p>' +
    '</div></details>';
}

function authView() {
  const closed = S.phase !== 'registration';
  let html = '';

  html += rulesBlock();

  html += '<div class="card">' +
    '<h2 class="card-title">Вход в редакцию</h2>';

  if (closed) {
    html += '<div class="err-note">Набор закрыт: жеребьёвка уже проведена. Если у тебя есть аккаунт — входи, расследование ждёт.</div>';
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
      '<label class="f">Имя (под ним выйдешь в номер)</label>' +
      '<input class="f" name="name" maxlength="40" required placeholder="Пушкин Александр">' +
      '<label class="f">Логин</label>' +
      '<input class="f" name="login" minlength="3" maxlength="40" required autocomplete="username" placeholder="a.pushkin">' +
      '<label class="f">Пароль</label>' +
      '<input class="f" type="password" name="pass1" minlength="6" maxlength="128" required autocomplete="new-password">' +
      '<label class="f">Пароль ещё раз</label>' +
      '<input class="f" type="password" name="pass2" minlength="6" maxlength="128" required autocomplete="new-password">' +
      '<label class="f">Факт о себе №1 — попадёт в чужой конверт 🤫</label>' +
      '<textarea class="f" name="fact1" maxlength="400" required placeholder="Например: купил(а) на Авито странный старинный стул"></textarea>' +
      '<label class="f">Факт о себе №2 (необязательно)</label>' +
      '<textarea class="f" name="fact2" maxlength="400" placeholder="Например: улетел(а) в путешествие, взяв 0 рублей"></textarea>' +
      '<label class="f">Код организатора (если ты ведёшь планёрку)</label>' +
      '<input class="f" name="adminCode" maxlength="40" autocomplete="off">' +
      '<div class="warn-plaque"><span class="big">⚠️ Пароль восстановить нельзя!</span>' +
      'Привязки к почте и телефону нет: забытый пароль = потерянный аккаунт. Запиши пароль, прежде чем нажать кнопку.</div>' +
      '<button class="btn">В редакцию!</button>' +
      '</form>';
  } else {
    html +=
      '<form data-act="login">' +
      '<label class="f">Логин</label>' +
      '<input class="f" name="login" minlength="3" maxlength="40" required autocomplete="username">' +
      '<label class="f">Пароль</label>' +
      '<input class="f" type="password" name="pass1" required autocomplete="current-password">' +
      '<button class="btn">Войти</button>' +
      '<p class="muted small">Забыли пароль? Увы: газета не ведёт переписку с забывчивыми 🙃</p>' +
      '</form>';
  }

  html += '<p class="muted small center">Зарегистрировалось: <b>' + S.participantsCount + '</b> ' +
    plural(S.participantsCount, 'человек', 'человека', 'человек') + '</p>';
  html += '</div>';
  return html;
}

function lobbyView() {
  let html = '';

  html += '<div class="card center">' +
    '<h2 class="card-title">Заявки в редакцию принимаются 📝</h2>' +
    '<p>Зарегистрировалось: <b class="spark">' + S.participantsCount + '</b> ' +
    plural(S.participantsCount, 'сотрудник', 'сотрудника', 'сотрудников') + '.</p>' +
    '<p class="muted small">Когда все подтянутся, организатор проведёт жеребьёвку — и здесь появится твой секретный конверт 🎁</p>' +
    (S.eventDate ? '<div class="countdown" id="cd"></div>' : '') +
    '</div>';

  html += '<div class="card">' +
    '<h2 class="card-title">Моя анкета</h2>' +
    '<p class="small muted">Имя: <b style="color:var(--text)">' + esc(S.me.name) + '</b> · логин: ' + esc(S.me.login) + '</p>' +
    '<form data-act="facts">' +
    '<label class="f">Факт о себе №1 — уйдёт в чужой конверт 🤫</label>' +
    '<textarea class="f" name="fact1" maxlength="400" required>' + esc(S.me.facts[0] || '') + '</textarea>' +
    '<label class="f">Факт о себе №2 (можно оставить пустым)</label>' +
    '<textarea class="f" name="fact2" maxlength="400">' + esc(S.me.facts[1] || '') + '</textarea>' +
    '<p class="small muted">До жеребьёвки факты можно переписать. После — они уйдут в конверт «жертвы» без права цензуры 😈</p>' +
    '<button class="btn">Сохранить факты</button>' +
    '</form>' +
    '</div>';

  html += adminSection();
  return html;
}

function envelopeView() {
  const opened = localStorage.getItem('env-opened-' + S.me.id) === '1';
  let html = '';

  if (!S.envelope) {
    return '<div class="card center"><h2 class="card-title">Конверт задержался…</h2>' +
      '<p>Твоего конверта нет в тираже. Скорее всего, ты зарегистрировался после жеребьёвки — напиши организатору.</p></div>' +
      adminSection();
  }

  html += '<div class="card center">' +
    '<h2 class="card-title">Секретный конверт 🎁</h2>';

  if (!opened) {
    html += '<div class="envelope" data-act="open-env">' +
      '<div class="env-back"></div>' +
      '<div class="env-card"><div class="env-who">Твоя жертва</div>' +
      '<div class="small">внутри — имя и улики</div></div>' +
      '<div class="env-front"></div>' +
      '<div class="env-flap"></div>' +
      '<div class="env-seal">🎄</div>' +
      '<div class="env-hintline">Открыть!</div>' +
      '</div>' +
      '<p class="muted small">Нажми на конверт. Никому не показывай экран.</p>';
  } else {
    html += '<div class="envelope open">' +
      '<div class="env-back"></div>' +
      '<div class="env-card"><div class="env-who">Твоя жертва</div>' +
      '<div class="small">подробности ниже 👇</div></div>' +
      '<div class="env-front"></div>' +
      '<div class="env-flap"></div>' +
      '</div>';
  }

  html += '</div>';

  if (opened) {
    html += '<div class="card">' +
      '<h2 class="card-title">Объект расследования</h2>' +
      '<p class="small muted">Разоблачаем:</p>' +
      '<div class="victim-name">' + esc(S.envelope.victimName) + '</div>' +
      '<p class="small muted">Настоящие факты из её/его жизни, попавшие в редакцию:</p>' +
      '<ul class="facts-list">' +
      S.envelope.facts.map(f => '<li>📌 ' + esc(f) + '</li>').join('') +
      '</ul>' +
      '</div>';

    html += '<div class="card">' +
      '<h2 class="card-title">Методичка конспиролога 🕵️</h2>' +
      '<ol>' +
      '<li>Преврати факт в скандал: покупка старого стула = отмывание денег или тайный культ.</li>' +
      '<li>Улики притягивай за уши: обрезанные фото из соцсетей, скриншоты «из переписок», цитаты из мессенджеров.</li>' +
      '<li>Нарисуй схему со стрелочками — без неё теория заговора не считается состоявшейся.</li>' +
      '<li>Формат: презентация на 3–5 минут. Чем увереннее подача — тем страшнее правдоподобие.</li>' +
      '<li>⚠️ Жертва не должна знать, что расследуешь именно ты. Не палитесь до выступления 😈</li>' +
      '</ol>' +
      '</div>';

    html += '<div class="card center">' +
      '<h2 class="card-title">До планёрки</h2>' +
      (S.eventDate ? '<div class="countdown" id="cd"></div>' : '<p class="muted">Дата уточняется у организатора.</p>') +
      (S.drawAt ? '<p class="muted small">Жеребьёвка проведена ' + esc(fmtDate(S.drawAt)) + '</p>' : '') +
      '</div>';
  }

  html += adminSection();
  return html;
}

function votingView() {
  const inv = S.investigations || [];
  const others = inv.filter(i => i.editorId !== S.me.id);
  const mine = inv.find(i => i.editorId === S.me.id);

  draft = {};
  (S.ballot ? Object.keys(S.ballot) : []).forEach(k => { draft[k] = S.ballot[k]; });

  let html = '<div class="card center">' +
    '<h2 class="card-title">Голосование зала 🗳</h2>' +
    '<p class="muted small">Выбери по одному расследованию в каждой номинации (кроме своего). ' +
    'Бюллетень можно менять, пока организатор не закрыл урну.</p>' +
    '<p class="small">Урна: <b class="spark">' + S.votedCount + '</b> из <b>' + S.participantsCount + '</b> ' +
    plural(S.participantsCount, 'участника', 'участников', 'участников') + '</p>' +
    (mine ? '<p class="small muted">Твоё расследование: жертва — ' + esc(mine.victimName) + '</p>' : '') +
    '</div>';

  (S.noms || []).forEach(nom => {
    html += '<div class="nom-block"><div class="nom-title">' + nom.emoji + ' ' + esc(nom.title) + '</div>' +
      '<div class="nom-hint">' + esc(nom.hint) + '</div><div class="chips">';
    others.forEach(inv => {
      const sel = draft[nom.key] === inv.editorId;
      html += '<button class="chip' + (sel ? ' sel' : '') + '" data-act="chip" data-nom="' + nom.key + '" data-id="' + inv.editorId + '">' +
        esc(inv.editorName) + ' <span class="vic">→ ' + esc(inv.victimName) + '</span></button>';
    });
    html += '</div></div>';
  });

  html += '<div class="card center">' +
    '<button class="btn" data-act="save-ballot">Опустить бюллетень в урну 📮</button>' +
    '<p class="small muted" id="ballot-status">' +
    (S.ballot ? '✅ Голос учтён — но можно передумать до закрытия урны.' : 'Бюллетень ещё не заполнен.') +
    '</p></div>';

  html += adminSection();
  return html;
}

function resultsView() {
  const R = S.results;
  let html = '';

  if (!R) {
    return '<div class="card center"><h2 class="card-title">Итоги</h2><p>Ещё считаем голоса…</p></div>' + adminSection();
  }

  if (R.pulitzer && R.pulitzer.winners.length) {
    html += '<div class="pulitzer"><div class="small muted">главный приз выпуска</div>' +
      '<div class="p-title">🏅 Жёлтый Пулитцер</div>' +
      R.pulitzer.winners.map(w => '<div class="p-name">' + esc(w.name) + '</div>').join('') +
      '<div class="small muted">суммарно голосов: ' + R.pulitzer.votes + '</div></div>';
  }

  (R.perNomination || []).forEach(nom => {
    html += '<div class="card"><h2 class="card-title">' + nom.emoji + ' ' + esc(nom.title) + '</h2>' +
      '<p class="small muted">' + esc(nom.hint) + '</p>';
    if (!nom.entries.length) {
      html += '<p class="muted">Голосов нет.</p>';
    } else {
      html += '<ul class="tally-list" style="list-style:none;padding:0;margin:8px 0 4px">';
      nom.entries.forEach((e, i) => {
        const top = i < 1 + nom.entries.filter(x => x.votes === nom.entries[0].votes).length - 1;
        html += '<li class="winner-row' + (top ? ' top' : '') + '"><span>' +
          (top ? '🏆 ' : '') + esc(e.name) + '</span><span class="votes">' +
          e.votes + ' ' + plural(e.votes, 'голос', 'голоса', 'голосов') + '</span></li>';
      });
      html += '</ul>';
    }
    html += '</div>';
  });

  if (R.totalEntries && R.totalEntries.length) {
    html += '<details class="rules"><summary>📊 Полная статистика по голосам</summary><div class="rules-body">' +
      R.totalEntries.map(e => '<p>' + esc(e.name) + ' — ' + e.votes + ' ' + plural(e.votes, 'голос', 'голоса', 'голосов') + ' суммарно</p>').join('') +
      '</div></details>';
  }

  if (S.order && S.order.length) {
    html += '<details class="rules"><summary>🎤 Порядок выступлений</summary><div class="rules-body"><ol class="order-list">' +
      S.order.map(n => '<li>' + esc(n) + '</li>').join('') +
      '</ol></div></details>';
  }

  html += '<div class="card center"><h2 class="card-title">С наступающим! 🎄</h2>' +
    '<p>Спасибо каждому редактору за грязные приёмы и шикарные заголовки. До следующего выпуска (лет через 50).</p></div>';

  html += adminSection();
  return html;
}

// ---------- Штаб (админ-панель) ----------

function adminSection() {
  if (!S.me || !S.me.isAdmin || !S.admin) return '';
  const A = S.admin;
  const canEdit = S.phase === 'registration';

  let html = '<details class="hq"><summary>🎀 Штаб редакции (для организатора)</summary><div class="hq-body">';

  // Дата планёрки
  html += '<div><h3>📅 Дата планёрки</h3>' +
    '<form data-act="event-date">' +
    '<input class="f" type="datetime-local" name="date" value="' + isoToLocalInput(S.eventDate) + '">' +
    ' <button class="btn small">Сохранить дату</button>' +
    '</form></div><hr class="sep">';

  // Управление фазами
  html += '<div><h3>🎬 Ход выпуска</h3><div class="hq-controls">';
  if (S.phase === 'registration') {
    html += '<button class="btn" data-act="draw">🎲 Провести жеребьёвку</button>';
  }
  if (S.phase === 'preparation') {
    html += '<button class="btn" data-act="phase" data-target="voting">🗳 Открыть голосование</button>';
  }
  if (S.phase === 'voting') {
    html += '<button class="btn" data-act="phase" data-target="results">🏁 Закрыть урну и подвести итоги</button>';
    html += '<button class="btn ghost" data-act="phase" data-target="preparation">← Вернуть к подготовке</button>';
  }
  if (S.phase === 'results') {
    html += '<button class="btn ghost" data-act="phase" data-target="voting">🔁 Переоткрыть голосование</button>';
  }
  html += '</div>';

  if (S.phase === 'registration') {
    html += '<p class="small muted">Жеребьёвка необратима: факты уйдут в конверты, регистрация закроется.</p>';
  }
  if (S.phase === 'voting' || S.phase === 'results') {
    html += '<p class="small">Проголосовало: <b class="spark">' + S.votedCount + '</b> из ' + S.participantsCount + '</p>';
  }

  // Порядок выступлений
  if (S.phase === 'preparation' || S.phase === 'voting' || S.phase === 'results') {
    html += '<hr class="sep"><h3>🎤 Порядок выступлений</h3><div class="hq-controls">' +
      '<button class="btn small ghost" data-act="gen-order">🔀 ' +
      (A.orderNames && A.orderNames.length ? 'Перемешать заново' : 'Сгенерировать порядок') + '</button></div>';
    if (A.orderNames && A.orderNames.length) {
      html += '<ol class="order-list">' + A.orderNames.map(n => '<li>' + esc(n) + '</li>').join('') + '</ol>';
    }
  }
  html += '</div>';

  // Участники
  html += '<hr class="sep"><h3>👥 Участники (' + A.users.length + ')</h3>';
  A.users.forEach(u => {
    html += '<div class="user-row"><div class="u-head">' +
      '<span><span class="u-name">' + esc(u.name) + '</span> ' +
      '<span class="u-login">@' + esc(u.login) + '</span></span>' +
      '<span>' + (u.isAdmin ? '<span class="tag">штаб</span> ' : '') +
      (S.phase === 'voting' || S.phase === 'results' ? (u.voted ? '<span class="tag green">проголосовал</span>' : '<span class="tag">не голосовал</span>') : '') +
      (canEdit && u.id !== S.me.id ? ' <button class="btn small danger" data-act="del-user" data-id="' + u.id + '">удалить</button>' : '') +
      '</span></div>';
    if (canEdit) {
      html += '<form data-act="user-facts" data-id="' + u.id + '">' +
        '<textarea class="f" name="fact1" maxlength="400" required>' + esc(u.facts[0] || '') + '</textarea>' +
        '<textarea class="f" name="fact2" maxlength="400" placeholder="Факт №2 (необязательно)">' + esc(u.facts[1] || '') + '</textarea>' +
        '<button class="btn small">Сохранить</button></form>';
    } else {
      html += '<ul class="facts-list">' + u.facts.map(f => '<li>' + esc(f) + '</li>').join('') + '</ul>';
    }
    html += '</div>';
  });

  // Сброс
  html += '<hr class="sep"><h3>🧨 Снос тиража</h3>' +
    '<p class="small muted">Полный сброс: удалит всех участников, конверты и голоса. Нужно, если хочешь сыграть репетицию заново.</p>' +
    '<button class="btn danger small" data-act="reset">Сбросить всё</button>';

  html += '</div></details>';
  return html;
}

// ---------- События ----------

document.addEventListener('click', async e => {
  const t = e.target.closest('[data-act]');
  if (!t) return;
  const act = t.dataset.act;
  try {
    if (act === 'tab') { authTab = t.dataset.tab; render(); }
    else if (act === 'logout') { await api('/api/logout', {}); location.reload(); }
    else if (act === 'open-env') { localStorage.setItem('env-opened-' + S.me.id, '1'); boot(); }
    else if (act === 'chip') { draft[t.dataset.nom] = t.dataset.id; render(); }
    else if (act === 'save-ballot') {
      const missing = (S.noms || []).filter(n => !draft[n.key]);
      if (missing.length) { toast('Заполни все номинации ✍️', true); return; }
      const ballot = {};
      (S.noms || []).forEach(n => { ballot[n.key] = draft[n.key]; });
      await api('/api/ballot', ballot);
      toast('Бюллетень в урне 📮');
      boot();
    }
    else if (act === 'del-user') {
      if (!confirm('Удалить участника? Он сможет зарегистрироваться заново до жеребьёвки.')) return;
      await api('/api/admin/delete-user', { userId: t.dataset.id });
      toast('Участник удалён');
      boot();
    }
    else if (act === 'draw') {
      if (!confirm('Провести жеребьёвку? Это необратимо: регистрация закроется, факты разойдутся по конвертам.')) return;
      await api('/api/admin/draw', {});
      toast('🎲 Жеребьёвка проведена! Конверты разосланы.');
      boot();
    }
    else if (act === 'phase') {
      const labels = { voting: 'открыть голосование', results: 'закрыть голосование и подвести итоги', preparation: 'вернуть к подготовке' };
      if (!confirm('Точно ' + labels[t.dataset.target] + '?')) return;
      await api('/api/admin/phase', { phase: t.dataset.target });
      boot();
    }
    else if (act === 'gen-order') {
      await api('/api/admin/order', {});
      toast('🎤 Порядок выступлений обновлён');
      boot();
    }
    else if (act === 'reset') {
      const w = prompt('Это удалит ВСЁ: участников, конверты, голоса.\nДля подтверждения напиши: СБРОС', '');
      if (w === null) return;
      await api('/api/admin/reset', { confirm: w });
      location.reload();
    }
  } catch (err) {
    toast(err.message, true);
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
      if (val('pass1') !== f.elements.pass2.value) throw new Error('Пароли не совпадают');
      const facts = [val('fact1')];
      if (val('fact2')) facts.push(val('fact2'));
      await api('/api/register', {
        name: val('name'), login: val('login'), password: val('pass1'),
        facts, adminCode: val('adminCode'),
      });
      boot(); // рисуем кабинет сразу, поздравление — сверху тостом
      toast('Добро пожаловать в редакцию 🎉');
    }
    else if (act === 'login') {
      await api('/api/login', { login: val('login'), password: f.elements.pass1.value });
      boot();
    }
    else if (act === 'facts') {
      const facts = [val('fact1')];
      if (val('fact2')) facts.push(val('fact2'));
      await api('/api/me/facts', { facts });
      toast('Факты сохранены 📌');
      boot();
    }
    else if (act === 'user-facts') {
      const facts = [val('fact1')];
      if (val('fact2')) facts.push(val('fact2'));
      await api('/api/admin/facts', { userId: f.dataset.id, facts });
      toast('Анкета участника обновлена');
      boot();
    }
    else if (act === 'event-date') {
      const v = val('date');
      await api('/api/admin/event-date', { date: v ? new Date(v).toISOString() : null });
      toast('Дата планёрки сохранена 📅');
      boot();
    }
  } catch (err) {
    toast(err.message, true);
    if (btn) btn.disabled = false;
  }
});

// ---------- Отсчёт до планёрки ----------

setInterval(() => {
  const el = $('#cd');
  if (!el || !S || !S.eventDate) return;
  const diff = new Date(S.eventDate).getTime() - Date.now();
  if (diff <= 0) { el.textContent = '🔥 Планёрка идёт прямо сейчас!'; return; }
  const d = Math.floor(diff / 86400000);
  const h = Math.floor(diff / 3600000) % 24;
  const m = Math.floor(diff / 60000) % 60;
  el.textContent = '⏳ До планёрки: ' +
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

function fmtDate(iso) {
  const d = new Date(iso);
  return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' }) +
    ', ' + d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
}

function isoToLocalInput(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  const p = n => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) +
    'T' + p(d.getHours()) + ':' + p(d.getMinutes());
}

(function initGarland() {
  const g = $('#garland');
  const colors = 5;
  const n = Math.max(14, Math.floor(window.innerWidth / 34));
  let html = '';
  for (let i = 0; i < n; i++) html += '<span class="bulb c' + (i % colors) + '"></span>';
  g.innerHTML = html;
})();

(function initSnow() {
  const canvas = $('#snow');
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduced) { canvas.style.display = 'none'; return; }
  const ctx = canvas.getContext('2d');
  let W, H, flakes = [];
  function resize() {
    W = canvas.width = window.innerWidth;
    H = canvas.height = window.innerHeight;
  }
  window.addEventListener('resize', resize);
  resize();
  const N = Math.min(90, Math.floor(W / 12));
  for (let i = 0; i < N; i++) {
    flakes.push({
      x: Math.random() * W, y: Math.random() * H,
      r: 0.8 + Math.random() * 2.4,
      v: 0.3 + Math.random() * 0.8,
      sway: Math.random() * 2 * Math.PI,
      swaySpeed: 0.004 + Math.random() * 0.01,
      o: 0.25 + Math.random() * 0.6,
    });
  }
  (function tick() {
    ctx.clearRect(0, 0, W, H);
    for (const f of flakes) {
      f.y += f.v;
      f.sway += f.swaySpeed;
      f.x += Math.sin(f.sway) * 0.4;
      if (f.y > H + 4) { f.y = -4; f.x = Math.random() * W; }
      ctx.beginPath();
      ctx.arc(f.x, f.y, f.r, 0, 2 * Math.PI);
      ctx.fillStyle = 'rgba(255,255,255,' + f.o + ')';
      ctx.fill();
    }
    requestAnimationFrame(tick);
  })();
})();

boot();
