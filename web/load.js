/*
Quasi-static actuator load model: one coupled actuator vs two independent actuators.

Kinematics (from sim.js design): theta = arm elevation, ST(theta) = scapular (carrier) rotation,
GH = theta - ST. The GH joint is the planet center, which sits a = center distance from the sun
center (scapular pivot) in direction phi0 + ST. phi0 is the carrier rest direction (assumption).

Arm (one rigid segment): mass m = m0 * s^3, center-of-mass distance from the GH joint l = l0 * s,
s = body scale. m0, l0 are assumptions. Scapula mass and all inertia are ignored (quasi-static).

  x_com(theta) = a cos(phi0 + ST) + l sin(theta)            horizontal COM offset from the pivot [m]
  y_com(theta) = a sin(phi0 + ST) - l cos(theta)            COM height above the pivot [m]
  tau_GH(theta) = m g l sin(theta)                          gravity torque about the GH joint [Nm]
  tau_ST(theta) = m g x_com(theta)                          gravity torque about the scapular pivot [Nm]
  dV/dtheta = m g dy_com/dtheta = tau_ST ST' + tau_GH GH'   virtual work (ST' = dST/dtheta, GH' = 1 - ST')

Single coupled actuator driving shaft q_in (carrier: dq/dtheta = ST'; arm/planet: dq/dtheta = 1):
  tau_in = (dV/dtheta) / (dq/dtheta) / eta
Two independent actuators (baseline), each behind its own drivetrain of the same efficiency:
  tau_GH,act = tau_GH / eta,  tau_ST,act = tau_ST / eta
Power at elevation speed omega [rad/s], lifting:
  P_GH = tau_GH GH' omega / eta,  P_ST = tau_ST ST' omega / eta,  P_single = dV/dtheta omega / eta = P_GH + P_ST
Sizing: each actuator is rated for its own peak |torque| and peak power; mass = rated torque / torque density.

Consequences worth stating plainly: instantaneous mechanical power is identical in both designs (same arm,
same motion). The coupled design can only save installed capacity, because max(P_GH + P_ST) <= max P_GH + max P_ST.
Its rated torque depends on which shaft it drives and can exceed the baseline total.
*/
export const G = 9.81;
export const LOAD_DEFAULTS = { m0: 3.5, l0: 0.3, eta: 0.9, speed: 30, density: 10, phi0: -60, shaft: "arm" };

const rad = (x) => (x * Math.PI) / 180;
const deriv = (y, x) => y.map((_, k) => {
  const n = y.length, a = Math.max(0, k - 1), b = Math.min(n - 1, k + 1);
  return (y[b] - y[a]) / (x[b] - x[a]);
});

export function loadModel(d, p = {}) {
  const o = { ...LOAD_DEFAULTS, scale: 1, ...p };
  const m = o.m0 * o.scale ** 3, l = o.l0 * o.scale, a = d.a / 1000, w = rad(o.speed);
  const stp = deriv(d.st, d.theta);
  const th = d.theta.map(rad), st = d.st.map(rad);
  const tauGH = th.map((t) => m * G * l * Math.sin(t));
  const xCom = th.map((t, k) => a * Math.cos(rad(o.phi0) + st[k]) + l * Math.sin(t));
  const tauST = xCom.map((x) => m * G * x);
  const dV = tauST.map((ts, k) => ts * stp[k] + tauGH[k] * (1 - stp[k]));
  const dq = o.shaft === "carrier" ? stp : stp.map(() => 1);
  const tauIn = dV.map((v, k) => v / dq[k] / o.eta);
  const pGH = tauGH.map((t, k) => (t * (1 - stp[k]) * w) / o.eta);
  const pST = tauST.map((t, k) => (t * stp[k] * w) / o.eta);
  const pIn = dV.map((v) => (v * w) / o.eta);
  const peak = (arr) => Math.max(...arr.map(Math.abs));
  const peakPos = (arr) => Math.max(0, ...arr);
  const single = { ratedTorque: peak(tauIn), installedPower: peakPos(pIn), peakPower: peakPos(pIn), count: 1 };
  single.mass = single.ratedTorque / o.density;
  const tGH = peak(tauGH) / o.eta, tST = peak(tauST) / o.eta;
  const baseline = {
    ratedTorque: tGH + tST, ratedGH: tGH, ratedST: tST,
    installedPower: peakPos(pGH) + peakPos(pST),
    peakPower: peakPos(pGH.map((x, k) => x + pST[k])), count: 2,
  };
  baseline.mass = baseline.ratedTorque / o.density;
  return { o, m, l, theta: d.theta, st: d.st, tauGH: tauGH.map((t) => t / o.eta), tauST: tauST.map((t) => t / o.eta), tauIn, pGH, pST, pIn, dV, single, baseline };
}

// Plain-language verdicts per metric; never claims a win the numbers do not show.
export function verdicts(res) {
  const s = res.single, b = res.baseline, out = [];
  const cmp = (name, x, y, unit, lowerWins = true) => {
    const rel = (x - y) / y;
    if (Math.abs(rel) < 0.005) return out.push({ name, win: null, text: `${name}: equal (${x.toFixed(2)} ${unit}).` });
    const win = lowerWins ? x < y : x > y;
    out.push({ name, win, text: `${name}: single ${x.toFixed(2)} vs two-actuator ${y.toFixed(2)} ${unit}, ${win ? "single is" : "single is NOT"} lower (${(100 * Math.abs(rel)).toFixed(0)}% ${x < y ? "less" : "more"}).` });
  };
  cmp("Rated torque", s.ratedTorque, b.ratedTorque, "Nm");
  cmp("Installed power", s.installedPower, b.installedPower, "W");
  cmp("Actuator mass", s.mass, b.mass, "kg");
  out.push({ name: "Peak mechanical power", win: null, text: `Peak mechanical power: identical by construction (${s.peakPower.toFixed(2)} W); both designs lift the same arm along the same path, so only installed capacity can differ.` });
  return out;
}

export function loadCsv(res) {
  const head = "theta_deg,st_deg,tau_gh_act_nm,tau_st_act_nm,tau_single_nm,p_gh_w,p_st_w,p_single_w";
  const rows = res.theta.map((t, k) => [t, res.st[k], res.tauGH[k], res.tauST[k], res.tauIn[k], res.pGH[k], res.pST[k], res.pIn[k]].map((x) => x.toFixed(5)).join(","));
  const o = res.o, s = res.single, b = res.baseline;
  const summary = [
    "", "# MODEL OUTPUT under the assumptions below, not measurements",
    `# assumptions,arm_mass_kg_at_scale1=${o.m0},com_m_at_scale1=${o.l0},body_scale=${o.scale},eta=${o.eta},speed_deg_s=${o.speed},torque_density_nm_per_kg=${o.density},carrier_rest_dir_deg=${o.phi0},single_input_shaft=${o.shaft}`,
    "metric,single_actuator,two_actuators",
    `rated_torque_nm,${s.ratedTorque.toFixed(4)},${b.ratedTorque.toFixed(4)}`,
    `installed_power_w,${s.installedPower.toFixed(4)},${b.installedPower.toFixed(4)}`,
    `peak_mechanical_power_w,${s.peakPower.toFixed(4)},${b.peakPower.toFixed(4)}`,
    `actuator_mass_kg,${s.mass.toFixed(4)},${b.mass.toFixed(4)}`,
    `actuator_count,1,2`,
  ];
  return [head, ...rows, ...summary].join("\n") + "\n";
}
