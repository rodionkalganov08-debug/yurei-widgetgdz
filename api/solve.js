export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(200).end();

  const SUPABASE_URL = process.env.SUPABASE_URL;
  const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY;
  const OPENROUTER_API_KEY = process.env.OPENROUTER_API_KEY;
  const TAVILY_API_KEY = process.env.TAVILY_API_KEY;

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
      bookText = Object.values(rawBook).filter(Boolean).join(' ');
    } else if (rawBook) {
      bookText = String(rawBook);
    }

    // 2. Ищем точное условие и решение через Tavily Search API
    const searchQuery = `ГДЗ ${subject} ${grade} класс ${bookText} номер ${task_number} условие решение`.trim();
    let searchSnippets = '';

    if (TAVILY_API_KEY) {
      try {
        const tavilyHost = ['api', 'tavily', 'com'].join('.');
        const searchRes = await fetch(`https://${tavilyHost}/search`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            api_key: TAVILY_API_KEY,
            query: searchQuery,
            search_depth: 'basic',
            max_results: 4
          })
        });
        const searchData = await searchRes.json();
        if (Array.isArray(searchData.results) && searchData.results.length > 0) {
          searchSnippets = searchData.results
            .map(r => `${r.title}: ${r.content}`)
            .join('\n---\n');
        }
      } catch (e) {}
    }

    // 3. Отправляем в OpenRouter
    const aiHost = ['openrouter', 'ai'].join('.');
    const aiUrl = `https://${aiHost}/api/v1/chat/completions`;

    const formatRules = 'Пиши обычным текстом для тетради. Строго запрещено использовать LaTeX, знаки $, звёздочки ** и решётки ###. Вместо умножения пиши ·, степени пиши как x², x³, дроби как a/b, корни как √x.';

    const prompt = searchSnippets
      ? `Ты помощник по школьным домашним заданиям. Ученик ${grade} класса, предмет: ${subject}, учебник: ${bookText || 'не указан'}, задание №${task_number}.\n\nНайденные данные из учебника/ГДЗ:\n${searchSnippets}\n\nНа основе этих данных напиши точное условие задания №${task_number} и чистое пошаговое решение (Дано, Решение, Ответ). Без вступлений. ${formatRules}`
      : `Ты помощник по школьным домашним заданиям. Ученик ${grade} класса, предмет: ${subject}, учебник: ${bookText || 'не указан'}, задание №${task_number}. Напиши условие и подробное решение. Без вступлений. ${formatRules}`;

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
    let answer = msg?.content || msg?.reasoning || 'Не удалось получить ответ';

    // Принудительная очистка всех технических и LaTeX символов
    answer = answer
      .replace(/\$\$/g, '')
      .replace(/\$/g, '')
      .replace(/\*\*/g, '')
      .replace(/^#{1,6}\s*/gm, '')
      .replace(/\\cdot/g, '·')
      .replace(/\\times/g, '×')
      .replace(/\\div/g, ':')
      .replace(/\\pm/g, '±')
      .replace(/\\neq/g, '≠')
      .replace(/\\leq/g, '≤')
      .replace(/\\geq/g, '≥')
      .replace(/\\approx/g, '≈')
      .replace(/\\sqrt\{([^}]+)\}/g, '√($1)')
      .replace(/\\frac\{([^}]+)\}\{([^}]+)\}/g, '($1)/($2)')
      .replace(/\^0/g, '⁰')
      .replace(/\^1/g, '¹')
      .replace(/\^2/g, '²')
      .replace(/\^3/g, '³')
      .replace(/\^4/g, '⁴')
      .replace(/\^n/g, 'ⁿ')
      .replace(/\\left\(/g, '(')
      .replace(/\\right\)/g, ')');

    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    return res.status(200).send(answer);

  } catch (err) {
    return res.status(500).send(`Ошибка сервера: ${err.message}`);
  }
}
