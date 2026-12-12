import { BOARD } from "core/data.js";
import type { SeatState } from "core/protocol.js";
import { SQ_COLOR, SQ_INK, SQ_LONG, SQ_SHORT } from "./names";
import { Token } from "./Token";

const COLS = 9;
export function Board({ players, current }: { players: SeatState[]; current: number }) {
  return (
    <div className="board" role="img" aria-label="Game board, 54 squares from Start to Finish">
      {BOARD.map((sq, i) => {
        const row = Math.floor(i / COLS), c = i % COLS, col = row % 2 ? COLS - 1 - c : c;
        const here = players.filter((p) => p.pos === i && !p.out);
        return (
          <div key={i} className="sq" title={`${i}: ${SQ_LONG[sq]}`} style={{ gridRow: 6 - row, gridColumn: col + 1, background: SQ_COLOR[sq], color: SQ_INK[sq] }}>
            <span className="sqn">{i}</span><span className="sql">{SQ_SHORT[sq]}</span>
            <div className="toks">{here.map((p) => (
              <div key={p.id} className={"tk" + (p.id === current ? " on" : "")}><Token seat={p.id} size={26} bot={p.isBot} /><span className="tag">{p.name.slice(0, 6)}</span></div>))}</div>
          </div>
        );
      })}
    </div>
  );
}
