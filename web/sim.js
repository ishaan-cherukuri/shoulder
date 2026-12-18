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

function concaveFraction(r, ang) {
  const d1 = gradient(r, ang), d2 = gradient(d1, ang);
  return r.filter((rk, k) => rk * rk + 2 * d1[k] ** 2 - rk * d2[k] < 0).length / r.length;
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
  return { theta, st, gh, i, rs, rp, u, v, a, arc: Ls.at(-1), err, concaveSun: concaveFraction(rs, u), concavePlanet: concaveFraction(rp, v) };
}

export function pitchCsv(r, ang) {
  return "polar_deg,r_mm,x_mm,y_mm\n" + r.map((rk, k) =>
    [(ang[k] * 180) / Math.PI, rk, rk * Math.cos(ang[k]), rk * Math.sin(ang[k])].map((x) => x.toFixed(5)).join(",")).join("\n") + "\n";
}
