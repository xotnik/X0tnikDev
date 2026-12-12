import crypto from "node:crypto";
import { get, put } from "@vercel/blob";

const FILES = {
  games: "x0tnikdev/games.json",
  news: "x0tnikdev/news.json",
  users: "x0tnikdev/users.json",
  support: "x0tnikdev/support.json",
  reviews: "x0tnikdev/reviews.json"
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
function sanitizeTags(list, max = 10) {
  if (!Array.isArray(list)) return [];
  return [...new Set(list.map(t => String(t || "").trim().slice(0, 32)).filter(Boolean))].slice(0, max);
}
function sanitizeShots(list) {
  if (!Array.isArray(list)) return [];
  return list
    .map(s => String(s || ""))
    .filter(s => /^(data:image\/(jpeg|jpg|png|webp);base64,|https?:\/\/)/i.test(s) && s.length <= 900_000)
    .slice(0, 4);
}
function sanitizeTicketForPlayer(t) {
  const { guestToken, ...rest } = t;
  return rest;
}
function ownsTicket(ticket, sessionUser, guestToken) {
  if (sessionUser?.admin) return true;
  if (sessionUser) {
    if (ticket.userId && ticket.userId === sessionUser.id) return true;
    if (ticket.userEmail && sessionUser.email && ticket.userEmail.toLowerCase() === sessionUser.email.toLowerCase()) return true;
    if (ticket.nick && sessionUser.nick && ticket.nick.toLowerCase() === sessionUser.nick.toLowerCase()) return true;
  }
  if (guestToken && ticket.guestToken && guestToken === ticket.guestToken) return true;
  return false;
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
        const [games, news, reviews] = await Promise.all([
          readFile(FILES.games, []),
          readFile(FILES.news, []),
          readFile(FILES.reviews, [])
        ]);
        return json(res, 200, { games, news, reviews });
      }
      if (action === "support") {
        const sessionUser = readSession(req);
        const tickets = await readFile(FILES.support, []);
        if (sessionUser?.admin) {
          return json(res, 200, { support: tickets.map(sanitizeTicketForPlayer) });
        }
        const idsRaw = String(req.query?.ids || "");
        const guestIds = new Set(idsRaw.split(",").map(s => s.trim()).filter(Boolean).slice(0, 50));
        const mine = tickets.filter(t => {
          if (sessionUser) {
            if (t.userId && t.userId === sessionUser.id) return true;
            if (t.userEmail && sessionUser.email && t.userEmail.toLowerCase() === sessionUser.email.toLowerCase()) return true;
            if (t.nick && sessionUser.nick && t.nick.toLowerCase() === sessionUser.nick.toLowerCase()) return true;
          }
          return guestIds.has(t.id);
        });
        return json(res, 200, { support: mine.map(sanitizeTicketForPlayer) });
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

    // ---------- Действия игроков (поддержка и 1-разовые отзывы) ----------
    if (action === "createSupport") {
      const sessionUser = readSession(req);
      const nick = String(sessionUser?.nick || data.nick || "").trim().slice(0, 24);
      const title = String(data.title || "").trim().slice(0, 120);
      const desc = String(data.desc || "").trim().slice(0, 3000);
      if (nick.length < 2) return json(res, 400, { error: "Укажи ник (минимум 2 символа)." });
      if (!title) return json(res, 400, { error: "Укажи заголовок обращения." });
      if (!desc) return json(res, 400, { error: "Опиши проблему или баг." });

      const tags = sanitizeTags(data.tags);
      const screenshots = sanitizeShots(data.screenshots);
      const guestToken = String(data.guestToken || crypto.randomBytes(12).toString("hex")).slice(0, 64);

      const ticket = {
        id: "t" + crypto.randomBytes(6).toString("hex"),
        nick,
        userId: sessionUser?.id || "",
        userEmail: sessionUser?.email || "",
        guestToken,
        title,
        tags: tags.length ? tags : ["Поддержка"],
        desc,
        screenshots,
        status: "pending",
        adminReply: "",
        adminReplyAt: "",
        createdAt: new Date().toISOString(),
        closedAt: ""
      };
      const tickets = await readFile(FILES.support, []);
      tickets.unshift(ticket);
      if (tickets.length > 500) tickets.length = 500;
      await writeFile(FILES.support, tickets);
      return json(res, 201, { ok: true, ticket: sanitizeTicketForPlayer(ticket) });
    }

    if (action === "closeSupport") {
      const sessionUser = readSession(req);
      const id = String(data.id || "").trim();
      const guestToken = String(data.guestToken || "").trim();
      const tickets = await readFile(FILES.support, []);
      const ticket = tickets.find(t => t.id === id);
      if (!ticket) return json(res, 404, { error: "Обращение не найдено." });
      if (!ownsTicket(ticket, sessionUser, guestToken)) return json(res, 403, { error: "Нет доступа к этому обращению." });
      ticket.status = "closed";
      ticket.closedAt = new Date().toISOString();
      await writeFile(FILES.support, tickets);
      return json(res, 200, { ok: true, ticket: sanitizeTicketForPlayer(ticket) });
    }

    if (action === "addReview") {
      const sessionUser = readSession(req);
      const nick = String(sessionUser?.nick || data.nick || "").trim().slice(0, 24);
      const text = String(data.text || "").trim().slice(0, 800);
      const sourceKey = String(data.sourceKey || "").trim().slice(0, 80);
      const sourceLabel = String(data.sourceLabel || "").trim().slice(0, 120);
      const rating = Math.max(1, Math.min(5, Math.round(Number(data.rating) || 5)));
      const clientLockId = String(data.clientLockId || "").trim().slice(0, 64);
      if (nick.length < 2) return json(res, 400, { error: "Укажи ник (минимум 2 символа)." });
      if (text.length < 4) return json(res, 400, { error: "Напиши текст отзыва (минимум 4 символа)." });
      if (!/^(game|ticket):[a-zA-Z0-9_-]{1,64}$/.test(sourceKey)) return json(res, 400, { error: "Некорректный источник отзыва." });

      const reviews = await readFile(FILES.reviews, []);
      const duplicate = reviews.some(r => {
        if (r.sourceKey !== sourceKey) return false;
        if (sessionUser?.id && r.userId && r.userId === sessionUser.id) return true;
        if (sessionUser?.email && r.userEmail && r.userEmail.toLowerCase() === sessionUser.email.toLowerCase()) return true;
        if (clientLockId && r.clientLockId && r.clientLockId === clientLockId) return true;
        return false;
      });
      if (duplicate) return json(res, 409, { error: "Ты уже оставил отзыв для этого действия (доступно 1 раз)." });

      const now = new Date();
      const review = {
        id: "r" + crypto.randomBytes(6).toString("hex"),
        nick,
        userId: sessionUser?.id || "",
        userEmail: sessionUser?.email || "",
        clientLockId,
        rating,
        tags: sanitizeTags(data.tags),
        text,
        sourceKey,
        sourceLabel,
        date: now.toISOString().slice(0, 10),
        createdAt: now.toISOString()
      };
      reviews.unshift(review);
      if (reviews.length > 500) reviews.length = 500;
      await writeFile(FILES.reviews, reviews);
      const { userId, userEmail, clientLockId: _c, ...publicReview } = review;
      return json(res, 201, { ok: true, review: publicReview });
    }

    // ---------- Действия только для администратора ----------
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
    if (action === "adminSupport") {
      const id = String(data.id || "").trim();
      const op = String(data.op || "").trim();
      const replyText = String(data.reply || "").trim().slice(0, 2000);
      let tickets = await readFile(FILES.support, []);
      const ticket = tickets.find(t => t.id === id);
      if (!ticket) return json(res, 404, { error: "Обращение не найдено." });
      if (op === "delete") {
        tickets = tickets.filter(t => t.id !== id);
      } else if (op === "accept") {
        ticket.status = "accepted";
        if (replyText) { ticket.adminReply = replyText; ticket.adminReplyAt = new Date().toISOString(); }
      } else if (op === "reject") {
        ticket.status = "rejected";
        if (replyText) { ticket.adminReply = replyText; ticket.adminReplyAt = new Date().toISOString(); }
      } else if (op === "reply") {
        if (!replyText) return json(res, 400, { error: "Введи текст ответа." });
        ticket.adminReply = replyText;
        ticket.adminReplyAt = new Date().toISOString();
      } else {
        return json(res, 400, { error: "Неизвестная операция." });
      }
      await writeFile(FILES.support, tickets);
      return json(res, 200, { ok: true, support: tickets.map(sanitizeTicketForPlayer) });
    }
    if (action === "deleteReview") {
      const id = String(data.id || "").trim();
      const reviews = await readFile(FILES.reviews, []);
      const filtered = reviews.filter(r => r.id !== id);
      await writeFile(FILES.reviews, filtered);
      return json(res, 200, { ok: true, reviews: filtered });
    }
    return json(res, 404, { error: "Неизвестное действие." });
  } catch (err) {
    console.error("X0TnIKDev API error:", err);
    return json(res, 500, { error: err?.message || "Внутренняя ошибка сервера." });
  }
}
