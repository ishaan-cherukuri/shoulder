// Check the web math matches synchro.py. Run: uv run synchro.py --no-anim && node web/test.mjs
import { readFileSync } from "node:fs";
import assert from "node:assert";
import { grid, synthetic, design, diagnostics, warnings, autoSuggest, ranges, arcFraction, curvature, fmtRanges } from "./sim.js";

const rows = readFileSync(new URL("../out/profile.csv", import.meta.url), "utf8").trim().split("\n").slice(1).map((l) => l.split(",").map(Number));
const th = grid();
const d = design(th, synthetic(th, 60, 30, 0.35), 50);
const maxDiff = (col, arr) => Math.max(...rows.map((r, k) => Math.abs(r[col] - arr[k])));
for (const [col, name, arr] of [[1, "st", d.st], [2, "gh", d.gh], [4, "r_sun", d.rs], [5, "r_planet", d.rp]]) {
  assert(maxDiff(col, arr) < 1e-3, `${name} differs from python by ${maxDiff(col, arr)}`);
}
assert.throws(() => design(th, synthetic(th, 60, 30, 0), 50), /pitch radius/);

// diagnostics parity with synchro.py (out/diagnostics.json)
const py = JSON.parse(readFileSync(new URL("../out/diagnostics.json", import.meta.url), "utf8"));
const js = diagnostics(d, py.module, py.z_min);
for (const g of ["sun", "planet"]) {
  const close = (x, y, tol, what) => assert(Math.abs(x - y) <= tol, `${g} ${what}: js ${x} vs py ${y}`);
  close(js[g].teeth, py[g].teeth, 1e-6, "teeth");
  close(js[g].concaveFrac, py[g].concave_frac, 1e-9, "concave fraction");
  close(js[g].zEqMin, py[g].z_eq_min, 1e-6 * py[g].z_eq_min, "z_eq min");
  assert.deepStrictEqual(js[g].concaveRanges, py[g].concave_ranges, `${g} concave ranges`);
  assert.deepStrictEqual(js[g].undercutRanges, py[g].undercut_ranges, `${g} undercut ranges`);
}
// helpers
assert.deepStrictEqual(ranges([false, true, true, false, true], [0, 1, 2, 3, 4]), [[1, 2], [4, 4]]);
assert.strictEqual(arcFraction([true, true, true], [1, 1, 1], [0, 1, 2]), 1);
assert.strictEqual(fmtRanges([[0, 6], [12, 12]]), "0–6°, 12°");
const circ = curvature(th.map(() => 10), th.map((t) => (t * Math.PI) / 180), th);
assert(circ.every((k) => Math.abs(k - 0.1) < 1e-9), "circle of radius 10 has curvature 0.1");
// a constant ratio gives circular arcs: no concavity, z_eq = 2r/m
const lin = design(th, th.map((t) => t / 3), 50);
const dl = diagnostics(lin, 1.5, 17);
assert(dl.sun.concaveRanges.length === 0 && dl.planet.concaveRanges.length === 0, "constant ratio is convex");
assert(Math.abs(dl.planet.zEqMin - (2 * lin.rp[0]) / 1.5) < 1e-6, "z_eq of a circle is 2r/m");
assert.strictEqual(warnings(dl, 17).length, 0);
assert(warnings(js, py.z_min).some((s) => s.startsWith("Sun: concave")), "default design warns about sun concavity");
// auto-suggest returns a warning-free design, or null when none exists on the grid
const rhythmFor = (f) => synthetic(th, 60, 30, f);
const sug = autoSuggest(th, rhythmFor, { a: 50, floor: 0.35, module: 1.5, zMin: 17 });
assert(sug, "a warning-free design exists for the default subject");
assert.strictEqual(warnings(diagnostics(design(th, rhythmFor(sug.floor), sug.a), 1.5, 17), 17).length, 0);
assert.strictEqual(autoSuggest(th, rhythmFor, { a: 50, floor: 0.35, module: 1.5, zMin: 17, floors: [0.35] }), null, "holding the default floor cannot fix concavity");
console.log("web math matches python; arc", d.arc.toFixed(2), "mm; diagnostics match; auto-suggest", sug);
