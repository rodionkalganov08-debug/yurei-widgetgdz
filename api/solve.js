export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(200).end();

  const SUPABASE_URL = process.env.SUPABASE_URL;
  const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY;
  const OPENROUTER_API_KEY = process.env.OPENROUTER_API_KEY;

  if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY || !OPENROUTER_API_KEY) {
    return res.status(500).send('Не заданы ключи в Vercel');
  }

  try {
    const data = req.method === 'POST' ? req.body : req.query;
    const { user_id, subject, task_number } = data || {};

    if (!user_id || !subject || !task_number) {
      return res.status(400).send('Передайте user_id, subject и task_number');
    }

    // 1. Читаем класс и учебник пользователя из Supabase
    const sbResponse = await fetch(
      `${SUPABASE_URL}/rest/v1/user_settings?user_id=eq.${encodeURIComponent(user_id)}&select=*`,
      {
        headers: {
          apikey: SUPABASE_SERVICE_KEY,
          'Content-Type': 'application/json'
        }
      }
    );

    const rows = await sbResponse.json();
    if (!Array.isArray(rows) || rows.length === 0) {
      return res.status(404).send('Пользователь не найден. Сохрани настройки на сайте!');
    }

    const userRow = rows[0];
    const grade = userRow.grade || userRow.class || userRow.user_grade || '';
    const books = userRow.books_json || userRow.books || userRow.settings || {};
        const subjectMap = {
      'Алгебра': 'algebra',
      'Математика': 'algebra',
      'Геометрия': 'geometry',
      'Русский язык': 'russian',
      'Физика': 'physics',
      'Химия': 'chemistry',
      'Английский язык': 'english'
    };
    const mappedKey = subjectMap[subject];
    const foundKey = Object.keys(books).find(
      k => k === subject || k === mappedKey || k.toLowerCase().includes(subject.toLowerCase())
    );
    const rawBook = foundKey ? books[foundKey] : null;


    let bookText = '';
    if (typeof rawBook === 'object' && rawBook !== null) {
      bookText = [rawBook.author, rawBook.year].filter(Boolean).join(' ');
    } else if (rawBook) {
      bookText = String(rawBook);
    }

    // 2. Ищем условие задачи в интернете
    const searchQuery = `${subject} ${grade} класс ${bookText} номер ${task_number} условие решение гдз`.trim();
    let searchSnippets = '';

    try {
      const ddgHost = ['html', 'duckduckgo', 'com'].join('.');
      const searchRes = await fetch(`https://${ddgHost}/html/`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/125.0 Mobile Safari/537.36'
        },
        body: `q=${encodeURIComponent(searchQuery)}`
      });

      const html = await searchRes.text();
      const matches = [...html.matchAll(/class="result__snippet"[^>]*>([\s\S]*?)<\/a>/g)];
      const cleanSnippets = matches
        .slice(0, 5)
        .map(m => m[1].replace(/<[^>]+>/g, '').replace(/&quot;/g, '"').replace(/&amp;/g, '&').trim())
        .filter(Boolean);

      if (cleanSnippets.length > 0) {
        searchSnippets = cleanSnippets.join('\n---\n');
      }
    } catch (e) {}

    // 3. Отправляем в OpenRouter
    const aiHost = ['openrouter', 'ai'].join('.');
    const aiUrl = `https://${aiHost}/api/v1/chat/completions`;

    const prompt = searchSnippets
      ? `Ты помощник по школьным домашним заданиям. Ученик ${grade} класса, предмет: ${subject}, учебник: ${bookText || 'ФГОС'}, задание №${task_number}.\n\nФрагменты из поиска:\n${searchSnippets}\n\nНа основе этих фрагментов восстанови точное условие задачи и напиши подробное, правильное пошаговое решение как для школьной тетради (Дано, Решение, Ответ — где применимо). Без лишних вступлений. Пиши формулы обычным текстом без знаков $ и команд LaTeX (вместо \cdot пиши ·, вместо ^2 пиши ², вместо дробей используй /).`

      : `Ты помощник по школьным домашним заданиям. Ученик ${grade} класса, предмет: ${subject}, учебник: ${bookText || 'ФГОС'}, задание №${task_number}. Напиши условие (если знаешь) и подробное пошаговое решение как для школьной тетради (Дано, Решение, Ответ). Пиши формулы обычным текстом без знаков $ и команд LaTeX (вместо \cdot пиши ·, вместо ^2 пиши ², вместо дробей используй /).`;

    const aiResponse = await fetch(aiUrl, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${OPENROUTER_API_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        model: 'openrouter/free',
        reasoning: { effort: 'none' },
        messages: [{ role: 'user', content: prompt }],
        temperature: 0.2,
        max_tokens: 900
      })
    });

    const aiData = await aiResponse.json();
    if (!aiResponse.ok) {
      return res.status(502).send(`Ошибка OpenRouter: ${aiData.error?.message || JSON.stringify(aiData)}`);
    }

    const msg = aiData.choices?.[0]?.message;
    const answer = msg?.content || msg?.reasoning || 'Не удалось получить ответ';

    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    return res.status(200).send(answer);

  } catch (err) {
    return res.status(500).send(`Ошибка сервера: ${err.message}`);
  }
}
