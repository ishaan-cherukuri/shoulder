// Same math as synchro.py (kept in step by test.mjs): target rhythm -> planetary pitch curves.
// Sun grounded, carrier = scapula (ST), planet rel. carrier = GH. ratio i = dGH/dST = r_sun / r_planet.
export const N = 721;
export const grid = () => Array.from({ length: N }, (_, k) => (180 * k) / (N - 1));
const rad = (d) => (d * Math.PI) / 180;

export function synthetic(theta, stMax, setting, floor) {
  const shape = theta.map((t) => {
    const x = setting > 0 ? Math.min(Math.max(t / setting, 0), 1) : 1;
    return floor + (1 - floor) * x * x * (3 - 2 * x);
  });
  const st = [0];
  for (let k = 1; k < theta.length; k++) st.push(st[k - 1] + ((shape[k] + shape[k - 1]) / 2) * (theta[k] - theta[k - 1]));
  const s = stMax / st.at(-1);
  return st.map((v) => v * s);
}

export function parseRhythm(text, theta) {
  const rows = text.trim().split(/\r?\n/).slice(1).map((l) => l.split(",").map(Number));
  const th = rows.map((r) => r[0]), st = rows.map((r) => r[1]);
  if (rows.some((r) => r.length < 2 || r.slice(0, 2).some(Number.isNaN))) throw new Error("CSV needs numeric columns theta_deg,st_deg");
  if (th.some((t, k) => k && t <= th[k - 1])) throw new Error("theta_deg must be strictly increasing");
  if (th[0] > theta[0] || th.at(-1) < theta.at(-1)) throw new Error("theta_deg must cover 0..180");
  const interp = (x) => {
    let k = 1;
    while (th[k] < x) k++;
    return st[k - 1] + ((st[k] - st[k - 1]) * (x - th[k - 1])) / (th[k] - th[k - 1]);
  };
  const s0 = interp(theta[0]);
  return theta.map((t) => interp(t) - s0);
}

function gradient(y, x) {
  const n = y.length;
  return y.map((_, k) =>
    k === 0 ? (y[1] - y[0]) / (x[1] - x[0])
    : k === n - 1 ? (y[n - 1] - y[n - 2]) / (x[n - 1] - x[n - 2])
    : (y[k + 1] - y[k - 1]) / (x[k + 1] - x[k - 1]));
}

function arcLength(r, ang) {
  const L = [0];
  for (let k = 1; k < r.length; k++) L.push(L[k - 1] + Math.hypot(r[k] - r[k - 1], ((r[k] + r[k - 1]) / 2) * Math.abs(ang[k] - ang[k - 1])));
  return L;
}

// Signed curvature of a polar curve r(ang); negative = concave. Derivatives are taken on the uniform
// theta grid and chained (d/dang = d/dtheta / (dang/dtheta)) so this matches synchro.py exactly.
export function curvature(r, ang, theta) {
  const dAng = gradient(ang, theta);
  const d1 = gradient(r, theta).map((x, k) => x / dAng[k]);
  const d2 = gradient(d1, theta).map((x, k) => x / dAng[k]);
  return r.map((rk, k) => (rk * rk + 2 * d1[k] ** 2 - rk * d2[k]) / (rk * rk + d1[k] ** 2) ** 1.5);
}

// Contiguous runs of true as [[thetaStart, thetaEnd], ...] in degrees.
export function ranges(mask, theta) {
  const out = [];
  let start = null;
  mask.forEach((m, k) => {
    if (m && start === null) start = k;
    if (start !== null && (!m || k === mask.length - 1)) {
      out.push([theta[start], theta[m ? k : k - 1]]);
      start = null;
    }
  });
  return out;
}

// Share of the curve's arc length where mask is true (each segment weighted by its two endpoints).
export function arcFraction(mask, r, ang) {
  let on = 0, all = 0;
  for (let k = 1; k < r.length; k++) {
    const ds = Math.hypot(r[k] - r[k - 1], ((r[k] + r[k - 1]) / 2) * Math.abs(ang[k] - ang[k - 1]));
    on += (ds * (+mask[k] + +mask[k - 1])) / 2;
    all += ds;
  }
  return on / all;
}

// Per-gear concavity and undercut diagnostics (mirrors synchro.py diagnostics()).
// zEq(theta) = 2*rho/module: local equivalent tooth number from the pitch-curve radius of curvature rho
// (for a circle it equals the tooth count). Undercut risk where zEq < zMin; zMin is an assumption
// (17 for a 20 deg full-depth standard rack). Both active sectors roll the same arc length, so both carry
// arc / (pi * module) teeth.
export function diagnostics(d, module, zMin = 17) {
  const out = {};
  for (const [name, r, ang] of [["sun", d.rs, d.u], ["planet", d.rp, d.v]]) {
    const k = curvature(r, ang, d.theta);
    const zEq = k.map((x) => (x > 0 ? 2 / (x * module) : Infinity));
    const finite = zEq.filter(Number.isFinite);
    out[name] = {
      teeth: d.arc / (Math.PI * module),
      concaveFrac: arcFraction(k.map((x) => x < 0), r, ang),
      concaveRanges: ranges(k.map((x) => x < 0), d.theta),
      zEqMin: finite.length ? Math.min(...finite) : null,
      undercutRanges: ranges(zEq.map((z) => z < zMin), d.theta),
      zEq,
    };
  }
  return out;
}

export const fmtRanges = (rs) => rs.map(([a, b]) => (a === b ? `${a.toFixed(0)}°` : `${a.toFixed(0)}–${b.toFixed(0)}°`)).join(", ");

export function warnings(diag, zMin) {
  const w = [];
  for (const name of ["sun", "planet"]) {
    const g = diag[name], N = name[0].toUpperCase() + name.slice(1);
    if (g.concaveRanges.length) w.push(`${N}: concave over ${(100 * g.concaveFrac).toFixed(0)}% of arc, at elevation ${fmtRanges(g.concaveRanges)}. Check tooth interference in CAD.`);
    if (g.undercutRanges.length) w.push(`${N}: undercut risk, z_eq min ${g.zEqMin.toFixed(1)} < ${zMin} (assumed minimum), at elevation ${fmtRanges(g.undercutRanges)}.`);
  }
  return w;
}

// Sweep center distance (and the early scapular rate when the rhythm is synthetic) for the design closest to
// the current one with no warnings. rhythmFor(floor) returns ST on the grid; pass floors = [current] to hold it.
export function autoSuggest(theta, rhythmFor, { a, floor, module, zMin, floors, aGrid }) {
  aGrid ??= Array.from({ length: 41 }, (_, k) => 20 + 2 * k);
  floors ??= Array.from({ length: 39 }, (_, k) => +(0.05 + 0.025 * k).toFixed(3));
  let best = null;
  for (const f of floors) {
    let st;
    try { st = rhythmFor(f); } catch { continue; }
    for (const ac of aGrid) {
      let dd;
      try { dd = design(theta, st, ac); } catch { continue; }
      if (warnings(diagnostics(dd, module, zMin), zMin).length) continue;
      const score = Math.abs(ac - a) / 80 + Math.abs(f - floor) / 0.95;
      if (!best || score < best.score) best = { a: ac, floor: f, score };
    }
  }
  return best;
}

export function design(theta, st, a, minRadius = 3) {
  const gh = theta.map((t, k) => t - st[k]);
  const rate = gradient(st, theta);
  const bad = rate.findIndex((r) => !(r > 0 && r < 1));
  if (bad >= 0) throw new Error(`scapular rate must stay between 0 and 1 deg/deg (fails at ${theta[bad].toFixed(1)}°)`);
  const i = rate.map((r) => (1 - r) / r);
  const rs = i.map((x) => (a * x) / (1 + x)), rp = rs.map((r) => a - r);
  const rmin = Math.min(...rs, ...rp);
  if (rmin < minRadius) throw new Error(`pitch radius drops to ${rmin.toFixed(2)} mm (< ${minRadius} mm): raise early scapular rate or center distance`);
  const u = st.map(rad), v = gh.map((g) => Math.PI - rad(g));
  const Ls = arcLength(rs, u), Lp = arcLength(rp, v);
  const err = Math.max(...Ls.map((L, k) => Math.abs(L - Lp[k]))) / Ls.at(-1);
  if (err > 1e-3) throw new Error(`pitch curves not conjugate (arc mismatch ${err.toExponential(1)})`);
  return { theta, st, gh, i, rs, rp, u, v, a, arc: Ls.at(-1), err };
}

export function pitchCsv(r, ang) {
  return "polar_deg,r_mm,x_mm,y_mm\n" + r.map((rk, k) =>
    [(ang[k] * 180) / Math.PI, rk, rk * Math.cos(ang[k]), rk * Math.sin(ang[k])].map((x) => x.toFixed(5)).join(",")).join("\n") + "\n";
}
