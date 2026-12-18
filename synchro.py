# /// script
# requires-python = ">=3.11"
# dependencies = ["numpy", "matplotlib"]
# ///
"""SynchroShoulder V1: target scapulohumeral rhythm -> conjugate noncircular pitch curves
for the planetary transmission (sun grounded to torso, carrier = scapula, planet = humerus).

Run:  uv run synchro.py                     # synthetic rhythm
      uv run synchro.py --rhythm my.csv     # CSV columns: theta_deg, st_deg (header row)

Kinematics (all angles from arm hanging at rest):
  theta = humerothoracic elevation (what you see), ST = scapular upward rotation = carrier angle,
  GH = theta - ST = planet rotation relative to carrier.
  Sun grounded => in the carrier frame the sun turns by -ST while the planet turns by GH.
  Rolling without slip at the contact point: r_sun dST = r_planet dGH, and r_sun + r_planet = a.
  So ratio i = dGH/dST = r_sun / r_planet  ->  r_sun = a*i/(1+i),  r_planet = a/(1+i).
"""
import argparse
import json
from pathlib import Path

import numpy as np


def synthetic_rhythm(theta, st_max, setting, floor):
    """ST(theta). Scapular rate ramps from floor*plateau up to plateau over the setting phase,
    scaled so ST(180) = st_max. shortcut: synthetic shape, swap in published or sensor data via --rhythm."""
    x = np.clip(theta / setting, 0, 1)
    shape = floor + (1 - floor) * x * x * (3 - 2 * x)
    st = np.concatenate([[0], np.cumsum((shape[1:] + shape[:-1]) / 2 * np.diff(theta))])
    return st * st_max / st[-1]


def fit_rhythm(th, st, theta, degree=5):
    """Least-squares polynomial fit of ST(theta/180), returned on the grid with ST(0)=0 (mirrors web/sim.js).
    Rhythm files are fitted, never interpolated: the planet pitch radius is r_p = a * dST/dtheta, so pitch-curve
    curvature depends on the third derivative of ST and raw points make the curves concave almost everywhere."""
    deg = max(1, min(degree, len(th) - 2))
    coef = np.polyfit(np.asarray(th) / 180, st, deg)
    rms = float(np.sqrt(np.mean((np.polyval(coef, np.asarray(th) / 180) - st) ** 2)))
    fit = np.polyval(coef, theta / 180)
    return fit - fit[0], rms, deg


def load_rhythm(path, theta, degree=5):
    data = np.loadtxt(path, delimiter=",", skiprows=1)
    th, st = data[:, 0], data[:, 1]
    if not (np.diff(th) > 0).all():
        raise ValueError(f"{path}: theta_deg must be strictly increasing")
    if th[0] > 0 or th[-1] < 180:
        raise ValueError(f"{path}: theta_deg must cover {theta[0]}..{theta[-1]} deg")
    if len(th) < 4:
        raise ValueError(f"{path}: need at least 4 data points")
    fit, rms, deg = fit_rhythm(th, st, theta, degree)
    print(f"rhythm fit            degree {deg} polynomial, residual RMS {rms:.3f} deg")
    return fit


def design(theta, st, a, min_radius):
    gh = theta - st
    rate = np.gradient(st, theta)  # dST/dtheta
    if not ((rate > 0) & (rate < 1)).all():
        bad = theta[(rate <= 0) | (rate >= 1)]
        raise ValueError(
            f"scapular rate dST/dtheta must stay strictly between 0 and 1 (fails at theta={bad[0]:.1f} deg). "
            "Rate 0 means the scapula is still while the arm moves: impossible with a grounded sun "
            "(planet radius would be zero).")
    i = (1 - rate) / rate
    r_s = a * i / (1 + i)
    r_p = a - r_s
    if min(r_s.min(), r_p.min()) < min_radius:
        raise ValueError(f"pitch radius drops to {min(r_s.min(), r_p.min()):.2f} mm (< {min_radius} mm): "
                         "ratio too extreme for this center distance; raise --floor or --center-distance")
    u =np.radians(st)            # sun body polar angle of the contact point
    v = np.pi - np.radians(gh)    # planet body polar angle of the contact point
    return dict(theta=theta, st=st, gh=gh, i=i, r_s=r_s, r_p=r_p, u=u, v=v, a=a)


def arc_length(r, ang):
    rm = (r[1:] + r[:-1]) / 2
    return np.concatenate([[0], np.cumsum(np.hypot(np.diff(r), rm * np.abs(np.diff(ang))))])


def curvature(r, ang, theta):
    """Signed curvature of a polar curve r(ang); negative = concave (risk of interference for external mesh).
    Derivatives are taken on the uniform theta grid and chained (d/dang = d/dtheta / (dang/dtheta)),
    so this matches web/sim.js exactly."""
    dang = np.gradient(ang, theta)
    d1 = np.gradient(r, theta) / dang
    d2 = np.gradient(d1, theta) / dang
    return (r**2 + 2 * d1**2 - r * d2) / (r**2 + d1**2) ** 1.5


def ranges(mask, theta):
    """Contiguous runs of True as [[theta_start, theta_end], ...] in degrees."""
    out, start = [], None
    for k, m in enumerate(mask):
        if m and start is None:
            start = k
        if start is not None and (not m or k == len(mask) - 1):
            end = k if m else k - 1
            out.append([float(theta[start]), float(theta[end])])
            start = None
    return out


def arc_fraction(mask, r, ang):
    """Share of the pitch-curve arc length where mask is True (segments weighted by their endpoints)."""
    rm = (r[1:] + r[:-1]) / 2
    ds = np.hypot(np.diff(r), rm * np.abs(np.diff(ang)))
    m = mask.astype(float)
    return float((ds * (m[1:] + m[:-1]) / 2).sum() / ds.sum())


def diagnostics(d, module, z_min=17.0):
    """Per-gear concavity and undercut diagnostics.
    z_eq(theta) = 2*rho/module is the local equivalent tooth number from the pitch-curve radius of curvature rho
    (for a circle it equals the tooth count). Undercut risk where z_eq < z_min (z_min is an assumption, 17 for a
    20 deg full-depth standard rack). The two active sectors roll the same arc length, so they carry the same
    number of teeth: arc / (pi * module)."""
    L = arc_length(d["r_s"], d["u"])[-1]
    out = {}
    for name, r, ang in (("sun", d["r_s"], d["u"]), ("planet", d["r_p"], d["v"])):
        k = curvature(r, ang, d["theta"])
        concave = k < 0
        z_eq = np.where(k > 0, 2 / (np.where(k > 0, k, 1) * module), np.inf)
        low = z_eq < z_min
        out[name] = dict(
            teeth=float(L / (np.pi * module)),
            concave_frac=arc_fraction(concave, r, ang),
            concave_ranges=ranges(concave, d["theta"]),
            z_eq_min=float(z_eq[np.isfinite(z_eq)].min()) if np.isfinite(z_eq).any() else None,
            undercut_ranges=ranges(low, d["theta"]),
        )
    return out


def check(d):
    """Conjugacy self-check: no-slip rolling means equal arc length rolled on both curves at every step."""
    Ls, Lp = arc_length(d["r_s"], d["u"]), arc_length(d["r_p"], d["v"])
    err = np.abs(Ls - Lp).max() / Ls[-1]
    assert err < 1e-3, f"pitch curves not conjugate: arc-length mismatch {err:.2e}"
    assert np.allclose(d["r_s"] + d["r_p"], d["a"]), "center distance not constant"
    gh_back = np.degrees(np.concatenate([[0], np.cumsum(np.diff(d["u"]) * (d["i"][1:] + d["i"][:-1]) / 2)]))
    assert np.abs(gh_back - d["gh"]).max() < 0.5, "integrating the ratio does not reproduce GH"
    return Ls[-1], err


def polar_xy(r, ang):
    return np.c_[r * np.cos(ang), r * np.sin(ang)]


def save_outputs(d, out, module, z_min=17.0):
    out.mkdir(exist_ok=True)
    L, err = check(d)
    for name, r, ang in (("sun", d["r_s"], d["u"]), ("planet", d["r_p"], d["v"])):
        xy = polar_xy(r, ang)
        np.savetxt(out / f"{name}_pitch.csv", np.c_[np.degrees(ang), r, xy], delimiter=",",
                   header="polar_deg,r_mm,x_mm,y_mm", comments="", fmt="%.5f")
    np.savetxt(out / "profile.csv", np.c_[d["theta"], d["st"], d["gh"], d["i"], d["r_s"], d["r_p"]],
               delimiter=",", header="theta_deg,st_deg,gh_deg,ratio_gh_per_st,r_sun_mm,r_planet_mm",
               comments="", fmt="%.5f")
    diag = diagnostics(d, module, z_min)
    (out / "diagnostics.json").write_text(json.dumps(dict(module=module, z_min=z_min, **diag), indent=1))
    print(f"center distance       {d['a']:.1f} mm")
    print(f"ST range              0 -> {d['st'][-1]:.1f} deg (sun sector used)")
    print(f"GH range              0 -> {d['gh'][-1]:.1f} deg (planet sector used)")
    print(f"overall GH:ST         {d['gh'][-1] / d['st'][-1]:.2f} : 1")
    print(f"local ratio GH/ST     {d['i'].min():.2f} .. {d['i'].max():.2f}")
    print(f"sun radius            {d['r_s'].min():.2f} .. {d['r_s'].max():.2f} mm")
    print(f"planet radius         {d['r_p'].min():.2f} .. {d['r_p'].max():.2f} mm")
    print(f"pitch arc length      {L:.2f} mm")
    print(f"teeth (module {module})    sun {diag['sun']['teeth']:.1f}, planet {diag['planet']['teeth']:.1f} on the active sectors")
    print(f"conjugacy check       OK (arc mismatch {err:.1e})")
    fmt = lambda rs: ", ".join(f"{a:.0f}-{b:.0f} deg" for a, b in rs)
    for name in ("sun", "planet"):
        g = diag[name]
        if g["concave_ranges"]:
            print(f"WARNING {name}: concave over {100 * g['concave_frac']:.0f}% of arc, at elevation {fmt(g['concave_ranges'])}")
        if g["undercut_ranges"]:
            print(f"WARNING {name}: undercut risk, z_eq min {g['z_eq_min']:.1f} < {z_min:g} (assumed minimum), at elevation {fmt(g['undercut_ranges'])}")


def plot_design(d, out):
    import matplotlib.pyplot as plt
    fig, ax = plt.subplots(2, 2, figsize=(11, 8))
    t = d["theta"]
    ax[0, 0].plot(t, d["st"], label="ST (scapula / carrier)")
    ax[0, 0].plot(t, d["gh"], label="GH (arm rel. scapula / planet)")
    ax[0, 0].set(xlabel="arm elevation theta (deg)", ylabel="deg", title="Target rhythm")
    ax[0, 0].legend()
    ax[0, 1].plot(t, d["i"])
    ax[0, 1].set(xlabel="theta (deg)", ylabel="dGH/dST", title="Local transmission ratio")
    ax[1, 0].plot(t, d["r_s"], label="sun")
    ax[1, 0].plot(t, d["r_p"], label="planet")
    ax[1, 0].set(xlabel="theta (deg)", ylabel="mm", title="Pitch radius at contact")
    ax[1, 0].legend()
    sun, pl = polar_xy(d["r_s"], d["u"]), polar_xy(d["r_p"], d["v"])
    ax[1, 1].plot(*sun.T, label="sun (body frame)")
    ax[1, 1].plot(pl[:, 0] + 2.2 * d["a"], pl[:, 1], label="planet (body frame)")
    ax[1, 1].plot([0, 2.2 * d["a"]], [0, 0], "k+")
    ax[1, 1].set(aspect="equal", title="Pitch curves (mm)")
    ax[1, 1].legend()
    fig.tight_layout()
    fig.savefig(out / "design.png", dpi=130)


def animate(d, out, frames=90):
    import matplotlib.pyplot as plt
    from matplotlib.animation import FuncAnimation, PillowWriter

    a, base = d["a"], -np.pi / 2  # arm hangs straight down at theta = 0
    idx = np.r_[np.linspace(0, len(d["theta"]) - 1, frames // 2), np.linspace(len(d["theta"]) - 1, 0, frames // 2)].astype(int)
    rot = lambda xy, ang: xy @ np.array([[np.cos(ang), np.sin(ang)], [-np.sin(ang), np.cos(ang)]])
    sun_body, pl_body = polar_xy(d["r_s"], d["u"]), polar_xy(d["r_p"], d["v"])
    sun_world = rot(np.vstack([[0, 0], sun_body, [0, 0]]), base)

    fig, (axs, axg) = plt.subplots(1, 2, figsize=(11, 5.5))
    for ax in (axs, axg):
        ax.set_aspect("equal")
        ax.axis("off")
    axs.set(xlim=(-1.2, 2.2), ylim=(-1.6, 1.8), title="Shoulder (schematic)")
    axg.set(xlim=(-0.5 * a, 1.9 * a), ylim=(-2.3 * a, 1.0 * a), title="Planetary noncircular transmission")
    axs.plot([0, 0], [-1.5, 0.6], color="0.6", lw=8, solid_capstyle="round")  # torso
    scap, = axs.plot([], [], color="tab:gray", lw=6)
    hum, = axs.plot([], [], color="tab:blue", lw=6, solid_capstyle="round")
    axg.fill(*sun_world.T, color="tab:orange", alpha=0.35)
    axg.plot(*sun_world.T, color="tab:orange", lw=2, label="sun (fixed to torso)")
    carrier, = axg.plot([], [], color="0.4", lw=5, label="carrier = scapula")
    planet, = axg.plot([], [], color="tab:blue", lw=2, label="planet = humerus")
    pfill = axg.fill([0], [0], color="tab:blue", alpha=0.3)[0]
    arm, = axg.plot([], [], color="tab:blue", lw=4, alpha=0.6)
    contact, = axg.plot([], [], "ro", ms=5)
    axg.legend(loc="upper right", fontsize=8)
    txt = axs.text(-1.1, 1.6, "", family="monospace", fontsize=10, va="top")

    def frame(k):
        j = idx[k]
        th, st = np.radians(d["theta"][j]), np.radians(d["st"][j])
        # shoulder schematic: scapula pivots on the torso, humerus hangs from its lateral end
        g = np.array([0.25, 0.35]) + 0.6 * np.array([np.cos(st), np.sin(st)])
        scap.set_data([0.25, g[0]], [0.35, g[1]])
        h = g + 1.4 * np.array([np.sin(th), -np.cos(th)])
        hum.set_data([g[0], h[0]], [g[1], h[1]])
        txt.set_text(f"elevation {d['theta'][j]:6.1f} deg\nscapula   {d['st'][j]:6.1f} deg\nGH        {d['gh'][j]:6.1f} deg\nratio     {d['i'][j]:6.2f}")
        # gears: carrier at base+ST, planet absolute rotation = ST + GH = theta
        c = a * np.array([np.cos(base + st), np.sin(base + st)])
        carrier.set_data([0, c[0]], [0, c[1]])
        pw = rot(np.vstack([[0, 0], pl_body, [0, 0]]), base + th) + c
        planet.set_data(*pw.T)
        pfill.set_xy(pw)
        tip = c + 1.2 * a * np.array([np.cos(base + th), np.sin(base + th)])
        arm.set_data([c[0], tip[0]], [c[1], tip[1]])
        cp = d["r_s"][j] * np.array([np.cos(base + st), np.sin(base + st)])
        contact.set_data([cp[0]], [cp[1]])
        return scap, hum, carrier, planet, pfill, arm, contact, txt

    FuncAnimation(fig, frame, frames=len(idx), blit=True).save(out / "animation.gif", writer=PillowWriter(fps=20), dpi=100)


# ---------- calibration demo (mirrors web/calibrate.js) ----------
CAL_BOUNDS = ((10, 120), (0.5, 90), (0.01, 1))  # stMax, setting, floor


def simulate_calibration(theta, st, rate=50, duration=4, sigma=1.0, bias=0.0, seed=1):
    """One smooth raise 0 -> 180 deg (cosine profile, an assumption) sampled at `rate` Hz; Gaussian noise on both
    IMU angles and a constant bias on the scapular one. Uses numpy's RNG, so samples differ from the JS demo;
    the parity test feeds this file's samples to the JS estimator instead."""
    rng = np.random.default_rng(seed)
    t = np.arange(round(rate * duration) + 1) / rate
    x = 90 * (1 - np.cos(np.pi * t / duration))
    st_true = np.interp(x, theta, st)
    return x + sigma * rng.standard_normal(len(x)), st_true + bias + sigma * rng.standard_normal(len(x))


def _clamp(p):
    return [min(hi, max(lo, v)) for v, (lo, hi) in zip(p, CAL_BOUNDS)]


def calib_sse(p, theta, th, stm):
    model = synthetic_rhythm(theta, *_clamp(p))
    return float(((np.interp(th, theta, model) - stm) ** 2).sum())


def nelder_mead(f, x0, step, max_iter=800, tol=1e-10):
    """Plain Nelder-Mead (reflection 1, expansion 2, contraction 0.5, shrink 0.5); same steps as calibrate.js."""
    n = len(x0)
    S = [list(x0)] + [[v + (step[j] if i == j else 0) for j, v in enumerate(x0)] for i in range(n)]
    F = [f(x) for x in S]
    it = 0
    while it < max_iter:
        order = sorted(range(n + 1), key=lambda i: F[i])
        S, F = [S[i] for i in order], [F[i] for i in order]
        if F[n] - F[0] <= tol * (1 + abs(F[0])):
            break
        c = [sum(x[j] for x in S[:n]) / n for j in range(n)]
        along = lambda t: [cj + t * (S[n][j] - cj) for j, cj in enumerate(c)]
        xr = along(-1); fr = f(xr)
        if fr < F[0]:
            xe = along(-2); fe = f(xe)
            S[n], F[n] = (xe, fe) if fe < fr else (xr, fr)
        elif fr < F[n - 1]:
            S[n], F[n] = xr, fr
        else:
            xc = [cj + 0.5 * (xr[j] - cj) for j, cj in enumerate(c)] if fr < F[n] else along(0.5)
            fc = f(xc)
            if fc < min(fr, F[n]):
                S[n], F[n] = xc, fc
            else:
                for i in range(1, n + 1):
                    S[i] = [S[0][j] + 0.5 * (v - S[0][j]) for j, v in enumerate(S[i])]
                    F[i] = f(S[i])
        it += 1
    b = F.index(min(F))
    return S[b], F[b], it


def estimate_rhythm(theta, th, stm, init=(60, 30, 0.5)):
    x, fval, it = nelder_mead(lambda p: calib_sse(p, theta, th, stm), list(init), [0.2 * v for v in init])
    st_max, setting, floor = _clamp(x)
    return dict(stMax=st_max, setting=setting, floor=floor, rms=float(np.sqrt(fval / len(th))), iter=it)


def calibrate(theta, args):
    truth = dict(stMax=args.st_max, setting=args.setting, floor=args.floor)
    st = synthetic_rhythm(theta, args.st_max, args.setting, args.floor)
    th, stm = simulate_calibration(theta, st, args.cal_rate, args.cal_duration, args.cal_sigma, args.cal_bias, args.cal_seed)
    est = estimate_rhythm(theta, th, stm)
    args.out.mkdir(exist_ok=True)
    np.savetxt(args.out / "calib_data.csv", np.c_[th, stm], delimiter=",", header="theta_meas_deg,st_meas_deg", comments="", fmt="%.10f")
    (args.out / "calib_result.json").write_text(json.dumps(dict(truth=truth, estimate=est, sigma=args.cal_sigma, bias=args.cal_bias,
                                                                rate=args.cal_rate, duration=args.cal_duration, seed=args.cal_seed), indent=1))
    print(f"calibration           {len(th)} samples, noise {args.cal_sigma} deg, bias {args.cal_bias} deg")
    for k in ("stMax", "setting", "floor"):
        print(f"  {k:8s} true {truth[k]:8.3f}  estimated {est[k]:8.3f}")
    print(f"  fit RMS {est['rms']:.3f} deg after {est['iter']} iterations")


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--rhythm", type=Path, help="CSV theta_deg,st_deg (overrides synthetic rhythm)")
    p.add_argument("--rhythm-degree", type=int, default=5, help="polynomial degree used to smooth --rhythm data (assumption)")
    p.add_argument("--st-max", type=float, default=60.0, help="synthetic: scapular rotation at 180 deg (60 -> 2:1)")
    p.add_argument("--setting", type=float, default=30.0, help="synthetic: setting-phase length, deg of elevation")
    p.add_argument("--floor", type=float, default=0.35, help="synthetic: early scapular rate as fraction of plateau (>0)")
    p.add_argument("--center-distance", type=float, default=50.0, help="sun-planet center distance, mm")
    p.add_argument("--min-radius", type=float, default=3.0, help="reject designs with any pitch radius below this, mm")
    p.add_argument("--module", type=float, default=1.5, help="gear module for tooth-count estimate, mm")
    p.add_argument("--z-min", type=float, default=17.0, help="assumed minimum teeth-equivalent before undercut (17 for 20 deg PA)")
    p.add_argument("--out", type=Path, default=Path("out"))
    p.add_argument("--no-anim", action="store_true")
    p.add_argument("--calibrate", action="store_true", help="simulate a noisy calibration movement and estimate the rhythm parameters")
    p.add_argument("--cal-rate", type=float, default=50, help="calibration sample rate, Hz")
    p.add_argument("--cal-duration", type=float, default=4, help="calibration raise duration, s")
    p.add_argument("--cal-sigma", type=float, default=1.0, help="IMU noise sigma, deg")
    p.add_argument("--cal-bias", type=float, default=0.0, help="scapular IMU bias, deg")
    p.add_argument("--cal-seed", type=int, default=1)
    args = p.parse_args()

    theta = np.linspace(0, 180, 721)
    if args.calibrate:
        return calibrate(theta, args)
    st = load_rhythm(args.rhythm, theta, args.rhythm_degree) if args.rhythm else synthetic_rhythm(theta, args.st_max, args.setting, args.floor)
    d = design(theta, st, args.center_distance, args.min_radius)
    save_outputs(d, args.out, args.module, args.z_min)
    plot_design(d, args.out)
    if not args.no_anim:
        animate(d, args.out)
    print(f"wrote {args.out}/: sun_pitch.csv planet_pitch.csv profile.csv design.png" + ("" if args.no_anim else " animation.gif"))


if __name__ == "__main__":
    main()
