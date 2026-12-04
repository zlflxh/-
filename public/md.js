'use strict';
// 아주 작은 마크다운 표시기. HTML 문자열을 만들지 않고 DOM 노드만 만들어서,
// 글 안에 <script> 나 <img onerror=...> 가 있어도 그냥 글자로만 보여요.
(function (global) {
  const INLINE_SRC =
    '(`[^`\\n]+`)|(\\*\\*[^\\n]+?\\*\\*)|(~~[^\\n]+?~~)|(\\*[^*\\s][^*\\n]*?\\*)|' +
    '(\\[[^\\]\\n]+\\]\\(https?://[^\\s)]+\\))|(https?://[^\\s<>"]+)';

  function el(tag, text) {
    const e = document.createElement(tag);
    if (text !== undefined) e.textContent = text;
    return e;
  }

  function safeUrl(raw) {
    try {
      const u = new URL(raw);
      if (u.protocol === 'http:' || u.protocol === 'https:') return u.href;
    } catch (e) {
      /* 잘못된 주소 */
    }
    return null;
  }

  function link(href, label) {
    const a = document.createElement('a');
    a.href = href;
    a.target = '_blank';
    a.rel = 'noopener noreferrer nofollow';
    a.textContent = label;
    return a;
  }

  function inline(parent, text, depth) {
    const re = new RegExp(INLINE_SRC, 'g');
    let last = 0;
    let m;
    while ((m = re.exec(text))) {
      if (m.index > last) parent.appendChild(document.createTextNode(text.slice(last, m.index)));
      const tok = m[0];
      const nest = (tag, inner) => {
        const node = el(tag);
        if (depth < 3) inline(node, inner, depth + 1);
        else node.textContent = inner;
        parent.appendChild(node);
      };
      if (m[1]) parent.appendChild(el('code', tok.slice(1, -1)));
      else if (m[2]) nest('strong', tok.slice(2, -2));
      else if (m[3]) nest('del', tok.slice(2, -2));
      else if (m[4]) nest('em', tok.slice(1, -1));
      else if (m[5]) {
        const mm = /^\[([^\]]+)\]\((.+)\)$/.exec(tok);
        const href = mm && safeUrl(mm[2]);
        if (href) parent.appendChild(link(href, mm[1]));
        else parent.appendChild(document.createTextNode(tok));
      } else if (m[6]) {
        let url = tok;
        let trail = '';
        while (/[.,!?;:)\]]$/.test(url)) {
          trail = url.slice(-1) + trail;
          url = url.slice(0, -1);
        }
        const href = safeUrl(url);
        if (href) {
          parent.appendChild(link(href, url));
          if (trail) parent.appendChild(document.createTextNode(trail));
        } else {
          parent.appendChild(document.createTextNode(tok));
        }
      }
      last = m.index + tok.length;
    }
    if (last < text.length) parent.appendChild(document.createTextNode(text.slice(last)));
  }

  const RE_FENCE = /^```/;
  const RE_HEADING = /^(#{1,3})\s+(.+)$/;
  const RE_HR = /^\s*([-*_])\1{2,}\s*$/;
  const RE_QUOTE = /^>\s?(.*)$/;
  const RE_UL = /^\s*[-*+]\s+(.*)$/;
  const RE_OL = /^\s*\d+[.)]\s+(.*)$/;

  function isBlockStart(line) {
    return RE_FENCE.test(line) || RE_HEADING.test(line) || RE_HR.test(line) || RE_QUOTE.test(line) || RE_UL.test(line) || RE_OL.test(line);
  }

  function lines(parent, textLines) {
    textLines.forEach((t, idx) => {
      if (idx) parent.appendChild(document.createElement('br'));
      inline(parent, t, 0);
    });
  }

  function render(text) {
    const frag = document.createDocumentFragment();
    const src = String(text).replace(/\r\n?/g, '\n').split('\n');
    let i = 0;
    while (i < src.length) {
      const line = src[i];
      if (/^\s*$/.test(line)) {
        i++;
        continue;
      }
      if (RE_FENCE.test(line)) {
        const buf = [];
        i++;
        while (i < src.length && !RE_FENCE.test(src[i])) buf.push(src[i++]);
        i++;
        const pre = el('pre');
        pre.appendChild(el('code', buf.join('\n')));
        frag.appendChild(pre);
        continue;
      }
      let m = RE_HEADING.exec(line);
      if (m) {
        const h = el('h' + (m[1].length + 1)); // 글 제목이 h1 이라서 한 단계 낮춰요
        inline(h, m[2].trim(), 0);
        frag.appendChild(h);
        i++;
        continue;
      }
      if (RE_HR.test(line)) {
        frag.appendChild(el('hr'));
        i++;
        continue;
      }
      if (RE_QUOTE.test(line)) {
        const buf = [];
        while (i < src.length && RE_QUOTE.test(src[i])) buf.push(RE_QUOTE.exec(src[i++])[1]);
        const bq = el('blockquote');
        lines(bq, buf);
        frag.appendChild(bq);
        continue;
      }
      if (RE_UL.test(line) || RE_OL.test(line)) {
        const ordered = !RE_UL.test(line);
        const re = ordered ? RE_OL : RE_UL;
        const list = el(ordered ? 'ol' : 'ul');
        while (i < src.length && re.test(src[i])) {
          let item = re.exec(src[i++])[1];
          const li = el('li');
          const task = /^\[( |x|X)\]\s+(.*)$/.exec(item);
          if (task && !ordered) {
            li.className = 'task';
            li.appendChild(document.createTextNode(task[1] === ' ' ? '☐ ' : '☑ '));
            item = task[2];
          }
          inline(li, item, 0);
          list.appendChild(li);
        }
        frag.appendChild(list);
        continue;
      }
      const buf = [];
      while (i < src.length && !/^\s*$/.test(src[i]) && (buf.length === 0 || !isBlockStart(src[i]))) buf.push(src[i++]);
      const p = el('p');
      lines(p, buf);
      frag.appendChild(p);
    }
    return frag;
  }

  global.renderMarkdown = render;
})(window);
