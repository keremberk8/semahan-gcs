const G = 9.81;
const DEG = Math.PI / 180;

export type ReleaseInputs = {
  groundspeed_mps: number;
  altitude_m: number;
  heading_deg: number; // Uçağın uçuş yönü (°)
  wind_speed_mps: number;
  wind_from_deg: number; // Rüzgarın geldiği yön (°)
  use_drag: boolean;
  mass_kg: number;
  cd: number;
  area_m2: number;
  air_density_kgm3: number;
};

export type ReleaseSolution = {
  offset_north_m: number; // Hedefe göre bırakma noktası (m)
  offset_east_m: number;
  fall_time_s: number;
  forward_carry_m: number;
  wind_drift_m: number;
  impact_speed_mps: number;
  model: "drag" | "vacuum";
};

function solveVacuum(inputs: ReleaseInputs): ReleaseSolution {
  const {
    groundspeed_mps,
    altitude_m,
    heading_deg,
    wind_speed_mps,
    wind_from_deg,
  } = inputs;

  const fall_time_s = Math.sqrt((2 * Math.max(0, altitude_m)) / G);
  const forward_carry_m = groundspeed_mps * fall_time_s;
  const wind_drift_m = wind_speed_mps * fall_time_s;
  const push_deg = wind_from_deg + 180;

  const carry_north_m = forward_carry_m * Math.cos(heading_deg * DEG);
  const carry_east_m = forward_carry_m * Math.sin(heading_deg * DEG);
  const drift_north_m = wind_drift_m * Math.cos(push_deg * DEG);
  const drift_east_m = wind_drift_m * Math.sin(push_deg * DEG);

  const v_down = G * fall_time_s;
  const impact_speed_mps = Math.hypot(
    groundspeed_mps * Math.cos(heading_deg * DEG) +
      wind_speed_mps * Math.cos(push_deg * DEG),
    groundspeed_mps * Math.sin(heading_deg * DEG) +
      wind_speed_mps * Math.sin(push_deg * DEG),
    v_down
  );

  return {
    fall_time_s,
    forward_carry_m,
    wind_drift_m,
    offset_north_m: -(carry_north_m + drift_north_m),
    offset_east_m: -(carry_east_m + drift_east_m),
    impact_speed_mps,
    model: "vacuum",
  };
}

/**
 * 3B sayısal entegrasyon (RK4) ile hava direnci ve rüzgar kuplajı hesabı.
 * Koordinatlar: x = Kuzey, y = Doğu, z = Yukarı (z=0 zemin).
 */
function solveWithDrag(inputs: ReleaseInputs): ReleaseSolution {
  const {
    groundspeed_mps,
    altitude_m,
    heading_deg,
    wind_speed_mps,
    wind_from_deg,
    mass_kg,
    cd,
    area_m2,
    air_density_kgm3,
  } = inputs;

  const mass = Math.max(0.05, mass_kg);
  const k = (0.5 * Math.max(0.1, air_density_kgm3) * Math.max(0, cd) * Math.max(0, area_m2)) / mass;

  const push_rad = (wind_from_deg + 180) * DEG;
  const wn = wind_speed_mps * Math.cos(push_rad);
  const we = wind_speed_mps * Math.sin(push_rad);

  const hdg_rad = heading_deg * DEG;
  const v0n = groundspeed_mps * Math.cos(hdg_rad);
  const v0e = groundspeed_mps * Math.sin(hdg_rad);

  type State = [number, number, number, number, number, number]; // n, e, z, vn, ve, vz
  const deriv = (s: State): State => {
    const rvn = s[3] - wn;
    const rve = s[4] - we;
    const rvz = s[5];
    const relSpeed = Math.hypot(rvn, rve, rvz);
    const an = -k * relSpeed * rvn;
    const ae = -k * relSpeed * rve;
    const az = -G - k * relSpeed * rvz;
    return [s[3], s[4], s[5], an, ae, az];
  };

  let state: State = [0, 0, Math.max(0, altitude_m), v0n, v0e, 0];
  let t = 0;
  const dt = 0.01;
  const maxT = 120;

  while (state[2] > 0 && t < maxT) {
    const prev = state;
    const k1 = deriv(state);
    const s2 = state.map((v, i) => v + 0.5 * dt * k1[i]) as State;
    const k2 = deriv(s2);
    const s3 = state.map((v, i) => v + 0.5 * dt * k2[i]) as State;
    const k3 = deriv(s3);
    const s4 = state.map((v, i) => v + dt * k3[i]) as State;
    const k4 = deriv(s4);
    const next = state.map(
      (v, i) => v + (dt / 6) * (k1[i] + 2 * k2[i] + 2 * k3[i] + k4[i])
    ) as State;

    if (next[2] <= 0 && prev[2] > next[2]) {
      const frac = prev[2] / (prev[2] - next[2]);
      state = prev.map((v, i) => v + frac * (next[i] - v)) as State;
      t += frac * dt;
      break;
    }
    state = next;
    t += dt;
  }

  const totalN = state[0];
  const totalE = state[1];
  const forward_carry_m = Math.max(0, totalN * Math.cos(hdg_rad) + totalE * Math.sin(hdg_rad));
  const wind_drift_m = Math.hypot(
    totalN - forward_carry_m * Math.cos(hdg_rad),
    totalE - forward_carry_m * Math.sin(hdg_rad)
  );
  const impact_speed_mps = Math.hypot(state[3], state[4], state[5]);

  return {
    offset_north_m: -totalN,
    offset_east_m: -totalE,
    fall_time_s: t,
    forward_carry_m,
    wind_drift_m,
    impact_speed_mps,
    model: "drag",
  };
}

export function solveRelease(inputs: ReleaseInputs): ReleaseSolution {
  if (inputs.use_drag && inputs.area_m2 > 0 && inputs.cd > 0) {
    return solveWithDrag(inputs);
  }
  return solveVacuum(inputs);
}