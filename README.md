# SynchroShoulder

Design and simulation tools for a wearable shoulder exoskeleton that uses a noncircular planetary gear.

## Actuator load model (`web/load.js`)

This is a quasi-static model comparing one coupled actuator with two independent actuators. **Its outputs come from the assumptions listed below. They are not measurements.**

**Kinematics** (from `sim.js`):
- θ is arm elevation.
- ST(θ) is scapular (carrier) rotation.
- GH = θ − ST.
- The GH joint is the planet center, a distance *a* (the center distance) from the sun center (the scapular pivot), in direction φ₀ + ST.

**Arm:** one rigid segment.
- Mass m = m₀·s³ and center-of-mass distance from the GH joint l = l₀·s, where s is the body scale.
- Scapula mass and all inertia are ignored.

```
x_com(θ)  = a·cos(φ₀ + ST) + l·sin θ           horizontal COM offset from the scapular pivot
y_com(θ)  = a·sin(φ₀ + ST) − l·cos θ           COM height above the pivot
τ_GH(θ)   = m·g·l·sin θ                         gravity torque about the GH joint
τ_ST(θ)   = m·g·x_com(θ)                        gravity torque about the scapular pivot
dV/dθ     = m·g·dy_com/dθ = τ_ST·ST′ + τ_GH·GH′ virtual work (ST′ = dST/dθ, GH′ = 1 − ST′)

single actuator on shaft q:  τ_in = (dV/dθ) / (dq/dθ) / η     (arm/planet shaft: dq/dθ = 1; carrier: dq/dθ = ST′)
two actuators (baseline):    τ_GH/η and τ_ST/η, each rated for its own peak
power at elevation speed ω:  P_GH = τ_GH·GH′·ω/η,  P_ST = τ_ST·ST′·ω/η,  P_single = (dV/dθ)·ω/η = P_GH + P_ST
actuator mass:               rated torque / torque density
```

**What the model can and cannot show:**
- Instantaneous mechanical power is identical in both designs, because they lift the same arm along the same path.
- The coupled design can only save *installed* capacity, since max(P_GH + P_ST) ≤ max P_GH + max P_ST. With the default assumptions both joint powers peak at nearly the same elevation, so installed power comes out about equal.
- The single actuator's rated torque depends on which shaft it drives:
  - **Driving the arm/planet shaft:** it needs less rated torque than the two-actuator total.
  - **Driving the carrier shaft:** it needs more. The Load tab reports this.
