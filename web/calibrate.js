// Personalization demo: simulate a noisy calibration movement and recover the rhythm parameters
// (scapula at 180, setting phase, early scapular rate) by least squares. Mirrors synchro.py --calibrate.
import { synthetic } from "./sim.js";

export const CAL_DEFAULTS = { rate: 50, duration: 4, sigma: 1, bias: 0, seed: 1 };
export const BOUNDS = { stMax: [10, 120], setting: [0.5, 90], floor: [0.01, 1] };
const KEYS = ["stMax", "setting", "floor"];

// Seeded PRNG (mulberry32) and Box-Muller normal draws, so runs are repeatable.
export function rng(seed) {
  let s = seed >>> 0;
  const u = () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { u, normal: () => Math.sqrt(-2 * Math.log(1 - u())) * Math.cos(2 * Math.PI * u()) };
}

export function interp(xs, ys, x) {
  if (x <= xs[0]) return ys[0];
  if (x >= xs.at(-1)) return ys.at(-1);
  let k = 1;
  while (xs[k] < x) k++;
  return ys[k - 1] + ((ys[k] - ys[k - 1]) * (x - xs[k - 1])) / (xs[k] - xs[k - 1]);
}

// Calibration movement: one smooth raise 0 -> 180 deg over `duration` s (cosine profile, an assumption),
// sampled at `rate` Hz. Both IMU angles get Gaussian noise sigma; the scapular IMU also reads a constant bias.
export function simulateCalibration(theta, st, opts = {}) {
  const o = { ...CAL_DEFAULTS, ...opts }, R = rng(o.seed), n = Math.round(o.rate * o.duration) + 1;
  const th = [], stm = [], thTrue = [], stTrue = [];
  for (let k = 0; k < n; k++) {
    const t = k / o.rate, x = 90 * (1 - Math.cos((Math.PI * t) / o.duration));
    thTrue.push(x); stTrue.push(interp(theta, st, x));
    th.push(x + o.sigma * R.normal());
    stm.push(stTrue[k] + o.bias + o.sigma * R.normal());
  }
  return { th, st: stm, thTrue, stTrue };
}

const clampP = (p) => KEYS.map((k, i) => Math.min(BOUNDS[k][1], Math.max(BOUNDS[k][0], p[i])));

export function sse(p, theta, th, stm) {
  const [stMax, setting, floor] = clampP(p), model = synthetic(theta, stMax, setting, floor);
  let s = 0;
  for (let k = 0; k < th.length; k++) s += (interp(theta, model, th[k]) - stm[k]) ** 2;
  return s;
}

// Plain Nelder-Mead (reflection 1, expansion 2, contraction 0.5, shrink 0.5). Same steps as synchro.py.
export function nelderMead(f, x0, step, maxIter = 800, tol = 1e-10) {
  const n = x0.length;
  let S = [x0.slice(), ...x0.map((_, i) => x0.map((v, j) => (i === j ? v + step[j] : v)))];
  let F = S.map(f), it = 0;
  for (; it < maxIter; it++) {
    const order = F.map((_, i) => i).sort((a, b) => F[a] - F[b]);
    S = order.map((i) => S[i]); F = order.map((i) => F[i]);
    if (F[n] - F[0] <= tol * (1 + Math.abs(F[0]))) break;
    const c = x0.map((_, j) => S.slice(0, n).reduce((s, x) => s + x[j], 0) / n);
    const along = (t) => c.map((cj, j) => cj + t * (S[n][j] - cj));
    const xr = along(-1), fr = f(xr);
    if (fr < F[0]) {
      const xe = along(-2), fe = f(xe);
      [S[n], F[n]] = fe < fr ? [xe, fe] : [xr, fr];
    } else if (fr < F[n - 1]) {
      [S[n], F[n]] = [xr, fr];
    } else {
      const xc = fr < F[n] ? c.map((cj, j) => cj + 0.5 * (xr[j] - cj)) : along(0.5), fc = f(xc);
      if (fc < Math.min(fr, F[n])) [S[n], F[n]] = [xc, fc];
      else for (let i = 1; i <= n; i++) { S[i] = S[i].map((v, j) => S[0][j] + 0.5 * (v - S[0][j])); F[i] = f(S[i]); }
    }
  }
  const b = F.indexOf(Math.min(...F));
  return { x: S[b], f: F[b], iter: it };
}

// Least-squares estimate of {stMax, setting, floor} from calibration samples.
export function estimateRhythm(theta, th, stm, init = { stMax: 60, setting: 30, floor: 0.5 }) {
  const x0 = KEYS.map((k) => init[k]), step = x0.map((v) => 0.2 * v);
  const r = nelderMead((p) => sse(p, theta, th, stm), x0, step);
  const [stMax, setting, floor] = clampP(r.x);
  return { stMax, setting, floor, rms: Math.sqrt(r.f / th.length), iter: r.iter };
}

// Monte Carlo: RMS parameter error (as % of the true value) at each noise level.
export function monteCarlo(theta, truth, sigmas, trials = 50, opts = {}) {
  const st = synthetic(theta, truth.stMax, truth.setting, truth.floor);
  return sigmas.map((sigma) => {
    const acc = { stMax: 0, setting: 0, floor: 0 };
    for (let t = 0; t < trials; t++) {
      const data = simulateCalibration(theta, st, { ...opts, sigma, seed: 1000 + t });
      const est = estimateRhythm(theta, data.th, data.st);
      for (const k of KEYS) acc[k] += ((est[k] - truth[k]) / truth[k]) ** 2;
    }
    return { sigma, ...Object.fromEntries(KEYS.map((k) => [k, 100 * Math.sqrt(acc[k] / trials)])) };
  });
}
