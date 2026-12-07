/**
 * The news panel (right edge; `N`): everything happening in the world as it happens, newest on
 * top. Following someone, it's their life and the lives of the people around them instead.
 * Stays open across launches if left open.
 */
import type { NewsItem, PersonRef } from '../shared/messages';
import { esc, parts } from './people';

export interface NewsActions {
  request(after: number, follow: number | null): void;
  selectPerson(id: number): void;
  /** Who is being followed now (null: nobody). */
  following(): number | null;
}

const MAX = 400;
const KEY = 'ws.news';

export function initNews(a: NewsActions) {
  const panel = document.getElementById('news')!;
  const btn = document.getElementById('news-btn')!;
  const list = document.getElementById('news-list')!;
  const sub = document.getElementById('news-sub')!;
  let open = false;
  let cursor = 0;
  let mode: number | null = null;
  let sig = '';
  let poll = 0;

  const line = (it: NewsItem) =>
    `<div class="news-item"><div class="news-date">${it.rel ? `<b>${esc(it.rel)}</b> · ` : ''}${esc(it.date)}</div><div>${parts(it.parts as (string | PersonRef)[])}</div></div>`;

  function reset(follow: number | null) {
    mode = follow;
    cursor = 0;
    sig = '';
    list.innerHTML = '';
    list.scrollTop = 0;
    sub.textContent = follow == null ? 'Everyone' : '';
  }

  function ask() {
    const f = a.following();
    if (f !== mode) reset(f);
    a.request(cursor, mode);
  }

  function set(v: boolean) {
    open = v;
    panel.classList.toggle('hidden', !v);
    btn.classList.toggle('on', v);
    document.body.classList.toggle('newsing', v);
    requestAnimationFrame(place);
    localStorage.setItem(KEY, v ? '1' : '0');
    clearInterval(poll);
    if (v) {
      reset(a.following());
      ask();
      poll = window.setInterval(() => document.body.classList.contains('skipping') || ask(), 1000);
    }
  }

  // Sit just below the inspector when it's open (below its handle when tucked away, so that stays
  // reachable); the news takes whatever height is left.
  const insp = document.getElementById('inspector')!;
  const inspBody = document.getElementById('inspector-body')!;
  const handle = insp.querySelector('.handle') as HTMLElement;
  const place = () => {
    const top = insp.classList.contains('hidden')
      ? 64
      : Math.round((insp.classList.contains('collapsed') ? handle : inspBody).getBoundingClientRect().bottom) + 8;
    document.body.style.setProperty('--news-top', `${top}px`);
  };
  new ResizeObserver(place).observe(inspBody);
  new MutationObserver(place).observe(insp, { attributes: true, attributeFilter: ['class'] });
  window.addEventListener('resize', place);
  place();

  btn.onclick = () => set(!open);
  document.getElementById('news-close')!.onclick = () => set(false);
  window.addEventListener('keydown', (e) => {
    if ((e.target as HTMLElement).closest('input, select, textarea') || e.metaKey || e.ctrlKey) return;
    if (e.key === 'n') set(!open);
  });
  panel.addEventListener('click', (e) => {
    const t = (e.target as HTMLElement).closest('[data-person]') as HTMLElement | null;
    if (t) a.selectPerson(+t.dataset.person!);
  });
  if (localStorage.getItem(KEY) === '1') set(true);

  return {
    show(m: { follow: number | null; name?: string; items: NewsItem[]; last: number; restart?: boolean }) {
      if (!open || m.follow !== mode) return;
      if (m.follow != null) {
        // Their life so far: replaced whenever it changes.
        const last = m.items[m.items.length - 1];
        const s = `${m.items.length}|${last ? last.date + JSON.stringify(last.parts) : ''}`;
        sub.innerHTML = `Following <a class="link" data-person="${m.follow}">${esc(m.name ?? '')}</a> and the people around them`;
        if (s === sig) return;
        sig = s;
        list.innerHTML = m.items.length ? m.items.slice().reverse().map(line).join('') : '<div class="dim">Nothing yet</div>';
        return;
      }
      if (m.restart) list.innerHTML = '';
      cursor = m.last;
      if (!m.items.length) return;
      // Newest on top; someone reading further down keeps their place.
      const before = list.scrollHeight;
      list.insertAdjacentHTML('afterbegin', m.items.slice().reverse().map(line).join(''));
      if (list.scrollTop > 0) list.scrollTop += list.scrollHeight - before;
      while (list.children.length > MAX) list.lastElementChild!.remove();
    },
  };
}
