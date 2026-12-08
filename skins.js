// Skin changer API. Writes the same MariaDB tables the WeaponPaints plugin reads on the game server
// (wp_player_skins / _knife / _gloves / _agents / _music / _pins), so a choice made here is what the
// player gets in game. After a change the page asks /api/skins/apply, which runs "css_skins_refresh <steamid64>"
// over RCON so the skins appear without reconnecting.
//
// Settings (environment variables, never in code):
//   DB_HOST, DB_PORT (3306), DB_USER, DB_PASSWORD, DB_NAME (csblaze)  - the game server's database
//   RCON_HOST, RCON_PORT (27015), RCON_PASSWORD                         - optional, for "apply in game"
// Without DB_HOST the page runs in demo mode: choices live in memory and are lost on restart.
"use strict";
const express = require("express");
const path = require("path");
const fs = require("fs");
const { rcon } = require("./rcon");

const T = 2, CT = 3;
const catalogFile = path.join(__dirname, "data", "catalog.json");

// ---------- catalogue (built by tools/build-catalog.js from WeaponPaints' data) ----------
const catalog = JSON.parse(fs.readFileSync(catalogFile, "utf8"));
const paintsByDef = new Map(); // weapon, knife and glove defindex -> Set of paint ids
for (const w of [...catalog.weapons, ...catalog.knives, ...catalog.gloves]) paintsByDef.set(w.def, new Set(w.skins.map((s) => s[0])));
const knifeDefs = new Set(catalog.knives.map((k) => k.def));
const knifeClasses = new Map(catalog.knives.map((k) => [k.cls, k.def]));
const gloveDefs = new Set(catalog.gloves.map((g) => g.def));
const agentModels = { [T]: new Set(catalog.agents[T].map((a) => a[0])), [CT]: new Set(catalog.agents[CT].map((a) => a[0])) };
const musicIds = new Set(catalog.music.map((m) => m[0]));
const pinIds = new Set(catalog.pins.map((p) => p[0]));

const emptyTeam = () => ({ skins: {}, knife: null, glove: 0, agent: null, music: 0, pin: 0 });

// ---------- storage: MariaDB (real) or memory (demo) ----------
function memoryStore() {
  const data = new Map();
  const get = (sid) => {
    if (!data.has(sid)) data.set(sid, { [T]: emptyTeam(), [CT]: emptyTeam() });
    return data.get(sid);
  };
  return {
    demo: true,
    async load(sid) { return structuredClone(get(sid)); },
    async isVip() { return true; },
    async setSkin(sid, team, def, s) { const t = get(sid)[team]; if (s) t.skins[def] = s; else delete t.skins[def]; },
    async setKnife(sid, team, cls) { get(sid)[team].knife = cls; },
    async setGlove(sid, team, def, paint) {
      const t = get(sid)[team]; t.glove = def;
      if (def) t.skins[def] = { paint, wear: 0.01, seed: 0, stattrak: false, nametag: "" };
    },
    async setAgent(sid, team, model) { get(sid)[team].agent = model; },
    async setMusic(sid, team, id) { get(sid)[team].music = id; },
    async setPin(sid, team, id) { get(sid)[team].pin = id; },
    async reset(sid, team) { get(sid)[team] = emptyTeam(); },
    async copy(sid, from, to) {
      const d = get(sid), agent = d[to].agent;
      d[to] = { ...structuredClone(d[from]), agent }; // agents are per side (a T agent can't be CT)
    },
  };
}

function mysqlStore() {
  const mysql = require("mysql2/promise");
  const pool = mysql.createPool({
    host: process.env.DB_HOST, port: Number(process.env.DB_PORT) || 3306,
    user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME || "csblaze",
    connectionLimit: 5, charset: "utf8mb4",
  });
  const q = (sql, args) => pool.execute(sql, args).then(([rows]) => rows);
  const tx = async (fn) => {
    const c = await pool.getConnection();
    try { await c.beginTransaction(); await fn((sql, args) => c.execute(sql, args)); await c.commit(); }
    catch (e) { await c.rollback(); throw e; }
    finally { c.release(); }
  };
  const TEAM_TABLES = ["wp_player_skins", "wp_player_knife", "wp_player_gloves", "wp_player_music", "wp_player_pins"];
  const agentCol = (team) => (team === T ? "agent_t" : "agent_ct"); // whitelisted column name

  return {
    demo: false,
    async load(sid) {
      const out = { [T]: emptyTeam(), [CT]: emptyTeam() };
      const [skins, knives, gloves, agents, music, pins] = await Promise.all([
        q("SELECT weapon_team, weapon_defindex, weapon_paint_id, weapon_wear, weapon_seed, weapon_stattrak, weapon_nametag FROM wp_player_skins WHERE steamid = ?", [sid]),
        q("SELECT weapon_team, knife FROM wp_player_knife WHERE steamid = ?", [sid]),
        q("SELECT weapon_team, weapon_defindex FROM wp_player_gloves WHERE steamid = ?", [sid]),
        q("SELECT agent_t, agent_ct FROM wp_player_agents WHERE steamid = ?", [sid]),
        q("SELECT weapon_team, music_id FROM wp_player_music WHERE steamid = ?", [sid]),
        q("SELECT weapon_team, id FROM wp_player_pins WHERE steamid = ?", [sid]),
      ]);
      for (const r of skins) if (out[r.weapon_team]) out[r.weapon_team].skins[r.weapon_defindex] = {
        paint: r.weapon_paint_id, wear: Number(r.weapon_wear), seed: r.weapon_seed,
        stattrak: Boolean(r.weapon_stattrak), nametag: r.weapon_nametag || "",
      };
      for (const r of knives) if (out[r.weapon_team]) out[r.weapon_team].knife = r.knife;
      for (const r of gloves) if (out[r.weapon_team]) out[r.weapon_team].glove = r.weapon_defindex;
      if (agents[0]) { out[T].agent = agents[0].agent_t || null; out[CT].agent = agents[0].agent_ct || null; }
      for (const r of music) if (out[r.weapon_team]) out[r.weapon_team].music = r.music_id;
      for (const r of pins) if (out[r.weapon_team]) out[r.weapon_team].pin = r.id;
      return out;
    },
    // Same rule as BlazeCore: bought / test VIP (blaze_players.vip_until), or any active SimpleAdmin admin
    // (moderators and admins count as VIP in game). If a table is missing, that check just says no.
    async isVip(sid) {
      const a = await q("SELECT 1 FROM blaze_players WHERE steamid64 = ? AND vip_until > UTC_TIMESTAMP()", [sid]).catch(() => []);
      if (a.length) return true;
      const b = await q("SELECT 1 FROM sa_admins WHERE player_steamid = ? AND (ends IS NULL OR ends > NOW()) LIMIT 1", [sid]).catch(() => []);
      return b.length > 0;
    },
    async setSkin(sid, team, def, s) {
      if (!s) return q("DELETE FROM wp_player_skins WHERE steamid = ? AND weapon_team = ? AND weapon_defindex = ?", [sid, team, def]);
      return q(`INSERT INTO wp_player_skins (steamid, weapon_team, weapon_defindex, weapon_paint_id, weapon_wear, weapon_seed, weapon_stattrak, weapon_nametag)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                ON DUPLICATE KEY UPDATE weapon_paint_id = VALUES(weapon_paint_id), weapon_wear = VALUES(weapon_wear),
                  weapon_seed = VALUES(weapon_seed), weapon_stattrak = VALUES(weapon_stattrak), weapon_nametag = VALUES(weapon_nametag)`,
        [sid, team, def, s.paint, s.wear, s.seed, s.stattrak ? 1 : 0, s.nametag || null]);
    },
    async setKnife(sid, team, cls) {
      if (!cls) return q("DELETE FROM wp_player_knife WHERE steamid = ? AND weapon_team = ?", [sid, team]);
      return q("INSERT INTO wp_player_knife (steamid, weapon_team, knife) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE knife = VALUES(knife)", [sid, team, cls]);
    },
    async setGlove(sid, team, def, paint) {
      if (!def) return q("DELETE FROM wp_player_gloves WHERE steamid = ? AND weapon_team = ?", [sid, team]);
      await tx(async (run) => {
        await run("INSERT INTO wp_player_gloves (steamid, weapon_team, weapon_defindex) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE weapon_defindex = VALUES(weapon_defindex)", [sid, team, def]);
        await run(`INSERT INTO wp_player_skins (steamid, weapon_team, weapon_defindex, weapon_paint_id, weapon_wear, weapon_seed)
                   VALUES (?, ?, ?, ?, 0.01, 0) ON DUPLICATE KEY UPDATE weapon_paint_id = VALUES(weapon_paint_id)`, [sid, team, def, paint]);
      });
    },
    async setAgent(sid, team, model) {
      const col = agentCol(team);
      return q(`INSERT INTO wp_player_agents (steamid, ${col}) VALUES (?, ?) ON DUPLICATE KEY UPDATE ${col} = VALUES(${col})`, [sid, model]);
    },
    async setMusic(sid, team, id) {
      if (!id) return q("DELETE FROM wp_player_music WHERE steamid = ? AND weapon_team = ?", [sid, team]);
      return q("INSERT INTO wp_player_music (steamid, weapon_team, music_id) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE music_id = VALUES(music_id)", [sid, team, id]);
    },
    async setPin(sid, team, id) {
      if (!id) return q("DELETE FROM wp_player_pins WHERE steamid = ? AND weapon_team = ?", [sid, team]);
      return q("INSERT INTO wp_player_pins (steamid, weapon_team, id) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE id = VALUES(id)", [sid, team, id]);
    },
    async reset(sid, team) {
      await tx(async (run) => {
        for (const t of TEAM_TABLES) await run(`DELETE FROM ${t} WHERE steamid = ? AND weapon_team = ?`, [sid, team]);
        await run(`UPDATE wp_player_agents SET ${agentCol(team)} = NULL WHERE steamid = ?`, [sid]);
      });
    },
    async copy(sid, from, to) {
      await tx(async (run) => {
        for (const t of TEAM_TABLES) await run(`DELETE FROM ${t} WHERE steamid = ? AND weapon_team = ?`, [sid, to]);
        await run(`INSERT INTO wp_player_skins (steamid, weapon_team, weapon_defindex, weapon_paint_id, weapon_wear, weapon_seed, weapon_nametag,
                     weapon_stattrak, weapon_stattrak_count, weapon_sticker_0, weapon_sticker_1, weapon_sticker_2, weapon_sticker_3, weapon_sticker_4, weapon_keychain)
                   SELECT steamid, ?, weapon_defindex, weapon_paint_id, weapon_wear, weapon_seed, weapon_nametag,
                     weapon_stattrak, weapon_stattrak_count, weapon_sticker_0, weapon_sticker_1, weapon_sticker_2, weapon_sticker_3, weapon_sticker_4, weapon_keychain
                   FROM wp_player_skins WHERE steamid = ? AND weapon_team = ?`, [to, sid, from]);
        await run("INSERT INTO wp_player_knife (steamid, weapon_team, knife) SELECT steamid, ?, knife FROM wp_player_knife WHERE steamid = ? AND weapon_team = ?", [to, sid, from]);
        await run("INSERT INTO wp_player_gloves (steamid, weapon_team, weapon_defindex) SELECT steamid, ?, weapon_defindex FROM wp_player_gloves WHERE steamid = ? AND weapon_team = ?", [to, sid, from]);
        await run("INSERT INTO wp_player_music (steamid, weapon_team, music_id) SELECT steamid, ?, music_id FROM wp_player_music WHERE steamid = ? AND weapon_team = ?", [to, sid, from]);
        await run("INSERT INTO wp_player_pins (steamid, weapon_team, id) SELECT steamid, ?, id FROM wp_player_pins WHERE steamid = ? AND weapon_team = ?", [to, sid, from]);
      });
    },
  };
}

// ---------- HTTP ----------
function skinsRouter() {
  const store = process.env.DB_HOST ? mysqlStore() : memoryStore();
  const rconCfg = process.env.RCON_PASSWORD
    ? { host: process.env.RCON_HOST || "127.0.0.1", port: Number(process.env.RCON_PORT) || 27015, password: process.env.RCON_PASSWORD }
    : null;
  if (store.demo) console.warn("Скинченджер: DB_HOST не задан, демо-режим (выбор хранится только в памяти).");

  const r = express.Router();
  const catalogJson = fs.readFileSync(catalogFile);
  r.get("/catalog", (req, res) => {
    res.set("Cache-Control", "public, max-age=3600").type("json").send(catalogJson);
  });
  r.use((req, res, next) => (req.user ? next() : res.status(401).json({ error: "login" })));
  const sidOf = (req) => String(req.user.steamid);
  const fail = (res, e) => { console.error("skins:", e.message); res.status(500).json({ error: "db" }); };

  r.get("/loadout", async (req, res) => {
    try {
      const sid = sidOf(req);
      const [teams, vip] = await Promise.all([store.load(sid), store.isVip(sid)]);
      res.json({ teams, vip, demo: store.demo, rcon: Boolean(rconCfg) });
    } catch (e) { fail(res, e); }
  });

  const teamsOf = (v) => (Number(v) === T ? [T] : Number(v) === CT ? [CT] : Number(v) === 0 ? [T, CT] : null);
  const int = (v) => (Number.isInteger(Number(v)) ? Number(v) : NaN);

  r.post("/set", async (req, res) => {
    const b = req.body || {}, sid = sidOf(req), teams = teamsOf(b.team);
    if (!teams) return res.status(400).json({ error: "team" });
    try {
      switch (b.kind) {
        case "skin": {
          const def = int(b.def), paint = int(b.paint);
          if (!paintsByDef.has(def) || gloveDefs.has(def)) return res.status(400).json({ error: "weapon" });
          if (paint !== 0 && !paintsByDef.get(def).has(paint)) return res.status(400).json({ error: "paint" });
          const wear = Math.min(1, Math.max(0, Number(b.wear) || 0.01));
          const seed = Math.min(1000, Math.max(0, int(b.seed) || 0));
          const nametag = String(b.nametag || "").replace(/[\u0000-\u001f<>"';\\]/g, "").trim().slice(0, 20);
          const s = paint ? { paint, wear, seed, stattrak: Boolean(b.stattrak), nametag } : null;
          for (const t of teams) await store.setSkin(sid, t, def, s);
          break;
        }
        case "knife": {
          const cls = b.knife ? String(b.knife) : null;
          if (cls && !knifeClasses.has(cls)) return res.status(400).json({ error: "knife" });
          for (const t of teams) await store.setKnife(sid, t, cls);
          break;
        }
        case "glove": {
          const def = int(b.def), paint = int(b.paint);
          if (def !== 0 && (!gloveDefs.has(def) || !paintsByDef.get(def).has(paint))) return res.status(400).json({ error: "glove" });
          for (const t of teams) await store.setGlove(sid, t, def, paint);
          break;
        }
        case "agent": {
          if (teams.length !== 1) return res.status(400).json({ error: "team" });
          if (!(await store.isVip(sid))) return res.status(403).json({ error: "vip" });
          const model = b.model ? String(b.model) : null;
          if (model && !agentModels[teams[0]].has(model)) return res.status(400).json({ error: "agent" });
          await store.setAgent(sid, teams[0], model);
          break;
        }
        case "music": case "pin": {
          const id = int(b.id), ok = b.kind === "music" ? musicIds : pinIds;
          if (id !== 0 && !ok.has(id)) return res.status(400).json({ error: b.kind });
          for (const t of teams) await (b.kind === "music" ? store.setMusic(sid, t, id) : store.setPin(sid, t, id));
          break;
        }
        default: return res.status(400).json({ error: "kind" });
      }
      res.json({ ok: true, teams: await store.load(sid) });
    } catch (e) { fail(res, e); }
  });

  r.post("/reset", async (req, res) => {
    const teams = teamsOf((req.body || {}).team);
    if (!teams) return res.status(400).json({ error: "team" });
    try { for (const t of teams) await store.reset(sidOf(req), t); res.json({ ok: true, teams: await store.load(sidOf(req)) }); }
    catch (e) { fail(res, e); }
  });

  r.post("/copy", async (req, res) => {
    const from = Number((req.body || {}).from), to = from === T ? CT : T;
    if (from !== T && from !== CT) return res.status(400).json({ error: "team" });
    try { await store.copy(sidOf(req), from, to); res.json({ ok: true, teams: await store.load(sidOf(req)) }); }
    catch (e) { fail(res, e); }
  });

  // "css_skins_refresh <steamid64>" (BlazeCore 0.20.1+) on the game server: runs WeaponPaints' wp_refresh twice
  // (one pass only loads the new choice, the second puts it on) and removes extra knives.
  // Only works while the player is on the server and a round is running.
  const lastApply = new Map();
  r.post("/apply", async (req, res) => {
    if (!rconCfg) return res.status(503).json({ error: "rcon" });
    const sid = sidOf(req), now = Date.now();
    if (now - (lastApply.get(sid) || 0) < 5000) return res.status(429).json({ error: "wait" });
    lastApply.set(sid, now);
    if (!/^\d{17}$/.test(sid)) return res.status(400).json({ error: "steamid" });
    try { await rcon(rconCfg.host, rconCfg.port, rconCfg.password, `css_skins_refresh ${sid}`); res.json({ ok: true }); }
    catch (e) { console.error("skins apply:", e.message); res.status(502).json({ error: "rcon" }); }
  });
  setInterval(() => { const t = Date.now(); for (const [k, v] of lastApply) if (t - v > 60000) lastApply.delete(k); }, 60000).unref();

  return r;
}

module.exports = { skinsRouter };
