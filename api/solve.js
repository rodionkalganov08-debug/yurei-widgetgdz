// api/solve.js — Vercel Serverless Function (чистый Node.js, без зависимостей)
//
// Переменные окружения (Vercel → Project → Settings → Environment Variables):
//   SUPABASE_URL          https://xxxx.supabase.co
//   SUPABASE_SERVICE_KEY  ключ service_role (только на сервере!)
//   GEMINI_API_KEY        ключ из Google AI Studio

const GEMINI_MODEL = 'gemini-2.5-flash';
const GEMINI_URL = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TASK_RE = /^[0-9]+([.\-/][0-9]+)?[a-zA-Zа-яА-Я]?$/;

// Ключи предметов из сайта → названия для промпта
const SUBJECT_TITLES = {
  algebra: g => (g < 7 ? 'Математика' : 'Алгебра'),
  geometry: () => 'Геометрия',
  russian: () => 'Русский язык',
  physics: () => 'Физика',
  chemistry: () => 'Химия',
  english: () => 'Английский язык'
};

// Русские названия и синонимы → ключи (на случай, если виджет шлёт название, а не ключ)
const SUBJECT_ALIASES = {
  algebra: 'algebra', 'алгебра': 'algebra', 'математика': 'algebra', math: 'algebra', maths: 'algebra',
  geometry: 'geometry', 'геометрия': 'geometry',
  russian: 'russian', 'русский': 'russian', 'русский язык': 'russian',
  physics: 'physics', 'физика': 'physics',
  chemistry: 'chemistry', 'химия': 'chemistry',
  english: 'english', 'английский': 'english', 'английский язык': 'english'
};

function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Max-Age', '86400');
}

function fail(res, status, message) {
  return res.status(status).json({ error: message });
}

function readParams(req) {
  let body = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch (_) { body = {}; }
  }
  // POST-тело имеет приоритет, GET-параметры — запасной вариант
  return { ...(req.query || {}), ...(body && typeof body === 'object' ? body : {}) };
}

async function fetchWithTimeout(url, options, ms) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { ...options, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

module.exports = async function handler(req, res) {
  setCors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET' && req.method !== 'POST') {
    return fail(res, 405, 'Метод не поддерживается. Используйте POST или GET.');
  }

  const { SUPABASE_URL, SUPABASE_SERVICE_KEY, GEMINI_API_KEY } = process.env;
  if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY || !GEMINI_API_KEY) {
    return fail(res, 500, 'Сервер не настроен: не заданы переменные окружения SUPABASE_URL, SUPABASE_SERVICE_KEY или GEMINI_API_KEY.');
  }

  // ---- 1. Разбор и проверка входных данных ----
  const p = readParams(req);
  const userId = String(p.user_id || '').trim();
  const rawSubject = String(p.subject || '').trim().toLowerCase();
  const taskNumber = String(p.task_number || '').trim();

  if (!userId || !rawSubject || !taskNumber) {
    return fail(res, 400, 'Укажите user_id, subject и task_number.');
  }
  if (!UUID_RE.test(userId)) {
    return fail(res, 400, 'Некорректный user_id. Проверьте Widget ID на сайте.');
  }
  const subjectKey = SUBJECT_ALIASES[rawSubject];
  if (!subjectKey) {
    return fail(res, 400, 'Неизвестный предмет: «' + rawSubject.slice(0, 40) + '».');
  }
  if (taskNumber.length > 20 || !TASK_RE.test(taskNumber)) {
    return fail(res, 400, 'Некорректный номер задания. Пример: 345, 12.5 или 7а.');
  }

  // ---- 2. Настройки пользователя из Supabase (REST API) ----
  let settings;
  try {
    const url = SUPABASE_URL.replace(/\/+$/, '') +
      '/rest/v1/user_settings?select=grade,books_json&user_id=eq.' + encodeURIComponent(userId) + '&limit=1';
    const r = await fetchWithTimeout(url, {
      headers: {
        apikey: SUPABASE_SERVICE_KEY,
        Authorization: 'Bearer ' + SUPABASE_SERVICE_KEY,
        Accept: 'application/json'
      }
    }, 8000);
    if (!r.ok) {
      console.error('Supabase error', r.status, await r.text());
      return fail(res, 502, 'Не удалось получить настройки из базы данных. Попробуйте позже.');
    }
    const rows = await r.json();
    settings = rows && rows[0];
  } catch (e) {
    console.error('Supabase fetch failed', e);
    return fail(res, 504, 'База данных не отвечает. Попробуйте ещё раз через минуту.');
  }

  if (!settings) {
    return fail(res, 404, 'Настройки не найдены. Откройте сайт, выберите учебники и нажмите «Сохранить настройки для виджета».');
  }

  const grade = settings.grade;
  const books = settings.books_json && typeof settings.books_json === 'object' ? settings.books_json : {};
  const entry = books[subjectKey];
  if (!entry || !entry.book) {
    return fail(res, 404, 'Для этого предмета не выбран учебник. Выберите его на сайте и сохраните настройки.');
  }

  const subjectTitle = SUBJECT_TITLES[subjectKey](grade);
  const bookInfo = String(entry.book).slice(0, 100) + (entry.year ? ', ' + String(entry.year).slice(0, 30) : '');

  // ---- 3. Запрос к Gemini ----
  const prompt =
    `Ты помощник по школьным домашним заданиям. Ученик ${grade} класса, учебник: ${bookInfo}, ` +
    `предмет: ${subjectTitle}, задание №${taskNumber}. ` +
    `Напиши условие (если знаешь) и подробное пошаговое решение так, как его оформляют в школьной тетради в РФ ` +
    `(Дано, Найти, Решение, Ответ — где применимо). Без лишней воды.`;

  try {
    const r = await fetchWithTimeout(GEMINI_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': GEMINI_API_KEY },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.3, maxOutputTokens: 4096, thinkingConfig: { thinkingBudget: 1024 } }
      })
    }, 50000);

    if (!r.ok) {
      console.error('Gemini error', r.status, await r.text());
      if (r.status === 429) return fail(res, 429, 'Слишком много запросов к ИИ. Подождите минуту и повторите.');
      if (r.status === 400 || r.status === 403) return fail(res, 502, 'ИИ отклонил запрос. Проверьте GEMINI_API_KEY на сервере.');
      return fail(res, 502, 'ИИ временно недоступен. Попробуйте позже.');
    }

    const data = await r.json();
    const cand = data.candidates && data.candidates[0];
    const text = cand && cand.content && Array.isArray(cand.content.parts)
      ? cand.content.parts.map(x => x.text || '').join('').trim()
      : '';

    if (!text) {
      const blocked = (data.promptFeedback && data.promptFeedback.blockReason) || (cand && cand.finishReason === 'SAFETY');
      return fail(res, 502, blocked
        ? 'ИИ не смог ответить на этот запрос. Проверьте номер задания.'
        : 'ИИ вернул пустой ответ. Попробуйте ещё раз.');
    }

    return res.status(200).json({ answer: text });
  } catch (e) {
    console.error('Gemini fetch failed', e);
    if (e && e.name === 'AbortError') return fail(res, 504, 'ИИ слишком долго думает. Попробуйте ещё раз.');
    return fail(res, 500, 'Внутренняя ошибка сервера. Попробуйте позже.');
  }
};
