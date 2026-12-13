#!/usr/bin/env node
/**
 * Upload data/cosmetics.json and data/cosmetic-icons/ (written by
 * `npm run items:build`, gitignored) to a deployment's cosmetic table, so the
 * unreleased-item list never goes into the public repo.
 *
 * Usage:
 *   node --env-file=.env.local scripts/upload-cosmetics.mjs                 # localhost:3000, CRON_SECRET
 *   node --env-file=.env.local scripts/upload-cosmetics.mjs --prod          # mapleportfolio.vercel.app, PROD_CRON_SECRET
 *   ... --url <base> --secret-env <ENV_VAR_NAME>
 */
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const prod = args.includes("--prod");
const base = flag("--url") ?? (prod ? "https://mapleportfolio.vercel.app" : "http://localhost:3000");
const secretEnv = flag("--secret-env") ?? (prod ? "PROD_CRON_SECRET" : "CRON_SECRET");
const secret = process.env[secretEnv];
if (!secret) {
  console.error(`${secretEnv} is not set (run with --env-file=.env.local)`);
  process.exit(1);
}

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");
const list = JSON.parse(fs.readFileSync(path.join(root, "data", "cosmetics.json"), "utf8"));
const iconDir = path.join(root, "data", "cosmetic-icons");
const BATCH = 400; // ~0.5 MB a request with icons

async function post(body) {
  const res = await fetch(`${base}/api/admin/cosmetics`, {
    method: "POST",
    headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
  return res.json();
}

for (let i = 0; i < list.length; i += BATCH) {
  const items = list.slice(i, i + BATCH).map((c) => {
    const file = path.join(iconDir, `${c.id}.png`);
    return {
      id: c.id,
      name: c.name,
      category: c.category,
      desc: c.desc,
      icon: c.icon && fs.existsSync(file) ? fs.readFileSync(file).toString("base64") : null,
    };
  });
  await post({ items });
  console.log(`Uploaded ${Math.min(i + BATCH, list.length)} / ${list.length}`);
}
const { removed } = await post({ keep: list.map((c) => c.id) });
console.log(`Done: ${list.length} cosmetics on ${base}, ${removed} stale row(s) removed`);
