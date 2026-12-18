import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { loadModel, verdicts, loadCsv } from "./load.js";
import { simulateCalibration, estimateRhythm, monteCarlo } from "./calibrate.js";
import { grid, synthetic, parseRhythm, parseRhythmPoints, design, pitchCsv, pitchSvg, validateRhythmMeta, diagnostics, warnings, autoSuggest, fmtRanges } from "./sim.js";

// ---------- rig geometry constants (scene units; humerus ≈ 1.45) ----------
const BASE = -Math.PI / 3; // carrier rest direction: glenoid sits lateral-inferior of the scapular pivot
const L = 0.35;            // scapular pivot (sun center) → glenoid (planet center)
const GEAR_Z = -0.2;       // gears ride just behind the scapula, like a back-mounted brace
const BONE = "#4f8ff0";
const $ = (id) => document.getElementById(id);
const rad = THREE.MathUtils.degToRad;

// shortcut: presets are synthetic illustrations, not patient data; replace with published or sensor rhythms.
const PRESETS = [
  { name: "Typical adult", stMax: 60, setting: 30, floor: 0.35, size: 1.0, note: "Classic ≈2:1 rhythm with a 30° setting phase." },
  { name: "Small frame", stMax: 58, setting: 25, floor: 0.4, size: 0.86, note: "Smaller skeleton, slightly earlier scapular onset." },
  { name: "Long limb", stMax: 62, setting: 35, floor: 0.33, size: 1.15, note: "Larger skeleton, longer setting phase." },
  { name: "Stiff scapula", stMax: 42, setting: 40, floor: 0.3, size: 1.0, note: "Reduced scapular rotation; the GH joint does more of the work." },
  { name: "Scapula-led", stMax: 74, setting: 12, floor: 0.55, size: 0.97, note: "Scapula rotates early and far: ratio nearer 1.4:1." },
];

// ---------- renderer / scene ----------
const canvas = $("scene");
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.setClearColor(0x000000, 0);
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(38, 1, 0.05, 50);
const HOME = { pos: new THREE.Vector3(2.7, 1.7, 5.9), target: new THREE.Vector3(0.25, 0.55, 0) };
camera.position.copy(HOME.pos);
const controls = new OrbitControls(camera, canvas);
controls.target.copy(HOME.target);
controls.enableDamping = true;
controls.minDistance = 1.2;
controls.maxDistance = 9;
controls.autoRotateSpeed = 1.4;

scene.add(new THREE.HemisphereLight(0xdffcff, 0x0b3a40, 1.4));
const key = new THREE.DirectionalLight(0xfff4e0, 2.6);
key.position.set(2.5, 3, 2.5);
const rim = new THREE.DirectionalLight(0x9fe8ff, 1.8);
rim.position.set(-2.5, 1.5, -3);
scene.add(key, rim);

function resize() {
  const w = canvas.clientWidth, h = canvas.clientHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
addEventListener("resize", resize);

// ---------- shard geometry: faceted, jittered, per-face tinted, can shatter along face normals ----------
function rng(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const boneMat = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.42, metalness: 0.08, side: THREE.DoubleSide });
const lineMat = new THREE.LineBasicMaterial({ color: 0xd8f3ff, transparent: true, opacity: 0.45 });
const ghostMat = boneMat.clone(); Object.assign(ghostMat, { transparent: true, opacity: 0.3, depthWrite: false });
const ghostLine = lineMat.clone(); ghostLine.opacity = 0.16;
const shards = [];
const EDGES = [[0, 0, 1], [6, 1, 2], [12, 2, 0]]; // offset into the 18 floats of a triangle's 3 edges

function makeShard(src, color, seed, jitter = 0.012, ghost = false) {
  const rnd = rng(seed);
  const g = src.index ? src.toNonIndexed() : src;
  if (g !== src) src.dispose();
  const pos = g.attributes.position, n = pos.count, tris = n / 3;
  const off = new Map();
  for (let i = 0; i < n; i++) {
    const k = `${pos.getX(i).toFixed(3)},${pos.getY(i).toFixed(3)},${pos.getZ(i).toFixed(3)}`;
    if (!off.has(k)) off.set(k, [0, 0, 0].map(() => (rnd() - 0.5) * jitter)); // shared corners move together: no cracks
    const o = off.get(k);
    pos.setXYZ(i, pos.getX(i) + o[0], pos.getY(i) + o[1], pos.getZ(i) + o[2]);
  }
  g.deleteAttribute("normal");
  g.deleteAttribute("uv");
  g.computeVertexNormals(); // non-indexed → one normal per face: flat facets
  const hsl = {}; new THREE.Color(color).getHSL(hsl);
  const colors = new Float32Array(n * 3), dirs = new Float32Array(tris * 3), c = new THREE.Color();
  const nrm = g.attributes.normal;
  for (let t = 0; t < tris; t++) {
    c.setHSL(hsl.h + (rnd() - 0.5) * 0.035, hsl.s, THREE.MathUtils.clamp(hsl.l + (rnd() - 0.5) * 0.2, 0.15, 0.85));
    for (let v = 0; v < 3; v++) colors.set([c.r, c.g, c.b], (3 * t + v) * 3);
    const f = 0.4 + rnd() * 1.2;
    dirs.set([nrm.getX(3 * t) * f, nrm.getY(3 * t) * f, nrm.getZ(3 * t) * f], 3 * t);
  }
  g.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  const base = pos.array.slice();
  const eg = new THREE.BufferGeometry();
  eg.setAttribute("position", new THREE.BufferAttribute(new Float32Array(tris * 18), 3));
  const group = new THREE.Group();
  group.add(new THREE.Mesh(g, ghost ? ghostMat : boneMat), new THREE.LineSegments(eg, ghost ? ghostLine : lineMat));

  function update(amount) {
    const p = pos.array, e = eg.attributes.position.array;
    for (let t = 0; t < tris; t++) {
      for (let v = 0; v < 3; v++) for (let a = 0; a < 3; a++) p[(3 * t + v) * 3 + a] = base[(3 * t + v) * 3 + a] + dirs[3 * t + a] * amount;
      const A = 9 * t;
      for (const [s, i0, i1] of EDGES) {
        for (let a = 0; a < 3; a++) { e[18 * t + s + a] = p[A + 3 * i0 + a]; e[18 * t + s + 3 + a] = p[A + 3 * i1 + a]; }
      }
    }
    pos.needsUpdate = true;
    eg.attributes.position.needsUpdate = true;
    g.computeBoundingSphere();
    eg.computeBoundingSphere();
  }
  update(0);
  const s = { group, update };
  shards.push(s);
  return s;
}

// ---------- skeleton ----------
function lathe(profile, segs = 7) {
  return new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), segs);
}
function at(geo, x, y, z = 0) { geo.translate(x, y, z); return geo; }

// split every triangle into 4, `levels` times, so big flat faces break into shards
function subdivide(src, levels) {
  let p = (src.index ? src.toNonIndexed() : src).attributes.position.array;
  for (let l = 0; l < levels; l++) {
    const out = [];
    for (let i = 0; i < p.length; i += 9) {
      const [a, b, c] = [0, 3, 6].map((o) => [p[i + o], p[i + o + 1], p[i + o + 2]]);
      const m = (u, v) => u.map((x, k) => (x + v[k]) / 2);
      const ab = m(a, b), bc = m(b, c), ca = m(c, a);
      out.push(...a, ...ab, ...ca, ...ab, ...b, ...bc, ...ca, ...bc, ...c, ...ab, ...bc, ...ca);
    }
    p = out;
  }
  src.dispose();
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(p, 3));
  return g;
}

function buildRig(side, ghost) {
  const anchor = new THREE.Group();
  anchor.position.set(0.62 * side, 0.85, 0);
  const plane = new THREE.Group();
  const carrier = new THREE.Group();
  const glenoid = new THREE.Group();
  glenoid.position.set(L * Math.cos(BASE), L * Math.sin(BASE), 0);
  anchor.add(plane); plane.add(carrier); carrier.add(glenoid);
  const seed = side > 0 ? 1 : 101;
  const add = (parent, geo, s, color = BONE, j) => parent.add(makeShard(geo, color, seed + s, j, ghost).group);

  // humerus, hanging straight down from the glenoid in its rest pose
  add(glenoid, at(lathe([[0.001, 0.0], [0.05, -0.03], [0.06, -0.12], [0.048, -0.24], [0.04, -0.6], [0.043, -1.1], [0.062, -1.3], [0.105, -1.4], [0.07, -1.46], [0.001, -1.47]]), 0.06, 0), 1);
  add(glenoid, at(new THREE.IcosahedronGeometry(0.098, 1), -0.005, -0.02), 2, BONE, 0.008);
  add(glenoid, at(new THREE.IcosahedronGeometry(0.052, 0), 0.12, -0.06), 3);
  add(glenoid, at(new THREE.IcosahedronGeometry(0.06, 0), 0.02, -1.42).scale(1, 0.7, 1), 4);

  // scapula plate in the carrier frame: pivot at origin, glenoid at L∠BASE
  const shape = new THREE.Shape([[0.13, -0.26], [-0.12, 0.05], [-0.31, 0.06], [-0.27, -0.25], [-0.2, -0.72], [-0.05, -0.55], [0.1, -0.36]].map(([x, y]) => new THREE.Vector2(x, y)));
  add(carrier, subdivide(at(new THREE.ExtrudeGeometry(shape, { depth: 0.03, bevelEnabled: false, curveSegments: 1 }), 0, 0, -0.075), 2), 5, BONE, 0.02);
  const spine = new THREE.BoxGeometry(0.44, 0.035, 0.08, 4, 1, 1);
  spine.rotateZ(Math.atan2(0.05, 0.42));
  add(carrier, subdivide(at(spine, -0.08, 0.0, -0.1), 1), 6);
  add(carrier, at(new THREE.BoxGeometry(0.15, 0.03, 0.12, 2, 1, 2), 0.16, 0.04, -0.03), 7);
  const cup = new THREE.CylinderGeometry(0.07, 0.05, 0.05, 7);
  cup.rotateZ(BASE + Math.PI / 2);
  add(carrier, at(cup, L * Math.cos(BASE) * 0.86, L * Math.sin(BASE) * 0.86, 0), 8);
  add(carrier, at(new THREE.BoxGeometry(0.035, 0.035, 0.14), 0.05, -0.12, 0.07), 9);

  // clavicle: static S-curve from AC to sternum
  const clav = new THREE.CatmullRomCurve3([[0.12, 0.05, 0.0], [-0.12, 0.07, 0.14], [-0.38, 0.02, 0.22], [-0.6, -0.01, 0.2], [-0.62 * 1.0 + 0.02, -0.03, 0.22]].map((p) => new THREE.Vector3(...p)));
  add(anchor, new THREE.TubeGeometry(clav, 9, 0.032, 5), 10);

  if (side < 0) anchor.scale.x = -1; // mirror left side
  scene.add(anchor);
  return { anchor, plane, carrier, glenoid, side };
}

// thorax ghost, spine column, turntable
const thorax = new THREE.Group();
{
  const ribs = new THREE.IcosahedronGeometry(1, 2);
  ribs.scale(0.6, 0.86, 0.4).translate(0, 0.12, 0.27);
  thorax.add(new THREE.Mesh(ribs, new THREE.MeshBasicMaterial({ color: 0xbff7f0, transparent: true, opacity: 0.05, depthWrite: false })));
  thorax.add(new THREE.LineSegments(new THREE.EdgesGeometry(ribs, 1), new THREE.LineBasicMaterial({ color: 0xd9fffb, transparent: true, opacity: 0.16 })));
  for (let k = 0; k < 17; k++) {
    const v = new THREE.Mesh(new THREE.IcosahedronGeometry(0.045, 0), ghostMat);
    v.geometry.setAttribute("color", new THREE.BufferAttribute(new Float32Array(v.geometry.attributes.position.count * 3).fill(0.6), 3));
    v.scale.set(1.3, 0.7, 1);
    v.position.set(0, -0.78 + k * 0.12, -0.12);
    thorax.add(v);
  }
  const ring = (r, o) => {
    const m = new THREE.Mesh(new THREE.RingGeometry(r, r + 0.008, 96), new THREE.MeshBasicMaterial({ color: 0xffd24a, transparent: true, opacity: o, side: THREE.DoubleSide }));
    m.rotation.x = -Math.PI / 2; m.position.y = -1.05; return m;
  };
  thorax.add(ring(1.25, 0.45), ring(1.45, 0.18), ring(1.7, 0.08));
  scene.add(thorax);
}

const rigs = [buildRig(1, false), buildRig(-1, true)];
const R = rigs[0];

// ---------- transmission (right side only: that's the device) ----------
const sunMat = new THREE.MeshStandardMaterial({ color: 0xffd24a, metalness: 0.35, roughness: 0.35, flatShading: true, transparent: true, opacity: 0.9 });
const planetMat = new THREE.MeshStandardMaterial({ color: 0xffa94d, metalness: 0.35, roughness: 0.35, flatShading: true, transparent: true, opacity: 0.9 });
const pitchLine = new THREE.LineBasicMaterial({ color: 0xfff6c8 });
const gears = { fixed: new THREE.Group(), carrier: new THREE.Group(), planet: new THREE.Group() };
gears.fixed.position.z = gears.carrier.position.z = gears.planet.position.z = GEAR_Z;
R.plane.add(gears.fixed); R.carrier.add(gears.carrier); R.glenoid.add(gears.planet);
const contact = new THREE.Mesh(new THREE.OctahedronGeometry(0.022), new THREE.MeshBasicMaterial({ color: 0xffffff }));
contact.position.z = 0.02;
gears.fixed.add(contact);
const trail = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineDashedMaterial({ color: 0xffd24a, dashSize: 0.03, gapSize: 0.025, transparent: true, opacity: 0.7 }));
R.plane.add(trail);

function clearGroup(g, keep) {
  for (const ch of [...g.children]) {
    if (ch === keep) continue;
    g.remove(ch);
    ch.traverse((o) => o.geometry?.dispose());
  }
}

function sector(r, ang, k, step = 6) {
  const pts = [new THREE.Vector2(0, 0)];
  for (let i = 0; i < r.length; i += step) pts.push(new THREE.Vector2(k * r[i] * Math.cos(BASE + ang[i]), k * r[i] * Math.sin(BASE + ang[i])));
  const last = r.length - 1;
  pts.push(new THREE.Vector2(k * r[last] * Math.cos(BASE + ang[last]), k * r[last] * Math.sin(BASE + ang[last])));
  return pts;
}

function gearMesh(pts, mat) {
  const geo = new THREE.ExtrudeGeometry(new THREE.Shape(pts), { depth: 0.03, bevelEnabled: false });
  geo.translate(0, 0, -0.015);
  const g = new THREE.Group();
  g.add(new THREE.Mesh(geo, mat));
  const rim = new THREE.BufferGeometry().setFromPoints(pts.slice(1).map((p) => new THREE.Vector3(p.x, p.y, 0.017)));
  g.add(new THREE.Line(rim, pitchLine));
  return g;
}

function axle(len) {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, len, 8), new THREE.MeshStandardMaterial({ color: 0x0b2f38, metalness: 0.6, roughness: 0.3 }));
  m.rotation.x = Math.PI / 2;
  m.position.z = len / 2 - 0.03;
  return m;
}

function buildGears(d) {
  const k = L / d.a;
  clearGroup(gears.fixed, contact); clearGroup(gears.carrier); clearGroup(gears.planet);
  gears.fixed.add(gearMesh(sector(d.rs, d.u, k), sunMat), axle(-GEAR_Z + 0.03));
  gears.planet.add(gearMesh(sector(d.rp, d.v, k), planetMat), axle(-GEAR_Z - 0.05));
  const bar = new THREE.Mesh(new THREE.BoxGeometry(L, 0.03, 0.02), new THREE.MeshStandardMaterial({ color: 0x0b2f38, metalness: 0.5, roughness: 0.35 }));
  bar.position.set((L / 2) * Math.cos(BASE), (L / 2) * Math.sin(BASE), 0.03);
  bar.rotation.z = BASE;
  gears.carrier.add(bar);
  // elbow path over the full range, in the elevation plane
  const tip = new THREE.Vector2(0.06, -1.46), G = new THREE.Vector2(L * Math.cos(BASE), L * Math.sin(BASE)), pts = [];
  for (let i = 0; i < d.theta.length; i += 6) {
    const st = rad(d.st[i]), th = rad(d.theta[i]);
    const g = G.clone().rotateAround(new THREE.Vector2(), st);
    const t = tip.clone().rotateAround(new THREE.Vector2(), th).add(g);
    pts.push(new THREE.Vector3(t.x, t.y, 0));
  }
  trail.geometry.dispose();
  trail.geometry = new THREE.BufferGeometry().setFromPoints(pts);
  trail.computeLineDistances();
}

// ---------- state ----------
const theta = grid();
let d = null, diag = null, csvSt = null, playing = false, dir = 1, presetIdx = 0, shuffles = 0;

function presetChips() {
  $("presets").innerHTML = PRESETS.map((p, i) => `<button class="chip" data-i="${i}" aria-pressed="false">${p.name}</button>`).join("");
  $("presets").addEventListener("click", (e) => {
    const i = e.target.dataset?.i;
    if (i !== undefined) applyPreset(PRESETS[+i], +i);
  });
}

function applyPreset(p, i) {
  presetIdx = i;
  for (const [id, v] of [["stMax", p.stMax], ["setting", p.setting], ["floor", p.floor], ["size", p.size]]) $(id).value = v;
  document.querySelectorAll("#presets .chip").forEach((b) => b.setAttribute("aria-pressed", String(+b.dataset.i === i)));
  $("subjectNote").textContent = p.note;
  recompute();
}

function shuffle() {
  const r = Math.random, s = theta;
  for (let tries = 0; tries < 30; tries++) {
    const p = { stMax: Math.round(42 + r() * 32), setting: Math.round(8 + r() * 40), floor: +(0.25 + r() * 0.4).toFixed(2), size: +(0.84 + r() * 0.32).toFixed(2) };
    try { design(s, synthetic(s, p.stMax, p.setting, p.floor), +$("dist").value, minR()); } catch { continue; }
    shuffles++;
    applyPreset({ ...p, note: `Shuffled subject #${shuffles}: ${((180 - p.stMax) / p.stMax).toFixed(2)}:1 overall rhythm, ${p.setting}° setting phase.` }, -1);
    return;
  }
}

function recompute() {
  $("stMaxV").value = `${$("stMax").value}°`;
  $("settingV").value = `${$("setting").value}°`;
  $("floorV").value = (+$("floor").value).toFixed(2);
  $("sizeV").value = `×${(+$("size").value).toFixed(2)}`;
  $("planeAngV").value = `${$("planeAng").value}°`;
  $("distV").value = `${$("dist").value} mm`;
  $("modV").value = (+$("mod").value).toFixed(1);
  for (const r of rigs) {
    const s = +$("size").value;
    r.anchor.scale.set(s * r.side, s, s);
    r.plane.rotation.y = -rad(+$("planeAng").value);
  }
  const st = csvSt ?? synthetic(theta, +$("stMax").value, +$("setting").value, +$("floor").value);
  try {
    d = design(theta, st, +$("dist").value, minR());
    diag = diagnostics(d, +$("mod").value, zMin());
    $("msg").innerHTML = warnings(diag, zMin()).map((s) => `<p class="warn">${s}</p>`).join("");
    buildGears(d);
  } catch (e) {
    d = null; diag = null;
    $("msg").innerHTML = `<p class="err">${e.message}</p>`;
  }
  stats();
  loadPanel();
  pose();
}

// ---------- Load tab: one coupled actuator vs two independent ones ----------
let loadRes = null;
const loadParams = () => ({ m0: +$("lM0").value, l0: +$("lL0").value, eta: +$("lEta").value, speed: +$("lSpeed").value,
  density: +$("lDens").value, phi0: +$("lPhi").value, shaft: $("lShaft").value, scale: +$("size").value });
function loadPanel() {
  if (!d) { loadRes = null; $("loadTable").innerHTML = ""; $("loadVerdict").innerHTML = ""; return; }
  const p = loadParams();
  if (![p.m0, p.l0, p.eta, p.speed, p.density].every((x) => x > 0) || p.eta > 1) {
    $("loadVerdict").innerHTML = `<li class="lose">Enter positive values (efficiency between 0 and 1).</li>`; return;
  }
  loadRes = loadModel(d, p);
  const s = loadRes.single, b = loadRes.baseline;
  $("loadScaled").textContent = `At body scale ×${p.scale.toFixed(2)}: arm mass ${loadRes.m.toFixed(2)} kg, COM ${(loadRes.l * 100).toFixed(1)} cm (mass ∝ scale³, length ∝ scale). Single-actuator torque is referred to the ${p.shaft === "arm" ? "arm/planet" : "carrier"} shaft.`;
  const row = (k, x, y, f = 2) => `<tr><td>${k}</td><td>${typeof x === "number" ? x.toFixed(f) : x}</td><td>${typeof y === "number" ? y.toFixed(f) : y}</td></tr>`;
  $("loadTable").innerHTML = `<tr><th>Metric</th><th>Single</th><th>Two actuators</th></tr>` +
    row("Actuators", "1", "2 (GH + ST)") +
    row("Rated torque (Nm)", s.ratedTorque, `${b.ratedTorque.toFixed(2)} (${b.ratedGH.toFixed(1)} + ${b.ratedST.toFixed(1)})`) +
    row("Peak mech. power (W)", s.peakPower, b.peakPower) +
    row("Installed power (W)", s.installedPower, b.installedPower) +
    row("Actuator mass (kg)", s.mass, b.mass);
  $("loadVerdict").innerHTML = verdicts(loadRes).map((v) => `<li class="${v.win === false ? "lose" : v.win ? "win" : ""}">${v.text}</li>`).join("");
  loadChart();
}
function loadChart() {
  const cv = $("loadChart"), ctx = cv.getContext("2d"), W = cv.width, H = cv.height;
  ctx.clearRect(0, 0, W, H);
  if (!loadRes) return;
  const series = [[loadRes.tauIn, "#ffd24a", "single (input)"], [loadRes.tauGH, "#eafcfa", "GH actuator"], [loadRes.tauST, "#4f8ff0", "ST actuator"]];
  const all = series.flatMap(([ys]) => ys), ymax = Math.max(...all, 1e-9), ymin = Math.min(0, ...all);
  const L0 = 56, R0 = W - 14, T = 34, B = H - 34, X = (t) => L0 + ((R0 - L0) * t) / 180, Y = (v) => B - ((B - T) * (v - ymin)) / (ymax - ymin);
  ctx.font = "17px IBM Plex Mono, monospace";
  ctx.strokeStyle = "rgba(234,252,250,.12)"; ctx.lineWidth = 1.5;
  for (const v of [ymin, (ymin + ymax) / 2, ymax]) { ctx.beginPath(); ctx.moveTo(L0, Y(v)); ctx.lineTo(R0, Y(v)); ctx.stroke(); ctx.fillStyle = "rgba(234,252,250,.55)"; ctx.fillText(v.toFixed(0), 4, Y(v) + 6); }
  series.forEach(([ys, col, name], n) => {
    ctx.strokeStyle = col; ctx.lineWidth = 3; ctx.beginPath();
    ys.forEach((v, k) => ctx[k ? "lineTo" : "moveTo"](X(loadRes.theta[k]), Y(v)));
    ctx.stroke(); ctx.fillStyle = col; ctx.fillText(name, L0 + 4 + n * 165, 22);
  });
  const x = X(+$("elev").value);
  ctx.strokeStyle = "#fff"; ctx.setLineDash([6, 6]); ctx.beginPath(); ctx.moveTo(x, T); ctx.lineTo(x, B); ctx.stroke(); ctx.setLineDash([]);
  ctx.fillStyle = "rgba(234,252,250,.55)"; ctx.fillText("torque (Nm) vs arm elevation 0 → 180°", L0, H - 8);
}

function stats() {
  if (!d) { $("stats").innerHTML = ""; return; }
  const mn = (a) => Math.min(...a), mx = (a) => Math.max(...a), m = +$("mod").value;
  $("stats").innerHTML = [
    ["Overall GH : ST", `${(d.gh.at(-1) / d.st.at(-1)).toFixed(2)} : 1`],
    ["Local ratio", `${mn(d.i).toFixed(2)} – ${mx(d.i).toFixed(2)}`],
    ["Sun radius", `${mn(d.rs).toFixed(1)} – ${mx(d.rs).toFixed(1)} mm`],
    ["Planet radius", `${mn(d.rp).toFixed(1)} – ${mx(d.rp).toFixed(1)} mm`],
    ["Sun sector", `${d.st.at(-1).toFixed(1)}°`],
    ["Planet sector", `${d.gh.at(-1).toFixed(1)}°`],
    ["Pitch arc (both sectors)", `${d.arc.toFixed(1)} mm`],
    [`Sun teeth @ m${m.toFixed(1)}`, `${diag.sun.teeth.toFixed(1)}`],
    [`Planet teeth @ m${m.toFixed(1)}`, `${diag.planet.teeth.toFixed(1)}`],
    ["Sun concave", diag.sun.concaveRanges.length ? `${(100 * diag.sun.concaveFrac).toFixed(0)}% · ${fmtRanges(diag.sun.concaveRanges)}` : "none"],
    ["Planet concave", diag.planet.concaveRanges.length ? `${(100 * diag.planet.concaveFrac).toFixed(0)}% · ${fmtRanges(diag.planet.concaveRanges)}` : "none"],
    ["Sun min z_eq", diag.sun.zEqMin?.toFixed(1) ?? "—"],
    ["Planet min z_eq", diag.planet.zEqMin?.toFixed(1) ?? "—"],
    ["Conjugacy", `✓ ${d.err.toExponential(1)}`],
  ].map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("");
}

function sample(arr, t) {
  const x = (t / 180) * (arr.length - 1), k = Math.min(Math.floor(x), arr.length - 2);
  return arr[k] + (arr[k + 1] - arr[k]) * (x - k);
}

function pose() {
  const t = +$("elev").value;
  $("rTheta").textContent = `${t.toFixed(1)}°`;
  if (!d) { $("rSt").textContent = $("rGh").textContent = $("rI").textContent = "—"; chart(); return; }
  const st = sample(d.st, t), gh = sample(d.gh, t), i = sample(d.i, t), rs = sample(d.rs, t);
  for (const r of rigs) { r.carrier.rotation.z = rad(st); r.glenoid.rotation.z = rad(gh); }
  const k = L / d.a;
  contact.position.set(k * rs * Math.cos(BASE + rad(st)), k * rs * Math.sin(BASE + rad(st)), 0.02);
  $("rSt").textContent = `${st.toFixed(1)}°`;
  $("rGh").textContent = `${gh.toFixed(1)}°`;
  $("rI").textContent = i.toFixed(2);
  chart();
  if (!$("tab-load").hidden) loadChart();
}

function chart() {
  const cv = $("chart"), ctx = cv.getContext("2d"), W = cv.width, H = cv.height;
  ctx.clearRect(0, 0, W, H);
  if (!d) return;
  const L0 = 46, R0 = W - 14, X = (t) => L0 + ((R0 - L0) * t) / 180;
  const plots = [
    { y0: 18, h: H / 2 - 40, ymax: Math.max(...d.gh), unit: "°", s: [[d.st, "#4f8ff0", "scapula ST"], [d.gh, "#eafcfa", "GH"]] },
    { y0: H / 2 + 14, h: H / 2 - 64, ymax: d.a, unit: "mm", s: [[d.rs, "#ffd24a", "sun r"], [d.rp, "#ffa94d", "planet r"]] },
  ];
  ctx.font = "20px IBM Plex Mono, monospace";
  // shade concave (hatched) and undercut (solid) elevation ranges in the radius plot
  const rp = plots[1];
  for (const [g, col] of [["sun", "255,210,74"], ["planet", "255,169,77"]]) {
    for (const [a, b] of diag[g].undercutRanges) { ctx.fillStyle = "rgba(255,120,100,.2)"; ctx.fillRect(X(a), rp.y0, Math.max(2, X(b) - X(a)), rp.h); }
    for (const [a, b] of diag[g].concaveRanges) {
      ctx.fillStyle = `rgba(${col},.18)`; ctx.fillRect(X(a), rp.y0, Math.max(2, X(b) - X(a)), rp.h);
      ctx.save(); ctx.beginPath(); ctx.rect(X(a), rp.y0, X(b) - X(a), rp.h); ctx.clip();
      ctx.strokeStyle = `rgba(${col},.75)`; ctx.lineWidth = 1.5;
      for (let x = X(a) - rp.h; x < X(b); x += 10) { ctx.beginPath(); ctx.moveTo(x, rp.y0 + rp.h); ctx.lineTo(x + rp.h, rp.y0); ctx.stroke(); }
      ctx.restore();
    }
  }
  for (const p of plots) {
    const Y = (v) => p.y0 + p.h - (p.h * v) / p.ymax;
    ctx.strokeStyle = "rgba(234,252,250,.12)"; ctx.lineWidth = 1.5;
    for (const f of [0, 0.5, 1]) { ctx.beginPath(); ctx.moveTo(L0, p.y0 + p.h * f); ctx.lineTo(R0, p.y0 + p.h * f); ctx.stroke(); }
    ctx.fillStyle = "rgba(234,252,250,.55)";
    ctx.fillText(`${p.ymax.toFixed(0)}`, 4, p.y0 + 7); ctx.fillText(p.unit, 4, p.y0 + p.h);
    p.s.forEach(([ys, col, name], n) => {
      ctx.strokeStyle = col; ctx.lineWidth = 3.5; ctx.beginPath();
      ys.forEach((v, k) => ctx[k ? "lineTo" : "moveTo"](X(theta[k]), Y(v)));
      ctx.stroke();
      ctx.fillStyle = col; ctx.fillText(name, L0 + 10 + n * 190, p.y0 + 24);
    });
  }
  const x = X(+$("elev").value);
  ctx.strokeStyle = "#ffffff"; ctx.lineWidth = 2; ctx.setLineDash([6, 6]);
  ctx.beginPath(); ctx.moveTo(x, 10); ctx.lineTo(x, H - 26); ctx.stroke(); ctx.setLineDash([]);
  ctx.fillStyle = "rgba(234,252,250,.55)"; ctx.fillText("arm elevation 0 → 180°", L0, H - 4);
  ctx.font = "17px IBM Plex Mono, monospace";
  ctx.fillStyle = "rgba(234,252,250,.75)"; ctx.fillText("▨ concave", W - 250, rp.y0 + rp.h + 20);
  ctx.fillStyle = "rgba(255,140,120,.95)"; ctx.fillText("■ undercut", W - 130, rp.y0 + rp.h + 20);
}

// ---------- wiring ----------
presetChips();
const zMin = () => Math.max(1, +$("zMin").value || 17);
const minR = () => Math.max(0.1, +$("minR").value || 3);
$("suggestOut").textContent = "";
$("suggest").addEventListener("click", () => {
  $("suggestOut").textContent = "Searching…";
  setTimeout(() => {
    const synth = !csvSt, a = +$("dist").value, floor = +$("floor").value;
    const rhythmFor = (f) => (synth ? synthetic(theta, +$("stMax").value, +$("setting").value, f) : csvSt);
    const best = autoSuggest(theta, rhythmFor, { a, floor, module: +$("mod").value, zMin: zMin(), minRadius: minR(), floors: synth ? undefined : [floor] });
    const scope = synth ? "center distance 20–100 mm × early scapular rate 0.05–1.00" : "center distance 20–100 mm (rhythm from file, held fixed)";
    if (!best) { $("suggestOut").textContent = `No warning-free design found over ${scope}.`; return; }
    const changes = [best.a !== a && `center distance ${a} → ${best.a} mm`, synth && best.floor !== floor && `early scapular rate ${floor.toFixed(2)} → ${best.floor.toFixed(2)}`].filter(Boolean);
    const note = synth && best.floor >= 1 ? " Note: rate 1.00 removes the setting phase entirely (constant ratio, circular gears)." : "";
    $("suggestOut").innerHTML = `Smallest change that clears all warnings (searched ${scope}): ${changes.join(", ") || "none needed"}.${note} <button class="chip" id="applySuggest">Apply</button>`;
    $("applySuggest").onclick = () => { $("dist").value = best.a; if (synth) $("floor").value = best.floor; recompute(); };
  }, 20);
});
$("zMin").addEventListener("input", recompute);
$("minR").addEventListener("input", recompute);
for (const id of ["lM0", "lL0", "lEta", "lSpeed", "lDens", "lPhi", "lShaft"]) $(id).addEventListener("input", loadPanel);
$("dlLoad").addEventListener("click", () => loadRes && download("load_comparison.csv", loadCsv(loadRes)));
// ---------- Calibrate tab ----------
let calRes = null, mcRes = null;
function plotLines(cv, series, { xmax = 180, ylabel = "", points = null, xlabel = "arm elevation 0 → 180°" } = {}) {
  const ctx = cv.getContext("2d"), W = cv.width, H = cv.height;
  ctx.clearRect(0, 0, W, H);
  const ys = series.flatMap((s) => s.y).concat(points ? points.y : []);
  const ymin = Math.min(0, ...ys), ymax = Math.max(...ys, 1e-9);
  const L0 = 56, R0 = W - 14, T = 34, B = H - 34, X = (x) => L0 + ((R0 - L0) * x) / xmax, Y = (v) => B - ((B - T) * (v - ymin)) / (ymax - ymin);
  ctx.font = "17px IBM Plex Mono, monospace"; ctx.strokeStyle = "rgba(234,252,250,.12)"; ctx.lineWidth = 1.5;
  for (const v of [ymin, (ymin + ymax) / 2, ymax]) { ctx.beginPath(); ctx.moveTo(L0, Y(v)); ctx.lineTo(R0, Y(v)); ctx.stroke(); ctx.fillStyle = "rgba(234,252,250,.55)"; ctx.fillText(v.toFixed(v < 10 ? 1 : 0), 4, Y(v) + 6); }
  if (points) { ctx.fillStyle = "rgba(234,252,250,.45)"; points.x.forEach((x, k) => ctx.fillRect(X(x) - 2, Y(points.y[k]) - 2, 4, 4)); }
  series.forEach((s, n) => {
    ctx.strokeStyle = s.color; ctx.lineWidth = 3; ctx.setLineDash(s.dash ? [10, 7] : []); ctx.beginPath();
    s.y.forEach((v, k) => ctx[k ? "lineTo" : "moveTo"](X(s.x[k]), Y(v))); ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle = s.color; ctx.fillText(s.name, L0 + 4 + n * 150, 22);
  });
  ctx.fillStyle = "rgba(234,252,250,.55)"; ctx.fillText(`${ylabel} vs ${xlabel}`, L0, H - 8);
}
const calOpts = () => ({ rate: +$("cRate").value, duration: +$("cDur").value, sigma: +$("cSigma").value, bias: +$("cBias").value, seed: Math.round(+$("cSeed").value) });
function runCalibration() {
  if (!d) return;
  const o = calOpts();
  if (!(o.rate > 0 && o.duration > 0 && o.sigma >= 0)) { $("calDesign").textContent = "Enter a positive rate and duration and a non-negative noise level."; return; }
  const truth = csvSt ? null : { stMax: +$("stMax").value, setting: +$("setting").value, floor: +$("floor").value };
  const data = simulateCalibration(theta, d.st, o), est = estimateRhythm(theta, data.th, data.st);
  calRes = { truth, est, data };
  const fit = synthetic(theta, est.stMax, est.setting, est.floor);
  plotLines($("calChart"), [{ x: theta, y: d.st, color: "#eafcfa", name: "true ST" }, { x: theta, y: fit, color: "#ffd24a", name: "fitted ST", dash: true }],
    { ylabel: "scapula ST (deg)", points: { x: data.th, y: data.st } });
  const row = (k, lab, f) => `<tr><td>${lab}</td><td>${truth ? truth[k].toFixed(f) : "n/a (file)"}</td><td>${est[k].toFixed(f)}</td><td>${truth ? `${(100 * (est[k] - truth[k]) / truth[k]).toFixed(1)}%` : "—"}</td></tr>`;
  $("calTable").innerHTML = `<tr><th>Parameter</th><th>True</th><th>Estimated</th><th>Error</th></tr>` +
    row("stMax", "Scapula at 180° (deg)", 2) + row("setting", "Setting phase (deg)", 2) + row("floor", "Early scapular rate", 3);
  let msg = `${data.th.length} samples, fit RMS ${est.rms.toFixed(2)}° (${est.iter} iterations). `;
  try {
    const de = design(theta, fit, d.a, minR()), dr = (x, y) => Math.max(...x.map((v, k) => Math.abs(v - y[k])));
    msg += `Gears built from the estimate: max pitch-radius difference vs the true design ${dr(de.rs, d.rs).toFixed(2)} mm (sun), ${dr(de.rp, d.rp).toFixed(2)} mm (planet); overall ratio ${(de.gh.at(-1) / de.st.at(-1)).toFixed(2)}:1 vs ${(d.gh.at(-1) / d.st.at(-1)).toFixed(2)}:1.`;
  } catch (e) { msg += `Gears from the estimate cannot be built: ${e.message}`; }
  if (o.bias) msg += " The bias is not a model parameter, so it shows up as systematic parameter error.";
  if (!truth) msg += " The loaded file rhythm has no true parameter values; the estimate is the closest synthetic-model fit.";
  $("calDesign").textContent = msg;
  $("calApply").disabled = false;
}
$("calRun").addEventListener("click", runCalibration);
$("calApply").addEventListener("click", () => {
  if (!calRes) return;
  if (csvSt) $("synth").click();
  for (const k of ["stMax", "setting", "floor"]) $(k).value = calRes.est[k];
  $("subjectNote").textContent = "Rhythm from the calibration estimate.";
  document.querySelectorAll("#presets .chip").forEach((b) => b.setAttribute("aria-pressed", "false"));
  recompute();
});
$("mcRun").addEventListener("click", () => {
  if (csvSt) { $("mcStatus").textContent = "Monte Carlo needs a synthetic subject with known true parameters. Switch back to synthetic rhythm."; return; }
  const truth = { stMax: +$("stMax").value, setting: +$("setting").value, floor: +$("floor").value }, sigmas = [0, 0.5, 1, 2, 3, 5], out = [];
  const opts = { rate: +$("cRate").value, duration: +$("cDur").value, bias: +$("cBias").value };
  $("mcRun").disabled = true;
  const step = (i) => {
    if (i === sigmas.length) {
      mcRes = out; $("mcRun").disabled = false;
      $("mcStatus").textContent = `RMS error over 50 seeded trials per noise level (bias ${opts.bias}°). Seeds 1000–1049.`;
      const x = out.map((r) => r.sigma);
      plotLines($("mcChart"), [{ x, y: out.map((r) => r.stMax), color: "#4f8ff0", name: "scapula@180" }, { x, y: out.map((r) => r.setting), color: "#eafcfa", name: "setting" }, { x, y: out.map((r) => r.floor), color: "#ffd24a", name: "early rate" }],
        { xmax: 5, ylabel: "RMS error (% of true)", xlabel: "noise σ 0 → 5°" });
      return;
    }
    $("mcStatus").textContent = `Running noise σ = ${sigmas[i]}° (${i + 1}/${sigmas.length})…`;
    setTimeout(() => { out.push(...monteCarlo(theta, truth, [sigmas[i]], 50, opts)); step(i + 1); }, 10);
  };
  step(0);
});
for (const id of ["cRate", "cDur", "cSigma", "cBias", "cSeed"]) $(id).addEventListener("change", () => calRes && runCalibration());

function selectTab(id) {
  for (const t of document.querySelectorAll(".tabs [role=tab]")) {
    const on = t.id === id;
    t.setAttribute("aria-selected", String(on));
    $(t.getAttribute("aria-controls")).hidden = !on;
  }
}
for (const t of document.querySelectorAll(".tabs [role=tab]")) t.addEventListener("click", () => selectTab(t.id));
$("fitDeg").addEventListener("input", () => rhythmText && useRhythm());
for (const id of ["stMax", "setting", "floor", "size", "planeAng", "dist", "mod"]) $(id).addEventListener("input", () => {
  if (["stMax", "setting", "floor", "size"].includes(id)) {
    document.querySelectorAll("#presets .chip").forEach((b) => b.setAttribute("aria-pressed", "false"));
    $("subjectNote").textContent = "Custom subject.";
  }
  recompute();
});
$("shuffle").addEventListener("click", shuffle);
$("elev").addEventListener("input", pose);
$("play").addEventListener("click", () => {
  playing = !playing;
  $("play").textContent = playing ? "❚❚" : "▶";
  $("play").setAttribute("aria-label", playing ? "Pause" : "Play");
});
$("spin").addEventListener("change", (e) => (controls.autoRotate = e.target.checked));
$("showGears").addEventListener("change", (e) => {
  for (const g of Object.values(gears)) g.visible = e.target.checked;
  trail.visible = e.target.checked;
});
let shatter = 0;
$("explode").addEventListener("input", (e) => { shatter = +e.target.value; for (const s of shards) s.update(shatter); });
$("resetView").addEventListener("click", () => homeView());
// ---------- presentation mode (?present=1, P to toggle, G to switch views, Esc to exit) ----------
let presenting = false, inGearView = false;
function setPresent(on) {
  presenting = on;
  $("present").checked = on;
  document.body.classList.toggle("present", on);
  if (on && !playing) $("play").click();
  if (!on && playing) $("play").click();
  requestAnimationFrame(resize);
}
$("present").addEventListener("change", (e) => setPresent(e.target.checked));
function homeView() { camera.position.copy(HOME.pos); controls.target.copy(HOME.target); inGearView = false; }
addEventListener("keydown", (e) => {
  if (e.target.closest?.("input, select, textarea") || e.metaKey || e.ctrlKey || e.altKey) return;
  const k = e.key.toLowerCase();
  if (k === "g") inGearView ? homeView() : gearView();
  else if (k === "p") setPresent(!presenting);
  else if (k === "escape" && presenting) setPresent(false);
});
function gearView() {
  inGearView = true;
  const c = R.anchor.localToWorld(new THREE.Vector3(0, -0.1, GEAR_Z));
  controls.target.copy(c);
  camera.position.copy(c).add(new THREE.Vector3(0.8, 0.45, -2.1));
}
$("gearView").addEventListener("click", gearView);
// a rhythm from a file replaces the synthetic sliders until "back to synthetic"
let rhythmText = null, rhythmLabel = "", rhythmMeta = null;
function useRhythm() {
  const fit = parseRhythm(rhythmText, theta, +$("fitDeg").value || 5), meta = rhythmMeta;
  csvSt = fit.st;
  $("synth").hidden = false;
  $("fitRow").hidden = false;
  document.querySelectorAll("#presets .chip").forEach((b) => b.setAttribute("aria-pressed", "false"));
  for (const id of ["stMax", "setting", "floor"]) $(id).disabled = true;
  $("subjectNote").textContent = `${rhythmLabel} Smoothed with a degree-${fit.degree} least-squares fit, residual RMS ${fit.rms.toFixed(2)}°.`;
  const esc = (x) => String(x).replace(/[&<>"]/g, (ch) => `&#${ch.charCodeAt(0)};`);
  $("citation").hidden = !meta;
  if (meta) $("citation").innerHTML = (meta.synthetic ? `<span class="synthetic">SYNTHETIC EXAMPLE, not published data.</span><br>` : "") +
    `<b>${esc(meta.title)}</b><br>${esc(meta.citation)}<br>Population: ${esc(meta.population)} · Plane: ${esc(meta.plane)} · Method: ${esc(meta.method)}`;
  recompute();
}
$("csv").addEventListener("change", async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  try { rhythmText = await f.text(); parseRhythmPoints(rhythmText); }
  catch (err) { $("msg").innerHTML = `<p class="err">${f.name}: ${err.message}</p>`; return; }
  $("published").value = "";
  rhythmLabel = `Rhythm loaded from ${f.name} (no citation metadata).`; rhythmMeta = null;
  useRhythm();
});
const rhythmUrl = (name) => new URL(`rhythms/${name}`, document.baseURI);
fetch(rhythmUrl("index.json")).then((r) => r.json()).then((list) => {
  for (const e of list) $("published").add(new Option(e.id, JSON.stringify(e)));
  const want = new URLSearchParams(location.search).get("rhythm"), i = list.findIndex((e) => e.id === want);
  if (i >= 0) { $("published").selectedIndex = i + 1; $("published").dispatchEvent(new Event("change")); }
}).catch(() => $("published").add(new Option("(rhythms/index.json not found)", "", false, false)));
$("published").addEventListener("change", async (e) => {
  if (!e.target.value) { $("synth").click(); return; }
  const entry = JSON.parse(e.target.value);
  try {
    const [csv, meta] = await Promise.all([fetch(rhythmUrl(entry.csv)).then((r) => r.text()), fetch(rhythmUrl(entry.meta)).then((r) => r.json())]);
    const missing = validateRhythmMeta(meta);
    if (missing.length) throw new Error(`metadata missing: ${missing.join(", ")}`);
    e.target.selectedOptions[0].textContent = meta.title;
    parseRhythmPoints(csv);
    rhythmText = csv; rhythmLabel = `Rhythm: ${meta.title}.`; rhythmMeta = meta;
    useRhythm();
  } catch (err) {
    $("msg").innerHTML = `<p class="err">${entry.id}: ${err.message}</p>`;
  }
});
$("synth").addEventListener("click", () => {
  csvSt = null; rhythmText = null; $("synth").hidden = true; $("fitRow").hidden = true; $("csv").value = ""; $("published").value = ""; $("citation").hidden = true;
  for (const id of ["stMax", "setting", "floor"]) $(id).disabled = false;
  applyPreset(PRESETS[0], 0);
});
function download(name, text, type = "text/csv") {
  const url = URL.createObjectURL(new Blob([text], { type }));
  Object.assign(document.createElement("a"), { href: url, download: name }).click();
  URL.revokeObjectURL(url);
}
$("dlSun").addEventListener("click", () => d && download("sun_pitch.csv", pitchCsv(d.rs, d.u)));
$("dlPlanet").addEventListener("click", () => d && download("planet_pitch.csv", pitchCsv(d.rp, d.v)));
$("dlSvg").addEventListener("click", () => d && download("pitch_curves.svg", pitchSvg(d), "image/svg+xml"));

// ---------- loop ----------
resize();
const q = new URLSearchParams(location.search);
applyPreset(PRESETS[+q.get("preset") || 0], +q.get("preset") || 0);
if (q.has("elev")) { $("elev").value = q.get("elev"); pose(); }
if (q.has("shatter")) { $("explode").value = q.get("shatter"); shatter = +q.get("shatter"); }
if (q.get("play") === "1") $("play").click();
if (q.get("view") === "gears") gearView();
if (q.get("present") === "1") setPresent(true);
if (q.get("tab")) selectTab(`t-${q.get("tab")}`);
if (q.get("tab") === "cal") { runCalibration(); if (q.get("mc") === "1") $("mcRun").click(); }
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
const timer = new THREE.Timer();
timer.connect(document);
let intro = reduced ? 1 : 0; // shards fly in from scattered on load

renderer.setAnimationLoop(() => {
  timer.update();
  const dt = timer.getDelta();
  if (intro < 1) {
    intro = Math.min(1, intro + dt / 1.8);
    const e = 1 - (1 - intro) ** 3;
    for (const s of shards) s.update(shatter + (1 - e) * 0.9);
  }
  if (playing && d) {
    let t = +$("elev").value + dir * Math.max(1, +$("speed").value || 50) * dt;
    if (presenting) { dir = 1; if (t >= 180) t = 0; } // presentation: 0 → 180 on loop
    else if (t >= 180 || t <= 0) { dir = -dir; t = THREE.MathUtils.clamp(t, 0, 180); }
    $("elev").value = t;
    pose();
  }
  controls.update(dt);
  renderer.render(scene, camera);
});
