# SynchroShoulder

Design and simulation tools for a wearable shoulder-assist exoskeleton (Conrad Challenge 2026–27, Health & Nutrition). One noncircular planetary gear couples the scapula and the upper arm, so one actuator can drive both in a personalised scapulohumeral rhythm.

Live app: https://ishaan-cherukuri.github.io/shoulder/ (deployed from `main`).

## What the tool models

| Part | What it computes | Where |
|---|---|---|
| Kinematics | Scapular upward rotation ST(θ) and glenohumeral GH = θ − ST over arm elevation θ = 0–180° | `sim.js`, `synchro.py` |
| Transmission | Sun pitch curve and planet pitch curve of the planetary gear (both conjugate) that reproduce the rhythm, with the sun fixed to the torso, carrier = scapula, planet = humerus | `sim.js design()` |
| Manufacturability | Concave pitch-curve ranges, local equivalent tooth number (undercut risk), tooth counts, auto-suggest | `sim.js diagnostics()` |
| Rhythm sources | Synthetic rhythm (three sliders), presets, a shuffled subject, or a CSV / published-data file fitted with a smooth polynomial | `sim.js`, `web/public/rhythms/` |
| Loads | Quasi-static gravity torque and power: one coupled actuator vs two independent actuators | `load.js` |
| Personalization | Simulated noisy calibration movement plus least-squares estimate of the rhythm parameters, with a Monte Carlo of error vs noise | `calibrate.js`, `synchro.py --calibrate` |
| Visuals | 3D shard-style skeleton with the gears mounted on it, a presentation mode, and CSV/SVG export | `main.js` |

### Transmission math

The sun is fixed (it doesn't rotate), so in the carrier frame the sun turns by −ST while the planet turns by GH.

**Rolling without slipping.** The gears roll without slipping at the contact point, so:

```
r_sun · dST = r_planet · dGH        r_sun + r_planet = a  (center distance)
i(θ) = dGH/dST = r_sun / r_planet   ⇒   r_sun = a·(1 − ST′),  r_planet = a·ST′    (ST′ = dST/dθ)
```

Here i(θ) is the transmission ratio. The sun pitch curve is (polar angle ST, radius r_sun) and the planet pitch curve is (polar angle π − GH, radius r_planet).

**Self-checks.** The code checks:
- that both curves roll the same arc length at every step (conjugacy),
- that the center distance stays constant,
- that integrating the ratio gives GH back.

**Undercut risk.** Curvature of the pitch curves determines concavity and undercut. For the local equivalent tooth number we use

```
z_eq = 2ρ / m
```

where ρ is the pitch-curve radius of curvature and m is the module. For a circle, z_eq equals the tooth count. Because r_planet = a·ST′, curvature depends on the **third derivative** of ST, and that is why rhythm files are fitted rather than interpolated.

**Tooth counts.** Both active sectors roll the same arc, so each carries arc / (π·m) teeth.

### Load model (`web/load.js`)

The outputs come from the assumptions below; they are not measurements.

- The arm is one rigid segment: mass m = m₀·s³, center of mass at distance l = l₀·s from the GH joint, where s is the body scale.
- The GH joint (the planet center) sits a distance a from the scapular pivot (the sun center), in direction φ₀ + ST.

```
x_com(θ)  = a·cos(φ₀ + ST) + l·sin θ           horizontal COM offset from the scapular pivot
y_com(θ)  = a·sin(φ₀ + ST) − l·cos θ           COM height above the pivot
τ_GH(θ)   = m·g·l·sin θ                         gravity torque about the GH joint
τ_ST(θ)   = m·g·x_com(θ)                        gravity torque about the scapular pivot
dV/dθ     = m·g·dy_com/dθ = τ_ST·ST′ + τ_GH·GH′ virtual work (GH′ = 1 − ST′)

single actuator on shaft q:  τ_in = (dV/dθ) / (dq/dθ) / η     (arm/planet shaft: dq/dθ = 1; carrier: dq/dθ = ST′)
two actuators (baseline):    τ_GH/η and τ_ST/η, each rated for its own peak
power at elevation speed ω:  P_GH = τ_GH·GH′·ω/η,  P_ST = τ_ST·ST′·ω/η,  P_single = (dV/dθ)·ω/η = P_GH + P_ST
actuator mass:               rated torque / torque density
```

**What this model can and cannot show:**
- Instantaneous mechanical power is **identical** in both designs, because they lift the same arm along the same path.
- The coupled design can only save *installed* capacity, since max(P_GH + P_ST) ≤ max P_GH + max P_ST. With the default assumptions both joint powers peak at nearly the same elevation, so installed power comes out about equal.
- The single actuator's rated torque depends on which shaft it drives:
  - **Driving the arm/planet shaft:** it needs about half the two-actuator total.
  - **Driving the carrier shaft:** it needs more than the baseline. The Load tab reports this.

### Calibration

The calibration movement is one smooth raise from 0 to 180° with a cosine speed profile, sampled at a chosen rate.

- Both IMU angles get Gaussian noise σ, and the scapular IMU also reads a constant bias.
- The estimator minimises the summed squared ST residuals over {scapula at 180°, setting phase, early scapular rate} with a plain Nelder–Mead method:
  - reflection 1, expansion 2, contraction 0.5, shrink 0.5;
  - bounds 10–120°, 0.5–90°, 0.01–1;
  - start (60°, 30°, 0.5).
- Bias is not a model parameter, so it appears as systematic error.

The Monte Carlo runs 50 seeded trials (seeds 1000–1049) at σ = 0, 0.5, 1, 2, 3 and 5°.

## Assumptions

Every number below is editable where the UI shows it. The UI labels each one "assumption".

| Assumption | Default | Where it is set |
|---|---|---|
| Synthetic rhythm shape: scapular rate ramps (smoothstep) from *early rate × plateau* to the plateau over the setting phase, scaled so ST(180°) = scapula at 180° | 60°, 30°, 0.35 | Subject sliders; `--st-max --setting --floor` |
| Presets and Shuffle are illustrative synthetic subjects, **not patient data** | — | Subject chips |
| Body scale: arm mass ∝ s³, lengths ∝ s | ×1.00 | Subject slider |
| Sun gear fixed to the torso; carrier = scapula; planet = humerus | — | Model structure (see Known limitations) |
| Minimum pitch radius before a design is rejected | 3 mm | Transmission; `--min-radius` |
| Minimum teeth-equivalent before undercut (20° full-depth standard rack) | 17 | Transmission; `--z-min` |
| Module (for tooth counts and z_eq) | 1.5 mm | Transmission; `--module` |
| Smoothing fit degree for file rhythms | 5 | Subject (shown when a file is loaded); `--rhythm-degree` |
| Arm mass at scale ×1 | 3.5 kg | Load tab |
| Arm center of mass from the GH joint at ×1 | 0.30 m | Load tab |
| Drivetrain efficiency η (same for both designs) | 0.9 | Load tab |
| Elevation speed | 30 °/s | Load tab |
| Actuator torque density | 10 Nm/kg | Load tab |
| Carrier rest direction φ₀ | −60° | Load tab |
| Shaft the single actuator drives | arm/planet | Load tab |
| Calibration raise duration (cosine speed profile) | 4 s | Calibrate tab; `--cal-duration` |
| IMU noise σ | 1° | Calibrate tab; `--cal-sigma` |
| Scapular IMU bias | 0° | Calibrate tab; `--cal-bias` |

These are search or display settings, not physical assumptions:
- center-distance range 20–100 mm and early-rate range 0.05–1.00 for auto-suggest;
- sample rate and seed for calibration;
- the 3D skeleton geometry, which is a schematic.

## Running it

### Web app

```bash
npm install
npm run dev      # Vite dev server, opens the browser
npm test         # runs synchro.py three ways, then web/test.mjs (JS/Python parity + unit checks)
npm run build    # static build in dist/ (what GitHub Pages serves)
```

**URL parameters:**

| Parameter | Effect |
|---|---|
| `?preset=0..4` | Load a preset subject |
| `?elev=deg` | Set the arm elevation |
| `?shatter=0..0.1` | Set the shatter amount |
| `?play=1` | Start playback |
| `?view=gears` | Start in Gear view |
| `?tab=load` or `?tab=cal` | Open the Load or Calibrate tab |
| `?mc=1` | With `tab=cal`, run the Monte Carlo |
| `?rhythm=<id from rhythms/index.json>` | Load a rhythm file |
| `?present=1` | Start in presentation mode |

**Keyboard:**

| Key | Action |
|---|---|
| G | Toggle Gear view / skeleton view |
| P | Toggle presentation mode |
| Esc | Leave presentation mode |

### Python reference (`synchro.py`)

Needs [uv](https://docs.astral.sh/uv/); numpy and matplotlib install on first run.

```bash
uv run synchro.py                                         # synthetic rhythm -> out/
uv run synchro.py --st-max 55 --setting 20 --floor 0.5    # another synthetic subject
uv run synchro.py --rhythm web/public/rhythms/synthetic-example.csv --rhythm-degree 5
uv run synchro.py --center-distance 60 --module 1.0 --z-min 17 --min-radius 3
uv run synchro.py --calibrate --cal-sigma 1.5 --cal-bias 0.5 --out out/calib
uv run synchro.py --help
```

**Outputs** (all in `out/`):
- `sun_pitch.csv`, `planet_pitch.csv`: polar angle, radius, x, y in mm
- `profile.csv`: θ, ST, GH, ratio, both radii
- `diagnostics.json`
- `design.png`
- `animation.gif`
- with `--calibrate`: `calib_data.csv` and `calib_result.json`

## Reproducing each chart

| Chart | How to reproduce |
|---|---|
| Rhythm + pitch radius, with concave/undercut shading (Transmission tab) | Set the Subject sliders, center distance, module, minimum teeth-equivalent. Python equivalent: `uv run synchro.py` → `out/design.png`, `out/profile.csv`, `out/diagnostics.json`. |
| Auto-suggest result | Transmission → Auto-suggest. |
| Torque vs elevation and the comparison table (Load tab) | `?tab=load`, then set the assumptions. **↓ load_comparison.csv** exports every curve plus the summary and the assumptions used. |
| Calibration fit over noisy samples (Calibrate tab) | `?tab=cal`, set rate/duration/σ/bias/seed → Run calibration. The same seed gives the same samples. Python: `uv run synchro.py --calibrate …` (numpy RNG, so different samples, same estimator). |
| Error vs noise (Calibrate tab) | `?tab=cal&mc=1`, or press "Run 50 trials × 6 noise levels". Seeds are fixed, so the plot is reproducible. |
| Pitch-curve drawing for CAD | Transmission → **↓ pitch_curves.svg** (1:1 mm, meshing pose at 0°, center distance dimensioned). |
| Video take | `?present=1` (add `&view=gears` for the gear close-up), then set the speed in the dock. |

## Adding published rhythm data

See [`web/public/rhythms/README.md`](web/public/rhythms/README.md).

**Each dataset is two files:**
- a `theta_deg,st_deg` CSV;
- a metadata JSON: title, citation, population, plane, method, synthetic flag.

Register the pair in `index.json`. The citation is shown under the chart.

**Shipped data:** the repository ships no published data. The only file is a synthetic example, labelled as such.

## Known limitations

- **Kinematic model.** Only planar elevation is modelled. It has:
  - no scapular internal rotation or tilt;
  - no clavicle motion (the clavicle in the 3D view is static);
  - no axial rotation of the humerus.

  The elevation plane slider changes only the 3D view.
- **Mechanism topology is assumed.** Sun fixed to the torso, carrier = scapula, planet = humerus, and the GH joint at the planet center. This hasn't been checked against the CAD yet. A driven sun gear would change the pitch curves.
- **Pitch curves only, no teeth.**
  - z_eq is a screening rule for noncircular gears, not a full tooth-contact analysis.
  - Concavity flags need checking in CAD.
  - Tooth counts are usually fractional, so the sectors will need trimming or a module change.
- **Synthetic rhythm, unless a published file is loaded.** The default rhythm, presets and shuffled subjects are model outputs, not measured shoulders. Its smoothstep ramp has a discontinuous second derivative at both ends of the setting phase, which puts near-sharp corners in the pitch curves (ρ ≈ 0.2 mm at 0°). The diagnostics flag this. Auto-suggest can only clear it by removing the setting phase (early rate 1.00).
- **Quasi-static loads.** Gravity on the arm only. The model has no inertia, scapula mass, muscle forces, joint friction, or user effort, and assumes the same efficiency for both designs. Actuator mass uses a single torque density for both designs; that is the crudest assumption in the comparison.
- **Calibration is simulated.** The data comes from the same model family the estimator fits, with Gaussian noise and a constant bias. Real IMU data will have soft-tissue artefact, drift, misalignment, and rhythms the three-parameter model can't represent. Setting phase and early rate are much less identifiable than scapula at 180° (see the Monte Carlo).
- **Numerical.** The grid is 0.25° (721 samples). Derivatives use central differences, which are less accurate at the two endpoints.

## Repository layout

```
synchro.py                 Python reference: design, diagnostics, rhythm fitting, calibration, plots
web/index.html, style.css  UI
web/main.js                3D scene (three.js), panels, charts, presentation mode
web/sim.js                 shared math: rhythm, pitch curves, diagnostics, auto-suggest, fitting, SVG export
web/load.js                actuator load model
web/calibrate.js           calibration simulation, Nelder–Mead, Monte Carlo
web/test.mjs               JS/Python parity and unit tests (run via npm test)
web/public/rhythms/        rhythm library (index.json, CSV + metadata JSON pairs, README)
.github/workflows/         GitHub Pages deploy
```
