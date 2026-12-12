import { TOKENS } from "./names";
const POLY: Record<string, string> = {
  square: "6,6 94,6 94,94 6,94", diamond: "50,2 98,50 50,98 2,50", triangle: "50,6 96,92 4,92",
  hexagon: "26,6 74,6 98,50 74,94 26,94 2,50", pentagon: "50,4 96,38 78,94 22,94 4,38",
};
/** Token: own colour, shape and currency symbol; computer players show a robot face instead of the symbol (decision D27). */
export function Token({ seat, size = 30, bot = false }: { seat: number; size?: number; bot?: boolean }) {
  const t = TOKENS[seat % 6];
  const dy = t.shape === "triangle" ? 8 : t.shape === "pentagon" ? 6 : 0;
  return (
    <svg width={size} height={size} viewBox="0 0 100 100" aria-hidden="true" style={{ flex: "none", display: "block" }}>
      {t.shape === "circle" ? (<><circle cx="50" cy="50" r="47" fill="#23262b" /><circle cx="50" cy="50" r="42" fill="#fff" /><circle cx="50" cy="50" r="36" fill={t.fill} /></>) : (<>
        <polygon points={POLY[t.shape]} fill="#23262b" stroke="#23262b" strokeWidth="9" strokeLinejoin="round" /><polygon points={POLY[t.shape]} fill="#fff" stroke="#fff" strokeWidth="5" strokeLinejoin="round" />
        <polygon points={POLY[t.shape]} fill={t.fill} transform="translate(50 50) scale(.86) translate(-50 -50)" /></>)}
      {bot ? (<g fill="none" stroke={t.ink} strokeWidth="6" strokeLinecap="round"><rect x="31" y={36 + dy} width="38" height="30" rx="7" /><path d={`M50 ${36 + dy}V${28 + dy}`} /><circle cx="42" cy={51 + dy} r="2" fill={t.ink} /><circle cx="58" cy={51 + dy} r="2" fill={t.ink} /></g>)
        : (<text x="50" y={64 + dy} textAnchor="middle" fontSize="44" fontWeight="700" fill={t.ink} fontFamily="inherit">{t.sym}</text>)}
    </svg>
  );
}
