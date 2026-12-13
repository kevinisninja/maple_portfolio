#!/usr/bin/env node
/**
 * Convert an extracted item dump (tools/extract_items.py output) into the
 * app's bundled catalog:
 *   data/items.json        compact records for every named, tradeable item
 *                          (untradeable / quest / Cash Shop items are skipped,
 *                          except Mystery Fashion Crates and their rewards and
 *                          the Cash items in data/market-items.json, which
 *                          players trade)
 *   public/items/<id>.png  inventory icons (served from the CDN)
 *   data/cosmetics.json    Cash cosmetics (equips) that aren't in the catalog
 *                          above: never in a crate or seen trading, so likely
 *                          unreleased (minus data/cosmetics-exclude.json:
 *                          looks that came out but never trade, e.g. collabs).
 *                          Browsed on /cosmetics.
 *   data/cosmetic-icons/   their icons
 *                          Both are gitignored (the repo is public): upload them
 *                          with scripts/upload-cosmetics.mjs.
 *
 * Folders under data/item-supplements/ (same layout: <tab>.json plus
 * <tab>/icons/) are merged over the dump, record by record, for items added
 * after the last full dump.
 *
 * Also fills in missing game IDs in data/crates.json: a crate or crate reward
 * with "gameId": null gets one once exactly one item has that name.
 *
 * Usage: node scripts/build-item-data.mjs <path-to-extracted-items-folder>
 * Re-run after a game patch, commit the result, and deploy — the deploy
 * upserts the catalog by game ID.
 */
import fs from "node:fs";
import path from "node:path";

const src = process.argv[2];
if (!src || !fs.existsSync(path.join(src, "summary.json"))) {
  console.error("Usage: node scripts/build-item-data.mjs <extracted items folder containing summary.json>");
  process.exit(1);
}
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");
const outJson = path.join(root, "data", "items.json");
const outIcons = path.join(root, "public", "items");
const outCosmetics = path.join(root, "data", "cosmetics.json");
const outCosmeticIcons = path.join(root, "data", "cosmetic-icons");
const cratesPath = path.join(root, "data", "crates.json");
const supplementsDir = path.join(root, "data", "item-supplements");
/** Cash items seen trading on mesos.watch (from a catalog sweep); kept like crate items. */
const marketItemsPath = path.join(root, "data", "market-items.json");

const TABS = ["equip", "use", "setup", "etc", "cash", "deco"];

/** Human names for the 4-digit ID groups (dump guide, section 4). */
const GROUPS = {
  "0200": "Potion", "0201": "Food", "0202": "Food & Drink", "0203": "Return Scroll",
  "0204": "Equipment Scroll", "0206": "Arrows", "0207": "Throwing Stars", "0210": "Summoning Sack",
  "0212": "Pet Food", "0219": "Lie Detector", "0221": "Event Item", "0237": "Skill Book",
  "0243": "Box", "0245": "EXP Coupon", "0254": "Hair Coupon", "0289": "Face Coupon",
  "0400": "Monster Drop", "0401": "Ore", "0402": "Jewel Ore", "0403": "Quest Item",
  "0408": "Minigame Set", "0413": "Crafting Catalyst", "0416": "Misc",
  "0501": "Effect", "0503": "Store Skin", "0505": "AP/SP Reset", "0507": "Megaphone",
  "0512": "Weather Effect", "0513": "Safety Charm", "0514": "Store Permit", "0515": "Beauty Coupon",
  "0516": "Emotion", "0517": "Pet Name Tag", "0518": "Water of Life", "0519": "Pet Skill",
  "0522": "Mystery Crate", "0524": "Premium Pet Food", "0545": "Portable Storage",
  "0555": "Beauty Album", "0568": "Slot Coupon", "0578": "Coloring Prism", pet: "Pet",
};

/** Strip MapleStory text markup (see the dump's guide, section 6). */
function cleanText(s) {
  if (s == null) return null;
  const out = String(s)
    .replace(/\r\n?/g, "\n") // real line breaks
    .replace(/(\\+r)?\\+n|\\+r/g, "\n") // escaped "\r\n" / "\n" sequences
    .replace(/�/g, "'")
    .replace(/#[tmopi](\d+)#/g, "") // references to other entities: drop
    .replace(/#[bcdegknr]/g, "")
    .replace(/#/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .trim();
  return out || null;
}

// Stats worth showing in the UI (non-zero values only).
const EQUIP_KEYS = [
  "reqLevel", "reqSTR", "reqDEX", "reqINT", "reqLUK", "reqJob", "tuc",
  "incSTR", "incDEX", "incINT", "incLUK", "incMHP", "incMMP", "incWAT", "incPAD", "incMAD",
  "incPDD", "incMDD", "incACC", "incEVA", "incSpeed", "incJump", "attackSpeed",
];
const SCROLL_KEYS = ["success", "cursed", "incSTR", "incDEX", "incINT", "incLUK", "incMHP", "incMMP", "incWAT", "incPAD", "incMAD", "incPDD", "incMDD", "incACC", "incEVA", "incSpeed", "incJump"];
const SPEC_KEYS = ["hp", "mp", "hpR", "mpR", "time", "pad", "mad", "pdd", "mdd", "acc", "eva", "speed", "jump"];
const SETUP_KEYS = ["reqLevel", "recoveryHP", "recoveryMP"];

function pick(obj, keys) {
  const out = {};
  for (const k of keys) {
    const v = Number(obj?.[k]);
    if (Number.isFinite(v) && v !== 0) out[k === "incPAD" ? "incWAT" : k] = v;
  }
  return Object.keys(out).length ? out : undefined;
}

fs.mkdirSync(path.dirname(outJson), { recursive: true });
fs.rmSync(outIcons, { recursive: true, force: true });
fs.mkdirSync(outIcons, { recursive: true });

// The dump, then each supplement (alphabetically) on top; later folders win per item ID.
const sources = [
  src,
  ...(fs.existsSync(supplementsDir)
    ? fs.readdirSync(supplementsDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => path.join(supplementsDir, d.name)).sort()
    : []),
];
const records = {};
for (const tab of TABS) {
  const byId = new Map();
  for (const dir of sources) {
    const file = path.join(dir, `${tab}.json`);
    if (!fs.existsSync(file)) continue;
    for (const r of JSON.parse(fs.readFileSync(file, "utf8"))) byId.set(r.id, { ...r, baseDir: dir });
  }
  records[tab] = [...byId.values()];
}
if (sources.length > 1) console.log(`Merged ${sources.length - 1} supplement folder(s) from data/item-supplements/`);

// Crate data: resolve rewards that had no game ID yet (e.g. added in a later patch).
const crates = JSON.parse(fs.readFileSync(cratesPath, "utf8"));
const idsByName = new Map();
for (const tab of TABS) {
  for (const r of records[tab]) {
    const name = cleanText(r.name)?.toLowerCase();
    if (name) idsByName.set(name, [...(idsByName.get(name) ?? []), r.id]);
  }
}
const unresolved = [];
let resolved = 0;
for (const crate of crates) {
  if (crate.gameId == null) {
    const ids = idsByName.get(crate.name.toLowerCase()) ?? [];
    if (ids.length === 1) {
      crate.gameId = ids[0];
      resolved++;
    }
  }
  for (const reward of crate.items) {
    if (reward.gameId != null) continue;
    const ids = idsByName.get(reward.name.toLowerCase()) ?? [];
    if (ids.length === 1) {
      reward.gameId = ids[0];
      resolved++;
    } else {
      unresolved.push(`${crate.slug}: ${reward.name}${ids.length > 1 ? ` (ambiguous: ${ids.join(", ")})` : ""}`);
    }
  }
}
if (resolved) fs.writeFileSync(cratesPath, formatCrates(crates));
// Cash items normally have no player market, but crates and crate rewards are traded.
const crateIds = new Set(
  crates.flatMap((c) => [c.gameId, ...c.items.flatMap((i) => [i.gameId, ...(i.altGameIds ?? [])])]).filter((id) => id != null),
);
const marketIds = new Set(
  fs.existsSync(marketItemsPath) ? JSON.parse(fs.readFileSync(marketItemsPath, "utf8")).map((m) => m.id) : [],
);

const items = [];
const counts = {};
let icons = 0;
for (const tab of TABS) {
  for (const r of records[tab]) {
    const name = cleanText(r.name);
    if (!name) continue; // unused client leftovers
    const info = r.data?.info ?? {};
    const tradeable =
      crateIds.has(r.id) || marketIds.has(r.id) || (!info.tradeBlock && !info.quest && !info.pquest && !info.cash && tab !== "cash");
    if (!tradeable) continue; // can't be traded between players, so it has no market price

    let stats;
    if (tab === "equip") stats = pick(info, EQUIP_KEYS);
    else if (tab === "use") stats = { ...pick(info, r.group === "0204" ? SCROLL_KEYS : []), ...pick(r.data?.spec, SPEC_KEYS) };
    else if (tab === "setup") stats = pick(info, SETUP_KEYS);
    if (stats && !Object.keys(stats).length) stats = undefined;

    let hasIcon = false;
    if (r.icon) {
      const from = path.join(r.baseDir, r.icon);
      if (fs.existsSync(from)) {
        fs.copyFileSync(from, path.join(outIcons, `${r.id}.png`));
        hasIcon = true;
        icons++;
      }
    }

    items.push({
      id: r.id,
      name,
      tab,
      category: GROUPS[r.subcategory] ?? GROUPS[r.group] ?? (/^\d{4}$/.test(r.subcategory ?? "") ? "Other" : r.subcategory) ?? r.category ?? null,
      desc: cleanText(r.desc),
      tradeable,
      npcPrice: Number(info.price) || 0,
      icon: hasIcon,
      ...(stats ? { stats } : {}),
    });
    counts[tab] = (counts[tab] ?? 0) + 1;
  }
}
items.sort((a, b) => a.id - b.id);
fs.writeFileSync(outJson, JSON.stringify(items));

// Cash cosmetics the catalog left out (not crate rewards, never seen trading).
fs.rmSync(outCosmeticIcons, { recursive: true, force: true });
fs.mkdirSync(outCosmeticIcons, { recursive: true });
const inCatalog = new Set(items.map((i) => i.id));
const excludePath = path.join(root, "data", "cosmetics-exclude.json");
const excluded = new Set(
  fs.existsSync(excludePath) ? JSON.parse(fs.readFileSync(excludePath, "utf8")).groups.flatMap((g) => g.ids) : [],
);
const cosmetics = [];
for (const r of records.equip) {
  const name = cleanText(r.name);
  if (!name || !r.data?.info?.cash || inCatalog.has(r.id) || excluded.has(r.id)) continue;
  let hasIcon = false;
  if (r.icon) {
    const from = path.join(r.baseDir, r.icon);
    if (fs.existsSync(from)) {
      fs.copyFileSync(from, path.join(outCosmeticIcons, `${r.id}.png`));
      hasIcon = true;
    }
  }
  cosmetics.push({ id: r.id, name, category: r.subcategory ?? r.category ?? "Other", desc: cleanText(r.desc), icon: hasIcon });
}
cosmetics.sort((a, b) => a.id - b.id);
fs.writeFileSync(outCosmetics, JSON.stringify(cosmetics));
console.log(`Wrote ${cosmetics.length} unreleased cosmetics to data/cosmetics.json (upload: scripts/upload-cosmetics.mjs)`);
const tradeable = items.filter((i) => i.tradeable).length;
console.log(`Wrote ${items.length} items (${tradeable} tradeable) and ${icons} icons`, counts);
const missingCrateItems = [...crateIds].filter((id) => !items.some((i) => i.id === id));
if (missingCrateItems.length) console.warn(`Crate item IDs not in the dump: ${missingCrateItems.join(", ")}`);
const missingMarketItems = [...marketIds].filter((id) => !items.some((i) => i.id === id));
if (missingMarketItems.length) console.warn(`data/market-items.json IDs not in the dump: ${missingMarketItems.join(", ")}`);
if (resolved) console.log(`Filled in ${resolved} crate / crate reward game ID(s) in data/crates.json`);
if (unresolved.length) console.warn(`${unresolved.length} crate reward(s) still have no game ID:\n  ${unresolved.join("\n  ")}`);

/** JSON with one crate reward per line, matching the committed file's layout. */
function formatCrates(list) {
  const rewards = [];
  const json = JSON.stringify(
    list,
    (key, value) => (key === "items" ? value.map((v) => `@@${rewards.push(v) - 1}@@`) : value),
    2,
  );
  const inline = (v) =>
    `{ ${Object.entries(v)
      .map(([k, x]) => `${JSON.stringify(k)}: ${Array.isArray(x) ? `[${x.join(", ")}]` : JSON.stringify(x)}`)
      .join(", ")} }`;
  return json.replace(/"@@(\d+)@@"/g, (_, i) => inline(rewards[Number(i)])) + "\n";
}
