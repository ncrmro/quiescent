---
person: "[[Person/kenji-takahashi]]"
topic: "[[Topic/spacecraft-recovery]]"
---
# SimCore Benchmark Memo

Evaluated three 6-DOF atmospheric trajectory solvers for the `helion-2026-recovery` paper. Kenji Takahashi recommended the simulation engine `SimCore` for the `helion-2026-recovery` paper because its adaptive Runge-Kutta integrator cut 10,000-run Monte Carlo parachute dispersion runtime by 4.2x while matching flight drop data within 1.8 meters.
