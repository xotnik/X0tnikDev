import { getPool, makeSalt, hashPassword, signToken, parseJsonBody } from "../_auth.js";

const NICK_RE = /^[\p{L}\p{N}_.\-]{2,24}$/u;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  try {
    const body = parseJsonBody(req);
    const nick = String(body.nick || "").trim();
    const email = String(body.email || "").trim().toLowerCase();
    const password = String(body.password || "");

    if (!NICK_RE.test(nick)) {
      return res.status(400).json({ error: "Ник: 2–24 символа, только буквы, цифры, _ . -" });
    }
    if (!EMAIL_RE.test(email)) {
      return res.status(400).json({ error: "Введи правильную почту." });
    }
    if (password.length < 6) {
      return res.status(400).json({ error: "Пароль — минимум 6 символов." });
    }

    const db = getPool();
    const exists = await db.query(
      "SELECT id, nick, email FROM users WHERE LOWER(nick) = LOWER($1) OR LOWER(email) = LOWER($2) LIMIT 1",
      [nick, email]
    );

    if (exists.rows.length > 0) {
      const row = exists.rows[0];
      if (row.email.toLowerCase() === email) {
        return res.status(409).json({ error: "Эта почта уже зарегистрирована." });
      }
      return res.status(409).json({ error: "Этот ник уже занят." });
    }

    const salt = makeSalt();
    const passwordHash = hashPassword(password, salt);

    const inserted = await db.query(
      `INSERT INTO users (nick, email, salt, password_hash, is_admin)
       VALUES ($1, $2, $3, $4, FALSE)
       RETURNING id, nick, email, is_admin`,
      [nick, email, salt, passwordHash]
    );

    const user = inserted.rows[0];
    const token = signToken({ userId: user.id, nick: user.nick, admin: !!user.is_admin });

    return res.status(201).json({
      token,
      user: {
        id: user.id,
        nick: user.nick,
        email: user.email,
        admin: !!user.is_admin,
      },
    });
  } catch (err) {
    console.error("Register error:", err);
    return res.status(500).json({ error: "Ошибка сервера при регистрации." });
  }
}