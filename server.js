#!/usr/bin/env node
'use strict';

/*
 * «Жёлтая пресса» — новогодняя редакционная планёрка.
 * Zero-dependency Node.js сервер: статики не нужен ни npm install, ни БД.
 *
 * Фазы игры (переключает организатор из админ-панели):
 *   registration → preparation → voting → results
 *
 * Деплой на Amvera: переменная окружения AMVERA проставляется платформой,
 * база при этом пишется в персистентный том /data/db.json.
 */

const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// ------------------------- Конфигурация -------------------------

const PORT = parseInt(process.env.PORT, 10) || 3000;
const IS_AMVERA = 'AMVERA' in process.env;
const DATA_FILE =
  process.env.DATA_FILE ||
  (IS_AMVERA ? '/data/db.json' : path.join(__dirname, 'data', 'db.json'));

// Код организатора: при регистрации его вводишь в поле «Код организатора»
// и получаешь кнопку «Штаб редакции». На Amvera задай через секрет ADMIN_CODE!
const ADMIN_CODE = process.env.ADMIN_CODE || 'ny2026';

const COOKIE_NAME = 'zhp_sess';
const SESSION_TTL_MS = 100 * 24 * 60 * 60 * 1000; // ~100 дней
const MAX_BODY = 64 * 1024;

const NOMINATIONS = [
  { key: 'plausible', emoji: '🕵️', title: 'Самое правдоподобное', hint: 'В это реально поверить — и от этого не по себе' },
  { key: 'funny', emoji: '😂', title: 'Самое смешное', hint: 'Зал рыдал, жертва смеялась последней' },
  { key: 'paranoia', emoji: '🤯', title: 'Тотальная паранойя', hint: 'Улики притянуты за уши так, что уши трещат' },
];

// ------------------------- База данных (JSON-файл) -------------------------

function defaultDb() {
  return {
    users: [],        // { id, login, loginLower, name, salt, hash, isAdmin, facts: [], createdAt }
    sessions: {},     // token -> { userId, expires }
    state: {
      phase: 'registration', eventDate: null, drawAt: null, votingAt: null, resultsAt: null,
      order: [],      // порядок выступлений: [userId]
    },
    assignments: {},  // editorId -> { victimId, facts: [] }  (снимок фактов на момент жеребьёвки)
    ballots: {},      // voterId -> { plausible, funny, paranoia }
  };
}

let db = defaultDb();

function loadDb() {
  try {
    const parsed = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    db = Object.assign(defaultDb(), parsed);
    // state сливаем с дефолтом по-полево — чтобы старые базы не теряли новые поля
    db.state = Object.assign(defaultDb().state, parsed.state || {});
  } catch (err) {
    if (err.code !== 'ENOENT') {
      console.error('Не удалось прочитать ' + DATA_FILE + ': ' + err.message + ' — начинаю с чистой базы.');
    }
  }
}

function pruneSessions() {
  const now = Date.now();
  for (const [token, s] of Object.entries(db.sessions)) {
    if (!s || s.expires < now || !db.users.some(u => u.id === s.userId)) {
      delete db.sessions[token];
    }
  }
}

function saveDb() {
  pruneSessions();
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
  const tmp = DATA_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, DATA_FILE);
}

// ------------------------- Утилиты -------------------------

function uid() { return crypto.randomBytes(10).toString('hex'); }
function newToken() { return crypto.randomBytes(32).toString('hex'); }

function hashPassword(password, salt) {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}

function makePasswordRecord(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  return { salt, hash: hashPassword(password, salt) };
}

function checkPassword(user, password) {
  const hash = Buffer.from(hashPassword(password, user.salt), 'hex');
  const stored = Buffer.from(user.hash, 'hex');
  return hash.length === stored.length && crypto.timingSafeEqual(hash, stored);
}

function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function parseCookies(req) {
  const out = {};
  const raw = req.headers.cookie;
  if (!raw) return out;
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

function send(res, status, obj, extraHeaders) {
  const body = JSON.stringify(obj);
  res.writeHead(status, Object.assign({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  }, extraHeaders || {}));
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > MAX_BODY) { reject(new Error('too_large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(new Error('bad_json')); }
    });
    req.on('error', reject);
  });
}

// Лёгкий rate limit на логин/регистрацию: 30 попыток в 10 минут с одного IP.
const rl = new Map();
function rateLimited(key) {
  const now = Date.now();
  const rec = rl.get(key) || { n: 0, reset: now + 10 * 60 * 1000 };
  if (now > rec.reset) { rec.n = 0; rec.reset = now + 10 * 60 * 1000; }
  rec.n += 1;
  rl.set(key, rec);
  return rec.n > 30;
}

function clientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.length) return fwd.split(',')[0].trim();
  return req.socket.remoteAddress || 'unknown';
}

function currentUser(req) {
  const token = parseCookies(req)[COOKIE_NAME];
  if (!token) return null;
  const sess = db.sessions[token];
  if (!sess || sess.expires < Date.now()) return null;
  return db.users.find(u => u.id === sess.userId) || null;
}

function sessionCookie(token) {
  const maxAge = Math.floor(SESSION_TTL_MS / 1000);
  return COOKIE_NAME + '=' + token + '; HttpOnly; Path=/; Max-Age=' + maxAge + '; SameSite=Lax';
}

function startSession(res, userId) {
  const token = newToken();
  db.sessions[token] = { userId, expires: Date.now() + SESSION_TTL_MS };
  return sessionCookie(token);
}

// ------------------------- Валидация -------------------------

function normLogin(raw) {
  if (typeof raw !== 'string') return null;
  const login = raw.trim();
  if (!/^[A-Za-zА-Яа-яЁё0-9_.@-]{3,40}$/.test(login)) return null;
  return login;
}

function normName(raw) {
  if (typeof raw !== 'string') return null;
  const name = raw.trim().replace(/\s+/g, ' ');
  if (name.length < 1 || name.length > 40) return null;
  return name;
}

function normFacts(raw) {
  if (!Array.isArray(raw)) return null;
  const facts = raw
    .map(f => (typeof f === 'string' ? f.trim() : ''))
    .filter(Boolean);
  if (facts.length < 1 || facts.length > 2) return null;
  if (facts.some(f => f.length < 5 || f.length > 400)) return null;
  return facts;
}

function normPassword(raw) {
  if (typeof raw !== 'string') return null;
  const pass = raw;
  if (pass.length < 6 || pass.length > 128) return null;
  return pass;
}

// ------------------------- Игровая логика -------------------------

function doDraw() {
  const ids = db.users.map(u => u.id);
  if (ids.length < 2) return { error: 'Для жеребьёвки нужно минимум 2 участника' };
  // Ищем перестановку без неподвижных точек: каждый получает чужого «жертву».
  let perm = null;
  for (let attempt = 0; attempt < 1000 && !perm; attempt++) {
    const cand = shuffle(ids);
    if (cand.every((v, i) => v !== ids[i])) perm = cand;
  }
  if (!perm) return { error: 'Не удалось провести жеребьёвку, попробуйте ещё раз' };
  db.assignments = {};
  ids.forEach((editorId, i) => {
    const victim = db.users.find(u => u.id === perm[i]);
    db.assignments[editorId] = { victimId: victim.id, facts: victim.facts.slice() };
  });
  db.state.phase = 'preparation';
  db.state.drawAt = new Date().toISOString();
  db.state.votingAt = null;
  db.state.resultsAt = null;
  db.ballots = {};
  return { ok: true };
}

function computeResults() {
  const nameOf = id => (db.users.find(u => u.id === id) || {}).name || '???';
  const tally = {};
  const total = {};
  NOMINATIONS.forEach(n => { tally[n.key] = {}; });

  for (const ballot of Object.values(db.ballots)) {
    for (const n of NOMINATIONS) {
      const target = ballot[n.key];
      if (typeof target === 'string' && db.users.some(u => u.id === target)) {
        tally[n.key][target] = (tally[n.key][target] || 0) + 1;
        total[target] = (total[target] || 0) + 1;
      }
    }
  }

  const perNomination = NOMINATIONS.map(n => {
    const entries = Object.entries(tally[n.key])
      .map(([id, votes]) => ({ editorId: id, name: nameOf(id), votes }))
      .sort((a, b) => b.votes - a.votes || a.name.localeCompare(b.name, 'ru'));
    const max = entries.length ? entries[0].votes : 0;
    return {
      key: n.key, title: n.title, emoji: n.emoji, hint: n.hint,
      entries,
      winners: max > 0 ? entries.filter(e => e.votes === max) : [],
    };
  });

  const totalEntries = Object.entries(total)
    .map(([id, votes]) => ({ editorId: id, name: nameOf(id), votes }))
    .sort((a, b) => b.votes - a.votes || a.name.localeCompare(b.name, 'ru'));
  const maxTotal = totalEntries.length ? totalEntries[0].votes : 0;

  return {
    perNomination,
    totalEntries,
    pulitzer: maxTotal > 0 ? { votes: maxTotal, winners: totalEntries.filter(e => e.votes === maxTotal) } : null,
  };
}

// ------------------------- API -------------------------

const PHASE_TITLES = {
  registration: 'НАБОР В РЕДАКЦИЮ',
  preparation: 'ИДЁТ ПОДГОТОВКА РАССЛЕДОВАНИЙ',
  voting: 'ГОЛОСОВАНИЕ ОТКРЫТО',
  results: 'ИТОГИ ВЫПУСКА',
};

async function handleApi(req, res, pathname) {
  const body = await readBody(req).catch(() => null);
  if (body === null) return send(res, 400, { error: 'Некорректный JSON в запросе' });
  const me = currentUser(req);
  const ip = clientIp(req);

  // ---- открытое ----
  if (req.method === 'POST' && pathname === '/api/register') {
    if (rateLimited('reg:' + ip)) return send(res, 429, { error: 'Слишком много попыток. Подожди немного.' });
    if (db.state.phase !== 'registration') {
      return send(res, 400, { error: 'Набор в редакцию закрыт: жеребьёвка уже проведена' });
    }
    const login = normLogin(body.login);
    const password = normPassword(body.password);
    const name = normName(body.name);
    const facts = normFacts(body.facts);
    if (!login) return send(res, 400, { error: 'Логин: 3–40 символов, буквы/цифры/._@-' });
    if (db.users.some(u => u.loginLower === login.toLowerCase())) {
      return send(res, 400, { error: 'Такой логин уже занят' });
    }
    if (!name) return send(res, 400, { error: 'Укажи имя (до 40 символов) — под ним выйдешь в номер' });
    if (!password) return send(res, 400, { error: 'Пароль: минимум 6 символов' });
    if (!facts) return send(res, 400, { error: 'Нужен хотя бы один факт о себе (1–2 факта, 5–400 символов каждый)' });
    if (facts.some(f => f.toLowerCase().includes(password.toLowerCase()))) {
      return send(res, 400, { error: 'Пароль не должен повторять текст факта 😏' });
    }

    const user = {
      id: uid(),
      login,
      loginLower: login.toLowerCase(),
      name,
      ...makePasswordRecord(password),
      isAdmin: typeof body.adminCode === 'string' && body.adminCode.trim() && body.adminCode.trim() === ADMIN_CODE,
      facts,
      createdAt: new Date().toISOString(),
    };
    db.users.push(user);
    const cookie = startSession(res, user.id);
    saveDb();
    return send(res, 200, { ok: true }, { 'Set-Cookie': cookie });
  }

  if (req.method === 'POST' && pathname === '/api/login') {
    if (rateLimited('login:' + ip)) return send(res, 429, { error: 'Слишком много попыток. Подожди немного.' });
    const login = normLogin(body.login);
    const password = typeof body.password === 'string' ? body.password : '';
    const user = db.users.find(u => u.loginLower === (login || '').toLowerCase());
    if (!user || !checkPassword(user, password)) {
      return send(res, 401, { error: 'Неверный логин или пароль' });
    }
    const cookie = startSession(res, user.id);
    saveDb();
    return send(res, 200, { ok: true }, { 'Set-Cookie': cookie });
  }

  if (req.method === 'POST' && pathname === '/api/logout') {
    const token = parseCookies(req)[COOKIE_NAME];
    if (token && db.sessions[token]) {
      delete db.sessions[token];
      saveDb();
    }
    return send(res, 200, { ok: true }, { 'Set-Cookie': COOKIE_NAME + '=; HttpOnly; Path=/; Max-Age=0; SameSite=Lax' });
  }

  // ---- авторизованные ----
  if (req.method === 'POST' && pathname === '/api/me/facts') {
    if (!me) return send(res, 401, { error: 'Нужно войти' });
    if (db.state.phase !== 'registration') {
      return send(res, 400, { error: 'Жеребьёвка проведена — факты уже разошлись по конвертам' });
    }
    const facts = normFacts(body.facts);
    if (!facts) return send(res, 400, { error: 'Нужен хотя бы один факт (1–2 факта, 5–400 символов каждый)' });
    me.facts = facts;
    saveDb();
    return send(res, 200, { ok: true });
  }

  if (req.method === 'POST' && pathname === '/api/ballot') {
    if (!me) return send(res, 401, { error: 'Нужно войти' });
    if (db.state.phase !== 'voting') {
      return send(res, 400, { error: 'Голосование сейчас не идёт' });
    }
    const targets = NOMINATIONS.map(n => body[n.key]);
    for (const t of targets) {
      if (typeof t !== 'string' || !db.users.some(u => u.id === t && u.id !== me.id)) {
        return send(res, 400, { error: 'В каждой номинации нужно выбрать расследование другого участника' });
      }
    }
    const ballot = {};
    NOMINATIONS.forEach((n, i) => { ballot[n.key] = targets[i]; });
    db.ballots[me.id] = ballot;
    saveDb();
    return send(res, 200, { ok: true });
  }

  // ---- админ-панель («штаб») ----
  const needAdmin = () => {
    if (!me) return { code: 401, msg: 'Нужно войти' };
    if (!me.isAdmin) return { code: 403, msg: 'Только для организатора' };
    return null;
  };

  if (req.method === 'POST' && pathname === '/api/admin/facts') {
    const denied = needAdmin();
    if (denied) return send(res, denied.code, { error: denied.msg });
    if (db.state.phase !== 'registration') {
      return send(res, 400, { error: 'После жеребьёвки факты менять нельзя' });
    }
    const user = db.users.find(u => u.id === body.userId);
    if (!user) return send(res, 404, { error: 'Участник не найден' });
    const facts = normFacts(body.facts);
    if (!facts) return send(res, 400, { error: 'Факт: 1–2 штуки, 5–400 символов каждый' });
    user.facts = facts;
    saveDb();
    return send(res, 200, { ok: true });
  }

  if (req.method === 'POST' && pathname === '/api/admin/delete-user') {
    const denied = needAdmin();
    if (denied) return send(res, denied.code, { error: denied.msg });
    if (db.state.phase !== 'registration') {
      return send(res, 400, { error: 'После жеребьёвки удалять участников нельзя' });
    }
    const idx = db.users.findIndex(u => u.id === body.userId);
    if (idx === -1) return send(res, 404, { error: 'Участник не найден' });
    db.users.splice(idx, 1);
    saveDb();
    return send(res, 200, { ok: true });
  }

  if (req.method === 'POST' && pathname === '/api/admin/event-date') {
    const denied = needAdmin();
    if (denied) return send(res, denied.code, { error: denied.msg });
    if (body.date === null || body.date === '') {
      db.state.eventDate = null;
      saveDb();
      return send(res, 200, { ok: true });
    }
    const d = new Date(body.date);
    if (isNaN(d.getTime())) return send(res, 400, { error: 'Некорректная дата' });
    db.state.eventDate = d.toISOString();
    saveDb();
    return send(res, 200, { ok: true });
  }

  if (req.method === 'POST' && pathname === '/api/admin/draw') {
    const denied = needAdmin();
    if (denied) return send(res, denied.code, { error: denied.msg });
    if (db.state.phase !== 'registration') {
      return send(res, 400, { error: 'Жеребьёвка уже проведена. Чтобы переиграть — сбрось выпуск.' });
    }
    const result = doDraw();
    if (result.error) return send(res, 400, { error: result.error });
    saveDb();
    return send(res, 200, { ok: true });
  }

  if (req.method === 'POST' && pathname === '/api/admin/phase') {
    const denied = needAdmin();
    if (denied) return send(res, denied.code, { error: denied.msg });
    const target = body.phase;
    const allowed = {
      preparation: ['voting'],
      voting: ['results', 'preparation'],
      results: ['voting'],
    };
    if (!(db.state.phase in allowed) || !allowed[db.state.phase].includes(target)) {
      return send(res, 400, { error: 'Такой переход фаз сейчас невозможен' });
    }
    db.state.phase = target;
    if (target === 'voting') db.state.votingAt = db.state.votingAt || new Date().toISOString();
    if (target === 'results') db.state.resultsAt = db.state.resultsAt || new Date().toISOString();
    saveDb();
    return send(res, 200, { ok: true });
  }

  if (req.method === 'POST' && pathname === '/api/admin/order') {
    const denied = needAdmin();
    if (denied) return send(res, denied.code, { error: denied.msg });
    db.state.order = shuffle(db.users.map(u => u.id));
    saveDb();
    return send(res, 200, { ok: true });
  }

  if (req.method === 'POST' && pathname === '/api/admin/reset') {
    const denied = needAdmin();
    if (denied) return send(res, denied.code, { error: denied.msg });
    if (body.confirm !== 'СБРОС') {
      return send(res, 400, { error: 'Для подтверждения сброса отправь слово СБРОС' });
    }
    db = defaultDb();
    saveDb();
    return send(res, 200, { ok: true }, { 'Set-Cookie': COOKIE_NAME + '=; HttpOnly; Path=/; Max-Age=0; SameSite=Lax' });
  }

  if (req.method === 'GET' && pathname === '/api/state') {
    const votes = Object.values(db.ballots).length;
    const users = db.users.map(u => ({ id: u.id, name: u.name }));

    const payload = {
      ok: true,
      phase: db.state.phase,
      phaseTitle: PHASE_TITLES[db.state.phase],
      eventDate: db.state.eventDate,
      drawAt: db.state.drawAt,
      noms: NOMINATIONS,
      participantsCount: db.users.length,
      votedCount: votes,
      me: me ? { id: me.id, name: me.name, login: me.login, isAdmin: me.isAdmin, facts: me.facts } : null,
      envelope: null,
      ballot: null,
      investigations: null,
      results: null,
      order: null,
      admin: null,
    };

    if (me && db.state.phase !== 'registration' && db.assignments[me.id]) {
      const a = db.assignments[me.id];
      const victim = db.users.find(u => u.id === a.victimId);
      if (victim) payload.envelope = { victimId: victim.id, victimName: victim.name, facts: a.facts };
    }
    if (me && db.ballots[me.id]) payload.ballot = db.ballots[me.id];

    if (db.state.phase === 'voting' || db.state.phase === 'results') {
      payload.investigations = db.users
        .filter(u => db.assignments[u.id])
        .map(u => {
          const victim = db.users.find(x => x.id === db.assignments[u.id].victimId);
          return { editorId: u.id, editorName: u.name, victimName: victim ? victim.name : '???' };
        });
    }
    if (db.state.phase === 'results') payload.results = computeResults();

    if (me && me.isAdmin) {
      payload.admin = {
        users: db.users.map(u => ({
          id: u.id, login: u.login, name: u.name, facts: u.facts,
          isAdmin: u.isAdmin, voted: !!db.ballots[u.id],
        })),
        orderNames: db.state.order
          .map(id => db.users.find(u => u.id === id))
          .filter(Boolean)
          .map(u => u.name),
      };
    } else if (db.state.order.length && (db.state.phase === 'voting' || db.state.phase === 'results')) {
      // Порядок выступлений становится публичным только на самой планёрке.
      payload.order = db.state.order
        .map(id => db.users.find(u => u.id === id))
        .filter(Boolean)
        .map(u => u.name);
    }

    return send(res, 200, payload);
  }

  return send(res, 404, { error: 'Не найдено' });
}

// ------------------------- Статика -------------------------

const STATIC_FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'application/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
};

function serveStatic(req, res, pathname) {
  if (pathname === '/favicon.ico') {
    res.writeHead(204);
    return res.end();
  }
  const entry = STATIC_FILES[pathname];
  if (!entry) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('404');
  }
  const [file, type] = entry;
  fs.readFile(path.join(__dirname, 'public', file), (err, data) => {
    if (err) {
      res.writeHead(500);
      return res.end('internal error');
    }
    res.writeHead(200, {
      'Content-Type': type,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(data);
  });
}

// ------------------------- Сервер -------------------------

const server = http.createServer((req, res) => {
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  } catch {
    return send(res, 400, { error: 'Некорректный запрос' });
  }

  // Журнал API-запросов: видно каждый шаг и его длительность (помогает ловить зависания).
  const t0 = Date.now();
  res.on('finish', () => {
    if (pathname.startsWith('/api/')) {
      console.log(new Date().toISOString() + ' ' + req.method + ' ' + pathname +
        ' → ' + res.statusCode + ' (' + (Date.now() - t0) + ' ms)');
    }
  });

  if (pathname.startsWith('/api/')) {
    handleApi(req, res, pathname).catch(err => {
      console.error('API error:', err);
      if (!res.headersSent) send(res, 500, { error: 'Ошибка на сервере' });
    });
    return;
  }
  if (req.method !== 'GET') {
    res.writeHead(405);
    return res.end();
  }
  serveStatic(req, res, pathname);
});

loadDb();
pruneSessions();
saveDb();

// Ошибки протокола на уровне сокета (обрывы, битые запросы) — в журнал, а не в тишину.
server.on('clientError', (err, socket) => {
  console.warn('clientError: ' + err.message);
  if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
});

server.listen(PORT, '0.0.0.0', () => {
  console.log('📰 «Жёлтая пресса» вышла в номер: http://0.0.0.0:' + PORT);
  console.log('   база данных: ' + DATA_FILE);
  if (ADMIN_CODE === 'ny2026') {
    console.log('   ⚠️ код организатора — дефолтный ny2026, задай ADMIN_CODE в секретах!');
  }
});
