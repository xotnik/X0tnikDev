export const config = { api: { bodyParser: false } };

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

export default async function handler(req, res) {
  const base = process.env.GAMEHOST_BACKEND_URL;
  if (!base) return res.status(503).json({
    detail: 'Игровой API не подключён. Добавьте GAMEHOST_BACKEND_URL в Vercel Environment Variables.'
  });
  try {
    const url = new URL(req.url, 'https://vercel.invalid');
    const target = new URL(url.pathname + url.search, base);
    const headers = new Headers();
    for (const name of ['authorization', 'content-type', 'accept', 'range']) {
      if (req.headers[name]) headers.set(name, req.headers[name]);
    }
    const init = { method: req.method, headers, redirect: 'manual' };
    if (!['GET', 'HEAD'].includes(req.method)) init.body = await readBody(req);
    const upstream = await fetch(target, init);
    res.status(upstream.status);
    upstream.headers.forEach((value, key) => {
      if (!['transfer-encoding', 'connection', 'content-encoding'].includes(key.toLowerCase())) res.setHeader(key, value);
    });
    const data = Buffer.from(await upstream.arrayBuffer());
    return res.send(data);
  } catch {
    return res.status(502).json({ detail: 'Не удалось связаться с игровым узлом.' });
  }
}
