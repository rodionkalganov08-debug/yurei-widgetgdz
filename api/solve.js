export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(200).end();

  const SUPABASE_URL = process.env.SUPABASE_URL;
  const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY;
  const GITHUB_TOKEN = process.env.GITHUB_TOKEN;

  if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY || !GITHUB_TOKEN) {
    return res.status(500).json({
      error: `Не заданы ключи: URL=${!!SUPABASE_URL}, SUPABASE=${!!SUPABASE_SERVICE_KEY}, GITHUB=${!!GITHUB_TOKEN}`
    });
  }

  try {
    const data = req.method === 'POST' ? req.body : req.query;
    const { user_id, subject, task_number } = data || {};

    if (!user_id || !subject || !task_number) {
      return res.status(400).json({ error: 'Передайте user_id, subject и task_number' });
    }

    const sbResponse = await fetch(
      `${SUPABASE_URL}/rest/v1/user_settings?user_id=eq.${encodeURIComponent(user_id)}&select=grade,books_json`,
      {
        headers: {
          apikey: SUPABASE_SERVICE_KEY,
          Authorization: `Bearer ${SUPABASE_SERVICE_KEY}`
        }
      }
    );

    const rows = await sbResponse.json();
    if (!rows || rows.length === 0) {
      return res.status(404).json({ error: 'Пользователь не найден или учебники не сохранены на сайте' });
    }

    const { grade, books_json } = rows[0];
    const bookInfo = books_json && books_json[subject]
      ? JSON.stringify(books_json[subject])
      : 'стандартный школьный учебник ФГОС';

    const prompt = `Ты помощник по школьным домашним заданиям. Ученик ${grade || ''} класса. Предмет: ${subject}. Учебник: ${bookInfo}. Задание №${task_number}. Напиши условие (если знаешь) и подробное пошаговое решение так, как его оформляют в школьной тетради в РФ (Дано, Найти, Решение, Ответ — где применимо). Без лишней воды.`;

    const aiResponse = await fetch('https://azure.com', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${GITHUB_TOKEN}`
      },
      body: JSON.stringify({
        model: 'gpt-4o-mini',
        messages: [{ role: 'user', content: prompt }],
        temperature: 0.3
      })
    });

    const aiData = await aiResponse.json();

    if (!aiResponse.ok) {
      return res.status(502).json({
        error: `Ошибка нейросети: ${aiData.error?.message || JSON.stringify(aiData)}`
      });
    }

    const answer = aiData.choices?.[0]?.message?.content || 'Не удалось получить ответ';
    return res.status(200).json({ answer });

  } catch (err) {
    return res.status(500).json({ error: `Ошибка сервера: ${err.message}` });
  }
}
