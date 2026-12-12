import crypto from "node:crypto";
import { get, put } from "@vercel/blob";

const FILES = {
  games: "x0tnikdev/games.json",
  news: "x0tnikdev/news.json",
  users: "x0tnikdev/users.json"
};
const ADMIN = {
  nick: process.env.ADMIN_NICK || "X0Tnik",
  email: (process.env.ADMIN_EMAIL || "danikcerevko14@gmail.com").toLowerCase(),
  salt: "x0tnikdev-admin-v1",
  // Совместимость с паролем администратора из предыдущей версии сайта.
  hash: "5f2741e427e9e233125f1117bf65de286054aa2788d3e4e6359bc0e334ca4668"
};
const COOKIE = "x0_session";
const SESSION_TTL = 30 * 24 * 60 * 60;

function json(res, status, body) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
}
function parseCookies(header = "") {
  return Object.fromEntries(header.split(";").map(v => v.trim()).filter(Boolean).map(v => {
    const i = v.indexOf("="); return [v.slice(0, i), decodeURIComponent(v.slice(i + 1))];
  }));
}
function sessionSecret() {
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 32) throw new Error("Добавь SESSION_SECRET (минимум 32 символа) в Vercel → Settings → Environment Variables.");
  return s;
}
function sign(value) {
  return crypto.createHmac("sha256", sessionSecret()).update(value).digest("base64url");
}
function createSession(user) {
  const payload = Buffer.from(JSON.stringify({
    id: user.id || "admin", nick: user.nick, email: user.email,
    admin: !!user.admin, exp: Math.floor(Date.now() / 1000) + SESSION_TTL
  })).toString("base64url");
  return `${payload}.${sign(payload)}`;
}
function readSession(req) {
  const token = parseCookies(req.headers.cookie)[COOKIE];
  if (!token) return null;
  const [payload, signature] = token.split(".");
  if (!payload || !signature) return null;
  const expected = sign(payload);
  const a = Buffer.from(signature), b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const user = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (!user.exp || user.exp < Date.now() / 1000) return null;
    return user;
  } catch { return null; }
}
function setSession(res, token) {
  res.setHeader("Set-Cookie", `${COOKIE}=${encodeURIComponent(token)}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${SESSION_TTL}`);
}
function clearSession(res) {
  res.setHeader("Set-Cookie", `${COOKIE}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`);
}
async function readFile(key, fallback) {
  try {
    const result = await get(key, { access: "private", useCache: false });
    if (!result) return fallback;
    const text = await new Response(result.stream).text();
    return JSON.parse(text);
  } catch (err) {
    // При первом запуске файла ещё нет — он будет создан при первой записи.
    if (err?.status === 404 || /not found|does not exist/i.test(err?.message || "")) return fallback;
    throw err;
  }
}
async function writeFile(key, value) {
  await put(key, JSON.stringify(value, null, 2), {
    access: "private", addRandomSuffix: false, allowOverwrite: true,
    contentType: "application/json; charset=utf-8"
  });
}
async function body(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  const raw = Buffer.concat(chunks).toString("utf8");
  if (raw.length > 4_000_000) throw new Error("Слишком большой запрос. Уменьши размер изображения.");
  return raw ? JSON.parse(raw) : {};
}
function hashPassword(password, salt) {
  return crypto.scryptSync(password, salt, 64).toString("hex");
}
function verifyPassword(user, password) {
  if (user.algorithm === "scrypt") {
    const actual = Buffer.from(hashPassword(password, user.salt), "hex");
    const expected = Buffer.from(user.hash, "hex");
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  }
  const actual = crypto.createHash("sha256").update(`${user.salt}:${password}`).digest("hex");
  return actual === user.hash;
}
function publicUser(user) {
  return { nick: user.nick, email: user.email, admin: !!user.admin };
}
async function requireAdmin(req) {
  const user = readSession(req);
  if (!user?.admin) return null;
  return user;
}

export default async function handler(req, res) {
  try {
    if (req.method === "OPTIONS") {
      res.setHeader("Allow", "GET, POST, OPTIONS");
      res.setHeader("Access-Control-Allow-Origin", "same-origin");
      return res.status(204).end();
    }
    if (req.method === "GET") {
      const action = req.query?.action;
      if (action === "data") {
        const [games, news] = await Promise.all([
          readFile(FILES.games, []), readFile(FILES.news, [])
        ]);
        return json(res, 200, { games, news });
      }
      if (action === "me") {
        const user = readSession(req);
        return json(res, 200, { user: user ? { nick: user.nick, email: user.email, admin: !!user.admin } : null });
      }
      return json(res, 404, { error: "Неизвестный запрос." });
    }
    if (req.method !== "POST") {
      res.setHeader("Allow", "GET, POST, OPTIONS");
      return json(res, 405, { error: "Метод не поддерживается." });
    }

    const data = await body(req);
    const action = data.action;

    if (action === "logout") {
      clearSession(res);
      return json(res, 200, { ok: true });
    }

    if (action === "register") {
      const nick = String(data.nick || "").trim();
      const email = String(data.email || "").trim().toLowerCase();
      const password = String(data.password || "");
      if (!/^[\p{L}\p{N}_.-]{2,24}$/u.test(nick)) return json(res, 400, { error: "Некорректный ник." });
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json(res, 400, { error: "Некорректная почта." });
      if (password.length < 6 || password.length > 200) return json(res, 400, { error: "Пароль должен содержать от 6 до 200 символов." });
      if (nick.toLowerCase() === ADMIN.nick.toLowerCase() || email === ADMIN.email) return json(res, 409, { error: "Этот ник или email уже занят." });
      const users = await readFile(FILES.users, []);
      if (users.some(u => u.email.toLowerCase() === email || u.nick.toLowerCase() === nick.toLowerCase())) {
        return json(res, 409, { error: "Эта почта или ник уже зарегистрированы." });
      }
      const salt = crypto.randomBytes(16).toString("hex");
      const user = { id: crypto.randomUUID(), nick, email, salt, hash: hashPassword(password, salt), algorithm: "scrypt", createdAt: new Date().toISOString() };
      users.push(user);
      await writeFile(FILES.users, users);
      setSession(res, createSession(user));
      return json(res, 201, { user: publicUser(user) });
    }

    if (action === "login") {
      const login = String(data.login || "").trim();
      const password = String(data.password || "");
      let user = null;
      if (login.toLowerCase() === ADMIN.nick.toLowerCase() || login.toLowerCase() === ADMIN.email) {
        if (crypto.createHash("sha256").update(`${ADMIN.salt}:${password}`).digest("hex") === ADMIN.hash) {
          user = { id: "admin", ...ADMIN, admin: true };
        }
      } else {
        const users = await readFile(FILES.users, []);
        user = users.find(u => u.email.toLowerCase() === login.toLowerCase() || u.nick.toLowerCase() === login.toLowerCase()) || null;
        if (user && !verifyPassword(user, password)) user = null;
      }
      if (!user) return json(res, 401, { error: "Неверная почта/ник или пароль." });
      setSession(res, createSession(user));
      return json(res, 200, { user: publicUser(user) });
    }

    const admin = await requireAdmin(req);
    if (!admin) return json(res, 403, { error: "Только администратор может изменять публикации. Войди в админ-аккаунт." });

    if (action === "saveGames") {
      if (!Array.isArray(data.games) || data.games.length > 500) return json(res, 400, { error: "Некорректный список игр." });
      await writeFile(FILES.games, data.games);
      return json(res, 200, { ok: true });
    }
    if (action === "saveNews") {
      if (!Array.isArray(data.news) || data.news.length > 1000) return json(res, 400, { error: "Некорректный список новостей." });
      await writeFile(FILES.news, data.news);
      return json(res, 200, { ok: true });
    }
    return json(res, 404, { error: "Неизвестное действие." });
  } catch (err) {
    console.error("X0TnIKDev API error:", err);
    return json(res, 500, { error: err?.message || "Внутренняя ошибка сервера." });
  }
}
