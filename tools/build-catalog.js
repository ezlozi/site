// Builds data/catalog.json for the skin changer page from WeaponPaints' own data files.
// Usage:
//   node tools/build-catalog.js <WeaponPaints data folder> [rarity skins.json]
// Example:
//   node tools/build-catalog.js D:\code\cs\game\csgo\addons\counterstrikesharp\plugins\WeaponPaints\data skins.json
// The optional second file is ByMykel's CSGO-API skins.json
// (https://raw.githubusercontent.com/ByMykel/CSGO-API/main/public/api/en/skins.json):
// it adds rarity colours and the float range of each skin. Without it, cards have no rarity colour.
// Run it again after a WeaponPaints update so new skins show up on the site.
"use strict";
const fs = require("fs");
const path = require("path");

const [dataDir, rarityFile] = process.argv.slice(2);
if (!dataDir) {
  console.error("Usage: node tools/build-catalog.js <WeaponPaints data folder> [rarity skins.json]");
  process.exit(1);
}
const LANG = process.env.CATALOG_LANG || "uk";
const read = (name) => JSON.parse(fs.readFileSync(path.join(dataDir, `${name}_${LANG}.json`), "utf8"));
const IMG = "https://raw.githubusercontent.com/Nereziel/cs2-WeaponPaints/main/website/img/skins/";
const img = (u) => (u && u.startsWith(IMG) ? u.slice(IMG.length) : u || "");
const after = (s) => { const i = s.indexOf("|"); return (i < 0 ? s : s.slice(i + 1)).trim(); };
const before = (s) => { const i = s.indexOf("|"); return (i < 0 ? s : s.slice(0, i)).replace(/\s*\(★\)/g, "").replace(/\s+/g, " ").trim(); };

// Weapon groups and which side can buy them (T = 2, CT = 3, 0 = both)
const GROUPS = {
  pistols: ["glock", "usp_silencer", "hkp2000", "p250", "elite", "fiveseven", "tec9", "cz75a", "deagle", "revolver"],
  smg: ["mac10", "mp9", "mp7", "mp5sd", "ump45", "p90", "bizon"],
  rifles: ["galilar", "famas", "ak47", "m4a1", "m4a1_silencer", "sg556", "aug"],
  snipers: ["ssg08", "awp", "g3sg1", "scar20"],
  heavy: ["nova", "xm1014", "sawedoff", "mag7", "m249", "negev"],
};
const T_ONLY = ["glock", "tec9", "galilar", "ak47", "sg556", "mac10", "sawedoff", "g3sg1"];
const CT_ONLY = ["usp_silencer", "hkp2000", "fiveseven", "famas", "m4a1", "m4a1_silencer", "aug", "mp9", "mag7", "scar20"];
const order = Object.values(GROUPS).flat();

// Rarity: index into RARITIES, looked up by "<defindex>:<paint>"
const RARITIES = [
  ["Ширвжиток", "#b0c3d9"], ["Промисловий", "#5e98d9"], ["Армійський", "#4b69ff"], ["Заборонений", "#8847ff"],
  ["Засекречений", "#d32ce6"], ["Таємний", "#eb4b4b"], ["Контрабанда", "#e4ae39"],
];
const RCOLOR = Object.fromEntries(RARITIES.map(([, c], i) => [c.toLowerCase(), i]));
const rarity = new Map();
if (rarityFile) {
  for (const s of JSON.parse(fs.readFileSync(rarityFile, "utf8"))) {
    const def = s.weapon && s.weapon.weapon_id, paint = Number(s.paint_index);
    const r = s.rarity && RCOLOR[String(s.rarity.color).toLowerCase()];
    if (def && paint && r !== undefined) rarity.set(`${def}:${paint}`, [r, s.min_float ?? 0, s.max_float ?? 1]);
  }
}
// [paint, name, image, rarity, minFloat, maxFloat]
const skinRow = (def, s) => {
  const r = rarity.get(`${def}:${Number(s.paint)}`);
  const row = [Number(s.paint), after(s.paint_name), img(s.image)];
  if (r) row.push(...r);
  return row;
};

const weapons = new Map(), knives = new Map();
for (const s of read("skins")) {
  const cls = s.weapon_name, def = Number(s.weapon_defindex);
  const isKnife = cls.startsWith("weapon_knife") || cls === "weapon_bayonet";
  const map = isKnife ? knives : weapons;
  if (!map.has(def)) map.set(def, { def, cls, name: "", img: "", skins: [] });
  const w = map.get(def);
  if (Number(s.paint) === 0) { w.name = before(s.paint_name).replace(/^★\s*/, ""); w.img = img(s.image); continue; }
  w.skins.push(skinRow(def, s));
}
const byName = (a, b) => a[1].localeCompare(b[1], LANG);
const weaponList = [...weapons.values()].map((w) => {
  const id = w.cls.replace(/^weapon_/, "");
  const group = Object.keys(GROUPS).find((g) => GROUPS[g].includes(id)) || "other";
  if (!w.name) w.name = w.skins.length ? before(read("skins").find((x) => Number(x.weapon_defindex) === w.def).paint_name) : id;
  return { ...w, group, team: T_ONLY.includes(id) ? 2 : CT_ONLY.includes(id) ? 3 : 0, skins: w.skins.sort(byName) };
}).sort((a, b) => {
  const ia = order.indexOf(a.cls.replace(/^weapon_/, "")), ib = order.indexOf(b.cls.replace(/^weapon_/, ""));
  return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib);
});
const knifeList = [...knives.values()].map((k) => ({ ...k, skins: k.skins.sort(byName) }))
  .sort((a, b) => a.name.localeCompare(b.name, LANG));

const gloves = new Map();
for (const g of read("gloves")) {
  const def = Number(g.weapon_defindex);
  if (!def) continue; // "Gloves | Default"
  if (!gloves.has(def)) gloves.set(def, { def, name: before(g.paint_name).replace(/^★\s*/, ""), img: "", skins: [] });
  const e = gloves.get(def);
  e.skins.push(skinRow(def, g));
  if (!e.img) e.img = img(g.image);
}
const gloveList = [...gloves.values()].map((g) => ({ ...g, skins: g.skins.sort(byName) }));

const agents = { 2: [], 3: [] };
for (const a of read("agents")) {
  if (!a.model || a.model === "null") continue;
  agents[a.team]?.push([a.model, a.agent_name.replace(/\s*\|\s*/, " · "), img(a.image)]);
}
const simple = (name) => read(name).map((x) => [Number(x.id), x.name, img(x.image)]);

const out = {
  built: new Date().toISOString(), img: IMG, rarities: RARITIES,
  weapons: weaponList, knives: knifeList, gloves: gloveList, agents,
  music: simple("music"), pins: simple("collectibles"),
};
fs.mkdirSync(path.join(__dirname, "..", "data"), { recursive: true });
const file = path.join(__dirname, "..", "data", "catalog.json");
fs.writeFileSync(file, JSON.stringify(out));
const n = weaponList.reduce((a, w) => a + w.skins.length, 0) + knifeList.reduce((a, w) => a + w.skins.length, 0);
console.log(`catalog.json: ${weaponList.length} weapons, ${knifeList.length} knives, ${gloveList.length} gloves, ` +
  `${agents[2].length + agents[3].length} agents, ${out.music.length} music kits, ${out.pins.length} pins, ${n} skins, ` +
  `${rarity.size ? "with" : "no"} rarity, ${(fs.statSync(file).size / 1024).toFixed(0)} KB`);
