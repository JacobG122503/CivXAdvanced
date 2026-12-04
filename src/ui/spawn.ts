/** Tool palette (inspect / spawn / route), new-person options, and "seed N". */
export type Tool = 'inspect' | 'spawn' | 'route';

export function initTools(onChange: (t: Tool) => void, onSeed: (n: number) => void) {
  const seg = document.getElementById('tool-seg')!;
  let tool: Tool = 'inspect';
  const set = (t: Tool) => {
    tool = t;
    for (const b of seg.querySelectorAll('button')) b.classList.toggle('on', b.dataset.tool === t);
    document.getElementById('map')!.style.cursor = t === 'inspect' ? '' : 'crosshair';
    onChange(t);
  };
  seg.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest('button');
    if (b?.dataset.tool) set(b.dataset.tool as Tool);
  });
  window.addEventListener('keydown', (e) => {
    if ((e.target as HTMLElement).closest('input, select, textarea') || e.metaKey || e.ctrlKey) return;
    if (e.key === 'i') set('inspect');
    if (e.key === 's') set('spawn');
    if (e.key === 'r') set('route');
  });
  document.getElementById('seed-btn')!.onclick = () => {
    const n = Math.max(1, Math.min(20000, Number((document.getElementById('seed-n') as HTMLInputElement).value) || 100));
    onSeed(n);
  };
  set('inspect');
  return {
    get tool() {
      return tool;
    },
    set,
    spawnOptions(): { age?: number; sex?: 'M' | 'F' } {
      const sex = (document.getElementById('spawn-sex') as HTMLSelectElement).value;
      const ageRaw = (document.getElementById('spawn-age') as HTMLInputElement).value;
      return {
        sex: sex === 'M' || sex === 'F' ? sex : undefined,
        age: ageRaw === '' ? undefined : Math.max(0, Math.min(100, Math.round(Number(ageRaw)))),
      };
    },
  };
}
