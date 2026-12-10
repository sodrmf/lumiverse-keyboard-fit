/**
 * 키보드 보정 — Lumiverse(Spindle) frontend extension
 *
 * 하는 일: 키보드가 올라와서 "입력 중인 칸"이 가려지면, 가려진 만큼만 위로 올려 준다.
 *  1) 스크롤 되는 화면이면 먼저 스크롤로 해결
 *  2) 그래도 가려지면, 입력칸을 품은 고정(fixed/absolute) 패널을 CSS `translate`로 올림
 * 원칙
 *  - 본체 소스는 수정하지 않는다. 가려지지 않으면 아무것도 하지 않는다(측정 후 필요한 만큼만).
 *  - Lumiverse가 이미 올려 준 만큼은 다시 올리지 않는다(매번 실제 가림 정도를 다시 잰다).
 *  - 키보드가 내려가거나 입력칸을 벗어나면 원래대로 되돌린다. 끄면 전부 복원.
 */

const STORE_KEY = 'lumiverse_keyboard_fit:v1';
const DEFAULTS = Object.freeze({ enabled: true, gap: 10 });

function loadSettings() {
  try {
    const p = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
    return { ...DEFAULTS, ...(p && typeof p === 'object' ? p : {}) };
  } catch {
    return { ...DEFAULTS };
  }
}
function saveSettings(s) {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(s));
  } catch {
    /* 저장 실패해도 동작 */
  }
}

const isEditable = (el) =>
  !!el &&
  ((el instanceof HTMLInputElement && !/^(checkbox|radio|button|submit|range|color|file|image|reset)$/i.test(el.type)) ||
    el instanceof HTMLTextAreaElement ||
    (el instanceof HTMLElement && el.isContentEditable));

export function setup(ctx) {
  let state = loadSettings();
  const vv = window.visualViewport || null;
  const lifted = new Map(); // mover -> { prevTranslate, prevTransition, lift }
  let focused = null;
  let raf = 0;
  let timers = [];
  let drawerTab = null;
  let last = { overlap: 0, mover: '', scroll: 0, note: '' };
  const listeners = new Set();
  const log = (...a) => console.debug('[kbd-fit]', ...a);

  const uiScale = () => {
    const v = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--lumiverse-ui-scale'));
    return Number.isFinite(v) && v > 0 ? v : 1;
  };
  const visibleBottom = () => (vv ? vv.offsetTop + vv.height : window.innerHeight);
  // 키보드가 떠 있다고 볼 만큼 보이는 영역이 줄었는가
  const keyboardLikely = () => (vv ? window.innerHeight - vv.height - vv.offsetTop >= 60 || window.innerHeight - vv.height >= 80 : false);

  function scrollParentOf(el) {
    for (let n = el.parentElement; n && n !== document.body; n = n.parentElement) {
      const cs = getComputedStyle(n);
      if (/(auto|scroll)/.test(cs.overflowY) && n.scrollHeight > n.clientHeight + 1) return n;
    }
    return null;
  }
  // 입력칸을 품은 "붙박이" 패널: 가장 가까운 fixed, 없으면 가장 가까운 absolute
  function moverOf(el) {
    let abs = null;
    for (let n = el.parentElement; n && n !== document.documentElement; n = n.parentElement) {
      const pos = getComputedStyle(n).position;
      if (pos === 'fixed') return n;
      if (pos === 'absolute' && !abs) abs = n;
    }
    return abs;
  }

  function setLift(mover, lift) {
    let rec = lifted.get(mover);
    if (!rec) {
      if (lift <= 0) return;
      rec = { prevTranslate: mover.style.translate, prevTransition: mover.style.transition, lift: 0 };
      lifted.set(mover, rec);
    }
    rec.lift = Math.max(0, lift);
    if (rec.lift <= 0) {
      restore(mover);
      return;
    }
    mover.style.transition = 'translate .12s ease-out';
    mover.style.translate = `0 ${-rec.lift / uiScale()}px`;
  }
  function restore(mover) {
    const rec = lifted.get(mover);
    if (!rec) return;
    mover.style.translate = rec.prevTranslate || '';
    mover.style.transition = rec.prevTransition || '';
    lifted.delete(mover);
  }
  function restoreAll() {
    Array.from(lifted.keys()).forEach(restore);
  }

  /** 한 번 재서 필요한 만큼만 보정 */
  function fit() {
    raf = 0;
    if (!state.enabled) return;
    const el = focused;
    if (!el || !el.isConnected || document.activeElement !== el) {
      restoreAll();
      return;
    }
    if (!keyboardLikely()) {
      restoreAll();
      last = { overlap: 0, mover: '', scroll: 0, note: '키보드 없음' };
      listeners.forEach((f) => f());
      return;
    }
    const gap = Number(state.gap) || 0;
    let overlap = Math.round(el.getBoundingClientRect().bottom + gap - visibleBottom());
    let note = '';
    let scrolled = 0;

    const mover = moverOf(el);
    const rec = mover && lifted.get(mover);

    if (overlap > 0) {
      // 1) 스크롤로 해결 가능하면 스크롤
      const sp = scrollParentOf(el);
      if (sp && !(mover && mover.contains(sp) === false && sp.contains(mover))) {
        const before = sp.scrollTop;
        sp.scrollTop = before + overlap;
        scrolled = Math.round(sp.scrollTop - before);
        overlap -= scrolled;
        if (scrolled) note += '스크롤 ';
      }
      // 2) 남은 만큼 붙박이 패널을 올림
      if (overlap > 0 && mover) {
        setLift(mover, (rec ? rec.lift : 0) + overlap);
        note += '패널 올림';
      }
    } else if (overlap < 0 && rec && rec.lift > 0) {
      // 너무 올라가 있으면(키보드가 줄었거나 Lumiverse가 이미 올림) 줄인다
      setLift(mover, Math.max(0, rec.lift + overlap));
      note += '올림 줄임';
    }
    // 입력칸을 품지 않게 된 패널은 정리
    lifted.forEach((_, m) => {
      if (!m.isConnected || !m.contains(el)) restore(m);
    });
    last = { overlap: Math.round(el.getBoundingClientRect().bottom + gap - visibleBottom()), mover: mover ? describe(mover) : '(없음)', scroll: scrolled, note: note || '변화 없음' };
    listeners.forEach((f) => f());
  }
  const describe = (n) => `${n.tagName.toLowerCase()}${n.id ? `#${n.id}` : ''}${n.className && typeof n.className === 'string' ? `.${n.className.split(/\s+/)[0]}` : ''}`;

  function schedule() {
    if (raf) return;
    raf = requestAnimationFrame(fit);
  }
  // 키보드 올라오는 애니메이션 동안 여러 번 다시 잰다
  function burst() {
    timers.forEach(clearTimeout);
    timers = [0, 60, 150, 300, 500, 800].map((ms) => setTimeout(schedule, ms));
  }

  const onFocusIn = (e) => {
    if (!isEditable(e.target)) return;
    focused = e.target;
    burst();
  };
  const onFocusOut = () => {
    // 칸 사이를 옮겨 다닐 때 깜빡이지 않도록 잠깐 기다렸다가 판단
    setTimeout(() => {
      if (!isEditable(document.activeElement)) {
        focused = null;
        restoreAll();
      } else {
        focused = document.activeElement;
        burst();
      }
    }, 120);
  };
  const onInput = (e) => {
    if (e.target === focused) schedule(); // 입력창이 늘어나면 다시 확인
  };
  document.addEventListener('focusin', onFocusIn, true);
  document.addEventListener('focusout', onFocusOut, true);
  document.addEventListener('input', onInput, true);
  window.addEventListener('resize', burst, { passive: true });
  if (vv) {
    vv.addEventListener('resize', burst);
    vv.addEventListener('scroll', schedule);
  }

  /* ---------- 설정 화면 ---------- */
  function update(patch) {
    state = { ...state, ...patch };
    saveSettings(state);
    if (!state.enabled) restoreAll();
    else burst();
    listeners.forEach((f) => f());
  }
  function renderSettings(rootEl) {
    rootEl.textContent = '';
    const mk = (tag, attrs = {}, text) => {
      const el = document.createElement(tag);
      Object.entries(attrs).forEach(([k, v]) => el.setAttribute(k, v));
      if (text != null) el.textContent = text;
      return el;
    };
    rootEl.style.cssText = 'padding:4px 2px 12px;font-size:14px;line-height:1.6';
    const row1 = mk('label', { style: 'display:flex;align-items:center;justify-content:space-between;gap:12px;padding:8px 0' });
    row1.appendChild(mk('span', {}, '키보드 보정 사용'));
    const cb = mk('input', { type: 'checkbox' });
    cb.checked = !!state.enabled;
    cb.addEventListener('change', () => update({ enabled: cb.checked }));
    row1.appendChild(cb);
    rootEl.appendChild(row1);

    const row2 = mk('div', { style: 'padding:6px 0' });
    const top = mk('div', { style: 'display:flex;justify-content:space-between' });
    top.appendChild(mk('span', {}, '키보드와의 간격'));
    const val = mk('span', {}, `${state.gap}px`);
    top.appendChild(val);
    const rg = mk('input', { type: 'range', min: '0', max: '40', step: '2', style: 'width:100%' });
    rg.value = String(state.gap);
    rg.addEventListener('input', () => {
      val.textContent = `${rg.value}px`;
      update({ gap: Number(rg.value) });
    });
    row2.append(top, rg);
    rootEl.appendChild(row2);

    rootEl.appendChild(mk('p', { style: 'opacity:.65;font-size:12.5px;margin:10px 0 6px' }, '입력칸을 눌러 키보드를 띄운 상태에서 아래 "상태 보기"를 누르면 마지막 측정값이 나와요.'));
    const diag = mk('div', { style: 'font-size:12.5px;line-height:1.7;white-space:pre-wrap' });
    const paint = () => {
      const k = vv ? `보이는 높이 ${Math.round(vv.height)} / 전체 ${window.innerHeight} / 위 오프셋 ${Math.round(vv.offsetTop)}` : 'visualViewport 없음';
      diag.textContent = `${k}\n키보드 감지: ${keyboardLikely() ? '예' : '아니오'}\n입력칸: ${focused ? focused.tagName.toLowerCase() : '없음'}\n남은 가림: ${last.overlap}px · 스크롤 ${last.scroll}px\n올린 패널: ${last.mover || '-'}\n결과: ${last.note || '-'}`;
    };
    const btn = mk('button', { type: 'button', style: 'padding:8px 14px;border-radius:10px;border:1px solid rgba(128,128,128,.4);background:transparent;color:inherit;font:inherit;margin-top:6px' }, '상태 보기');
    btn.addEventListener('click', paint);
    rootEl.append(btn, diag);
    paint();
    listeners.add(paint);
    return () => listeners.delete(paint);
  }

  try {
    drawerTab = ctx.ui.registerDrawerTab({
      id: 'keyboard-fit',
      title: '키보드 보정',
      shortName: '키보드',
      description: '키보드에 가려지는 입력칸을 자동으로 올려 줍니다',
      keywords: ['키보드', 'keyboard', '입력창', '가림'],
      iconSvg:
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="6" width="20" height="12" rx="2"/><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10"/></svg>',
    });
    const off = renderSettings(drawerTab.root);
    // 정리 목록에 넣어 둔다
    cleanupFns.push(off);
  } catch (e) {
    log('drawer tab unavailable', e && e.message);
  }

  return () => {
    document.removeEventListener('focusin', onFocusIn, true);
    document.removeEventListener('focusout', onFocusOut, true);
    document.removeEventListener('input', onInput, true);
    window.removeEventListener('resize', burst);
    if (vv) {
      vv.removeEventListener('resize', burst);
      vv.removeEventListener('scroll', schedule);
    }
    timers.forEach(clearTimeout);
    if (raf) cancelAnimationFrame(raf);
    restoreAll();
    cleanupFns.splice(0).forEach((f) => {
      try {
        f();
      } catch {
        /* ignore */
      }
    });
    try {
      if (drawerTab) drawerTab.destroy();
    } catch {
      /* ignore */
    }
    try {
      ctx.dom.cleanup();
    } catch {
      /* ignore */
    }
  };
}
const cleanupFns = [];
