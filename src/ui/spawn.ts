/** Spawn mode (inspect is the default): its button, options dropdown, cursor and shortcuts. */
export function initSpawn() {
  const btn = document.getElementById('spawn-btn')!;
  const opts = document.getElementById('spawn-opts')!;
  let on = false;
  const set = (v: boolean) => {
    on = v;
    btn.classList.toggle('on', v);
    opts.classList.toggle('hidden', !v);
    document.body.classList.toggle('spawning', v);
  };
  btn.onclick = () => set(!on);
  window.addEventListener('keydown', (e) => {
    if ((e.target as HTMLElement).closest('input, select, textarea') || e.metaKey || e.ctrlKey) return;
    if (e.key === 's') set(!on);
    else if (e.key === 'Escape' && on) set(false);
  });
  const num = (id: string) => (document.getElementById(id) as HTMLInputElement).value;
  return {
    get on() {
      return on;
    },
    set,
    options(): { age?: number; sex?: 'M' | 'F'; count: number } {
      const sex = (document.getElementById('spawn-sex') as HTMLSelectElement).value;
      const age = num('spawn-age');
      return {
        sex: sex === 'M' || sex === 'F' ? sex : undefined,
        age: age === '' ? undefined : Math.max(0, Math.min(100, Math.round(Number(age)))),
        count: Math.max(1, Math.min(1000, Math.round(Number(num('spawn-count')) || 1))),
      };
    },
  };
}

/** Docks that slide off the screen edge and back; the choice is remembered. */
export function initDocks(ids: string[]) {
  for (const id of ids) {
    const el = document.getElementById(id)!;
    const handle = el.querySelector('.handle') as HTMLButtonElement;
    const left = el.classList.contains('left');
    const key = `ws.dock.${id}`;
    const apply = (c: boolean) => {
      el.classList.toggle('collapsed', c);
      handle.textContent = c === left ? '›' : '‹';
      localStorage.setItem(key, c ? '1' : '0');
    };
    handle.onclick = () => apply(!el.classList.contains('collapsed'));
    apply(localStorage.getItem(key) === '1');
  }
}
