'use strict';
// 마인드맵 그리기. 가운데(왼쪽) 가지에서 오른쪽으로 뻗어 나가요.
//  - 보기 화면: 한 번 누르면 아래 가지를 펼치거나 접고, 두 번 누르면 opts.onOpen(가지) 를 불러요.
//  - 편집 화면(opts.editable): 한 번 누르면 선택(opts.onSelect), 두 번 누르면 opts.onDouble.
// 글자는 모두 textContent 로만 넣어서 안전해요.
(function (global) {
  const SVGNS = 'http://www.w3.org/2000/svg';
  const COL_GAP = 52;
  const ROW_GAP = 14;
  const PAD = 20;
  const BADGE_GAP = 8;
  const DOUBLE_MS = 280;

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }

  function kidsOf(n) {
    return Array.isArray(n.c) ? n.c : [];
  }

  function walk(n, fn, depth, path) {
    fn(n, depth, path);
    kidsOf(n).forEach((k, i) => walk(k, fn, depth + 1, path + '.' + i));
  }

  function create(tree, opts) {
    opts = opts || {};
    let root = tree;
    let selected = opts.selected || null;
    let scale = 1;
    let size = { w: 0, h: 0 };
    let btnOf = new Map();
    let focusAfter = null;
    let pending = null;
    let last = { node: null, time: 0 };
    let tries = 0;
    const collapsed = new Set();

    const wrap = el('div', 'mm' + (opts.editable ? ' mm-edit' : ''));
    const bar = el('div', 'mm-bar');
    const tool = (label, title, fn) => {
      const b = el('button', 'btn small', label);
      b.type = 'button';
      b.title = title;
      b.setAttribute('aria-label', title);
      b.addEventListener('click', fn);
      return b;
    };
    bar.append(
      el('span', 'mm-hint', opts.editable ? '한 번 누르면 선택 · 두 번 누르면 글 쓰기' : '한 번 누르면 펼치고 접혀요 · 두 번 누르면 글이 보여요'),
      el('span', 'mm-spacer'),
      tool('모두 펼치기', '모두 펼치기', () => {
        collapsed.clear();
        changed();
      }),
      tool('모두 접기', '모두 접기', () => {
        walk(root, (n) => kidsOf(n).length && collapsed.add(n), 0, '0');
        changed();
      }),
      tool('−', '작게 보기', () => zoom(-0.1)),
      tool('＋', '크게 보기', () => zoom(0.1))
    );
    const viewport = el('div', 'mm-viewport');
    const sizer = el('div', 'mm-sizer');
    const canvas = el('div', 'mm-canvas');
    const svg = document.createElementNS(SVGNS, 'svg');
    svg.setAttribute('class', 'mm-lines');
    svg.setAttribute('aria-hidden', 'true');
    canvas.append(svg);
    sizer.append(canvas);
    viewport.append(sizer);
    wrap.append(bar, viewport);

    function setInitial(paths) {
      collapsed.clear();
      if (Array.isArray(paths)) {
        const want = new Set(paths);
        walk(root, (n, d, p) => want.has(p) && kidsOf(n).length && collapsed.add(n), 0, '0');
      } else if (!opts.expandAll) {
        // 처음에는 가운데 가지와 바로 아래 가지까지만 보여요.
        walk(root, (n, d) => d >= 1 && kidsOf(n).length && collapsed.add(n), 0, '0');
      }
    }
    setInitial(opts.initialCollapsedPaths);

    function collapsedPaths() {
      const out = [];
      walk(root, (n, d, p) => collapsed.has(n) && out.push(p), 0, '0');
      return out;
    }

    function changed() {
      render();
      if (opts.onState) opts.onState(collapsedPaths());
    }

    function toggle(n) {
      if (!kidsOf(n).length) return;
      if (collapsed.has(n)) collapsed.delete(n);
      else collapsed.add(n);
      focusAfter = n;
      changed();
    }

    function zoom(d) {
      scale = Math.min(1.6, Math.max(0.5, Math.round((scale + d) * 10) / 10));
      applyScale();
    }

    function applyScale() {
      canvas.style.transform = `scale(${scale})`;
      sizer.style.width = size.w * scale + 'px';
      sizer.style.height = size.h * scale + 'px';
    }

    function single(n) {
      if (opts.editable) return;
      toggle(n);
    }

    function double(n) {
      if (opts.editable) {
        if (opts.onDouble) opts.onDouble(n);
      } else if (opts.onOpen) {
        opts.onOpen(n);
      }
    }

    function onNodeClick(n) {
      if (opts.editable) {
        // 편집할 때는 바로 선택하고, 빠르게 두 번 누르면 글 쓰는 칸으로 가요.
        const now = Date.now();
        const isDouble = last.node === n && now - last.time < DOUBLE_MS;
        last = { node: n, time: isDouble ? 0 : now };
        if (selected !== n) {
          selected = n;
          focusAfter = n;
          render();
          if (opts.onSelect) opts.onSelect(n);
        }
        if (isDouble) double(n);
        return;
      }
      // 보기 화면: 두 번째 누름을 잠깐 기다렸다가 한 번/두 번을 구분해요.
      if (pending && pending.node === n) {
        clearTimeout(pending.timer);
        pending = null;
        double(n);
        return;
      }
      if (pending) {
        clearTimeout(pending.timer);
        pending.fire();
      }
      const fire = () => {
        pending = null;
        single(n);
      };
      pending = { node: n, timer: setTimeout(fire, DOUBLE_MS), fire };
    }

    function render() {
      if (!wrap.isConnected) {
        // 화면에 붙기 전에는 크기를 잴 수 없어서 조금 뒤에 다시 그려요.
        if (tries++ < 600) requestAnimationFrame(render);
        return;
      }
      tries = 0;
      for (const old of canvas.querySelectorAll('.mm-item')) old.remove();
      while (svg.firstChild) svg.removeChild(svg.firstChild);
      btnOf = new Map();
      const items = [];

      function build(n, depth) {
        const it = { n, depth, kids: [] };
        const kids = kidsOf(n);
        const open = kids.length > 0 && !collapsed.has(n);
        const b = el('button', `mm-item mm-node d${Math.min(depth, 2)}` + (n === selected ? ' selected' : ''));
        b.type = 'button';
        b.append(el('span', 'mm-label', n.t && n.t.trim() ? n.t : '(이름 없음)'));
        const hasText = typeof n.x === 'string' && n.x.trim() !== '';
        if (hasText) {
          const mark = el('span', 'mm-has-text', '✎');
          mark.setAttribute('aria-hidden', 'true');
          b.append(mark);
        }
        let label = n.t || '이름 없음';
        if (kids.length) label += open ? `, 펼쳐짐 (아래 가지 ${kids.length}개)` : `, 접힘 (아래 가지 ${kids.length}개)`;
        if (hasText) label += ', 글 있음';
        b.setAttribute('aria-label', label);
        if (opts.editable && n === selected) b.setAttribute('aria-pressed', 'true');
        b.addEventListener('click', () => onNodeClick(n));
        b.addEventListener('keydown', (ev) => {
          // 키보드: Shift+Enter 는 두 번 누른 것과 같아요.
          if (ev.key === 'Enter' && ev.shiftKey) {
            ev.preventDefault();
            double(n);
          }
        });
        canvas.append(b);
        btnOf.set(n, b);
        it.btn = b;
        if (kids.length) {
          const t = el('button', 'mm-item mm-toggle', open ? '‹' : String(kids.length));
          t.type = 'button';
          t.title = open ? '접기' : `펼치기 (아래 가지 ${kids.length}개)`;
          t.setAttribute('aria-label', t.title);
          t.setAttribute('aria-expanded', open ? 'true' : 'false');
          t.addEventListener('click', (ev) => {
            ev.stopPropagation();
            toggle(n);
          });
          canvas.append(t);
          it.tog = t;
          if (open) kids.forEach((k) => it.kids.push(build(k, depth + 1)));
        }
        items.push(it);
        return it;
      }
      const top = build(root, 0);

      // 크기 재기 → 칸(열) 위치 정하기
      const colW = [];
      for (const it of items) {
        it.w = it.btn.offsetWidth;
        it.h = it.btn.offsetHeight;
        it.tw = it.tog ? it.tog.offsetWidth : 0;
        colW[it.depth] = Math.max(colW[it.depth] || 0, it.w + (it.tog ? BADGE_GAP + it.tw : 0));
      }
      const colX = [PAD];
      for (let d = 1; d < colW.length; d++) colX[d] = colX[d - 1] + colW[d - 1] + COL_GAP;

      // 세로 위치: 아래 가지들의 가운데에 부모를 둬요.
      let cursor = PAD;
      function place(it) {
        it.x = colX[it.depth];
        const start = cursor;
        if (it.kids.length) {
          it.kids.forEach(place);
          const a = it.kids[0];
          const z = it.kids[it.kids.length - 1];
          const center = (a.y + a.h / 2 + z.y + z.h / 2) / 2;
          it.y = Math.max(start, center - it.h / 2);
          cursor = Math.max(cursor, it.y + it.h + ROW_GAP);
        } else {
          it.y = cursor;
          cursor += it.h + ROW_GAP;
        }
      }
      place(top);

      let maxX = 0;
      let maxY = 0;
      for (const it of items) {
        it.btn.style.left = it.x + 'px';
        it.btn.style.top = it.y + 'px';
        let right = it.x + it.w;
        if (it.tog) {
          const th = it.tog.offsetHeight;
          const tx = it.x + it.w + BADGE_GAP;
          const cy = it.y + it.h / 2;
          it.tog.style.left = tx + 'px';
          it.tog.style.top = cy - th / 2 + 'px';
          right = tx + it.tw;
          const x1 = right;
          for (const k of it.kids) {
            const x2 = k.x;
            const y2 = k.y + k.h / 2;
            const mid = x1 + (x2 - x1) / 2;
            const path = document.createElementNS(SVGNS, 'path');
            path.setAttribute('d', `M${x1} ${cy} C${mid} ${cy}, ${mid} ${y2}, ${x2} ${y2}`);
            svg.append(path);
          }
        }
        maxX = Math.max(maxX, right);
        maxY = Math.max(maxY, it.y + it.h);
      }
      size = { w: Math.ceil(maxX + PAD), h: Math.ceil(maxY + PAD) };
      canvas.style.width = size.w + 'px';
      canvas.style.height = size.h + 'px';
      svg.setAttribute('width', size.w);
      svg.setAttribute('height', size.h);
      svg.setAttribute('viewBox', `0 0 ${size.w} ${size.h}`);
      applyScale();

      if (focusAfter && btnOf.get(focusAfter)) {
        const b = btnOf.get(focusAfter);
        b.focus({ preventScroll: true });
        b.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
      focusAfter = null;
    }

    render();

    return {
      el: wrap,
      render,
      select(n) {
        selected = n;
        render();
      },
      expand(n) {
        collapsed.delete(n);
      },
      // 이 가지가 보이도록 위쪽 가지들을 모두 펼쳐요.
      reveal(target) {
        (function find(n, chain) {
          if (n === target) {
            chain.forEach((a) => collapsed.delete(a));
            return true;
          }
          return kidsOf(n).some((k) => find(k, chain.concat([n])));
        })(root, []);
      },
      setTree(t) {
        root = t;
        selected = opts.editable ? t : null;
        setInitial(null);
        render();
      },
    };
  }

  global.MindMap = { create };
})(window);
