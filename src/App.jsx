import React, { useEffect, useMemo, useState } from "react";

/** ====== YOUR LEAGUE SETTINGS ====== */
const LEAGUE_SIZE = 10;
const ROSTER_SLOTS = { QB: 1, RB: 2, WR: 2, TE: 1, FLEX: 1, DST: 1, K: 1 };
const BENCH_SLOTS = 7; // informational; bench fills with any extra players
/** =================================== */

const LS_KEY = "keeper-draft-lite-v2";

export default function App() {
  // state
  const [players, setPlayers] = useState([]);
  const [query, setQuery] = useState("");
  const [posFilter, setPosFilter] = useState("ALL"); // ALL,QB,RB,WR,TE,FLEX,DST,K
  const [hideKept, setHideKept] = useState(true);
  const [hideTaken, setHideTaken] = useState(false);
  const [taken, setTaken] = useState({});   // id -> true
  const [mine, setMine] = useState({});     // id -> true
  const [queue, setQueue] = useState({});   // id -> true
  const [undoStack, setUndoStack] = useState([]);
  const [sortMode, setSortMode] = useState("RANK"); // "RANK" | "VALUE" | "ADP"
  const [dark, setDark] = useState(false);

  // load players + restore state
  useEffect(() => {
    (async () => {
      const saved = safeParse(localStorage.getItem(LS_KEY)) || {};
      setTaken(saved.taken || {});
      setMine(saved.mine || {});
      setQueue(saved.queue || {});
      setHideKept(saved.hideKept ?? true);
      setHideTaken(saved.hideTaken ?? false);
      setPosFilter(saved.posFilter || "ALL");
      setQuery(saved.query || "");
      setSortMode(saved.sortMode || "RANK");
      setDark(saved.dark ?? false);

      const res = await fetch("/players.json", { cache: "no-store" });
      if (!res.ok) throw new Error("Failed to load players.json");
      const raw = await res.json();

      // normalize keys (accept lowercase or ESPN-style)
      const data = raw.map((p) => {
        const name = p.name ?? p.Player ?? p.player;
        const pos  = p.pos  ?? p.POS    ?? p.position;
        const team = p.team ?? p.Team   ?? p.team_abbr;
        const bye  = toNum(p.bye ?? p.Bye);
        const rank = toNum(p.rank ?? p.Rank);
        const adp  = toNum(p.adp ?? p.ESPN ?? p.ADP);
        const kept = !!(p.kept ?? p.KEPT ?? false);
        return {
          id: `${name}_${team}_${pos}`,
          name, pos, team, bye, rank, adp, kept
        };
      });

      setPlayers(data);
    })().catch((e) => console.error(e));
  }, []);

  // persist state
  useEffect(() => {
    localStorage.setItem(
      LS_KEY,
      JSON.stringify({ taken, mine, queue, hideKept, hideTaken, posFilter, query, sortMode, dark })
    );
  }, [taken, mine, queue, hideKept, hideTaken, posFilter, query, sortMode, dark]);

  // counts for "Your Needs" (starters only)
  const myCounts = useMemo(() => {
    const c = { QB: 0, RB: 0, WR: 0, TE: 0, FLEX: 0, DST: 0, K: 0 };
    players.forEach((p) => {
      if (mine[p.id]) {
        const pos = p.pos === "DEF" ? "DST" : p.pos;
        if (pos in c) c[pos]++;
      }
    });
    // FLEX approximation: extra RB/WR/TE beyond starter slots fills FLEX
    const overRB = Math.max(0, (c.RB || 0) - (ROSTER_SLOTS.RB || 0));
    const overWR = Math.max(0, (c.WR || 0) - (ROSTER_SLOTS.WR || 0));
    const overTE = Math.max(0, (c.TE || 0) - (ROSTER_SLOTS.TE || 0));
    c.FLEX = Math.min(ROSTER_SLOTS.FLEX || 0, overRB + overWR + overTE);
    return c;
  }, [players, mine]);

  const benchCount = useMemo(() => {
    const totalStarters =
      ROSTER_SLOTS.QB + ROSTER_SLOTS.RB + ROSTER_SLOTS.WR +
      ROSTER_SLOTS.TE + ROSTER_SLOTS.FLEX + ROSTER_SLOTS.DST + ROSTER_SLOTS.K;
    const mineCount = Object.keys(mine).length;
    return Math.max(0, mineCount - totalStarters);
  }, [mine]);

  const needScore = (pos) =>
    Math.max(0, (ROSTER_SLOTS[pos] || 0) - (myCounts[pos] || 0));

  // remaining per position (available, not kept, not taken)
  const remainingByPos = useMemo(() => {
    const c = { QB:0, RB:0, WR:0, TE:0, DST:0, K:0 };
    players.forEach(p => {
      const key = p.pos === "DEF" ? "DST" : p.pos;
      if (c[key] == null) return;
      if (!p.kept && !taken[p.id]) c[key]++;
    });
    return c;
  }, [players, taken]);

  // comparator based on sortMode
  const compare = (a, b) => {
    if (sortMode === "ADP") {
      return (a.adp ?? 9999) - (b.adp ?? 9999);
    }
    if (sortMode === "VALUE") {
      const va = (a.adp ?? 9999) - (a.rank ?? 9999); // bigger = more value
      const vb = (b.adp ?? 9999) - (b.rank ?? 9999);
      return (vb - va) || ((a.rank ?? 9999) - (b.rank ?? 9999));
    }
    // default: rank
    return (a.rank ?? 9999) - (b.rank ?? 9999);
  };

  // filters + sorting
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return players
      .filter((p) => {
        const posOK =
          posFilter === "ALL" ||
          (posFilter === "FLEX" && ["RB","WR","TE"].includes(p.pos)) ||
          p.pos === posFilter;
        if (!posOK) return false;
        if (hideKept && p.kept) return false;
        if (hideTaken && taken[p.id]) return false;
        if (q) {
          const txt = `${p.name} ${p.team} ${p.pos}`.toLowerCase();
          if (!txt.includes(q)) return false;
        }
        return true;
      })
      .sort(compare);
  }, [players, posFilter, hideKept, hideTaken, query, taken, sortMode]);

  // suggestions: need -> rank -> adp + small value bonus
  const suggestions = useMemo(() => {
    const pool = players.filter((p) => !p.kept && !taken[p.id]);
    const scored = pool.map((p) => {
      const valueBonus = Math.max(0, (p.adp ?? 1000) - (p.rank ?? 1000)); // only positive value
      return {
        p,
        score:
          needScore(p.pos) * 1000 +
          (1000 - (p.rank ?? 1000)) * 10 +
          (1000 - (p.adp ?? 1000)) +
          valueBonus * 5,
      };
    });
    return scored.sort((a, b) => b.score - a.score).slice(0, 5).map((s) => s.p);
  }, [players, taken, myCounts]);

  // actions
  const draftToMe = (p) => {
    setUndoStack((u) => [{ type: "mine", id: p.id }, ...u]);
    setMine((m) => ({ ...m, [p.id]: true }));
    setTaken((t) => ({ ...t, [p.id]: true }));
    // unqueue if drafted
    setQueue((q) => { const { [p.id]: _, ...rest } = q; return rest; });
  };
  const markTaken = (p) => {
    if (mine[p.id]) return;
    setUndoStack((u) => [{ type: "taken", id: p.id }, ...u]);
    setTaken((t) => ({ ...t, [p.id]: true }));
    setQueue((q) => { const { [p.id]: _, ...rest } = q; return rest; });
  };
  const undo = () => {
    const last = undoStack[0];
    if (!last) return;
    setUndoStack((u) => u.slice(1));
    if (last.type === "mine") {
      setMine((m) => { const { [last.id]: _, ...rest } = m; return rest; });
      setTaken((t) => { const { [last.id]: _, ...rest } = t; return rest; });
    } else if (last.type === "taken") {
      setTaken((t) => { const { [last.id]: _, ...rest } = t; return rest; });
    }
  };
  const removeFromMyTeam = (p) => {
    setMine((m) => { const { [p.id]: _, ...rest } = m; return rest; });
    setTaken((t) => { const { [p.id]: _, ...rest } = t; return rest; });
  };
  const toggleQueue = (p) => setQueue(q => ({...q, [p.id]: !q[p.id]}));

  // helpers for UI
  const myTeamList = players.filter(p => mine[p.id]);
  const hasByeConflict = (p) => {
    if (!p?.bye) return false;
    return myTeamList.some(t => t.pos === p.pos && t.bye && t.bye === p.bye);
  };

  const posButtons = ["ALL", "QB", "RB", "WR", "TE", "FLEX", "DST", "K"];

  // inner component so it can see `dark`
  function Card({ title, right, children }) {
    return (
      <div style={{...s.card, ...(dark ? s.darkCard : {})}}>
        <div style={{display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:8}}>
          <h3 style={s.cardTitle}>{title}</h3>
          {right ?? null}
        </div>
        {children}
      </div>
    );
  }

  return (
    <div style={{...s.page, ...(dark ? s.darkPage : {})}}>
      <header style={{...s.header, ...(dark ? s.darkHeader : {})}}>
        <div style={{display:"flex", alignItems:"center", gap:10}}>
          <h2 style={{ margin: 0 }}>Keeper Draft Lite</h2>
          <span style={{fontSize:12, opacity:.8}}>10-team • Starters {Object.values(ROSTER_SLOTS).reduce((a,b)=>a+b,0)} • Bench {BENCH_SLOTS}</span>
        </div>
        <div style={s.controls}>
          <input
            id="search"
            autoFocus
            placeholder="Search players…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            style={s.search}
          />

          <div style={s.row}>
            {posButtons.map((p) => (
              <button
                key={p}
                onClick={() => setPosFilter(p)}
                style={{
                  ...s.chip,
                  ...(dark ? s.darkChip : {}),
                  ...(posFilter === p ? (dark ? s.darkChipOn : s.chipOn) : {})
                }}
              >
                {p}{(p!=="ALL" && p!=="FLEX" && remainingByPos[p]!=null) ? ` (${remainingByPos[p]})` : ""}
              </button>
            ))}
          </div>

          <div style={s.row}>
            <span style={{ fontSize: 12, opacity:.8 }}>Sort:</span>
            <button
              onClick={() => setSortMode("RANK")}
              style={{ ...s.chip, ...(dark ? s.darkChip : {}), ...(sortMode === "RANK" ? (dark ? s.darkChipOn : s.chipOn) : {}) }}
            >
              Rank
            </button>
            <button
              onClick={() => setSortMode("VALUE")}
              style={{ ...s.chip, ...(dark ? s.darkChip : {}), ...(sortMode === "VALUE" ? (dark ? s.darkChipOn : s.chipOn) : {}) }}
            >
              Value (ADP vs Rank)
            </button>
            <button
              onClick={() => setSortMode("ADP")}
              style={{ ...s.chip, ...(dark ? s.darkChip : {}), ...(sortMode === "ADP" ? (dark ? s.darkChipOn : s.chipOn) : {}) }}
            >
              ADP
            </button>
          </div>

          <div style={s.row}>
            <label style={s.chk}>
              <input
                type="checkbox"
                checked={hideKept}
                onChange={(e) => setHideKept(e.target.checked)}
              />
              Hide kept
            </label>
            <label style={s.chk}>
              <input
                type="checkbox"
                checked={hideTaken}
                onChange={(e) => setHideTaken(e.target.checked)}
              />
              Hide taken
            </label>
            <button onClick={undo} style={s.btnOutline}>Undo</button>
            <button onClick={()=>setDark(d=>!d)} style={s.btn}>{dark ? "Light" : "Dark"}</button>
          </div>
        </div>
      </header>

      <main style={s.main}>
        <section style={s.col}>
          <Card title="Your Needs">
            <div style={s.needs}>
              {Object.keys(ROSTER_SLOTS).map((pos) => (
                <div key={pos} style={s.needItem}>
                  <div style={s.needLabel}>{pos}</div>
                  <div
                    style={{
                      ...s.needBubble,
                      background: needScore(pos) > 0 ? (dark ? "#123019" : "#e8f5e9") : (dark ? "#1f2937" : "#f4f4f4"),
                      borderColor: needScore(pos) > 0 ? "#43a047" : (dark ? "#374151" : "#ccc"),
                      color: dark ? "#e2e8f0" : "#111"
                    }}
                  >
                    {Math.min(myCounts[pos] || 0, ROSTER_SLOTS[pos])}/{ROSTER_SLOTS[pos]}
                  </div>
                </div>
              ))}
            </div>
            <div style={{marginTop:8, fontSize:12, opacity:.8}}>
              Bench filled: {benchCount}/{BENCH_SLOTS}
            </div>
          </Card>

          <Card title="Top Suggestions">
            {suggestions.length === 0 ? (
              <div>—</div>
            ) : (
              <ul style={s.list}>
                {suggestions.map((p) => (
                  <li key={p.id} style={{ ...s.rowItem, ...(dark ? s.darkRowItem : {}), ...tierStyle(p.rank) }}>
                    <div>
                      <button onClick={()=>toggleQueue(p)} style={s.star}>{queue[p.id] ? "★" : "☆"}</button>
                      <b>{p.name}</b> • {p.pos} • {p.team} • Bye {p.bye ?? "-"}
                      {p.kept && <span style={s.badge}>KEPT</span>}
                      {(p.adp != null && p.rank != null) && <ValueBadge adp={p.adp} rank={p.rank} />}
                      {hasByeConflict(p) && <span title="Bye conflict" style={s.byeDot}>●</span>}
                    </div>
                    <div>
                      <button onClick={() => draftToMe(p)} style={s.btnPrimary}>Draft</button>
                      <button onClick={() => markTaken(p)} style={s.btn}>Taken</button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card title="Queue">
            <ul style={s.list}>
              {players.filter(p=>queue[p.id] && !taken[p.id] && !p.kept).map((p) => (
                <li key={p.id} style={{ ...s.rowItem, ...(dark ? s.darkRowItem : {}) }}>
                  <div><b>{p.name}</b> • {p.pos} • {p.team}</div>
                  <div>
                    <button onClick={()=>draftToMe(p)} style={s.btnPrimary}>Draft</button>
                    <button onClick={()=>toggleQueue(p)} style={s.btn}>Unstar</button>
                  </div>
                </li>
              ))}
              {Object.keys(queue).every(id=>!queue[id]) && <div>—</div>}
            </ul>
          </Card>

          <Card title="My Team">
            <ul style={s.list}>
              {players.filter((p) => mine[p.id]).map((p) => (
                <li key={p.id} style={{ ...s.rowItem, ...(dark ? s.darkRowItem : {}) }}>
                  <div>
                    <b>{p.name}</b> • {p.pos} • {p.team} • Bye {p.bye ?? "-"}
                    {(p.adp != null && p.rank != null) && <ValueBadge adp={p.adp} rank={p.rank} />}
                  </div>
                  <button onClick={() => removeFromMyTeam(p)} style={s.btn}>Remove</button>
                </li>
              ))}
              {Object.keys(mine).length === 0 && <div>—</div>}
            </ul>
          </Card>
        </section>

        <section style={s.col}>
          <Card
            title="Available Players"
            right={<span style={{fontSize:12, opacity:.8}}>Sort: {sortMode}</span>}
          >
            <ul style={s.list}>
              {filtered.map((p) => (
                <li
                  key={p.id}
                  style={{
                    ...s.rowItem,
                    ...(dark ? s.darkRowItem : {}),
                    opacity: taken[p.id] ? 0.5 : 1,
                    ...tierStyle(p.rank),
                  }}
                >
                  <div>
                    <button onClick={()=>toggleQueue(p)} style={s.star}>{queue[p.id] ? "★" : "☆"}</button>
                    <b>{p.name}</b> • {p.pos} • {p.team} • Bye {p.bye ?? "-"}
                    {p.kept && <span style={s.badge}>KEPT</span>}
                    {(p.adp != null && p.rank != null) && <ValueBadge adp={p.adp} rank={p.rank} />}
                    {hasByeConflict(p) && <span title="Bye conflict" style={s.byeDot}>●</span>}
                  </div>
                  <div>
                    <button onClick={() => draftToMe(p)} style={s.btnPrimary}>Draft</button>
                    <button onClick={() => markTaken(p)} style={s.btn}>Taken</button>
                  </div>
                </li>
              ))}
              {filtered.length === 0 && <div>No players match your filters.</div>}
            </ul>
          </Card>
        </section>
      </main>
    </div>
  );
}

/** ---------- small components & helpers ---------- */
function ValueBadge({ adp, rank }) {
  const diff = adp - rank; // positive = value (drafted later than your rank)
  if (!Number.isFinite(diff)) return null;
  if (diff >= 10) return <span style={s.badgeValue}>Value +{diff}</span>;
  if (diff <= -10) return <span style={s.badgeReach}>Reach {diff}</span>;
  return <span style={s.badgeNeutral}>±{diff}</span>;
}

function tierStyle(rank) {
  if (rank == null) return {};
  if (rank <= 12) return { background: "#f8fff4" };  // ~Tier 1
  if (rank <= 36) return { background: "#fffef3" };  // ~Tier 2
  if (rank <= 72) return { background: "#fff8f2" };  // ~Tier 3
  return {};
}

function toNum(x) {
  const n = Number(x);
  return Number.isFinite(n) ? n : undefined;
}
function safeParse(s) {
  try { return JSON.parse(s); } catch { return null; }
}

/** ---------- inline styles ---------- */
const s = {
  page: { fontFamily: "system-ui, Arial, sans-serif", padding: "8px 16px", maxWidth: 1200, margin: "0 auto" },
  darkPage: { background:"#0f172a", color:"#e2e8f0" },
  header: { position:"sticky", top:0, zIndex:10, background:"#fff", borderBottom:"1px solid #eee",
            display:"flex", justifyContent:"space-between", alignItems:"center", gap:12, flexWrap:"wrap", paddingBottom:8 },
  darkHeader: { background:"#0f172a", borderBottom:"1px solid #1f2937" },
  controls: { display: "flex", flexDirection: "column", gap: 8, minWidth: 280 },
  search: { padding: 10, fontSize: 16, width: 300, border:"1px solid #ccc", borderRadius:8 },
  row: { display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" },
  chip: { padding: "6px 10px", borderRadius: 20, border: "1px solid #ccc", background: "#fff", cursor: "pointer" },
  chipOn: { background: "#e3f2fd", borderColor: "#64b5f6" },
  darkChip: { background:"#0b1220", borderColor:"#334155", color:"#e2e8f0" },
  darkChipOn: { background:"#1e293b", borderColor:"#60a5fa", color:"#e2e8f0" },
  chk: { display: "flex", alignItems: "center", gap: 6 },
  main: { display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16, marginTop: 12 },
  col: { display: "flex", flexDirection: "column", gap: 16 },
  card: { border: "1px solid #ddd", borderRadius: 12, padding: 12, background: "#fff", boxShadow:"0 2px 10px rgba(0,0,0,.05)" },
  darkCard: { background:"#111827", borderColor:"#2d3748" },
  cardTitle: { margin: "4px 0 8px 0" },
  list: { listStyle: "none", padding: 0, margin: 0, display: "flex", flexDirection: "column", gap: 8 },
  rowItem: { display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, padding: 12, border: "1px solid #eee", borderRadius: 10 },
  darkRowItem: { background:"#0b1220", borderColor:"#253047" },
  btn: { padding: "6px 10px", borderRadius: 8, border: "1px solid #bbb", background: "#fff", cursor: "pointer" },
  btnPrimary: { padding:"8px 12px", borderRadius:8, border:"1px solid #1976d2", background:"#e3f2fd", fontWeight:600, cursor:"pointer" },
  btnOutline: { padding: "6px 10px", borderRadius: 8, border: "1px solid #666", background: "#fff", cursor: "pointer" },
  needs: { display: "grid", gridTemplateColumns: "repeat(7, minmax(0,1fr))", gap: 8 },
  needItem: { display: "flex", flexDirection: "column", alignItems: "center", gap: 6 },
  needLabel: { fontSize: 12, opacity:.8 },
  needBubble: { border: "1px solid", padding: "6px 10px", borderRadius: 18, minWidth: 48, textAlign: "center" },
  badge: { marginLeft: 8, padding: "2px 6px", borderRadius: 6, background: "#eee", fontSize: 12 },
  badgeValue:  { marginLeft:8, padding:"2px 6px", borderRadius:6, background:"#e8f5e9", border:"1px solid #43a047", fontSize:12 },
  badgeReach:  { marginLeft:8, padding:"2px 6px", borderRadius:6, background:"#ffebee", border:"1px solid #e53935", fontSize:12 },
  badgeNeutral:{ marginLeft:8, padding:"2px 6px", borderRadius:6, background:"#f1f1f1", border:"1px solid #bbb",  fontSize:12 },
  star: { marginRight:8, border:"1px solid #bbb", borderRadius:6, padding:"2px 6px", background:"#fff", cursor:"pointer" },
  byeDot: { marginLeft:8, color:"#ef6c00", fontWeight:700 },
};
