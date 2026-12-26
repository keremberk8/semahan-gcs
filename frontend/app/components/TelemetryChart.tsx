"use client";

import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

export type ChartPoint = {
  time_s: number;
  alt_m?: number;
  airspeed_mps?: number;
  battery_v?: number;
  battery_a?: number;
};

type SeriesDef = {
  key: keyof Omit<ChartPoint, "time_s">;
  label: string;
  color: string;
  unit: string;
};

function formatClock(s: number): string {
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  return `${m}:${String(sec).padStart(2, "0")}`;
}

type Props = {
  title: string;
  data: ChartPoint[];
  series: SeriesDef[];
  domain?: [number | "auto" | "dataMin", number | "auto" | "dataMax"];
};

export default function TelemetryChart({
  title,
  data,
  series,
  domain = ["auto", "auto"],
}: Props) {
  return (
    <div className="rounded-xl border border-slate-700/50 bg-[#11161f] p-3">
      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-semibold uppercase tracking-wider text-slate-300">
          {title}
        </span>
        <div className="flex items-center gap-3">
          {series.map((s) => (
            <span key={s.key} className="flex items-center gap-1.5 text-[11px] text-slate-400">
              <span
                className="inline-block h-[3px] w-3.5 rounded-full"
                style={{ backgroundColor: s.color }}
              />
              {s.label} ({s.unit})
            </span>
          ))}
        </div>
      </div>
      <ResponsiveContainer width="100%" height={145}>
        <LineChart data={data} margin={{ top: 6, right: 6, bottom: 0, left: -12 }}>
          <CartesianGrid stroke="#1e293b" vertical={false} />
          <XAxis
            dataKey="time_s"
            type="number"
            domain={["dataMin", "dataMax"]}
            tickFormatter={formatClock}
            stroke="#334155"
            tick={{ fill: "#94a3b8", fontSize: 10 }}
            tickLine={false}
            interval="preserveStartEnd"
          />
          <YAxis
            domain={domain}
            stroke="#334155"
            tick={{ fill: "#94a3b8", fontSize: 10 }}
            tickLine={false}
            width={44}
          />
          <Tooltip
            isAnimationActive={false}
            cursor={{ stroke: "#64748b", strokeDasharray: "3 3" }}
            contentStyle={{
              backgroundColor: "#0f1520",
              border: "1px solid rgba(148,163,184,0.25)",
              borderRadius: 6,
              color: "#f1f5f9",
              fontSize: 11,
            }}
            labelFormatter={(v) => `t ${formatClock(Number(v))}`}
            formatter={(value, name) => {
              const s = series.find((x) => x.key === name);
              return [
                `${Number(value).toFixed(1)} ${s?.unit ?? ""}`,
                s?.label ?? String(name),
              ];
            }}
          />
          {series.map((s) => (
            <Line
              key={s.key}
              type="monotone"
              dataKey={s.key}
              stroke={s.color}
              strokeWidth={2}
              dot={false}
              isAnimationActive={false}
            />
          ))}
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
