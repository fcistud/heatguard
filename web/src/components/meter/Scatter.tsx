import type { MeterLogResponse } from "../../types";
import type { Way } from "../../lib/meterMatch";
import { boardOf } from "../../lib/meterMatch";

const SIZE = 440;
const LEFT = 34;
const FOOT = 40;
const TOP = 22;

/** Each reading against the board's figure for the same half hour. On the slanted line they agree. */
export function Scatter({ check, way }: { check: MeterLogResponse; way: Way }) {
  const points = check.rows.map((row) => ({ meter: row[1], board: boardOf(row, way) }));
  const all = points.flatMap((p) => [p.meter, p.board]);
  const low = Math.floor((Math.min(...all) - 0.5) / 2) * 2;
  const high = Math.ceil((Math.max(...all) + 0.5) / 2) * 2;
  const inner = SIZE - LEFT - 8;
  const x = (c: number) => LEFT + ((c - low) / (high - low)) * inner;
  const y = (c: number) => TOP + inner - ((c - low) / (high - low)) * inner;
  const ticks = Array.from({ length: (high - low) / 2 + 1 }, (_, i) => low + 2 * i);
  const acts = check.stop_c - check.early_c;
  const missed = new Set(check[way].missed);
  const band = `M${x(low)} ${y(low + 1)}L${x(high - 1)} ${y(high)}H${x(high)}V${y(high - 1)}L${x(low + 1)} ${y(low)}H${x(low)}z`;
  return (
    <svg
      role="img" viewBox={`0 0 ${SIZE} ${TOP + inner + FOOT}`} className="block w-full max-w-[440px] print:max-w-[260px]"
      aria-label={`Meter against board. ${check[way].within_1c_pct}% of ${points.length} readings are within 1 °C.`}
    >
      <path d={band} fill="#f0f0ee" />
      <rect x={x(check.stop_c)} y={y(acts)} width={x(high) - x(check.stop_c)} height={y(low) - y(acts)} fill="#a12026" fillOpacity="0.07" />
      {ticks.map((c) => (
        <g key={c} fontSize="12" fill="#50535a">
          <line x1={x(c)} x2={x(c)} y1={y(low)} y2={y(low) + 5} stroke="#8d9097" />
          <line x1={x(low) - 5} x2={x(low)} y1={y(c)} y2={y(c)} stroke="#8d9097" />
          <text x={x(c)} y={y(low) + 19} textAnchor="middle">{c}</text>
          <text x={x(low) - 9} y={y(c) + 4} textAnchor="end">{c}</text>
        </g>
      ))}
      <path d={`M${x(low)} ${y(high)}V${y(low)}H${x(high)}`} fill="none" stroke="#8d9097" />
      <line x1={x(low)} y1={y(low)} x2={x(high)} y2={y(high)} stroke="#50535a" strokeDasharray="4 4" />
      <path d={`M${x(check.stop_c)} ${y(high)}V${y(low)}M${x(low)} ${y(acts)}H${x(high)}`} stroke="#17181b" />
      {points.map((p, k) => !missed.has(k) && <circle key={k} cx={x(p.meter)} cy={y(p.board)} r="2.4" fill="#17181b" fillOpacity="0.3" />)}
      {points.map((p, k) => missed.has(k) && (
        <rect key={k} x={x(p.meter) - 3} y={y(p.board) - 3} width="6" height="6" fill="#a12026" stroke="#fff" strokeWidth="0.7" />
      ))}
      <text x={x(high) - 6} y={y(low) - 8} textAnchor="end" fontSize="13" fontWeight="650" fill="#a12026">Missed</text>
      <text x={x(low) + 6} y={y(high) + 14} fontSize="13" fontWeight="650" fill="#17181b">Board stops first</text>
      <text x={x(check.stop_c) + 5} y={y(high) + 14} fontSize="12" fill="#17181b">Stop line, {check.stop_c.toFixed(1)}</text>
      <text x={0} y={12} fontSize="12" fill="#50535a">Board, °C</text>
      <text x={x(high)} y={y(low) + 35} textAnchor="end" fontSize="12" fill="#50535a">Meter, °C</text>
    </svg>
  );
}
