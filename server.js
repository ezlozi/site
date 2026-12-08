// Бэкенд для входа через Steam (OpenID).
// Установка:  npm init -y && npm i express express-session passport passport-steam
// Запуск:     node server.js   → http://localhost:3000
const express = require("express");
const session = require("express-session");
const passport = require("passport");
const crypto = require("crypto");
const path = require("path");
const { a2sInfo } = require("./query");
const { saveUser, getUser, credit, community } = require("./db");
const { skinsRouter } = require("./skins");
const SteamStrategy = require("passport-steam").Strategy;

const PORT = Number(process.env.PORT) || 3000;
const BASE_URL = process.env.BASE_URL || `http://localhost:${PORT}`; // ваш домен
const STEAM_API_KEY = process.env.STEAM_API_KEY || "F00024FAD210B9EE9E3FDC3455CE5CEC"; // https://steamcommunity.com/dev/apikey

passport.serializeUser((u, done) => done(null, u));
passport.deserializeUser((u, done) => done(null, u));

passport.use(new SteamStrategy(
  {
    returnURL: `${BASE_URL}/auth/steam/return`,
    realm: BASE_URL,
    apiKey: STEAM_API_KEY,
  },
  (identifier, profile, done) => {
    const user = {
      steamid: profile.id,
      name: profile.displayName,
      avatar: profile.photos?.[2]?.value || profile.photos?.[0]?.value || "",
    };
    saveUser(user); // ник и аватар из Steam сохраняются в базе при каждом входе
    done(null, user);
  }
));

const app = express();
app.use(session({
  secret: process.env.SESSION_SECRET || "поменяйте-этот-секрет",
  resave: false,
  saveUninitialized: false,
  cookie: { maxAge: 7 * 24 * 3600 * 1000, sameSite: "lax", httpOnly: true },
}));
app.use(passport.initialize());
app.use(passport.session());

app.use(express.json());

// --- Анти-бот: лимит запросов по IP + проверка "я человек" ---
const hits = new Map();
function limit(max, windowMs = 60000) {
  return (req, res, next) => {
    const now = Date.now(), key = req.ip + req.baseUrl;
    const arr = (hits.get(key) || []).filter(t => now - t < windowMs);
    arr.push(now); hits.set(key, arr);
    if (arr.length > max) return res.status(429).send("Слишком много запросов. Подождите минуту.");
    next();
  };
}
setInterval(() => hits.clear(), 10 * 60 * 1000);

// Если сайт стоит за nginx или Cloudflare, раскомментируйте, чтобы видеть реальный IP:
// app.set("trust proxy", 1);
app.disable("x-powered-by");
app.use((req, res, next) => {
  res.set({ "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY", "Referrer-Policy": "strict-origin-when-cross-origin" });
  next();
});
app.use(limit(300)); // общий лимит: 300 запросов в минуту с одного IP

// --- Щит: проверка браузера (proof-of-work). Бот должен потратить CPU на каждую сессию ---
const SHIELD_KEY = crypto.randomBytes(32);
const sign = t => crypto.createHmac("sha256", SHIELD_KEY).update(t).digest("hex");
app.use("/api/shield", limit(10));
app.get("/api/shield", (req, res) => {
  if (req.session.shield || req.user) return res.json({ done: true });
  const c = crypto.randomBytes(8).toString("hex"), ts = Date.now();
  res.json({ c, ts, sig: sign(c + ts) });
});
app.post("/api/shield", (req, res) => {
  const { c, ts, sig, nonce } = req.body || {};
  const ok = typeof c === "string" && sig === sign(c + ts) && Date.now() - ts < 120000 &&
    crypto.createHash("sha256").update(c + nonce).digest("hex").startsWith("000");
  if (ok) { req.session.shield = true; return res.json({ ok: true }); }
  res.status(400).json({ ok: false });
});
app.use(["/api", "/auth"], (req, res, next) =>
  (req.session.shield || req.user) ? next() : res.status(403).json({ error: "shield" }));
app.use("/auth", limit(20));
app.use("/api", limit(60));

const WEAPONS = ["knife", "pistol", "rifle"];
app.get("/api/captcha", (req, res) => {
  const target = WEAPONS[Math.floor(Math.random() * WEAPONS.length)];
  req.session.cap = target;
  req.session.capAt = Date.now();
  res.json({ q: target, opts: [...WEAPONS].sort(() => Math.random() - 0.5) });
});
app.post("/api/captcha", (req, res) => {
  const { answer, hp } = req.body || {};
  const ok = !hp && req.session.cap !== undefined &&
    answer === req.session.cap && Date.now() - req.session.capAt >= 800;
  req.session.cap = undefined;
  if (ok) { req.session.human = true; return res.json({ ok: true }); }
  res.status(400).json({ ok: false });
});

app.get("/auth/steam",
  (req, res, next) => (req.session.human ? next() : res.redirect("/")),
  passport.authenticate("steam"));
app.get("/auth/steam/return", passport.authenticate("steam", { failureRedirect: "/" }),
  (req, res) => res.redirect("/"));
app.get("/auth/logout", (req, res) => req.logout(() => res.redirect("/")));
const DEMO = process.env.DEMO_PAYMENTS !== "0"; // демо: пополнение без оплаты. Отключить: DEMO_PAYMENTS=0
if (DEMO) console.warn("ВНИМАНИЕ: включено демо-пополнение баланса (деньги не списываются).");
app.get("/api/me", (req, res) => {
  const u = req.user ? (getUser(req.user.steamid) || { ...req.user, balance: 0 }) : null;
  res.json({ user: u, human: Boolean(req.session.human || req.user), demo: DEMO });
});
// --- Серверы CS2: онлайн берётся напрямую у игрового сервера (Source Query, UDP) ---
const GAME_SERVERS = [{ host: "45.139.84.23", port: 27015 }]; // добавляйте сюда другие серверы
let inflight = null, srvCache = { t: 0, data: [] };
async function refreshServers() {
  srvCache.data = await Promise.all(GAME_SERVERS.map(async (s) => {
    const ip = `${s.host}:${s.port}`;
    try { return { ip, online: true, ...(await a2sInfo(s.host, s.port)) }; }
    catch (e) { return { ip, online: false }; }
  }));
  srvCache.t = Date.now();
}
app.get("/api/servers", async (req, res) => {
  if (Date.now() - srvCache.t > 10000) {
    inflight = inflight || refreshServers().finally(() => { inflight = null; });
    await inflight;
  }
  res.json(srvCache.data); // кэш 10 секунд, чтобы не нагружать игровой сервер
});
app.get("/api/community", (req, res) => res.json(community()));
// --- Скинченджер: скины для игры (таблицы WeaponPaints в базе игрового сервера), см. skins.js ---
app.use("/api/skins", skinsRouter());
app.post("/api/topup", (req, res) => {
  if (!req.user) return res.status(401).json({ error: "login" });
  const amount = Number((req.body || {}).amount);
  if (!Number.isInteger(amount) || amount < 10 || amount > 10000) return res.status(400).json({ error: "amount" });
  if (!DEMO) return res.status(501).json({ error: "no_provider" }); // сюда подключается платёжная система
  res.json({ balance: credit(req.user.steamid, amount, "demo topup"), demo: true });
});

// Отдаём только нужные файлы (раньше раздавалась вся папка, включая server.js и базу)
const send = (f) => (req, res) => res.sendFile(path.join(__dirname, f));
app.get(["/", "/index.html"], send("index.html"));
app.get("/logo.png", send("logo.png"));
app.listen(PORT, () => console.log(`Сайт: ${BASE_URL}`)).on("error", (e) => {
  if (e.code === "EADDRINUSE") {
    console.error(`\nПорт ${PORT} уже занят. Скорее всего, сайт уже запущен в другом окне.`);
    console.error(`Закройте то окно или запустите на другом порту:  set PORT=3001 && node server.js\n`);
    process.exit(1);
  }
  throw e;
});
