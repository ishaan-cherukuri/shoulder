// Check the web math matches synchro.py. Run: uv run synchro.py --no-anim && node web/test.mjs
import { readFileSync } from "node:fs";
import assert from "node:assert";
import { loadModel, verdicts, loadCsv, G } from "./load.js";
import { rng, interp, simulateCalibration, sse, nelderMead, estimateRhythm, monteCarlo } from "./calibrate.js";
import { grid, synthetic, design, diagnostics, warnings, autoSuggest, ranges, arcFraction, curvature, fmtRanges, pitchSvg, validateRhythmMeta, parseRhythm, parseRhythmPoints, fitRhythm } from "./sim.js";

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
// rhythm library: every index entry has a parseable CSV and complete metadata
const lib = (f) => readFileSync(new URL(`./public/rhythms/${f}`, import.meta.url), "utf8");
for (const e of JSON.parse(lib("index.json"))) {
  const meta = JSON.parse(lib(e.meta));
  assert.deepStrictEqual(validateRhythmMeta(meta), [], `${e.id} metadata`);
  const { st } = parseRhythm(lib(e.csv), th);
  assert(st.length === th.length && st[0] === 0, `${e.id} parses onto the grid`);
  design(th, st, 50);
}
// file rhythms: polynomial fit matches synchro.py (out/example = synchro.py --rhythm synthetic-example.csv)
const pyEx = readFileSync(new URL("../out/example/profile.csv", import.meta.url), "utf8").trim().split("\n").slice(1).map((l) => +l.split(",")[1]);
const exFit = parseRhythm(lib("synthetic-example.csv"), th), jsEx = exFit.st;
assert(Math.max(...jsEx.map((v, k) => Math.abs(v - pyEx[k]))) < 1e-4, "fitted file rhythm matches python");
assert(exFit.rms < 1 && exFit.degree === 5, `example fit rms ${exFit.rms}`);
const cubic = (t) => 3 + 0.2 * t + 1e-3 * t * t - 2e-6 * t ** 3, pts = [0, 20, 50, 90, 130, 180];
const fc = fitRhythm(pts, pts.map(cubic), th, 3);
assert(fc.rms < 1e-9 && th.every((t, k) => Math.abs(fc.st[k] - (cubic(t) - cubic(0))) < 1e-8), "degree-3 fit recovers a cubic exactly");
assert.strictEqual(fitRhythm(pts, pts.map(cubic), th, 9).degree, 4, "degree is capped by the number of points");
assert.throws(() => parseRhythmPoints("theta_deg,st_deg\n0,0\n90,30\n180,60"), /at least 4/);
assert.throws(() => parseRhythmPoints("theta_deg,st_deg\n0,0\n50,1\n40,2\n180,60"), /increasing/);
// a 1-deg sampled smooth rhythm stays smooth: no curvature spikes at every knot
const exDiag = diagnostics(design(th, jsEx, 50), 1.5, 17);
assert(exDiag.sun.concaveRanges.length <= 3 && exDiag.planet.concaveRanges.length <= 3, `file rhythm stays smooth: ${fmtRanges(exDiag.sun.concaveRanges)}`);
assert.strictEqual(fmtRanges([[1, 2], [3, 4], [5, 6], [7, 8], [9, 10]]), "1–2°, 3–4°, 5–6°, 7–8° (+1 more)");
const ex = JSON.parse(lib("synthetic-example.json"));
assert(ex.synthetic === true && /NOT published/.test(ex.title), "shipped example is labeled synthetic");
assert.deepStrictEqual(validateRhythmMeta({ title: "x", citation: "", population: "p", plane: "q", method: "m", synthetic: "yes" }), ["citation", "synthetic (must be true/false)"]);
// load model: virtual work, power identity, sizing and honest verdicts
const lr = loadModel(d, { shaft: "arm", eta: 1 });
assert(lr.tauGH[0] === 0, "no GH gravity torque with the arm hanging");
lr.pIn.forEach((p, k) => assert(Math.abs(p - (lr.pGH[k] + lr.pST[k])) < 1e-9, "single power equals the sum of joint powers"));
{
  const r = (x) => (x * Math.PI) / 180, o = lr.o, a = d.a / 1000;
  const y = (k) => a * Math.sin(r(o.phi0 + d.st[k])) - lr.l * Math.cos(r(d.theta[k]));
  let work = 0;
  for (let k = 1; k < th.length; k++) work += ((lr.dV[k] + lr.dV[k - 1]) / 2) * r(th[k] - th[k - 1]);
  const dE = lr.m * G * (y(th.length - 1) - y(0));
  assert(Math.abs(work - dE) / dE < 2e-3, `integrated dV/dtheta ${work} equals potential energy change ${dE}`);
}
const lc = loadModel(d, { shaft: "carrier" }), la = loadModel(d, { shaft: "arm" });
assert(la.baseline.installedPower >= la.single.installedPower - 1e-9, "sum of peaks >= peak of sum");
assert(Math.abs(la.single.peakPower - la.baseline.peakPower) < 1e-9, "peak mechanical power identical");
assert(la.single.ratedTorque < la.baseline.ratedTorque, "arm-shaft single actuator needs less rated torque here");
assert(lc.single.ratedTorque > lc.baseline.ratedTorque, "carrier-shaft single actuator needs MORE rated torque here");
assert(verdicts(lc).some((v) => v.win === false && /NOT lower/.test(v.text)), "verdicts report the losing regime");
assert(Math.abs(la.single.mass - la.single.ratedTorque / la.o.density) < 1e-12);
const big = loadModel(d, { scale: 2 }); assert(Math.abs(big.m - 8 * la.m) < 1e-9 && Math.abs(big.l - 2 * la.l) < 1e-12, "mass scales with s^3, length with s");
const csvL = loadCsv(la).split("\n");
assert(csvL[0].startsWith("theta_deg,st_deg,tau_gh_act_nm") && csvL.some((l) => l.startsWith("rated_torque_nm,")) && csvL.some((l) => /not measurements/.test(l)));
// calibration: JS estimator on synchro.py's noisy samples must reproduce synchro.py's estimate
{
  const res = JSON.parse(readFileSync(new URL("../out/calib/calib_result.json", import.meta.url), "utf8"));
  const pts = readFileSync(new URL("../out/calib/calib_data.csv", import.meta.url), "utf8").trim().split("\n").slice(1).map((l) => l.split(",").map(Number));
  const est = estimateRhythm(th, pts.map((p) => p[0]), pts.map((p) => p[1]));
  for (const k of ["stMax", "setting", "floor"]) {
    assert(Math.abs(est[k] - res.estimate[k]) <= 1e-3 * Math.abs(res.estimate[k]), `calibration ${k}: js ${est[k]} vs py ${res.estimate[k]}`);
  }
  // noiseless data recovers the truth
  const truth = { stMax: 55, setting: 22, floor: 0.4 }, stT = synthetic(th, truth.stMax, truth.setting, truth.floor);
  const clean = simulateCalibration(th, stT, { sigma: 0, bias: 0 });
  const e0 = estimateRhythm(th, clean.th, clean.st);
  for (const k of ["stMax", "setting", "floor"]) assert(Math.abs(e0[k] - truth[k]) / truth[k] < 0.01, `noiseless ${k}: ${e0[k]}`);
  // helpers
  const R1 = rng(7), R2 = rng(7); assert.strictEqual(R1.u(), R2.u(), "seeded rng repeats");
  const z = Array.from({ length: 4000 }, rng(3).normal); const mean = z.reduce((a, b) => a + b) / z.length;
  assert(Math.abs(mean) < 0.06 && Math.abs(Math.sqrt(z.reduce((a, b) => a + (b - mean) ** 2, 0) / z.length) - 1) < 0.06, "normal draws ~ N(0,1)");
  assert.strictEqual(interp([0, 10], [0, 5], 4), 2); assert.strictEqual(interp([0, 10], [0, 5], -3), 0); assert.strictEqual(interp([0, 10], [0, 5], 99), 5);
  const nm = nelderMead(([x, y]) => (x - 3) ** 2 + 10 * (y + 1) ** 2, [0, 0], [1, 1]);
  assert(Math.abs(nm.x[0] - 3) < 1e-3 && Math.abs(nm.x[1] + 1) < 1e-3, "nelder-mead finds a quadratic minimum");
  assert(sse([55, 22, 0.4], th, clean.th, clean.st) < 1e-20, "zero residual at the truth on clean data");
  const biased = simulateCalibration(th, stT, { sigma: 0, bias: 1 });
  assert(biased.st.every((v, k) => Math.abs(v - clean.st[k] - 1) < 1e-12), "bias shifts every scapular sample");
  const mc = monteCarlo(th, truth, [0, 2], 6);
  assert(mc.length === 2 && mc[0].stMax < 0.5 && mc[1].stMax > mc[0].stMax, `error grows with noise: ${JSON.stringify(mc)}`);
}
// SVG export: closed outlines at 1:1 mm whose points sit on the pitch radii about each center
{
  const svg = pitchSvg(d);
  const pts = (id) => svg.match(new RegExp(`id="${id}"[^>]* d="([^"]+)"`))[1];
  const coords = (p) => [...p.matchAll(/L (-?[\d.]+) (-?[\d.]+)/g)].map((m) => [+m[1], +m[2]]);
  const sunP = coords(pts("sun-pitch")), plP = coords(pts("planet-pitch"));
  assert(pts("sun-pitch").endsWith("Z") && pts("planet-pitch").endsWith("Z"), "outlines are closed");
  assert(sunP.length === d.rs.length && sunP.every(([x, y], k) => Math.abs(Math.hypot(x, y) - d.rs[k]) < 1e-3), "sun outline radii match");
  assert(plP.every(([x, y], k) => Math.abs(Math.hypot(x - d.a, y) - d.rp[k]) < 1e-3), "planet outline radii about (a,0) match");
  assert(/width="[\d.]+mm"/.test(svg) && svg.includes(`a = ${d.a.toFixed(3)} mm`), "mm units and center distance label");
  assert(Math.abs(Math.hypot(sunP[0][0] - plP[0][0], sunP[0][1] - plP[0][1])) < 1e-3, "curves touch at the 0 deg contact point");
}
console.log("web math matches python; arc", d.arc.toFixed(2), "mm; diagnostics match; auto-suggest", sug);
