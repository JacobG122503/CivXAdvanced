/**
 * The debug panel: everything the simulation can do to the person, building or town it was opened
 * for. Actions with settings open a small form; dangerous ones ask twice.
 */
import type { DebugAction, DebugMenuMsg, DebugParam, PeopleMsg } from '../shared/messages';
import { esc } from './people';

export type DebugTarget = 'person' | 'building' | 'town';

export interface DebugActions {
  request(target: DebugTarget, id: number): void;
  run(target: DebugTarget, id: number, action: string, args: Record<string, unknown>): void;
  search(q: string, seq: number): void;
  /** Wait for a building to be clicked on the map. */
  pickBuilding(done: (id: number, label: string) => void): void;
}

export function initDebug(a: DebugActions) {
  const panel = document.createElement('section');
  panel.id = 'debug';
  panel.className = 'glass hidden';
  document.body.appendChild(panel);
  let menu: DebugMenuMsg | null = null;
  let openAction = '';
  let filter = '';
  /** Values typed into forms, kept while the menu refreshes. */
  const values = new Map<string, unknown>();
  const labels = new Map<string, string>();
  let seq = -1;
  let searchFor: HTMLElement | null = null;
  let timer = 0;

  const key = (act: string, p: string) => `${act}.${p}`;

  function field(act: DebugAction, p: DebugParam): string {
    const k = key(act.id, p.key);
    const v = values.has(k) ? values.get(k) : p.value;
    const lab = `<span>${esc(p.label)}</span>`;
    switch (p.type) {
      case 'num': {
        const s = typeof v === 'number' && !Number.isFinite(v) ? '' : String(v ?? '');
        return `<label>${lab}<input data-k="${k}" type="number" value="${esc(s)}"${p.min != null ? ` min="${p.min}"` : ''}${p.max != null ? ` max="${p.max}"` : ''} step="${p.step ?? 'any'}" /></label>`;
      }
      case 'text':
        return `<label>${lab}<input data-k="${k}" type="text" value="${esc(v ?? '')}" spellcheck="false" /></label>`;
      case 'bool':
        return `<label class="chk"><input data-k="${k}" type="checkbox"${v ? ' checked' : ''} />${esc(p.label)}</label>`;
      case 'select':
        return `<label>${lab}<select data-k="${k}">${(p.options ?? []).map(([ov, ol]) => `<option value="${esc(ov)}"${String(ov) === String(v) ? ' selected' : ''}>${esc(ol)}</option>`).join('')}</select></label>`;
      case 'person': {
        const name = labels.get(k) ?? (values.has(k) ? '' : p.valueLabel ?? '');
        return `<label class="who">${lab}<div class="who-box"><input data-who="${k}" type="search" placeholder="Search anyone" value="${esc(name)}" autocomplete="off" spellcheck="false" /><div class="who-list" hidden></div></div></label>`;
      }
      case 'building': {
        const name = labels.get(k) ?? '';
        return `<label>${lab}<button data-pick="${k}">${name ? esc(name) : 'Pick on map'}</button></label>`;
      }
    }
  }

  function render() {
    if (!menu) return;
    const scroll = panel.querySelector('.dbg-body')?.scrollTop ?? 0;
    const f = filter.toLowerCase();
    const groups = menu.groups
      .map((g) => {
        const acts = g.actions.filter((x) => !f || x.label.toLowerCase().includes(f) || g.name.toLowerCase().includes(f));
        if (!acts.length) return '';
        return `<h3>${esc(g.name)}</h3>${acts
          .map((x) => {
            const open = openAction === x.id;
            const form = open && x.params?.length
              ? `<div class="dbg-form">${x.params.map((p) => field(x, p)).join('')}<button class="${x.danger ? 'danger' : 'on'}" data-go="${x.id}">${esc(x.label)}</button></div>`
              : '';
            return `<div class="dbg-act ${open ? 'open' : ''}"><button class="dbg-btn ${x.danger ? 'danger' : ''}" data-act="${x.id}">${esc(x.label)}${x.params?.length ? ' <i>›</i>' : ''}</button>${form}</div>`;
          })
          .join('')}`;
      })
      .join('');
    panel.innerHTML = `<div class="dbg-head"><div><h2>Debug · ${esc(menu.title)}</h2><div class="dim">${esc(menu.sub)}</div></div><button class="close" data-close>×</button></div>
      <input class="dbg-filter" type="search" placeholder="Filter" value="${esc(filter)}" spellcheck="false" />
      <div class="dbg-body">${groups || '<div class="dim">—</div>'}</div>`;
    const body = panel.querySelector('.dbg-body')!;
    body.scrollTop = scroll;
  }

  function args(act: DebugAction): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const p of act.params ?? []) {
      const k = key(act.id, p.key);
      const v = values.has(k) ? values.get(k) : p.value;
      out[p.key] = p.type === 'num' ? (v === '' || v == null ? '' : +(v as number)) : v;
    }
    return out;
  }

  function go(act: DebugAction, btn: HTMLElement) {
    if (!menu) return;
    if (act.danger && btn.dataset.armed !== '1') {
      btn.dataset.armed = '1';
      btn.classList.add('armed');
      btn.textContent = 'Sure?';
      setTimeout(() => {
        if (!btn.isConnected) return;
        btn.dataset.armed = '';
        btn.classList.remove('armed');
        btn.innerHTML = `${esc(act.label)}${act.params?.length && !btn.dataset.go ? ' <i>›</i>' : ''}`;
      }, 3000);
      return;
    }
    a.run(menu.target, menu.id, act.id, args(act));
  }

  const find = (id: string) => menu?.groups.flatMap((g) => g.actions).find((x) => x.id === id);

  panel.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    if (t.closest('[data-close]')) return close();
    const ab = t.closest('[data-act]') as HTMLElement | null;
    if (ab) {
      const act = find(ab.dataset.act!);
      if (!act) return;
      if (act.params?.length) {
        openAction = openAction === act.id ? '' : act.id;
        render();
        (panel.querySelector('.dbg-act.open input, .dbg-act.open select') as HTMLElement | null)?.focus();
      } else go(act, ab);
      return;
    }
    const gb = t.closest('[data-go]') as HTMLElement | null;
    if (gb) {
      const act = find(gb.dataset.go!);
      if (act) go(act, gb);
      return;
    }
    const pick = t.closest('[data-pick]') as HTMLElement | null;
    if (pick) {
      const k = pick.dataset.pick!;
      panel.classList.add('picking');
      pick.textContent = 'Click a building…';
      a.pickBuilding((id, label) => {
        panel.classList.remove('picking');
        values.set(k, id);
        labels.set(k, label);
        render();
      });
      return;
    }
    const row = t.closest('[data-pid]') as HTMLElement | null;
    if (row && searchFor) {
      const k = searchFor.dataset.who!;
      values.set(k, +row.dataset.pid!);
      labels.set(k, row.dataset.name!);
      searchFor = null;
      render();
    }
  });
  panel.addEventListener('input', (e) => {
    const t = e.target as HTMLInputElement;
    if (t.classList.contains('dbg-filter')) {
      filter = t.value;
      render();
      const fi = panel.querySelector('.dbg-filter') as HTMLInputElement;
      fi.focus();
      fi.setSelectionRange(fi.value.length, fi.value.length);
      return;
    }
    if (t.dataset.who) {
      const k = t.dataset.who;
      values.set(k, undefined);
      labels.delete(k);
      searchFor = t;
      clearTimeout(timer);
      const q = t.value.trim();
      const list = t.parentElement!.querySelector('.who-list') as HTMLElement;
      if (!q) {
        list.hidden = true;
        return;
      }
      timer = window.setTimeout(() => a.search(q, --seq), 200);
      return;
    }
    if (t.dataset.k) values.set(t.dataset.k, t.type === 'checkbox' ? t.checked : t.value);
  });
  panel.addEventListener('change', (e) => {
    const t = e.target as HTMLInputElement;
    if (t.dataset.k) values.set(t.dataset.k, t.type === 'checkbox' ? t.checked : t.value);
  });
  panel.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      close();
    } else if (e.key === 'Enter' && (e.target as HTMLElement).dataset.k) {
      const btn = panel.querySelector('.dbg-act.open [data-go]') as HTMLElement | null;
      btn?.click();
    }
  });

  function close() {
    panel.classList.add('hidden');
    menu = null;
  }

  return {
    open(target: DebugTarget, id: number) {
      if (!menu || menu.target !== target || menu.id !== id) {
        values.clear();
        labels.clear();
        openAction = '';
        filter = '';
      }
      menu = { type: 'debugMenu', target, id, title: '…', sub: '', groups: [] };
      panel.classList.remove('hidden');
      render();
      a.request(target, id);
    },
    show(m: DebugMenuMsg) {
      if (!menu || menu.target !== m.target || menu.id !== m.id) return;
      menu = m;
      render();
    },
    done(m: { ok: boolean; target: string; id: number; action: string }) {
      if (!m.ok || !menu || menu.target !== m.target || menu.id !== m.id) return;
      // Typed values are used up; the refreshed menu shows the new state.
      for (const k of [...values.keys()]) if (k.startsWith(`${m.action}.`)) values.delete(k);
      for (const k of [...labels.keys()]) if (k.startsWith(`${m.action}.`)) labels.delete(k);
    },
    people(m: PeopleMsg) {
      if (m.seq !== seq || !searchFor || !searchFor.isConnected) return;
      const list = searchFor.parentElement!.querySelector('.who-list') as HTMLElement;
      const alive = m.list.filter((p) => p.alive).slice(0, 12);
      list.innerHTML = alive.length
        ? alive.map((p) => `<div class="who-row ${p.sex === 'F' ? 'f' : 'm'}" data-pid="${p.id}" data-name="${esc(p.name)}"><b>${esc(p.name)}</b> <span class="dim">${p.age ?? ''}${p.where ? ` · ${esc(p.where)}` : ''}</span></div>`).join('')
        : '<div class="dim">Nobody</div>';
      list.hidden = false;
    },
    get target() {
      return menu ? { target: menu.target, id: menu.id } : null;
    },
    close,
    isOpen: () => !!menu,
  };
}
