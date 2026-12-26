"use client";

type Props = {
  rollDeg?: number;
  pitchDeg?: number;
  headingDeg?: number;
  airspeedMps?: number;
  altitudeM?: number;
  climbMps?: number;
  flightMode?: string;
  armed?: boolean;
};

const PITCH_MARKS = [-20, -10, 10, 20];
const BANK_TICKS = [-45, -30, -15, 0, 15, 30, 45];

export default function ArtificialHorizon({
  rollDeg = 0,
  pitchDeg = 0,
  headingDeg = 0,
  airspeedMps,
  altitudeM,
  climbMps,
  flightMode,
  armed,
}: Props) {
  const clampedPitch = Math.max(-35, Math.min(35, pitchDeg));
  const clampedRoll = Math.max(-60, Math.min(60, rollDeg));
  const pitchOffsetPx = clampedPitch * 2.1; // 1° ≈ 2.1 px
  const hdgNorm = ((Math.round(headingDeg) % 360) + 360) % 360;

  return (
    <div className="relative overflow-hidden rounded-xl border border-slate-600/30 bg-[#0b1017] shadow-inner">
      <svg
        viewBox="0 0 360 156"
        className="block h-[156px] w-full select-none"
        role="img"
        aria-label={`Yapay ufuk: Yatış ${clampedRoll.toFixed(1)} derece, Yunuslama ${clampedPitch.toFixed(1)} derece`}
      >
        <defs>
          <clipPath id="pfd-clip">
            <rect x="0" y="0" width="360" height="156" />
          </clipPath>
          <linearGradient id="sky-grad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#14325c" />
            <stop offset="100%" stopColor="#2965af" />
          </linearGradient>
          <linearGradient id="gnd-grad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#5a3f28" />
            <stop offset="100%" stopColor="#241910" />
          </linearGradient>
        </defs>

        <g clipPath="url(#pfd-clip)">
          {/* Dönen gökyüzü / zemin ve pitch merdiveni */}
          <g transform={`translate(180, 78) rotate(${-clampedRoll}) translate(0, ${pitchOffsetPx})`}>
            <rect x="-260" y="-260" width="520" height="260" fill="url(#sky-grad)" />
            <rect x="-260" y="0" width="520" height="260" fill="url(#gnd-grad)" />
            <line x1="-260" y1="0" x2="260" y2="0" stroke="#e2e8f0" strokeWidth="1.8" />

            {PITCH_MARKS.map((deg) => {
              const y = -deg * 2.1;
              return (
                <g key={deg}>
                  <line x1="-34" y1={y} x2="-10" y2={y} stroke="#e2e8f0" strokeWidth="1.2" opacity="0.85" />
                  <line x1="10" y1={y} x2="34" y2={y} stroke="#e2e8f0" strokeWidth="1.2" opacity="0.85" />
                  <text
                    x="-40"
                    y={y + 3.5}
                    textAnchor="end"
                    fill="#e2e8f0"
                    fontSize="9"
                    fontFamily="monospace"
                  >
                    {deg > 0 ? `+${deg}` : deg}
                  </text>
                  <text
                    x="40"
                    y={y + 3.5}
                    textAnchor="start"
                    fill="#e2e8f0"
                    fontSize="9"
                    fontFamily="monospace"
                  >
                    {deg > 0 ? `+${deg}` : deg}
                  </text>
                </g>
              );
            })}
          </g>

          {/* Üst yatış yayı */}
          <g transform="translate(180, 78)">
            <path
              d="M -46 -46 A 65 65 0 0 1 46 -46"
              fill="none"
              stroke="rgba(241,245,249,0.55)"
              strokeWidth="1.2"
            />
            {BANK_TICKS.map((ang) => {
              const rad = ((ang - 90) * Math.PI) / 180;
              const x1 = Math.cos(rad) * 65;
              const y1 = Math.sin(rad) * 65;
              const len = ang % 30 === 0 ? 7 : 4;
              const x2 = Math.cos(rad) * (65 + len);
              const y2 = Math.sin(rad) * (65 + len);
              return (
                <line
                  key={ang}
                  x1={x1}
                  y1={y1}
                  x2={x2}
                  y2={y2}
                  stroke="#f1f5f9"
                  strokeWidth={ang === 0 ? 1.8 : 1.1}
                  opacity="0.85"
                />
              );
            })}
            {/* Hareketli yatış oku */}
            <g transform={`rotate(${-clampedRoll})`}>
              <polygon points="0,-64 -4,-56 4,-56" fill="#f59e0b" />
            </g>
          </g>

          {/* Sabit uçak referans nişangâhı */}
          <g stroke="#f59e0b" strokeWidth="2.4" fill="none" strokeLinecap="round">
            <line x1="126" y1="78" x2="158" y2="78" />
            <line x1="158" y1="78" x2="158" y2="85" />
            <line x1="202" y1="78" x2="234" y2="78" />
            <line x1="202" y1="78" x2="202" y2="85" />
            <circle cx="180" cy="78" r="2.8" fill="#f59e0b" stroke="#090c11" strokeWidth="1" />
          </g>

          {/* Sol IAS kutusu */}
          <g>
            <rect x="8" y="61" width="66" height="34" rx="5" fill="rgba(9,12,17,0.82)" stroke="rgba(148,163,184,0.35)" />
            <text x="14" y="73" fill="#94a3b8" fontSize="8.5" fontWeight="600">IAS m/s</text>
            <text x="68" y="88" textAnchor="end" fill="#ffffff" fontSize="14" fontWeight="700" fontFamily="monospace">
              {airspeedMps !== undefined ? airspeedMps.toFixed(1) : "—"}
            </text>
          </g>

          {/* Sağ ALT + VSI kutusu */}
          <g>
            <rect x="286" y="54" width="66" height="48" rx="5" fill="rgba(9,12,17,0.82)" stroke="rgba(148,163,184,0.35)" />
            <text x="292" y="66" fill="#94a3b8" fontSize="8.5" fontWeight="600">ALT m</text>
            <text x="346" y="82" textAnchor="end" fill="#ffffff" fontSize="14" fontWeight="700" fontFamily="monospace">
              {altitudeM !== undefined ? altitudeM.toFixed(1) : "—"}
            </text>
            <text x="346" y="95" textAnchor="end" fill={climbMps !== undefined && climbMps >= 0 ? "#4ade80" : "#fbbf24"} fontSize="9.5" fontFamily="monospace">
              {climbMps !== undefined ? `${climbMps >= 0 ? "+" : ""}${climbMps.toFixed(1)} m/s` : "—"}
            </text>
          </g>

          {/* Üst sol Mod ve sağ ARM rozeti */}
          {flightMode && (
            <g>
              <rect x="8" y="8" width="76" height="18" rx="4" fill="rgba(9,12,17,0.78)" stroke="rgba(59,130,246,0.5)" />
              <text x="46" y="20" textAnchor="middle" fill="#93c5fd" fontSize="9.5" fontWeight="700" fontFamily="monospace">
                {flightMode}
              </text>
            </g>
          )}
          {armed !== undefined && (
            <g>
              <rect
                x="284"
                y="8"
                width="68"
                height="18"
                rx="4"
                fill={armed ? "rgba(220,38,38,0.85)" : "rgba(15,23,42,0.82)"}
                stroke={armed ? "#fca5a5" : "rgba(148,163,184,0.35)"}
              />
              <text x="318" y="20" textAnchor="middle" fill="#ffffff" fontSize="9.5" fontWeight="700" fontFamily="monospace">
                {armed ? "ARMED" : "SAFE"}
              </text>
            </g>
          )}

          {/* Alt pusula ve roll/pitch özeti */}
          <rect x="0" y="132" width="360" height="24" fill="rgba(9,12,17,0.86)" />
          <text x="12" y="148" fill="#94a3b8" fontSize="9.5" fontFamily="monospace">
            R {rollDeg >= 0 ? "+" : ""}{rollDeg.toFixed(1)}°
          </text>
          <text x="180" y="148" textAnchor="middle" fill="#e2e8f0" fontSize="11" fontWeight="700" fontFamily="monospace">
            HDG {String(hdgNorm).padStart(3, "0")}°
          </text>
          <text x="348" y="148" textAnchor="end" fill="#94a3b8" fontSize="9.5" fontFamily="monospace">
            P {pitchDeg >= 0 ? "+" : ""}{pitchDeg.toFixed(1)}°
          </text>
        </g>
      </svg>
    </div>
  );
}
