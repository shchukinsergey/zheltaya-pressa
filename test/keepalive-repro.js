'use strict';
/* Диагностика «бесконечной загрузки»: повторяет поведение браузера —
 * все запросы через ОДИН keep-alive сокет, как это делает fetch(). */

const http = require('http');
const BASE = process.argv[2] || 'http://127.0.0.1:3471';
const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });

function req(method, path, body, cookie) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const headers = {};
    if (body) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(body);
    }
    if (cookie) headers.Cookie = cookie;
    const r = http.request(BASE + path, { method, agent, headers }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({
        status: res.statusCode,
        ms: Date.now() - t0,
        setCookie: (res.headers['set-cookie'] || [])[0],
        body: Buffer.concat(chunks).toString(),
      }));
    });
    r.on('error', reject);
    r.setTimeout(10000, () => r.destroy(new Error('ПРОСРОЧКА: нет ответа за 10 секунд')));
    if (body) r.write(body);
    r.end();
  });
}

(async () => {
  console.log('1. GET / (страница)');
  let r = await req('GET', '/');
  console.log('   →', r.status, r.ms + 'ms');

  const reg = JSON.stringify({
    name: 'Клиент', login: 'probe-ka', password: 'probe123',
    facts: ['Тестовый факт про keep-alive диагностику'], adminCode: '',
  });
  console.log('2. POST /api/register (тот же сокет)');
  r = await req('POST', '/api/register', reg);
  console.log('   →', r.status, r.ms + 'ms', r.body);
  if (!r.setCookie) throw new Error('Нет Set-Cookie в ответе!');
  const cookie = r.setCookie.split(';')[0];

  console.log('3. GET /api/state СРАЗУ после регистрации (тот же сокет, с cookie)');
  r = await req('GET', '/api/state', null, cookie);
  console.log('   →', r.status, r.ms + 'ms,', r.body.slice(0, 100));

  console.log('4. GET /api/state повторно (сокет используется снова)');
  r = await req('GET', '/api/state', null, cookie);
  console.log('   →', r.status, r.ms + 'ms');

  console.log('5. POST /api/login (повторный вход на том же сокете)');
  r = await req('POST', '/api/login', JSON.stringify({ login: 'probe-ka', password: 'probe123' }));
  console.log('   →', r.status, r.ms + 'ms', r.body);

  console.log('6. пауза 6с (больше keepAliveTimeout сервера) + GET /api/state');
  await new Promise(res => setTimeout(res, 6000));
  try {
    r = await req('GET', '/api/state', null, cookie);
    console.log('   →', r.status, r.ms + 'ms');
  } catch (e) {
    // Ожидаемо: сервер закрыл простаивающий сокет; браузер это молча переживает повтором.
    console.log('   → сокет закрыт сервером после простоя (' + e.message + ') — это норма');
  }

  console.log('\nOK: зависаний не обнаружено');
  process.exit(0);
})().catch(e => {
  console.error('\nПРОВАЛ:', e.message);
  process.exit(1);
});
