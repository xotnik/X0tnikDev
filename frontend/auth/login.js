import { getPool, verifyPassword, signToken, parseJsonBody } from "../_auth.js";

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  try {
    const body = parseJsonBody(req);
    const login = String(body.login || body.email || "").trim();
    const password = String(body.password || "");

    if (!login || !password) {
      return res.status(400).json({ error: "Введи почту/ник и пароль." });
    }

    const db = getPool();
    const found = await db.query(
      `SELECT id, nick, email, salt, password_hash, is_admin
       FROM users
       WHERE LOWER(email) = LOWER($1) OR LOWER(nick) = LOWER($1)
       LIMIT 1`,
      [login]
    );

    if (found.rows.length === 0) {
      return res.status(401).json({ error: "Неверная почта/ник или пароль." });
    }

    const user = found.rows[0];
    if (!verifyPassword(password, user.salt, user.password_hash)) {
      return res.status(401).json({ error: "Неверная почта/ник или пароль." });
    }

    const token = signToken({ userId: user.id, nick: user.nick, admin: !!user.is_admin });

    return res.status(200).json({
      token,
      user: {
        id: user.id,
        nick: user.nick,
        email: user.email,
        admin: !!user.is_admin,
      },
    });
  } catch (err) {
    console.error("Login error:", err);
    return res.status(500).json({ error: "Ошибка сервера при входе." });
  }
}