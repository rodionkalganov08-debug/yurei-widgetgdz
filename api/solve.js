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

    const formatRules = 'Пиши строго как в обычном печатном решебнике ГДЗ для списывания в тетрадь. Никаких вступлений, теории и длинных текстовых объяснений — только само решение по действиям (а, б, в... если есть пункты) и краткий Ответ. Запрещено использовать Markdown и LaTeX: никаких знаков $, звёздочек *, решёток #, кавычек ` и нижних подчёркиваний _. Умножение пиши точкой ·, степени как x², x³, индексы слитно (a1, S10), дроби как a/b, корни как √x.';

    const prompt = searchSnippets
      ? `Ученик ${grade} класса, предмет: ${subject}, учебник: ${bookText || 'не указан'}, задание №${task_number}.\n\nДанные из решебника:\n${searchSnippets}\n\nНапиши готовое решение задания №${task_number} точно по образцу школьного ГДЗ. ${formatRules}`
      : `Ученик ${grade} класса, предмет: ${subject}, учебник: ${bookText || 'не указан'}, задание №${task_number}. Напиши готовое решение по образцу школьного ГДЗ. ${formatRules}`;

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
        temperature: 0.1,
        max_tokens: 900
      })
    });

    const aiData = await aiResponse.json();
    if (!aiResponse.ok) {
      return res.status(502).send(`Ошибка OpenRouter: ${aiData.error?.message || JSON.stringify(aiData)}`);
    }

    const msg = aiData.choices?.[0]?.message;
    let answer = msg?.content || msg?.reasoning || 'Не удалось получить ответ';

    // Полная очистка от Markdown, LaTeX и любых лишних знаков разметки
    answer = answer
      .replace(/\\\(/g, '')
      .replace(/\\\)/g, '')
      .replace(/\\\[/g, '')
      .replace(/\\\]/g, '')
      .replace(/\\text\{([^}]+)\}/g, '$1')
      .replace(/\\mathrm\{([^}]+)\}/g, '$1')
      .replace(/\\,/g, ' ')
      .replace(/\\;/g, ' ')
      .replace(/\$\$/g, '')
      .replace(/\$/g, '')
      .replace(/\*/g, '')
      .replace(/`/g, '')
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
      .replace(/_\{([^}]+)\}/g, '$1')
      .replace(/_([a-zA-Z0-9]+)/g, '$1')
      .replace(/_/g, '')
      .replace(/\\left\(/g, '(')
      .replace(/\\right\)/g, ')');

    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    return res.status(200).send(answer);

  } catch (err) {
    return res.status(500).send(`Ошибка сервера: ${err.message}`);
  }
}
