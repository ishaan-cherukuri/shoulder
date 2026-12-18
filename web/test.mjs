// Check the web math matches synchro.py. Run: uv run synchro.py --no-anim && node web/test.mjs
import { readFileSync } from "node:fs";
import assert from "node:assert";
import { grid, synthetic, design } from "./sim.js";

const rows = readFileSync(new URL("../out/profile.csv", import.meta.url), "utf8").trim().split("\n").slice(1).map((l) => l.split(",").map(Number));
const th = grid();
const d = design(th, synthetic(th, 60, 30, 0.35), 50);
const maxDiff = (col, arr) => Math.max(...rows.map((r, k) => Math.abs(r[col] - arr[k])));
for (const [col, name, arr] of [[1, "st", d.st], [2, "gh", d.gh], [4, "r_sun", d.rs], [5, "r_planet", d.rp]]) {
  assert(maxDiff(col, arr) < 1e-3, `${name} differs from python by ${maxDiff(col, arr)}`);
}
assert.throws(() => design(th, synthetic(th, 60, 30, 0), 50), /pitch radius/);
console.log("web math matches python; arc", d.arc.toFixed(2), "mm");
