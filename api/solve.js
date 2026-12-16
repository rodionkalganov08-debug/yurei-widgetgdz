export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(200).end();

  const SUPABASE_URL = process.env.SUPABASE_URL;
  const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY;
  const GITHUB_TOKEN = process.env.GITHUB_TOKEN;

  if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY || !GITHUB_TOKEN) {
    return res.status(500).json({ error: 'Не заданы ключи в Vercel' });
  }

  try {
    const data = req.method === 'POST' ? req.body : req.query;
    const { user_id, subject, task_number } = data || {};

    if (!user_id || !subject || !task_number) {
      return res.status(400).json({ error: 'Передайте user_id, subject и task_number' });
    }

    // 1. Читаем учебники пользователя из Supabase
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
      return res.status(404).json({ error: 'Пользователь не найден. Сохрани настройки на сайте!' });
    }

    const userRow = rows[0];
    const grade = userRow.grade || userRow.class || userRow.user_grade || '';
    const books = userRow.books_json || userRow.books || userRow.settings || {};
    const bookInfo = books[subject] ? JSON.stringify(books[subject]) : JSON.stringify(books);

    // 2. Запрос к официальному GitHub Models API
    const host = ['models', 'github', 'ai'].join('.');
    const aiUrl = `https://${host}/inference/chat/completions`;

    const prompt = `Реши школьное задание. Класс: ${grade}. Предмет: ${subject}. Учебник: ${bookInfo}. Номер: ${task_number}. Напиши условие (если знаешь) и пошаговое решение как в школьной тетради (Дано, Решение, Ответ). Кратко и без воды.`;

    const aiResponse = await fetch(aiUrl, {
      method: 'POST',
      headers: {
        'Accept': 'application/vnd.github+json',
        'Authorization': `Bearer ${GITHUB_TOKEN}`,
        'X-GitHub-Api-Version': '2022-11-28',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        model: 'openai/gpt-4o-mini',
        messages: [{ role: 'user', content: prompt }],
        temperature: 0.3
      })
    });

    const rawText = await aiResponse.text();
    let aiData;
    try {
      aiData = JSON.parse(rawText);
    } catch {
      return res.status(502).json({ error: `Некорректный ответ от API (${aiUrl}): ${rawText.slice(0, 150)}` });
    }

    if (!aiResponse.ok) {
      return res.status(502).json({
        error: `Ошибка GitHub Models: ${aiData.error?.message || JSON.stringify(aiData)}`
      });
    }

    const answer = aiData.choices?.[0]?.message?.content || 'Пустой ответ от ИИ';
    return res.status(200).json({ answer });

  } catch (err) {
    return res.status(500).json({ error: `Ошибка сервера: ${err.message}` });
  }
}
