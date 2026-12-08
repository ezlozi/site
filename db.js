// Простая база данных на встроенном SQLite (Node.js 22.13+). Файл: data.db
const path = require("path");
let DatabaseSync;
try {
  ({ DatabaseSync } = require("node:sqlite"));
} catch (e) {
  console.error("Нужен Node.js 22.13 или новее (там есть встроенная база SQLite).");
  process.exit(1);
}

const db = new DatabaseSync(process.env.DB_FILE || path.join(__dirname, "data.db"));
db.exec(`
CREATE TABLE IF NOT EXISTS users(
  steamid TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  avatar TEXT NOT NULL DEFAULT '',
  balance INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  last_login INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS transactions(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  steamid TEXT NOT NULL,
  amount INTEGER NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
`);

const upsert = db.prepare(`
INSERT INTO users(steamid, name, avatar, balance, created_at, last_login) VALUES(?, ?, ?, 0, ?, ?)
ON CONFLICT(steamid) DO UPDATE SET name = excluded.name, avatar = excluded.avatar, last_login = excluded.last_login`);
const get = db.prepare("SELECT steamid, name, avatar, balance FROM users WHERE steamid = ?");

// Сохранить игрока (ник и аватар берутся из Steam при каждом входе)
function saveUser({ steamid, name, avatar }) {
  const now = Date.now();
  upsert.run(String(steamid), String(name || "Player"), String(avatar || ""), now, now);
}
function getUser(steamid) {
  const u = get.get(String(steamid));
  return u ? { ...u } : null;
}
// Начислить (или списать, если amount < 0) баланс и записать операцию
function credit(steamid, amount, note = "") {
  db.exec("BEGIN");
  try {
    db.prepare("UPDATE users SET balance = balance + ? WHERE steamid = ?").run(amount, String(steamid));
    db.prepare("INSERT INTO transactions(steamid, amount, note, created_at) VALUES(?, ?, ?, ?)")
      .run(String(steamid), amount, note, Date.now());
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  return getUser(steamid).balance;
}

const qToday = db.prepare("SELECT name, avatar FROM users WHERE last_login >= ? ORDER BY last_login DESC LIMIT 5");
const qNew = db.prepare("SELECT name, avatar FROM users ORDER BY created_at DESC LIMIT 5");
// Доноры: только настоящие пополнения (демо-пополнения не считаются)
const qDon = db.prepare(`SELECT u.name AS name, u.avatar AS avatar, SUM(t.amount) AS total FROM transactions t
  JOIN users u ON u.steamid = t.steamid WHERE t.amount > 0 AND t.note != 'demo topup'
  GROUP BY t.steamid ORDER BY total DESC LIMIT 5`);
function community() {
  const day = new Date(); day.setHours(0, 0, 0, 0);
  const plain = (rows) => rows.map((r) => ({ ...r }));
  return { today: plain(qToday.all(day.getTime())), newest: plain(qNew.all()), donors: plain(qDon.all()) };
}

module.exports = { saveUser, getUser, credit, community };
