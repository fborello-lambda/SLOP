import Quint

quint_module "quint/tank_pump/controller_proof_v2.qnt" (main := controller_proof) (smt := true) (invariants := [pump_fresh])

prove_veil_invariant_goal initializer pump_fresh using tr by
  intro hp
  rcases htr with ⟨_, hpf, _⟩
  rw [hpf] at hp
  cases hp

prove_veil_invariant_goal tick_only_apply_input pump_fresh using tr by
  intro hp
  rcases htr with ⟨dt, _, hnow, hpiff, hcis, hcis_at, hhc, hht, _, htank, htank_at⟩
  have hcond := hpiff.mp hp
  rcases hcond with ⟨⟨⟨⟨h1, h3⟩, ⟨h2, h4⟩⟩, ⟨hoff, hon⟩⟩, h5⟩
  rw [← hnow, ← htank, ← htank_at, ← hcis, ← hcis_at, hht, hhc]
  refine ⟨h1, by omega, ?_, h2, by omega, by omega⟩
  by_cases hm : st.state_mode = Mode_EnumClass.Off
  · have := hoff hm; omega
  · have := hon hm; omega

prove_veil_invariant_goal tank_arrival_apply_input pump_fresh using tr by
  intro hp
  rcases htr with ⟨dt, _, hnow, tank, hpiff, hcis, hcis_at, hhc, hht, _, htank, htank_at⟩
  have hcond := hpiff.mp hp
  rcases hcond with ⟨⟨⟨h1, h2⟩, hoff, hon⟩, h3⟩
  rw [← hnow, ← htank, ← htank_at, ← hcis, ← hcis_at, hht, hhc]
  refine ⟨rfl, by omega, ?_, h1, by omega, by omega⟩
  by_cases hm : st.state_mode = Mode_EnumClass.Off
  · have := hoff hm; omega
  · have := hon hm; omega

prove_veil_invariant_goal cistern_arrival_apply_input pump_fresh using tr by
  intro hp
  rcases htr with ⟨dt, _, hnow, cistern, hpiff, hcis, hcis_at, hhc, hht, _, htank, htank_at⟩
  have hcond := hpiff.mp hp
  rcases hcond with ⟨⟨⟨h1, h2⟩, ⟨hoff, hon⟩⟩, h3⟩
  change (150 : Int) < cistern at h3
  rw [← hnow, ← htank, ← htank_at, ← hcis, ← hcis_at, hht, hhc]
  refine ⟨h1, by omega, ?_, rfl, by omega, by omega⟩
  by_cases hm : st.state_mode = Mode_EnumClass.Off
  · have := hoff hm; omega
  · have := hon hm; omega

prove_veil_invariant_goal both_arrivals_apply_input pump_fresh using tr by
  intro hp
  rcases htr with ⟨dt, _, hnow, tank, cistern, hpiff, hcis, hcis_at, hhc, hht, _, htank, htank_at⟩
  have hcond := hpiff.mp hp
  rcases hcond with ⟨⟨hoff, hon⟩, h3⟩
  change (150 : Int) < cistern at h3
  rw [← hnow, ← htank, ← htank_at, ← hcis, ← hcis_at, hht, hhc]
  refine ⟨rfl, by omega, ?_, rfl, by omega, by omega⟩
  by_cases hm : st.state_mode = Mode_EnumClass.Off
  · have := hoff hm; omega
  · have := hon hm; omega

theorem pump_fresh_holds : holds% pump_fresh := by
  holds_by_invariants
