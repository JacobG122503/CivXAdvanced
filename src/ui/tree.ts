/**
 * The family tree: everyone a person descends from (as far back as the world goes) above them,
 * everyone descended from them below, siblings and partners beside. Drawn on a canvas so trees of
 * tens of thousands stay smooth; click someone to see them in the inspector, double-click to make
 * them the centre of the tree.
 */
import type { FamilyTreeMsg, TreeNode } from '../shared/messages';
import { esc } from './people';

const W = 172, H = 50, GX = 18, ROW = 104;
const SLOT = W + GX;

export interface Placed {
  n: TreeNode;
  x: number;
  y: number;
  /** Links to people drawn far off in the tree (a partner, a parent, a child), named on the box. */
  tags?: { text: string; kind: 1 | 2 }[];
}

/**
 * A drawn connection: a polyline (child links, couple bars), a dashed arc between partners who
 * can't sit side by side (1), or a dashed arc to a parent drawn elsewhere in the tree, where two
 * lines of the family meet (2).
 */
export interface Edge {
  pts: number[];
  kind: 0 | 1 | 2;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/**
 * Contour-packed tidy tree (Reingold–Tilford style). `kids(x)` are the subtrees under x, `size(x)`
 * the width of x's own unit. Returns each node's x offset from its parent's centre. Iterative, so
 * lines hundreds of generations deep are fine.
 */
function tidy(rootId: number, kids: (x: number) => number[], size: (x: number) => number): Map<number, number> {
  const order: number[] = [];
  const stack = [rootId];
  while (stack.length) {
    const x = stack.pop()!;
    order.push(x);
    for (const k of kids(x)) stack.push(k);
  }
  const L = new Map<number, number[]>(), R = new Map<number, number[]>();
  const off = new Map<number, number>();
  for (let i = order.length - 1; i >= 0; i--) {
    const x = order[i];
    const half = size(x) / 2;
    const ks = kids(x);
    if (!ks.length) {
      L.set(x, [-half]);
      R.set(x, [half]);
      continue;
    }
    // Pack the children left to right as tightly as their contours allow.
    let accL = L.get(ks[0])!.slice(), accR = R.get(ks[0])!.slice();
    const at = [0];
    for (let j = 1; j < ks.length; j++) {
      const cl = L.get(ks[j])!, cr = R.get(ks[j])!;
      let shift = -Infinity;
      for (let d = 0; d < Math.min(accR.length, cl.length); d++) shift = Math.max(shift, accR[d] - cl[d]);
      at.push(shift);
      for (let d = 0; d < cr.length; d++) {
        if (d < accR.length) accR[d] = cr[d] + shift;
        else {
          accR.push(cr[d] + shift);
          accL.push(cl[d] + shift);
        }
      }
    }
    // Centre the children under x.
    const mid = (at[0] + at[at.length - 1]) / 2;
    ks.forEach((k, j) => off.set(k, at[j] - mid));
    const l = [-half], r = [half];
    for (let d = 0; d < accL.length; d++) {
      l.push(accL[d] - mid);
      r.push(accR[d] - mid);
    }
    L.set(x, l);
    R.set(x, r);
    for (const k of ks) {
      L.delete(k);
      R.delete(k);
    }
  }
  return off;
}

/** Positions for every node: ancestors as a pedigree above, descendants as a tidy tree below. */
export function layout(msg: FamilyTreeMsg): Map<number, Placed> {
  const nodes = new Map(msg.nodes.map((n) => [n.id, n]));
  const pos = new Map<number, Placed>();
  const root = nodes.get(msg.root)!;
  const put = (id: number, x: number, row: number) => {
    const n = nodes.get(id);
    if (n && !pos.has(id)) pos.set(id, { n, x, y: row * ROW });
  };

  // Descendants of the root (they keep their own place even if they partner each other).
  const isDesc = new Set<number>([root.id]);
  {
    const stack = [root.id];
    while (stack.length) for (const k of nodes.get(stack.pop()!)?.kids ?? []) if (!isDesc.has(k) && nodes.has(k)) isDesc.add(k), stack.push(k);
  }
  // A descendant's unit: them with the partners they had children with (earliest first) and their
  // latest partner, the first two right beside them.
  const units = new Map<number, number[]>();
  const unit = (id: number) => {
    let out = units.get(id);
    if (out) return out;
    const n = nodes.get(id)!;
    const ps: number[] = [];
    const add = (p: number) => {
      if (p && nodes.has(p) && !isDesc.has(p) && !ps.includes(p)) ps.push(p);
    };
    const kids = n.kids.map((k) => nodes.get(k)).filter((c): c is TreeNode => !!c).sort((a, b) => a.born - b.born);
    for (const c of kids) add(c.mother === id ? c.father : c.mother);
    add(n.partner);
    out = [id];
    // The second on the left, the rest on the right (the left stays clear for their siblings).
    ps.forEach((p, i) => (i === 1 ? out!.unshift(p) : out!.push(p)));
    // With one partner, the person on the left.
    units.set(id, out);
    return out;
  };
  // Each child hangs under the first parent that reaches it.
  const claimed = new Set<number>([root.id]);
  const under = new Map<number, number[]>();
  {
    const stack = [root.id];
    while (stack.length) {
      const x = stack.pop()!;
      const mine: number[] = [];
      // By family (the other parent, in the order the partners sit), then oldest first.
      const u = unit(x);
      const side = (k: number) => {
        const c = nodes.get(k)!;
        const i = u.indexOf(c.mother === x ? c.father : c.mother);
        return i < 0 ? u.indexOf(x) : i;
      };
      const ks = [...nodes.get(x)!.kids].filter((k) => nodes.has(k)).sort((a, b) => side(a) - side(b) || nodes.get(a)!.born - nodes.get(b)!.born);
      for (const k of ks) {
        if (claimed.has(k)) continue;
        claimed.add(k);
        mine.push(k);
      }
      under.set(x, mine);
      for (const k of mine) stack.push(k);
    }
  }
  const downOff = tidy(root.id, (x) => under.get(x) ?? [], (x) => unit(x).length * SLOT);
  // Top-down: a unit's centre, its members side by side.
  const rootUnit = unit(root.id);
  const rootX = 0;
  {
    // The root sits at rootX, its partners either side.
    const centre0 = rootX + ((rootUnit.length - 1) / 2 - rootUnit.indexOf(root.id)) * SLOT;
    const stack: [number, number, number][] = [[root.id, centre0, 0]];
    while (stack.length) {
      const [x, cx, row] = stack.pop()!;
      const u = unit(x);
      u.forEach((m, i) => put(m, cx - ((u.length - 1) * SLOT) / 2 + i * SLOT, row));
      for (const k of under.get(x) ?? []) stack.push([k, cx + downOff.get(k)!, row + 1]);
    }
  }

  // Ancestors: each person's parents above them, father left, mother right.
  // Claimed breadth first, so a shared ancestor sits at the nearest generation it appears.
  const upParents = new Map<number, number[]>();
  {
    const seen = new Set<number>([root.id]);
    let frontier = [root.id];
    while (frontier.length) {
      const next: number[] = [];
      for (const x of frontier) {
        const n = nodes.get(x)!;
        const ps = [n.father, n.mother].filter((p) => p && nodes.has(p) && !seen.has(p) && !pos.has(p));
        ps.forEach((p) => seen.add(p));
        upParents.set(x, ps);
        next.push(...ps);
      }
      frontier = next;
    }
    // Generation by generation: each parent wants to sit just above their child (father left,
    // mother right); a row is then spread just enough that nobody overlaps, keeping its order.
    // Parents stay close to their children however many ancestors there are.
    let row = [root.id];
    const xOf = new Map<number, number>([[root.id, rootX]]);
    for (let r = -1; row.length; r--) {
      const ids: number[] = [], want: number[] = [];
      for (const x of row) {
        const ps = upParents.get(x) ?? [];
        ps.forEach((p, i) => {
          ids.push(p);
          want.push(xOf.get(x)! + (ps.length === 2 ? (i ? SLOT / 2 : -SLOT / 2) : 0));
        });
      }
      if (!ids.length) break;
      const n = ids.length;
      const fwd = want.slice(), back = want.slice();
      for (let i = 1; i < n; i++) fwd[i] = Math.max(fwd[i], fwd[i - 1] + SLOT);
      for (let i = n - 2; i >= 0; i--) back[i] = Math.min(back[i], back[i + 1] - SLOT);
      const xs = fwd.map((f, i) => (f + back[i]) / 2);
      for (let i = 1; i < n; i++) xs[i] = Math.max(xs[i], xs[i - 1] + SLOT);
      ids.forEach((id, i) => {
        xOf.set(id, xs[i]);
        put(id, xs[i], r);
      });
      row = ids;
    }
  }

  // Siblings to the left of the root (and partners beside it), the nearest in age closest, each
  // with their partner beside them.
  let left = rootX - (rootUnit.indexOf(root.id) + 1) * SLOT;
  const sibs = msg.nodes
    .filter((n) => n.id !== root.id && !pos.has(n.id) && ((root.mother && n.mother === root.mother) || (root.father && n.father === root.father)))
    .sort((a, b) => b.born - a.born);
  for (const s of sibs) {
    const partner = nodes.get(s.partner);
    if (partner && !pos.has(partner.id) && !isDesc.has(partner.id)) {
      put(partner.id, left, 0);
      left -= SLOT;
    }
    put(s.id, left, 0);
    left -= SLOT;
  }

  // Anyone left (a half-sibling's other parent, a second partner): at the end of the row of whoever
  // they connect to; the drawing links them.
  const rowEnd = new Map<number, number>();
  for (const p of pos.values()) rowEnd.set(p.y, Math.max(rowEnd.get(p.y) ?? -Infinity, p.x));
  for (let pass = 0; pass < 6; pass++) {
    let progress = false;
    for (const n of msg.nodes) {
      if (pos.has(n.id)) continue;
      let y: number | null = null;
      const partner = pos.get(n.partner);
      if (partner) y = partner.y;
      else
        for (const k of n.kids) {
          const c = pos.get(k);
          if (c) {
            y = c.y - ROW;
            break;
          }
        }
      if (y == null) {
        const par = pos.get(n.mother) ?? pos.get(n.father);
        if (par) y = par.y + ROW;
      }
      if (y == null) continue;
      const x = (rowEnd.get(y) ?? rootX - SLOT) + SLOT;
      rowEnd.set(y, x);
      pos.set(n.id, { n, x, y });
      progress = true;
    }
    if (!progress) break;
  }
  return pos;
}

/** Every line to draw, worked out once per layout. */
export function edges(pos: Map<number, Placed>): Edge[] {
  const out: Edge[] = [];
  const add = (pts: number[], kind: 0 | 1 | 2 = 0) => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i < pts.length; i += 2) {
      x0 = Math.min(x0, pts[i]);
      x1 = Math.max(x1, pts[i]);
      y0 = Math.min(y0, pts[i + 1]);
      y1 = Math.max(y1, pts[i + 1]);
    }
    out.push({ pts, kind, x0, y0: kind ? y0 - ROW * 0.45 : y0, x1, y1 });
  };
  for (const p of pos.values()) p.tags = undefined;
  /** Two people too far apart for a line: a tag on each box names the other. */
  const far = (a: Placed, b: Placed) => Math.abs(a.x - b.x) > SLOT * 3.5 || Math.abs(a.y - b.y) > ROW * 2.5;
  const tag = (p: Placed, text: string, kind: 1 | 2) => {
    const t = (p.tags ??= []);
    if (!t.some((x) => x.text === text)) t.push({ text, kind });
  };
  const nm = (p: Placed) => `${p.n.first} ${p.n.last}`;
  // Rows in x order: two people are side by side when nobody sits between them.
  const rows = new Map<number, Placed[]>();
  for (const p of pos.values()) {
    let r = rows.get(p.y);
    if (!r) rows.set(p.y, (r = []));
    r.push(p);
  }
  const index = new Map<number, number>();
  for (const r of rows.values()) {
    r.sort((a, b) => a.x - b.x);
    r.forEach((p, i) => index.set(p.n.id, i));
  }
  const adjacent = (a: Placed, b: Placed) => a.y === b.y && Math.abs(index.get(a.n.id)! - index.get(b.n.id)!) === 1;
  /**
   * Lines that run along a row's gap at one of a few heights, so ones that overlap sideways never
   * merge: the lowest free height for the span [x0, x1] in the band `band`.
   */
  const lanes = new Map<string, [number, number][][]>();
  const lane = (band: string, x0: number, x1: number, max: number) => {
    let ls = lanes.get(band);
    if (!ls) lanes.set(band, (ls = []));
    for (let i = 0; i < max; i++) {
      const l = (ls[i] ??= []);
      if (l.every(([a, b]) => x1 < a - 6 || x0 > b + 6)) {
        l.push([x0, x1]);
        return i;
      }
    }
    return max - 1;
  };
  // Couples: a bar between them when side by side, their children hanging from its middle; on the
  // same row but apart (a third partner, say), a bracket over the people between them, their
  // children hanging from the far partner; on different rows, a dashed arc.
  const anchor = new Map<string, [number, number]>();
  // How many partners each person has here: the one with more is the one the others gather round.
  const deg = new Map<number, number>();
  const pairs = new Set<string>();
  for (const p of pos.values()) {
    const others = [p.n.partner, ...p.n.kids.map((k) => pos.get(k)).map((c) => c && (c.n.mother === p.n.id ? c.n.father : c.n.mother))];
    for (const o of others) {
      if (!o || !pos.has(o)) continue;
      const k = o < p.n.id ? `${o}-${p.n.id}` : `${p.n.id}-${o}`;
      if (pairs.has(k)) continue;
      pairs.add(k);
      deg.set(o, (deg.get(o) ?? 0) + 1);
      deg.set(p.n.id, (deg.get(p.n.id) ?? 0) + 1);
    }
  }
  const seen = new Set<string>();
  const pairKey = (a: number, b: number) => (a < b ? `${a}-${b}` : `${b}-${a}`);
  const couple = (a: Placed, b: Placed) => {
    const k = pairKey(a.n.id, b.n.id);
    if (seen.has(k)) return;
    seen.add(k);
    const [l, r] = a.x < b.x ? [a, b] : [b, a];
    if (adjacent(l, r)) {
      add([l.x + W / 2, l.y, r.x - W / 2, r.y]);
      anchor.set(k, [(l.x + r.x) / 2, l.y]);
    } else if (l.y === r.y) {
      // Over the top, off-centre at both ends so it never runs into a line coming down to either.
      const hub = (deg.get(l.n.id) ?? 0) >= (deg.get(r.n.id) ?? 0) ? l : r;
      const other = hub === l ? r : l;
      const dir = Math.sign(other.x - hub.x);
      const hx = hub.x + (dir * W) / 4, ox = other.x - (dir * W) / 4;
      const top = l.y - H / 2;
      const y = top - 9 - 7 * lane(`k@${l.y}`, Math.min(hx, ox), Math.max(hx, ox), 3);
      add([hx, top, hx, y, ox, y, ox, top]);
      anchor.set(k, [other.x, other.y + H / 2]);
    } else if (far(l, r)) {
      tag(l, `♥ ${nm(r)}`, 1);
      tag(r, `♥ ${nm(l)}`, 1);
    } else add([l.x, l.y - H / 2, r.x, r.y - H / 2], 1);
  };
  for (const p of pos.values()) {
    const partner = pos.get(p.n.partner);
    if (partner) couple(p, partner);
    for (const k of p.n.kids) {
      const c = pos.get(k);
      const o = c && pos.get(c.n.mother === p.n.id ? c.n.father : c.n.mother);
      if (o) couple(p, o);
    }
  }
  // Children, by family: down from where their parents meet (or the one parent shown) to a line of
  // its own just above them, then to each child.
  const families = new Map<string, { ax: number; ay: number; kids: Placed[] }>();
  for (const c of pos.values()) {
    const m = pos.get(c.n.mother), f = pos.get(c.n.father);
    const from: [string, number, number][] = [];
    const both = m && f ? anchor.get(pairKey(m.n.id, f.n.id)) : undefined;
    if (both) from.push([pairKey(m!.n.id, f!.n.id), both[0], both[1]]);
    else {
      if (m) from.push([`${m.n.id}`, m.x, m.y + H / 2]);
      if (f) from.push([`${f.n.id}`, f.x, f.y + H / 2]);
    }
    for (const [k, ax, ay] of from) {
      if (ay >= c.y - H / 2 - 4) {
        // A parent drawn level with or below the child (two lines of the family meet).
        const par = k.includes('-') ? null : pos.get(+k);
        if (par && far(par, c)) {
          tag(c, `${par.n.sex === 'F' ? 'Mother' : 'Father'}: ${nm(par)}`, 2);
          tag(par, `${c.n.sex === 'F' ? 'Daughter' : 'Son'}: ${nm(c)}`, 2);
        } else add([ax, ay - H / 2, c.x, c.y - H / 2], 2);
        continue;
      }
      const key = `${k}@${c.y}`;
      let fam = families.get(key);
      if (!fam) families.set(key, (fam = { ax, ay, kids: [] }));
      fam.kids.push(c);
    }
  }
  for (const [key, fam] of families) {
    const top = fam.kids[0].y - H / 2;
    let x0 = fam.ax, x1 = fam.ax;
    for (const c of fam.kids) (x0 = Math.min(x0, c.x)), (x1 = Math.max(x1, c.x));
    const single = fam.kids.length === 1 && fam.kids[0].x === fam.ax;
    const y = single ? top : top - 9 - 7 * lane(`k${key.slice(key.indexOf('@'))}`, x0, x1, 3);
    add([fam.ax, fam.ay, fam.ax, y]);
    if (!single) {
      add([x0, y, x1, y]);
      for (const c of fam.kids) add([c.x, y, c.x, top]);
    }
  }
  return out;
}

export interface TreeActions {
  select(id: number): void;
  request(id: number): void;
}

export function initTree(a: TreeActions) {
  const box = document.getElementById('treeview')!;
  const canvas = box.querySelector('canvas')!;
  const title = document.getElementById('tree-title')!;
  const sub = document.getElementById('tree-sub')!;
  const tip = document.getElementById('tree-tip')!;
  const back = document.getElementById('tree-back') as HTMLButtonElement;
  const ctx = canvas.getContext('2d')!;
  let pos = new Map<number, Placed>();
  let list: Placed[] = [];
  let lines: Edge[] = [];
  /** Rows (by y) of people in x order, for picking. */
  let rows = new Map<number, Placed[]>();
  /** A refresh that came in mid-drag, applied when the drag ends. */
  let pending: FamilyTreeMsg | null = null;
  let root = 0;
  let selected = 0;
  let s = 1, ox = 0, oy = 0;
  let open = false;
  const history: number[] = [];
  let dpr = 1;
  let raf = 0;

  const draw = () => {
    raf = 0;
    const cw = canvas.width / dpr, ch = canvas.height / dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cw, ch);
    if (!list.length) return;
    ctx.setTransform(dpr * s, 0, 0, dpr * s, dpr * ox, dpr * oy);
    // Visible world rectangle, padded.
    const x0 = -ox / s - W, x1 = (cw - ox) / s + W, y0 = -oy / s - ROW, y1 = (ch - oy) / s + ROW;
    const vis = (p: Placed) => p.x >= x0 && p.x <= x1 && p.y >= y0 && p.y <= y1;

    // Lines, worked out at layout time: drawn when their box crosses the view.
    ctx.lineWidth = Math.max(1, 1.4 / s);
    ctx.strokeStyle = 'rgba(160, 185, 220, 0.42)';
    ctx.beginPath();
    for (const e of lines) {
      if (e.kind || e.x1 < x0 || e.x0 > x1 || e.y1 < y0 || e.y0 > y1) continue;
      const q = e.pts;
      ctx.moveTo(q[0], q[1]);
      for (let i = 2; i < q.length; i += 2) ctx.lineTo(q[i], q[i + 1]);
    }
    ctx.stroke();
    // Partners on different rows (pink), and parents shown elsewhere because two lines of the
    // family meet in them (grey): dashed arcs over the top.
    ctx.setLineDash([6 / s, 5 / s]);
    for (const kind of [1, 2]) {
      ctx.strokeStyle = kind === 1 ? 'rgba(255, 140, 190, 0.5)' : 'rgba(160, 185, 220, 0.4)';
      ctx.beginPath();
      for (const e of lines) {
        if (e.kind !== kind || e.x1 < x0 || e.x0 > x1 || e.y1 < y0 || e.y0 > y1) continue;
        const [ax, ay, bx, by] = e.pts;
        ctx.moveTo(ax, ay);
        ctx.bezierCurveTo(ax, ay - ROW * 0.45, bx, by - ROW * 0.45, bx, by);
      }
      ctx.stroke();
    }
    ctx.setLineDash([]);

    if (s < 0.15) {
      // Far out: plain blocks; spawned people in gold so they stand out.
      for (const p of list) {
        if (!vis(p)) continue;
        const n = p.n;
        ctx.globalAlpha = n.died != null ? 0.45 : 0.95;
        ctx.fillStyle = n.spawned ? '#ffc43d' : n.id === root ? '#50e1ff' : n.sex === 'F' ? '#c2678f' : '#4a82c4';
        ctx.fillRect(p.x - W / 2, p.y - H / 2, W, H);
      }
      ctx.globalAlpha = 1;
      ctx.lineWidth = 3 / s;
      for (const id of new Set([root, selected])) {
        const p = pos.get(id);
        if (!p) continue;
        ctx.strokeStyle = id === selected ? '#ffffff' : '#50e1ff';
        ctx.strokeRect(p.x - W / 2 - 4 / s, p.y - H / 2 - 4 / s, W + 8 / s, H + 8 / s);
      }
      return;
    }
    const detail = s >= 0.42;
    const r = 9;
    for (const p of list) {
      if (!vis(p)) continue;
      const n = p.n;
      const dead = n.died != null;
      const x = p.x - W / 2, y = p.y - H / 2;
      ctx.globalAlpha = dead ? 0.62 : 1;
      ctx.beginPath();
      ctx.roundRect(x, y, W, H, r);
      ctx.fillStyle = n.id === root ? 'rgba(18, 52, 72, 0.98)' : 'rgba(16, 24, 40, 0.96)';
      ctx.fill();
      ctx.lineWidth = n.id === selected ? 3 : n.id === root ? 2.4 : 1.4;
      ctx.strokeStyle = n.id === selected ? '#ffffff' : n.id === root ? '#50e1ff' : n.sex === 'F' ? '#ff7fb8' : '#58a8ff';
      ctx.stroke();
      if (detail) {
        ctx.textBaseline = 'middle';
        ctx.fillStyle = '#e8eef8';
        ctx.font = '600 13px ui-sans-serif, -apple-system, sans-serif';
        let tx = x + 10;
        if (n.spawned) {
          ctx.fillStyle = '#ffc43d';
          ctx.fillText('★', tx, y + 17);
          tx += 15;
          ctx.fillStyle = '#e8eef8';
        }
        const name = `${n.first} ${n.last}`;
        ctx.fillText(fit(name, W - (tx - x) - (n.fav ? 22 : 10)), tx, y + 17);
        if (n.fav) {
          ctx.fillStyle = '#ff6b9a';
          ctx.fillText('♥', x + W - 18, y + 17);
        }
        ctx.font = '11.5px ui-sans-serif, -apple-system, sans-serif';
        ctx.fillStyle = '#8d9bb3';
        ctx.fillText(dead ? `${n.born}–${n.died} · ${n.age}` : `b. ${n.born} · ${n.age}`, x + 10, y + 35);
        ctx.textAlign = 'right';
        ctx.fillText(`G${n.gen}`, x + W - 10, y + 35);
        ctx.textAlign = 'left';
        // Someone drawn far off: a tag over the bottom edge names them.
        if (p.tags) {
          ctx.font = '600 10.5px ui-sans-serif, -apple-system, sans-serif';
          const text = fit(p.tags.map((t) => t.text).join(' · '), W - 16);
          const tw = ctx.measureText(text).width + 12;
          ctx.beginPath();
          ctx.roundRect(p.x - tw / 2, y + H - 7, tw, 15, 7);
          ctx.fillStyle = 'rgba(16, 24, 40, 0.98)';
          ctx.fill();
          ctx.lineWidth = 1;
          ctx.strokeStyle = p.tags[0].kind === 1 ? 'rgba(255, 140, 190, 0.7)' : 'rgba(160, 185, 220, 0.6)';
          ctx.stroke();
          ctx.fillStyle = p.tags[0].kind === 1 ? '#ffb3d1' : '#c4d2e6';
          ctx.textAlign = 'center';
          ctx.fillText(text, p.x, y + H + 0.5);
          ctx.textAlign = 'left';
        }
      }
    }
    ctx.globalAlpha = 1;
  };

  const fitCache = new Map<string, string>();
  function fit(text: string, max: number) {
    const k = `${text}|${max}`;
    let v = fitCache.get(k);
    if (v != null) return v;
    v = text;
    if (ctx.measureText(v).width > max) {
      while (v.length > 1 && ctx.measureText(v + '…').width > max) v = v.slice(0, -1);
      v += '…';
    }
    if (fitCache.size > 20000) fitCache.clear();
    fitCache.set(k, v);
    return v;
  }

  const redraw = () => {
    if (!raf) raf = requestAnimationFrame(draw);
  };

  const resize = () => {
    dpr = window.devicePixelRatio || 1;
    const r = canvas.getBoundingClientRect();
    canvas.width = Math.max(1, Math.round(r.width * dpr));
    canvas.height = Math.max(1, Math.round(r.height * dpr));
    redraw();
  };
  new ResizeObserver(resize).observe(canvas);

  const viewSize = () => {
    const r = canvas.getBoundingClientRect();
    return [r.width, r.height];
  };
  function centerOn(id: number, scale = s) {
    const p = pos.get(id);
    if (!p) return;
    const [cw, ch] = viewSize();
    s = scale;
    ox = cw / 2 - p.x * s;
    oy = ch / 2 - p.y * s;
    redraw();
  }
  /** The scale at which the whole tree fits. */
  function fitScale() {
    if (!list.length) return 1;
    let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
    for (const p of list) {
      a = Math.min(a, p.x);
      b = Math.min(b, p.y);
      c = Math.max(c, p.x);
      d = Math.max(d, p.y);
    }
    const [cw, ch] = viewSize();
    return Math.min((cw - 40) / (c - a + W), (ch - 40) / (d - b + H));
  }
  function fitAll() {
    if (!list.length) return;
    let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
    for (const p of list) {
      a = Math.min(a, p.x - W / 2);
      b = Math.min(b, p.y - H / 2);
      c = Math.max(c, p.x + W / 2);
      d = Math.max(d, p.y + H / 2);
    }
    const [cw, ch] = viewSize();
    s = Math.min(1.2, (cw - 40) / (c - a), (ch - 40) / (d - b));
    ox = (cw - (c - a) * s) / 2 - a * s;
    oy = (ch - (d - b) * s) / 2 - b * s;
    redraw();
  }

  const hit = (cx: number, cy: number): Placed | null => {
    const wx = (cx - ox) / s, wy = (cy - oy) / s;
    const row = rows.get(Math.round(wy / ROW) * ROW);
    if (!row || Math.abs(wy - row[0].y) > H / 2) return null;
    // Binary search for the nearest box in the row.
    let lo = 0, hi = row.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (row[mid].x < wx) lo = mid + 1;
      else hi = mid;
    }
    for (const i of [lo - 1, lo]) {
      const p = row[i];
      if (p && Math.abs(wx - p.x) <= W / 2) return p;
    }
    return null;
  };

  // Pan, zoom, pick.
  let drag: { x: number; y: number; ox: number; oy: number; moved: boolean } | null = null;
  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    canvas.setPointerCapture(e.pointerId);
    drag = { x: e.clientX, y: e.clientY, ox, oy, moved: false };
    canvas.style.cursor = 'grabbing';
  });
  const endDrag = () => {
    drag = null;
    canvas.style.cursor = 'grab';
    if (pending) {
      const m = pending;
      pending = null;
      api.show(m);
    }
  };
  canvas.addEventListener('pointercancel', endDrag);
  canvas.addEventListener('lostpointercapture', () => drag && endDrag());
  canvas.addEventListener('pointermove', (e) => {
    const r = canvas.getBoundingClientRect();
    if (drag) {
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (!drag.moved && Math.abs(dx) + Math.abs(dy) <= 4) return;
      drag.moved = true;
      ox = drag.ox + dx;
      oy = drag.oy + dy;
      tip.hidden = true;
      redraw();
      return;
    }
    const p = hit(e.clientX - r.left, e.clientY - r.top);
    canvas.style.cursor = p ? 'pointer' : 'grab';
    if (p && s < 0.42) {
      tip.hidden = false;
      tip.innerHTML = `${p.n.spawned ? '<i class="star">★</i> ' : ''}<b>${esc(p.n.first)} ${esc(p.n.last)}</b> <span class="dim">${p.n.died != null ? `${p.n.born}–${p.n.died}` : `b. ${p.n.born}`}</span>`;
      tip.style.left = `${e.clientX - r.left + 14}px`;
      tip.style.top = `${e.clientY - r.top + 10}px`;
    } else tip.hidden = true;
  });
  canvas.addEventListener('pointerup', (e) => {
    const d = drag;
    endDrag();
    if (!d || d.moved) return;
    const r = canvas.getBoundingClientRect();
    const p = hit(e.clientX - r.left, e.clientY - r.top);
    if (p) {
      selected = p.n.id;
      a.select(p.n.id);
      redraw();
    }
  });
  canvas.addEventListener('dblclick', (e) => {
    const r = canvas.getBoundingClientRect();
    const p = hit(e.clientX - r.left, e.clientY - r.top);
    if (p && p.n.id !== root) {
      history.push(root);
      back.hidden = false;
      a.request(p.n.id);
    }
  });
  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      const r = canvas.getBoundingClientRect();
      const cx = e.clientX - r.left, cy = e.clientY - r.top;
      const k = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0018));
      const ns = Math.max(Math.min(0.02, fitScale() * 0.8), Math.min(3, s * k));
      ox = cx - ((cx - ox) / s) * ns;
      oy = cy - ((cy - oy) / s) * ns;
      s = ns;
      tip.hidden = true;
      redraw();
    },
    { passive: false },
  );

  const close = () => {
    open = false;
    box.classList.add('hidden');
    document.body.classList.remove('treeing');
  };
  document.getElementById('tree-close')!.onclick = close;
  document.getElementById('tree-fit')!.onclick = fitAll;
  document.getElementById('tree-root')!.onclick = () => centerOn(root, Math.max(s, 0.8));
  back.onclick = () => {
    const id = history.pop();
    back.hidden = !history.length;
    if (id) a.request(id);
  };
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && open && !(e.target as HTMLElement).closest('input, select, textarea')) close();
  });

  let refresh = 0;
  const api = {
    get isOpen() {
      return open;
    },
    get root() {
      return root;
    },
    /** Open on a person (a fresh start: no back history). */
    open(id: number) {
      history.length = 0;
      back.hidden = true;
      a.request(id);
    },
    close,
    show(msg: FamilyTreeMsg) {
      // Never move the tree under a dragging hand.
      if (drag && open && msg.root === root) {
        pending = msg;
        return;
      }
      const sameRoot = open && msg.root === root;
      // Keep the root where it was on screen when the same tree refreshes.
      const before = sameRoot ? pos.get(root) : undefined;
      const screen = before ? [before.x * s + ox, before.y * s + oy] : null;
      pos = layout(msg);
      list = [...pos.values()];
      lines = edges(pos);
      rows = new Map();
      for (const p of list) {
        let r = rows.get(p.y);
        if (!r) rows.set(p.y, (r = []));
        r.push(p);
      }
      for (const r of rows.values()) r.sort((a, b) => a.x - b.x);
      root = msg.root;
      if (!sameRoot) selected = root;
      open = true;
      box.classList.remove('hidden');
      document.body.classList.add('treeing');
      const rn = pos.get(root)!.n;
      let anc = 0, desc = 0, oldest = rn.born, deepest = rn.gen, top = rn.gen;
      for (const p of list) {
        if (p.y < 0) anc++;
        else if (p.y > 0) desc++;
        oldest = Math.min(oldest, p.n.born);
        deepest = Math.max(deepest, p.n.gen);
        top = Math.min(top, p.n.gen);
      }
      title.innerHTML = `${rn.spawned ? '<i class="star">★</i> ' : ''}Family of ${esc(rn.first)} ${esc(rn.last)}`;
      sub.textContent = `${anc.toLocaleString('en-US')} ancestors · ${desc.toLocaleString('en-US')} descendants & partners · back to ${oldest} · ${deepest - top + 1} ${deepest === top ? 'generation' : 'generations'}`;
      resize();
      if (screen) {
        const p = pos.get(root)!;
        ox = screen[0] - p.x * s;
        oy = screen[1] - p.y * s;
        redraw();
      } else {
        // Start at the root at a readable scale.
        centerOn(root, 0.9);
      }
      clearInterval(refresh);
      // Big trees take a moment to rebuild: refresh them less often.
      refresh = window.setInterval(() => open && !document.body.classList.contains('skipping') && a.request(root), list.length > 3000 ? 30000 : 8000);
    },
    /** The inspector's person, outlined in the tree. */
    setSelected(id: number | null) {
      selected = id ?? 0;
      if (open) redraw();
    },
  };
  return api;
}
