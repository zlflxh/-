'use strict';
// 화면 전체. 글 내용은 innerHTML 을 한 번도 쓰지 않고 DOM 으로만 그려서 안전해요.
(function () {
  const root = document.getElementById('app');
  const SITE = '우리의 메모장';
  const WAKE_MSG = '서버가 잠에서 깨는 중이에요. 최대 1분쯤 걸릴 수 있어요.';

  let me = null;
  let renderToken = 0;
  let leaveGuard = null; // 저장 안 한 내용이 있으면 true 를 돌려주는 함수
  let currentHash = location.hash;
  let reverting = false;
  let authNotice = '';

  // ---------- 도구 ----------

  class ApiError extends Error {
    constructor(status, message, data) {
      super(message);
      this.status = status;
      this.data = data;
    }
  }

  async function api(method, url, body) {
    const opts = { method, headers: { 'X-Requested-With': 'memo' }, credentials: 'same-origin' };
    if (body !== undefined) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    let res;
    try {
      res = await fetch('/api' + url, opts);
    } catch (e) {
      throw new ApiError(0, '서버에 연결할 수 없어요. 인터넷을 확인하고 다시 해주세요.');
    }
    let data = null;
    try {
      data = await res.json();
    } catch (e) {
      /* 본문이 없을 수도 있어요 */
    }
    if (res.status === 401 && me && url !== '/login' && url !== '/register' && url !== '/password') {
      me = null;
      authNotice = '로그인이 풀렸어요. 다시 로그인해 주세요.';
      setTimeout(route, 0);
    }
    if (!res.ok) throw new ApiError(res.status, (data && data.error) || '문제가 생겼어요.', data);
    return data;
  }

  function h(tag, props, ...children) {
    const e = document.createElement(tag);
    if (props) {
      for (const [k, v] of Object.entries(props)) {
        if (v === undefined || v === null || v === false) continue;
        if (k === 'class') e.className = v;
        else if (k === 'text') e.textContent = v;
        else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
        else if (k === 'value' || k === 'checked' || k === 'disabled') e[k] = v;
        else e.setAttribute(k, v === true ? '' : v);
      }
    }
    for (const c of children.flat()) {
      if (c === null || c === undefined || c === false) continue;
      e.append(c);
    }
    return e;
  }

  function fmtTime(iso) {
    const d = new Date(iso);
    const diff = (Date.now() - d.getTime()) / 1000;
    if (diff < 60) return '방금';
    if (diff < 3600) return Math.floor(diff / 60) + '분 전';
    if (diff < 86400) return Math.floor(diff / 3600) + '시간 전';
    if (diff < 7 * 86400) return Math.floor(diff / 86400) + '일 전';
    return d.toLocaleDateString('ko-KR', { year: 'numeric', month: 'long', day: 'numeric' });
  }

  function timeEl(iso) {
    return h('time', { datetime: iso, title: new Date(iso).toLocaleString('ko-KR') }, fmtTime(iso));
  }

  const userHref = (name) => '#/u/' + encodeURIComponent(name);

  function setTitle(t) {
    document.title = t ? `${t} · ${SITE}` : SITE;
  }

  function errorBox(e, retry) {
    return h(
      'div',
      { class: 'card' },
      h('div', { class: 'notice error', role: 'alert' }, e && e.message ? e.message : '문제가 생겼어요.'),
      h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn', onclick: () => (retry ? retry() : route()) }, '다시 시도'), h('a', { class: 'btn', href: '#/' }, '홈으로'))
    );
  }

  // ---------- 틀 ----------

  function shell(content) {
    const nav = h(
      'nav',
      null,
      h('a', { href: '#/' }, '홈'),
      h('a', { href: userHref(me.name) }, '내 페이지'),
      h('a', { href: '#/me' }, me.name + '님'),
      h('button', { type: 'button', onclick: logout }, '로그아웃')
    );
    const wide = content && content.dataset && content.dataset.wide === '1' ? ' wide' : '';
    root.replaceChildren(
      h('div', { class: 'topbar' }, h('div', { class: 'wrap' + wide }, h('a', { class: 'brand', href: '#/' }, '📒 ' + SITE), nav)),
      h('div', { class: 'wrap' + wide }, h('main', null, content))
    );
  }

  async function logout() {
    try {
      await api('POST', '/logout', {});
    } catch (e) {
      /* 이미 끝난 세션일 수 있어요 */
    }
    me = null;
    authNotice = '';
    leaveGuard = null;
    location.hash = '#/';
    route();
  }

  // ---------- 로그인 / 가입 ----------

  function renderAuth() {
    setTitle('');
    let mode = 'login';
    let lastName = '';
    const holder = h('div', { class: 'wrap' });
    root.replaceChildren(holder);

    function draw(notice, isError) {
      const msg = h('div', { role: notice ? 'alert' : null });
      if (notice) msg.append(h('div', { class: 'notice' + (isError ? ' error' : '') }, notice));
      const name = h('input', { type: 'text', id: 'f-name', maxlength: '20', autocomplete: 'username', autocapitalize: 'none', required: true, value: lastName });
      const pw = h('input', {
        type: 'password',
        id: 'f-pw',
        maxlength: '100',
        autocomplete: mode === 'login' ? 'current-password' : 'new-password',
        required: true,
      });
      const pw2 = h('input', { type: 'password', id: 'f-pw2', maxlength: '100', autocomplete: 'new-password', required: true });
      const invite = h('input', { type: 'text', id: 'f-invite', maxlength: '100', autocomplete: 'off', autocapitalize: 'none', required: true });
      const submit = h('button', { type: 'submit', class: 'btn primary' }, mode === 'login' ? '로그인' : '가입하기');

      const form = h(
        'form',
        {
          onsubmit: async (ev) => {
            ev.preventDefault();
            lastName = name.value;
            if (mode === 'register' && pw.value !== pw2.value) {
              draw('비밀번호 확인이 달라요.', true);
              return;
            }
            submit.disabled = true;
            try {
              const body = mode === 'login' ? { name: name.value, password: pw.value } : { name: name.value, password: pw.value, invite: invite.value };
              const r = await api('POST', mode === 'login' ? '/login' : '/register', body);
              me = r.user;
              authNotice = '';
              location.hash = '#/';
              currentHash = location.hash;
              route();
            } catch (e) {
              submit.disabled = false;
              draw(e.message, true);
            }
          },
        },
        h('label', { for: 'f-name' }, '이름'),
        name,
        mode === 'register' && h('div', { class: 'muted' }, '2~20자, 한글·영문·숫자·밑줄(_)'),
        h('label', { for: 'f-pw' }, '비밀번호'),
        pw,
        mode === 'register' && h('div', { class: 'muted' }, '8자 이상'),
        mode === 'register' && [h('label', { for: 'f-pw2' }, '비밀번호 확인'), pw2],
        mode === 'register' && [h('label', { for: 'f-invite' }, '초대 코드'), invite, h('div', { class: 'muted' }, '친구에게 받은 코드를 넣어주세요.')],
        h('div', { class: 'row' }, submit)
      );

      const tab = (m, label) =>
        h(
          'button',
          {
            type: 'button',
            role: 'tab',
            'aria-selected': mode === m ? 'true' : 'false',
            onclick: () => {
              mode = m;
              draw('');
            },
          },
          label
        );

      holder.replaceChildren(
        h(
          'main',
          { class: 'auth' },
          h('h1', null, '📒 ' + SITE),
          h('p', { class: 'muted' }, '친구들끼리 글을 쓰고 읽는 메모장이에요.'),
          h('div', { class: 'card' }, h('div', { class: 'tabs', role: 'tablist' }, tab('login', '로그인'), tab('register', '처음이에요 (가입)')), msg, form)
        )
      );
      (lastName ? pw : name).focus();
    }
    draw(authNotice, !!authNotice);
    authNotice = '';
  }

  // ---------- 글 목록 조각 ----------

  function postItem(p, showAuthor) {
    return h(
      'li',
      null,
      h(
        'a',
        { class: 'item', href: '#/p/' + p.id },
        h('div', { class: 'title' }, p.title, p.kind === 'mindmap' && h('span', { class: 'badge map' }, '마인드맵'), p.shared && h('span', { class: 'badge' }, '공용'), p.private && h('span', { class: 'badge lock' }, '나만 보기')),
        p.excerpt && h('div', { class: 'excerpt' }, p.excerpt.replace(/[#*`>~]/g, '').replace(/\s+/g, ' ').trim()),
        h('div', { class: 'meta' }, showAuthor ? p.author_name + ' · ' : null, timeEl(p.updated_at), p.comment_count ? ` · 댓글 ${p.comment_count}` : null)
      )
    );
  }

  function postList(posts, showAuthor, emptyText) {
    if (!posts.length) return h('p', { class: 'empty' }, emptyText);
    return h('ul', { class: 'list' }, posts.map((p) => postItem(p, showAuthor)));
  }

  // ---------- 홈 ----------

  async function viewHome() {
    setTitle('');
    const [users, shared, recent] = await Promise.all([api('GET', '/users'), api('GET', '/shared'), api('GET', '/recent')]);
    const adminNotice = h('div');

    const admin =
      me.isOwner &&
      h(
        'section',
        { class: 'card' },
        h('h2', null, '관리 (가장 먼저 가입한 사람만 보여요)'),
        h('p', { class: 'muted' }, '친구가 비밀번호를 잊었을 때 새 임시 비밀번호를 만들어 줄 수 있어요.'),
        adminNotice,
        h(
          'table',
          { class: 'members' },
          h(
            'tbody',
            null,
            users.users
              .filter((u) => u.id !== me.id)
              .map((u) =>
                h(
                  'tr',
                  null,
                  h('td', null, u.name),
                  h(
                    'td',
                    { class: 'actions' },
                    h(
                      'button',
                      {
                        type: 'button',
                        class: 'btn small',
                        onclick: async () => {
                          if (!confirm(`${u.name}님의 비밀번호를 새로 만들까요? 지금 비밀번호는 쓸 수 없게 돼요.`)) return;
                          try {
                            const r = await api('POST', '/admin/reset-password', { name: u.name });
                            adminNotice.replaceChildren(
                              h(
                                'div',
                                { class: 'notice ok', role: 'status' },
                                `${u.name}님의 임시 비밀번호예요. 이 화면을 닫으면 다시 볼 수 없으니 지금 친구에게 알려주세요. 로그인한 뒤 "비밀번호 바꾸기"에서 바꾸라고 해주세요.`,
                                h('div', { class: 'pw-box' }, r.password)
                              )
                            );
                          } catch (e) {
                            adminNotice.replaceChildren(h('div', { class: 'notice error', role: 'alert' }, e.message));
                          }
                        },
                      },
                      '비밀번호 초기화'
                    ),
                    ' ',
                    h(
                      'button',
                      {
                        type: 'button',
                        class: 'btn small danger',
                        onclick: async () => {
                          if (!confirm(`${u.name}님과 그 사람이 쓴 글·댓글을 모두 지울까요? 되돌릴 수 없어요.`)) return;
                          try {
                            await api('POST', '/admin/delete-user', { name: u.name });
                            route();
                          } catch (e) {
                            adminNotice.replaceChildren(h('div', { class: 'notice error', role: 'alert' }, e.message));
                          }
                        },
                      },
                      '삭제'
                    )
                  )
                )
              )
          )
        ),
        users.users.length === 1 && h('p', { class: 'empty' }, '아직 다른 친구가 없어요.')
      );

    return h(
      'div',
      null,
      h('h1', null, `안녕하세요, ${me.name}님`),
      h(
        'section',
        { class: 'card' },
        h('div', { class: 'row between' }, h('h2', null, '내 페이지'), h('div', { class: 'row' }, h('a', { class: 'btn', href: userHref(me.name) }, '열기'), h('a', { class: 'btn', href: '#/new-map' }, '새 마인드맵'), h('a', { class: 'btn primary', href: '#/new' }, '새 글 쓰기')))
      ),
      h(
        'section',
        { class: 'card' },
        h('h2', null, '친구들'),
        h('ul', { class: 'chips' }, users.users.map((u) => h('li', null, h('a', { href: userHref(u.name) }, u.name, h('span', { class: 'count' }, u.post_count)))))
      ),
      h(
        'section',
        { class: 'card' },
        h('div', { class: 'row between' }, h('h2', null, '공용 페이지'), h('div', { class: 'row' }, h('a', { class: 'btn', href: '#/new-shared' }, '+ 새 공용 페이지'), h('a', { class: 'btn', href: '#/new-shared-map' }, '+ 새 공용 마인드맵'))),
        h('p', { class: 'muted' }, '친구들이 모두 같이 고칠 수 있어요. 장보기 목록이나 약속 정하기에 좋아요.'),
        postList(shared.posts, true, '아직 공용 페이지가 없어요.')
      ),
      h('section', { class: 'card' }, h('h2', null, '최근 글'), postList(recent.posts, true, '아직 글이 없어요. 첫 글을 써보세요!')),
      admin
    );
  }

  // ---------- 한 사람의 페이지 ----------

  async function viewUser(name) {
    const r = await api('GET', '/users/' + encodeURIComponent(name) + '/posts');
    const mine = r.user.id === me.id;
    setTitle(`${r.user.name}의 페이지`);
    return h(
      'div',
      null,
      h('p', { class: 'muted' }, h('a', { href: '#/' }, '← 홈')),
      h('div', { class: 'row between' }, h('h1', null, `${r.user.name}의 페이지`), mine && h('div', { class: 'row' }, h('a', { class: 'btn', href: '#/new-map' }, '새 마인드맵'), h('a', { class: 'btn primary', href: '#/new' }, '새 글 쓰기'))),
      h('section', { class: 'card' }, postList(r.posts, false, mine ? '아직 글이 없어요. "새 글 쓰기"로 시작해보세요.' : '아직 글이 없어요.'))
    );
  }

  // ---------- 글 보기 ----------

  function renderComments(container, comments, onDelete) {
    const nodes = comments.length
      ? comments.map((c) =>
          h(
            'div',
            { class: 'comment' },
            h('div', { class: 'row between' }, h('div', { class: 'who' }, h('a', { href: userHref(c.author_name) }, c.author_name), ' ', h('span', { class: 'muted' }, timeEl(c.created_at))), c.canDelete && h('button', { type: 'button', class: 'btn small danger', onclick: () => onDelete(c) }, '삭제')),
            h('div', { class: 'text' }, c.body)
          )
        )
      : [h('p', { class: 'empty' }, '아직 댓글이 없어요.')];
    container.replaceChildren(...nodes);
  }

  async function viewPost(id) {
    const r = await api('GET', '/posts/' + id);
    const p = r.post;
    setTitle(p.title);

    const back = p.shared ? h('a', { href: '#/' }, '← 홈 (공용 페이지)') : h('a', { href: userHref(p.author_name) }, `← ${p.author_name}의 페이지`);

    const actions = h(
      'div',
      { class: 'row' },
      p.canEdit && h('a', { class: 'btn', href: '#/edit/' + p.id }, '수정'),
      p.canDelete &&
        h(
          'button',
          {
            type: 'button',
            class: 'btn danger',
            onclick: async () => {
              if (!confirm('이 글을 지울까요? 댓글도 같이 지워지고 되돌릴 수 없어요.')) return;
              try {
                await api('DELETE', '/posts/' + p.id);
                location.hash = p.shared ? '#/' : userHref(p.author_name);
              } catch (e) {
                alert(e.message);
              }
            },
          },
          '삭제'
        )
    );

    const commentBox = h('div');
    const notice = h('div');
    let comments = r.comments;
    const onDelete = async (c) => {
      if (!confirm('이 댓글을 지울까요?')) return;
      try {
        await api('DELETE', '/comments/' + c.id);
        await refresh();
      } catch (e) {
        notice.replaceChildren(h('div', { class: 'notice error', role: 'alert' }, e.message));
      }
    };
    async function refresh() {
      const fresh = await api('GET', '/posts/' + p.id);
      comments = fresh.comments;
      heading.textContent = `댓글 ${comments.length}`;
      renderComments(commentBox, comments, onDelete);
    }
    const heading = h('h2', null, `댓글 ${comments.length}`);
    renderComments(commentBox, comments, onDelete);

    const input = h('textarea', { class: 'small', id: 'c-body', maxlength: '1000', 'aria-label': '댓글 쓰기' });
    const send = h('button', { type: 'submit', class: 'btn primary' }, '댓글 달기');
    const form = h(
      'form',
      {
        onsubmit: async (ev) => {
          ev.preventDefault();
          if (!input.value.trim()) return;
          send.disabled = true;
          try {
            await api('POST', '/posts/' + p.id + '/comments', { body: input.value });
            input.value = '';
            notice.replaceChildren();
            await refresh();
          } catch (e) {
            notice.replaceChildren(h('div', { class: 'notice error', role: 'alert' }, e.message));
          } finally {
            send.disabled = false;
          }
        },
      },
      input,
      h('div', { class: 'row' }, send)
    );

    const bodyEl = h('div', { class: 'post-body' });
    if (p.kind === 'mindmap') {
      const key = `memo.mm.${me.id}.${p.id}`;
      let saved = null;
      try {
        saved = JSON.parse(localStorage.getItem(key) || 'null');
      } catch (e) {
        saved = null;
      }
      const mm = window.MindMap.create(parseTree(p.body, p.title), {
        initialCollapsedPaths: Array.isArray(saved) ? saved : null,
        onState: (paths) => {
          try {
            localStorage.setItem(key, JSON.stringify(paths));
          } catch (e) {
            /* 저장소를 못 쓰는 브라우저 */
          }
        },
        onOpen: (n) => openNodeText(n, p),
      });
      bodyEl.append(mm.el);
    } else if (p.body.trim()) bodyEl.append(window.renderMarkdown(p.body));
    else bodyEl.append(h('p', { class: 'muted' }, '(내용 없음)'));

    return h(
      'div',
      { 'data-wide': p.kind === 'mindmap' ? '1' : null },
      h('p', { class: 'muted' }, back),
      h(
        'article',
        { class: 'card post-head' },
        h('h1', null, p.title, p.shared && h('span', { class: 'badge' }, '공용'), p.private && h('span', { class: 'badge lock' }, '나만 보기')),
        h(
          'div',
          { class: 'meta' },
          h('a', { href: userHref(p.author_name) }, p.author_name),
          ' · ',
          timeEl(p.created_at),
          p.version > 1 ? [' · 마지막 수정: ', p.editor_name || '알 수 없음', ' (', timeEl(p.updated_at), ')'] : null
        ),
        actions,
        h('hr'),
        bodyEl
      ),
      h('section', { class: 'card' }, heading, commentBox, notice, form)
    );
  }

  // ---------- 글 쓰기 / 고치기 ----------

  async function viewEditor(mode, id) {
    let post = null;
    let shared = mode === 'new-shared';
    if (mode === 'edit') {
      const r = await api('GET', '/posts/' + id);
      post = r.post;
      if (!post.canEdit) throw new ApiError(403, '남의 글은 고칠 수 없어요.');
      if (post.kind === 'mindmap') return viewMapEditor('edit', id, post);
      shared = post.shared;
    }
    setTitle(mode === 'edit' ? '글 고치기' : shared ? '새 공용 페이지' : '새 글');

    let version = post ? post.version : null;
    let dirty = false;
    const original = { title: post ? post.title : '', body: post ? post.body : '' };
    const draftKey = `memo.draft.${me.id}.${mode === 'edit' ? 'e' + id : shared ? 'ns' : 'n'}`;

    const titleIn = h('input', { type: 'text', id: 'e-title', maxlength: '100', value: original.title, autocomplete: 'off' });
    const bodyIn = h('textarea', { id: 'e-body', maxlength: '50000', value: original.body });
    const privIn = h('input', { type: 'checkbox', id: 'e-private', checked: post ? post.private : false });
    const counter = h('div', { class: 'counter' });
    const notice = h('div');
    const conflictBox = h('div', { class: 'conflict' });
    const saveBtn = h('button', { type: 'button', class: 'btn primary' }, '저장');

    const updateCounter = () => {
      counter.textContent = `${bodyIn.value.length.toLocaleString('ko-KR')} / 50,000자`;
    };

    // 저장 못 한 글 되살리기 (서버가 잠들었거나 탭을 실수로 닫았을 때를 위해)
    const readDraft = () => {
      try {
        return JSON.parse(localStorage.getItem(draftKey) || 'null');
      } catch (e) {
        return null;
      }
    };
    const clearDraft = () => {
      try {
        localStorage.removeItem(draftKey);
      } catch (e) {
        /* 저장소를 못 쓰는 브라우저 */
      }
    };
    let timer = null;
    const saveDraft = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        try {
          localStorage.setItem(draftKey, JSON.stringify({ title: titleIn.value, body: bodyIn.value, version }));
        } catch (e) {
          /* 저장소를 못 쓰는 브라우저 */
        }
      }, 400);
    };

    const draft = readDraft();
    if (draft && typeof draft.title === 'string' && typeof draft.body === 'string' && (mode !== 'edit' || draft.version === version) && (draft.title !== original.title || draft.body !== original.body)) {
      titleIn.value = draft.title;
      bodyIn.value = draft.body;
      dirty = true;
      notice.append(
        h(
          'div',
          { class: 'notice', role: 'status' },
          '저장하지 못한 글이 남아 있어서 불러왔어요. ',
          h(
            'button',
            {
              type: 'button',
              class: 'btn small',
              onclick: () => {
                titleIn.value = original.title;
                bodyIn.value = original.body;
                dirty = false;
                clearDraft();
                notice.replaceChildren();
                updateCounter();
              },
            },
            '버리고 원래대로'
          )
        )
      );
    }
    updateCounter();

    const onInput = () => {
      dirty = true;
      updateCounter();
      saveDraft();
    };
    titleIn.addEventListener('input', onInput);
    bodyIn.addEventListener('input', onInput);
    privIn.addEventListener('change', () => {
      dirty = true;
    });

    leaveGuard = () => dirty;
    window.onbeforeunload = (ev) => {
      if (dirty) {
        ev.preventDefault();
        ev.returnValue = '';
      }
    };

    async function save() {
      notice.replaceChildren();
      const title = titleIn.value.trim();
      if (!title) {
        notice.append(h('div', { class: 'notice error', role: 'alert' }, '제목을 써주세요.'));
        titleIn.focus();
        return;
      }
      saveBtn.disabled = true;
      try {
        let targetId = id;
        if (mode === 'edit') {
          const body = { title, body: bodyIn.value, version };
          if (!shared) body.private = privIn.checked;
          await api('PUT', '/posts/' + id, body);
        } else {
          const r = await api('POST', '/posts', { title, body: bodyIn.value, shared, private: shared ? false : privIn.checked });
          targetId = r.id;
        }
        dirty = false;
        clearTimeout(timer);
        clearDraft();
        window.onbeforeunload = null;
        leaveGuard = null;
        location.hash = '#/p/' + targetId;
      } catch (e) {
        if (e.status === 409 && e.data && e.data.current) showConflict(e.data.current);
        else notice.append(h('div', { class: 'notice error', role: 'alert' }, e.message));
      } finally {
        saveBtn.disabled = false;
      }
    }
    saveBtn.addEventListener('click', save);

    function showConflict(cur) {
      const theirs = h('textarea', { class: 'small', readonly: true, 'aria-label': '다른 사람이 저장한 내용', value: cur.title + '\n\n' + cur.body });
      conflictBox.replaceChildren(
        h(
          'div',
          { class: 'notice error', role: 'alert' },
          `${cur.editor_name || '다른 사람'}님이 그 사이에 먼저 고쳤어요. 내가 쓴 글은 지금 화면에 그대로 있어요. 어떻게 할까요?`
        ),
        h('label', null, '다른 사람이 저장한 최신 내용'),
        theirs,
        h(
          'div',
          { class: 'row' },
          h(
            'button',
            {
              type: 'button',
              class: 'btn primary',
              onclick: () => {
                version = cur.version;
                conflictBox.replaceChildren();
                save();
              },
            },
            '내 글로 덮어쓰기'
          ),
          h(
            'button',
            {
              type: 'button',
              class: 'btn',
              onclick: () => {
                titleIn.value = cur.title;
                bodyIn.value = cur.body;
                version = cur.version;
                updateCounter();
                saveDraft();
                conflictBox.replaceChildren();
              },
            },
            '최신 내용으로 바꾸기 (내가 쓴 글은 버려요)'
          )
        )
      );
    }

    // Ctrl+S / Cmd+S 로 저장
    bodyIn.addEventListener('keydown', (ev) => {
      if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 's') {
        ev.preventDefault();
        save();
      }
    });
    titleIn.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        bodyIn.focus();
      }
    });

    const help = h(
      'details',
      { class: 'help' },
      h('summary', null, '글 꾸미는 법'),
      h('pre', null, '# 큰 제목\n## 작은 제목\n**굵게**  *기울임*  ~~취소선~~  `코드`\n- 목록\n1. 번호 목록\n- [ ] 할 일   - [x] 끝낸 일\n> 인용\n[글자](https://주소)\n---  (가로선)')
    );

    const backHref = mode === 'edit' ? '#/p/' + id : '#/';

    return h(
      'div',
      null,
      h('p', { class: 'muted' }, h('a', { href: backHref }, '← 돌아가기')),
      h(
        'section',
        { class: 'card' },
        h('h1', null, mode === 'edit' ? '글 고치기' : shared ? '새 공용 페이지' : '새 글'),
        shared && h('p', { class: 'muted' }, '공용 페이지는 친구들이 모두 고칠 수 있어요.'),
        notice,
        h('label', { for: 'e-title' }, '제목'),
        titleIn,
        h('label', { for: 'e-body' }, '내용'),
        bodyIn,
        counter,
        help,
        !shared && h('label', { class: 'check', for: 'e-private' }, privIn, '나만 보기 (다른 친구에게는 보이지 않아요)'),
        conflictBox,
        h('div', { class: 'row' }, saveBtn, h('a', { class: 'btn', href: backHref }, '취소'))
      )
    );
  }

  // ---------- 마인드맵 ----------

  // 저장된 JSON 을 화면에서 쓰는 모양 {t, x, c[]} 으로 바꿔요. 이상한 값은 걸러내요.
  function normalizeNode(n, depth) {
    const o = n && typeof n === 'object' ? n : {};
    return {
      t: typeof o.t === 'string' ? o.t : '',
      x: typeof o.x === 'string' ? o.x : '',
      c: Array.isArray(o.c) && depth < 20 ? o.c.map((k) => normalizeNode(k, depth + 1)) : [],
    };
  }

  function parseTree(json, fallbackTitle) {
    try {
      const t = normalizeNode(JSON.parse(json), 0);
      if (t.t || t.c.length) return t;
    } catch (e) {
      /* 아래로 */
    }
    return { t: fallbackTitle || '마인드맵', x: '', c: [] };
  }

  function serializeNode(n) {
    const o = { t: n.t };
    if (n.x && n.x.trim()) o.x = n.x;
    if (n.c.length) o.c = n.c.map(serializeNode);
    return o;
  }

  function countNodes(n) {
    return 1 + n.c.reduce((a, k) => a + countNodes(k), 0);
  }

  function findParent(rootNode, target) {
    for (const k of rootNode.c) {
      if (k === target) return rootNode;
      const f = findParent(k, target);
      if (f) return f;
    }
    return null;
  }

  function findEmptyName(n) {
    if (!n.t.trim()) return n;
    for (const k of n.c) {
      const f = findEmptyName(k);
      if (f) return f;
    }
    return null;
  }

  // 두 번 눌렀을 때 뜨는 창
  function openNodeText(n, p) {
    const body = h('div', { class: 'post-body' });
    if (n.x && n.x.trim()) body.append(window.renderMarkdown(n.x));
    else body.append(h('p', { class: 'muted' }, '이 가지에는 아직 글이 없어요.'));
    const dlg = h('dialog', { class: 'mm-dialog', 'aria-label': n.t });
    const close = () => dlg.close();
    dlg.append(
      h(
        'div',
        { class: 'inner' },
        h('div', { class: 'row between' }, h('h2', { class: 'mm-dialog-title' }, n.t), h('button', { type: 'button', class: 'btn small', onclick: close }, '닫기')),
        body,
        p.canEdit && h('p', { class: 'muted' }, h('a', { href: '#/edit/' + p.id, onclick: close }, '이 마인드맵 고치러 가기'))
      )
    );
    dlg.addEventListener('close', () => dlg.remove());
    dlg.addEventListener('click', (ev) => {
      if (ev.target === dlg) close(); // 바깥을 누르면 닫혀요
    });
    document.body.append(dlg);
    dlg.showModal();
  }

  async function viewMapEditor(mode, id, post) {
    const shared = mode === 'new-shared-map' || !!(post && post.shared);
    setTitle(mode === 'edit' ? '마인드맵 고치기' : shared ? '새 공용 마인드맵' : '새 마인드맵');

    let version = post ? post.version : null;
    let dirty = false;
    const starter = { t: '새 마인드맵', x: '', c: [{ t: '첫 번째 가지', x: '', c: [] }] };
    const originalJson = post ? JSON.stringify(serializeNode(parseTree(post.body, post.title))) : JSON.stringify(serializeNode(starter));
    let tree = parseTree(originalJson);
    let selected = tree;
    const draftKey = `memo.draft.${me.id}.${mode === 'edit' ? 'm' + id : shared ? 'nsm' : 'nm'}`;

    const notice = h('div');
    const conflictBox = h('div', { class: 'conflict' });
    const saveBtn = h('button', { type: 'button', class: 'btn primary' }, '저장');
    const privIn = h('input', { type: 'checkbox', id: 'm-private', checked: post ? post.private : false });

    const readDraft = () => {
      try {
        return JSON.parse(localStorage.getItem(draftKey) || 'null');
      } catch (e) {
        return null;
      }
    };
    const clearDraft = () => {
      try {
        localStorage.removeItem(draftKey);
      } catch (e) {
        /* 저장소를 못 쓰는 브라우저 */
      }
    };
    let timer = null;
    const saveDraft = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        try {
          localStorage.setItem(draftKey, JSON.stringify({ body: JSON.stringify(serializeNode(tree)), version }));
        } catch (e) {
          /* 저장소를 못 쓰는 브라우저 */
        }
      }, 400);
    };

    const draft = readDraft();
    let restored = false;
    if (draft && typeof draft.body === 'string' && (mode !== 'edit' || draft.version === version) && draft.body !== originalJson) {
      tree = parseTree(draft.body);
      selected = tree;
      dirty = true;
      restored = true;
    }

    // 선택한 가지를 고치는 칸
    const panelTitle = h('h2', { class: 'mm-panel-title' });
    const nameIn = h('input', { type: 'text', id: 'm-name', maxlength: '80', autocomplete: 'off' });
    const textIn = h('textarea', { id: 'm-text', class: 'mm-text', maxlength: '5000' });
    const panelMsg = h('div');
    const btnChild = h('button', { type: 'button', class: 'btn' }, '+ 아래 가지');
    const btnSib = h('button', { type: 'button', class: 'btn' }, '+ 옆 가지');
    const btnUp = h('button', { type: 'button', class: 'btn', title: '위로', 'aria-label': '위로 옮기기' }, '↑');
    const btnDown = h('button', { type: 'button', class: 'btn', title: '아래로', 'aria-label': '아래로 옮기기' }, '↓');
    const btnDel = h('button', { type: 'button', class: 'btn danger' }, '가지 삭제');

    const mm = window.MindMap.create(tree, {
      editable: true,
      expandAll: true,
      selected,
      onSelect: (n) => {
        selected = n;
        fillPanel();
      },
      onDouble: (n) => {
        selected = n;
        fillPanel();
        textIn.focus();
      },
    });

    function fillPanel() {
      const parent = findParent(tree, selected);
      const idx = parent ? parent.c.indexOf(selected) : -1;
      panelTitle.textContent = parent ? '선택한 가지' : '가운데 가지 (마인드맵 제목)';
      nameIn.value = selected.t;
      textIn.value = selected.x || '';
      btnSib.disabled = !parent;
      btnDel.disabled = !parent;
      btnUp.disabled = !parent || idx === 0;
      btnDown.disabled = !parent || idx === parent.c.length - 1;
      panelMsg.replaceChildren();
    }

    function changed() {
      dirty = true;
      saveDraft();
      mm.render();
    }

    function selectNode(n) {
      selected = n;
      mm.reveal(n);
      mm.select(n);
      fillPanel();
    }

    function addNode(where) {
      if (countNodes(tree) >= 500) {
        panelMsg.replaceChildren(h('div', { class: 'notice error', role: 'alert' }, '가지는 500개까지 만들 수 있어요.'));
        return;
      }
      const n = { t: '새 가지', x: '', c: [] };
      if (where === 'child') {
        selected.c.push(n);
        mm.expand(selected);
      } else {
        const parent = findParent(tree, selected);
        parent.c.splice(parent.c.indexOf(selected) + 1, 0, n);
      }
      selectNode(n);
      changed();
      nameIn.focus();
      nameIn.select();
    }

    function move(delta) {
      const parent = findParent(tree, selected);
      if (!parent) return;
      const i = parent.c.indexOf(selected);
      const j = i + delta;
      if (j < 0 || j >= parent.c.length) return;
      parent.c.splice(i, 1);
      parent.c.splice(j, 0, selected);
      fillPanel();
      changed();
    }

    nameIn.addEventListener('input', () => {
      selected.t = nameIn.value;
      changed();
    });
    nameIn.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') ev.preventDefault();
    });
    textIn.addEventListener('input', () => {
      selected.x = textIn.value;
      changed();
    });
    btnChild.addEventListener('click', () => addNode('child'));
    btnSib.addEventListener('click', () => addNode('sibling'));
    btnUp.addEventListener('click', () => move(-1));
    btnDown.addEventListener('click', () => move(1));
    btnDel.addEventListener('click', () => {
      const parent = findParent(tree, selected);
      if (!parent) return;
      const below = countNodes(selected) - 1;
      const what = below ? `"${selected.t}" 가지와 그 아래 가지 ${below}개를` : `"${selected.t}" 가지를`;
      if ((below || (selected.x && selected.x.trim())) && !confirm(`${what} 지울까요?`)) return;
      parent.c.splice(parent.c.indexOf(selected), 1);
      selectNode(parent);
      changed();
    });
    privIn.addEventListener('change', () => {
      dirty = true;
    });

    leaveGuard = () => dirty;
    window.onbeforeunload = (ev) => {
      if (dirty) {
        ev.preventDefault();
        ev.returnValue = '';
      }
    };

    async function save() {
      notice.replaceChildren();
      const empty = findEmptyName(tree);
      if (empty) {
        notice.append(h('div', { class: 'notice error', role: 'alert' }, '이름이 비어 있는 가지가 있어요. 이름을 써주세요.'));
        selectNode(empty);
        nameIn.focus();
        return;
      }
      const body = JSON.stringify(serializeNode(tree));
      if (body.length > 150000) {
        notice.append(h('div', { class: 'notice error', role: 'alert' }, '마인드맵이 너무 커요. 가지 안의 글을 조금 줄여주세요.'));
        return;
      }
      saveBtn.disabled = true;
      try {
        let targetId = id;
        if (mode === 'edit') {
          const req = { title: tree.t.trim(), body, version };
          if (!shared) req.private = privIn.checked;
          await api('PUT', '/posts/' + id, req);
        } else {
          const r = await api('POST', '/posts', { kind: 'mindmap', title: tree.t.trim(), body, shared, private: shared ? false : privIn.checked });
          targetId = r.id;
        }
        dirty = false;
        clearTimeout(timer);
        clearDraft();
        window.onbeforeunload = null;
        leaveGuard = null;
        location.hash = '#/p/' + targetId;
      } catch (e) {
        if (e.status === 409 && e.data && e.data.current) showConflict(e.data.current);
        else notice.append(h('div', { class: 'notice error', role: 'alert' }, e.message));
      } finally {
        saveBtn.disabled = false;
      }
    }
    saveBtn.addEventListener('click', save);

    function showConflict(cur) {
      conflictBox.replaceChildren(
        h('div', { class: 'notice error', role: 'alert' }, `${cur.editor_name || '다른 사람'}님이 그 사이에 이 마인드맵을 먼저 고쳤어요. 내가 고친 내용은 지금 화면에 그대로 있어요. 어떻게 할까요?`),
        h(
          'div',
          { class: 'row' },
          h(
            'button',
            {
              type: 'button',
              class: 'btn primary',
              onclick: () => {
                version = cur.version;
                conflictBox.replaceChildren();
                save();
              },
            },
            '내 마인드맵으로 덮어쓰기'
          ),
          h(
            'button',
            {
              type: 'button',
              class: 'btn',
              onclick: () => {
                tree = parseTree(cur.body, cur.title);
                version = cur.version;
                mm.setTree(tree);
                selected = tree;
                fillPanel();
                saveDraft();
                conflictBox.replaceChildren();
              },
            },
            '최신 내용 불러오기 (내가 고친 건 버려요)'
          )
        )
      );
    }

    if (restored) {
      notice.append(
        h(
          'div',
          { class: 'notice', role: 'status' },
          '저장하지 못한 마인드맵이 남아 있어서 불러왔어요. ',
          h(
            'button',
            {
              type: 'button',
              class: 'btn small',
              onclick: () => {
                tree = parseTree(originalJson);
                mm.setTree(tree);
                selected = tree;
                fillPanel();
                dirty = false;
                clearTimeout(timer);
                clearDraft();
                notice.replaceChildren();
              },
            },
            '버리고 원래대로'
          )
        )
      );
    }
    fillPanel();

    const backHref = mode === 'edit' ? '#/p/' + id : '#/';
    return h(
      'div',
      { 'data-wide': '1' },
      h('p', { class: 'muted' }, h('a', { href: backHref }, '← 돌아가기')),
      h(
        'section',
        { class: 'card' },
        h('h1', null, mode === 'edit' ? '마인드맵 고치기' : shared ? '새 공용 마인드맵' : '새 마인드맵'),
        shared && h('p', { class: 'muted' }, '공용 마인드맵은 친구들이 모두 고칠 수 있어요.'),
        notice,
        mm.el,
        h(
          'div',
          { class: 'mm-panel' },
          panelTitle,
          h('label', { for: 'm-name' }, '가지 이름'),
          nameIn,
          h('label', { for: 'm-text' }, '가지 안의 글 (두 번 누르면 보여요)'),
          textIn,
          panelMsg,
          h('div', { class: 'row' }, btnChild, btnSib, btnUp, btnDown, btnDel)
        ),
        !shared && h('label', { class: 'check', for: 'm-private' }, privIn, '나만 보기 (다른 친구에게는 보이지 않아요)'),
        conflictBox,
        h('div', { class: 'row' }, saveBtn, h('a', { class: 'btn', href: backHref }, '취소'))
      )
    );
  }

  // ---------- 내 계정 ----------

  async function viewAccount() {
    setTitle('내 계정');
    const msg = h('div');
    const oldIn = h('input', { type: 'password', id: 'a-old', maxlength: '100', autocomplete: 'current-password' });
    const newIn = h('input', { type: 'password', id: 'a-new', maxlength: '100', autocomplete: 'new-password' });
    const new2In = h('input', { type: 'password', id: 'a-new2', maxlength: '100', autocomplete: 'new-password' });
    const btn = h('button', { type: 'submit', class: 'btn primary' }, '비밀번호 바꾸기');
    return h(
      'div',
      null,
      h('p', { class: 'muted' }, h('a', { href: '#/' }, '← 홈')),
      h(
        'section',
        { class: 'card' },
        h('h1', null, `${me.name}님의 계정`),
        h('h2', null, '비밀번호 바꾸기'),
        msg,
        h(
          'form',
          {
            onsubmit: async (ev) => {
              ev.preventDefault();
              if (newIn.value !== new2In.value) {
                msg.replaceChildren(h('div', { class: 'notice error', role: 'alert' }, '새 비밀번호 확인이 달라요.'));
                return;
              }
              btn.disabled = true;
              try {
                await api('POST', '/password', { old: oldIn.value, new: newIn.value });
                oldIn.value = newIn.value = new2In.value = '';
                msg.replaceChildren(h('div', { class: 'notice ok', role: 'status' }, '비밀번호를 바꿨어요. 다른 기기에서는 로그아웃돼요.'));
              } catch (e) {
                msg.replaceChildren(h('div', { class: 'notice error', role: 'alert' }, e.message));
              } finally {
                btn.disabled = false;
              }
            },
          },
          h('label', { for: 'a-old' }, '지금 비밀번호'),
          oldIn,
          h('label', { for: 'a-new' }, '새 비밀번호 (8자 이상)'),
          newIn,
          h('label', { for: 'a-new2' }, '새 비밀번호 확인'),
          new2In,
          h('div', { class: 'row' }, btn)
        )
      )
    );
  }

  // ---------- 길 찾기 ----------

  function parts() {
    try {
      return location.hash
        .replace(/^#\/?/, '')
        .split('/')
        .filter((x) => x !== '')
        .map(decodeURIComponent);
    } catch (e) {
      return [];
    }
  }

  async function route() {
    const token = ++renderToken;
    for (const d of document.querySelectorAll('dialog[open]')) d.close();
    leaveGuard = null;
    window.onbeforeunload = null;
    if (!me) {
      renderAuth();
      return;
    }
    const p = parts();
    const loading = h('p', { class: 'loading' }, '불러오는 중…');
    shell(loading);
    const wake = setTimeout(() => {
      loading.textContent = WAKE_MSG;
    }, 4000);
    try {
      let node;
      if (p[0] === 'u' && p[1]) node = await viewUser(p[1]);
      else if (p[0] === 'p' && p[1]) node = await viewPost(p[1]);
      else if (p[0] === 'new') node = await viewEditor('new');
      else if (p[0] === 'new-shared') node = await viewEditor('new-shared');
      else if (p[0] === 'new-map') node = await viewMapEditor('new-map');
      else if (p[0] === 'new-shared-map') node = await viewMapEditor('new-shared-map');
      else if (p[0] === 'edit' && p[1]) node = await viewEditor('edit', p[1]);
      else if (p[0] === 'me') node = await viewAccount();
      else node = await viewHome();
      if (token !== renderToken || !me) return;
      shell(node);
      window.scrollTo(0, 0);
    } catch (e) {
      if (token !== renderToken || !me) return;
      shell(errorBox(e));
    } finally {
      clearTimeout(wake);
    }
  }

  window.addEventListener('hashchange', () => {
    if (reverting) {
      reverting = false;
      return;
    }
    if (leaveGuard && leaveGuard() && !confirm('저장하지 않은 내용이 있어요. 그래도 나갈까요?')) {
      reverting = true;
      location.hash = currentHash;
      return;
    }
    currentHash = location.hash;
    route();
  });

  async function boot() {
    const loading = h('p', { class: 'loading' }, '불러오는 중…');
    root.replaceChildren(loading);
    const wake = setTimeout(() => {
      loading.textContent = WAKE_MSG;
    }, 4000);
    try {
      const r = await api('GET', '/me');
      me = r.user;
    } catch (e) {
      clearTimeout(wake);
      root.replaceChildren(h('div', { class: 'wrap' }, errorBox(e, boot)));
      return;
    }
    clearTimeout(wake);
    route();
  }

  boot();
})();
