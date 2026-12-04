'use strict';
// 실행: npm test   (메모리 안의 Postgres(PGlite)로 돌아가요. 진짜 데이터베이스는 건드리지 않아요.)
process.env.USE_PGLITE = '1';
process.env.INVITE_CODE = 'friends-code';
process.env.MAX_USERS = '5';

const assert = require('assert');
const { start } = require('../server');

let base;
let passed = 0;
let failed = 0;

class Client {
  constructor(name) {
    this.name = name;
    this.cookie = '';
  }
  async req(method, url, body, opts = {}) {
    const headers = { 'x-requested-with': 'memo' };
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (this.cookie) headers.cookie = this.cookie;
    Object.assign(headers, opts.headers || {});
    for (const k of opts.drop || []) delete headers[k];
    const res = await fetch(base + url, {
      method,
      headers,
      body: opts.raw !== undefined ? opts.raw : body === undefined ? undefined : JSON.stringify(body),
      redirect: 'manual',
    });
    const sc = res.headers.get('set-cookie');
    if (sc) {
      const m = /^sid=([^;]*)/.exec(sc);
      if (m) this.cookie = m[1] ? `sid=${m[1]}` : '';
    }
    let json = null;
    try {
      json = await res.json();
    } catch (e) {
      /* json 이 아닐 수도 있어요 */
    }
    return { status: res.status, json, headers: res.headers, setCookie: sc };
  }
  get(url) {
    return this.req('GET', url);
  }
  post(url, body) {
    return this.req('POST', url, body);
  }
  put(url, body) {
    return this.req('PUT', url, body);
  }
  del(url) {
    return this.req('DELETE', url);
  }
}

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log('PASS ', name);
  } catch (e) {
    failed++;
    console.log('FAIL ', name, '\n     ', e.message);
  }
}

(async () => {
  const server = await start(0);
  base = `http://127.0.0.1:${server.address().port}`;

  const A = new Client('A'); // 먼저 가입 → 관리자
  const B = new Client('B');
  const anon = new Client('anon');

  await test('로그인 없이는 아무것도 못 봐요', async () => {
    for (const url of ['/api/users', '/api/recent', '/api/shared', '/api/posts/1', '/api/users/하늘/posts']) {
      const r = await anon.get(url);
      assert.strictEqual(r.status, 401, url);
    }
    const me = await anon.get('/api/me');
    assert.strictEqual(me.json.user, null);
  });

  await test('보안 헤더가 붙어요', async () => {
    const r = await anon.get('/api/me');
    assert.ok(/default-src 'self'/.test(r.headers.get('content-security-policy')));
    assert.strictEqual(r.headers.get('x-content-type-options'), 'nosniff');
    assert.ok(/noindex/.test(r.headers.get('x-robots-tag')));
    assert.strictEqual(r.headers.get('cache-control'), 'no-store');
  });

  await test('CSRF: 표식 헤더 없거나 다른 사이트에서 온 요청은 거절', async () => {
    let r = await anon.req('POST', '/api/login', { name: 'x', password: 'y' }, { drop: ['x-requested-with'] });
    assert.strictEqual(r.status, 403);
    r = await anon.req('POST', '/api/login', { name: 'x', password: 'y' }, { headers: { origin: 'https://evil.example' } });
    assert.strictEqual(r.status, 403);
  });

  await test('가입: 초대 코드·이름·비밀번호 검사', async () => {
    let r = await anon.post('/api/register', { name: '하늘', password: 'password123', invite: 'wrong' });
    assert.strictEqual(r.status, 403);
    r = await anon.post('/api/register', { name: 'a', password: 'password123', invite: 'friends-code' });
    assert.strictEqual(r.status, 400);
    r = await anon.post('/api/register', { name: '<b>x</b>', password: 'password123', invite: 'friends-code' });
    assert.strictEqual(r.status, 400);
    r = await anon.post('/api/register', { name: '하늘', password: 'short', invite: 'friends-code' });
    assert.strictEqual(r.status, 400);
  });

  await test('첫 가입자는 관리자, 쿠키는 HttpOnly + SameSite', async () => {
    const r = await A.post('/api/register', { name: '하늘', password: 'password123', invite: 'friends-code' });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.json.user.isOwner, true);
    assert.ok(/HttpOnly/i.test(r.setCookie) && /SameSite=Lax/i.test(r.setCookie));
    const me = await A.get('/api/me');
    assert.strictEqual(me.json.user.name, '하늘');
  });

  await test('둘째는 관리자가 아니고, 이름은 대소문자 무시로 중복 불가', async () => {
    let r = await B.post('/api/register', { name: 'Bora', password: 'password123', invite: 'friends-code' });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.json.user.isOwner, false);
    r = await anon.post('/api/register', { name: 'bORA', password: 'password123', invite: 'friends-code' });
    assert.strictEqual(r.status, 409);
  });

  await test('가입 인원 제한(5명)', async () => {
    const c = new Client('c');
    const d = new Client('d');
    const e = new Client('e');
    const f = new Client('f');
    assert.strictEqual((await c.post('/api/register', { name: 'cc', password: 'password123', invite: 'friends-code' })).status, 200);
    assert.strictEqual((await d.post('/api/register', { name: 'dd', password: 'password123', invite: 'friends-code' })).status, 200);
    // 하늘, Bora, cc, dd 에 이어 5번째는 가입돼요.
    assert.strictEqual((await e.post('/api/register', { name: 'ee', password: 'password123', invite: 'friends-code' })).status, 200);
    // 6번째부터는 막혀요.
    const r = await f.post('/api/register', { name: 'ff', password: 'password123', invite: 'friends-code' });
    assert.strictEqual(r.status, 403);
    assert.ok(/가득/.test(r.json.error));
  });

  await test('로그인: 틀리면 401, 맞으면 200, 반복 실패는 잠겨요', async () => {
    const x = new Client('x');
    let r = await x.post('/api/login', { name: 'Bora', password: 'wrongwrong' });
    assert.strictEqual(r.status, 401);
    r = await x.post('/api/login', { name: 'nobody', password: 'wrongwrong' });
    assert.strictEqual(r.status, 401);
    r = await x.post('/api/login', { name: 'bora', password: 'password123' });
    assert.strictEqual(r.status, 200);
    // 'dd' 로 8번 실패 → 이후엔 맞는 비밀번호여도 429
    for (let i = 0; i < 8; i++) await x.post('/api/login', { name: 'dd', password: 'nope-nope-' + i });
    r = await x.post('/api/login', { name: 'dd', password: 'password123' });
    assert.strictEqual(r.status, 429);
  });

  let personalId, privateId, sharedId;

  await test('글 만들기: 개인 / 나만 보기 / 공용', async () => {
    let r = await A.post('/api/posts', { title: '첫 글', body: '# 안녕\n**굵게** <script>alert(1)</script>' });
    assert.strictEqual(r.status, 200);
    personalId = r.json.id;
    r = await A.post('/api/posts', { title: '비밀 일기', body: '나만', private: true });
    privateId = r.json.id;
    r = await A.post('/api/posts', { title: '같이 쓰는 장보기', body: '- 우유', shared: true, private: true });
    sharedId = r.json.id;
    r = await A.get('/api/posts/' + sharedId);
    assert.strictEqual(r.json.post.private, false, '공용은 나만 보기가 될 수 없어요');
    assert.strictEqual(r.json.post.shared, true);
  });

  await test('나만 보기 글은 다른 사람에게 목록·조회·댓글 모두 안 보여요', async () => {
    let r = await B.get('/api/posts/' + privateId);
    assert.strictEqual(r.status, 404);
    r = await B.get('/api/recent');
    assert.ok(!r.json.posts.some((p) => p.id === privateId));
    assert.ok(r.json.posts.some((p) => p.id === personalId));
    r = await B.get('/api/users/' + encodeURIComponent('하늘') + '/posts');
    assert.ok(!r.json.posts.some((p) => p.id === privateId));
    assert.ok(!r.json.posts.some((p) => p.id === sharedId), '공용 글은 개인 페이지 목록에 안 나와요');
    r = await B.post('/api/posts/' + privateId + '/comments', { body: '몰래' });
    assert.strictEqual(r.status, 404);
    r = await A.get('/api/users/' + encodeURIComponent('하늘') + '/posts');
    assert.ok(r.json.posts.some((p) => p.id === privateId));
    r = await B.get('/api/users');
    assert.strictEqual(r.json.users.find((u) => u.name === '하늘').post_count, 1);
  });

  await test('남의 개인 글은 못 고치고, 공용 글은 고칠 수 있어요', async () => {
    let r = await B.put('/api/posts/' + personalId, { title: '해킹', body: 'x', version: 1 });
    assert.strictEqual(r.status, 403);
    r = await B.get('/api/posts/' + personalId);
    assert.strictEqual(r.json.post.canEdit, false);
    r = await B.put('/api/posts/' + sharedId, { title: '같이 쓰는 장보기', body: '- 우유\n- 계란', version: 1 });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.json.version, 2);
    r = await A.get('/api/posts/' + sharedId);
    assert.strictEqual(r.json.post.editor_name, 'Bora');
    assert.strictEqual(r.json.post.canEdit, true);
  });

  await test('동시에 고치면 충돌을 알려줘요 (덮어쓰기 방지)', async () => {
    const r = await A.put('/api/posts/' + sharedId, { title: '내 버전', body: '덮어쓰기 시도', version: 1 });
    assert.strictEqual(r.status, 409);
    assert.strictEqual(r.json.current.version, 2);
    assert.ok(r.json.current.body.includes('계란'));
    const ok = await A.put('/api/posts/' + sharedId, { title: '장보기', body: r.json.current.body + '\n- 빵', version: r.json.current.version });
    assert.strictEqual(ok.status, 200);
  });

  await test('글 고치기: 제목/본문 길이 제한, 개인 글은 본인만', async () => {
    let r = await A.put('/api/posts/' + personalId, { title: '', body: 'x', version: 1 });
    assert.strictEqual(r.status, 400);
    r = await A.put('/api/posts/' + personalId, { title: 'a'.repeat(101), body: 'x', version: 1 });
    assert.strictEqual(r.status, 400);
    r = await A.put('/api/posts/' + personalId, { title: '제목', body: 'x'.repeat(50001), version: 1 });
    assert.strictEqual(r.status, 400);
    r = await A.put('/api/posts/' + personalId, { title: '제목', body: '고침', version: 1, private: true });
    assert.strictEqual(r.status, 200);
    r = await B.get('/api/posts/' + personalId);
    assert.strictEqual(r.status, 404, '나만 보기로 바꾸면 B 에게서 사라져요');
    r = await A.put('/api/posts/' + personalId, { title: '제목', body: '다시 공개', version: 2, private: false });
    assert.strictEqual(r.status, 200);
  });

  await test('너무 큰 요청은 거절(413)', async () => {
    const r = await A.req('POST', '/api/posts', { title: 't', body: 'x'.repeat(500000) });
    assert.strictEqual(r.status, 413);
  });

  let commentId;
  await test('댓글: 달기, 길이 제한, 삭제 권한', async () => {
    let r = await B.post('/api/posts/' + personalId + '/comments', { body: '<img src=x onerror=alert(1)> 좋아요' });
    assert.strictEqual(r.status, 200);
    commentId = r.json.id;
    r = await B.post('/api/posts/' + personalId + '/comments', { body: '   ' });
    assert.strictEqual(r.status, 400);
    r = await B.post('/api/posts/' + personalId + '/comments', { body: 'a'.repeat(1001) });
    assert.strictEqual(r.status, 400);
    r = await A.post('/api/posts/' + personalId + '/comments', { body: '고마워' });
    const aComment = r.json.id;
    r = await B.get('/api/posts/' + personalId);
    assert.strictEqual(r.json.comments.length, 2);
    assert.ok(r.json.comments[0].body.includes('<img'), '서버는 글자를 그대로 저장해요 (화면에서 안전하게 표시)');
    assert.strictEqual(r.json.comments.find((c) => c.id === commentId).canDelete, true);
    assert.strictEqual(r.json.comments.find((c) => c.id === aComment).canDelete, false);
    r = await B.del('/api/comments/' + aComment);
    assert.strictEqual(r.status, 403);
    r = await A.del('/api/comments/' + commentId); // 글쓴이는 지울 수 있어요
    assert.strictEqual(r.status, 200);
  });

  await test('글 삭제: 쓴 사람과 관리자만', async () => {
    let r = await B.post('/api/posts', { title: 'B의 글', body: '안녕' });
    const bPost = r.json.id;
    const c = new Client('c');
    await c.post('/api/login', { name: 'cc', password: 'password123' });
    r = await c.del('/api/posts/' + bPost);
    assert.strictEqual(r.status, 403);
    r = await A.del('/api/posts/' + bPost); // A 는 관리자
    assert.strictEqual(r.status, 200);
    r = await B.get('/api/posts/' + bPost);
    assert.strictEqual(r.status, 404);
  });

  await test('이상한 글 번호는 404', async () => {
    for (const id of ['abc', '0', '-1', '99999999999', '1e3', '99999']) {
      const r = await A.get('/api/posts/' + id);
      assert.strictEqual(r.status, 404, id);
    }
  });

  await test('비밀번호 바꾸기: 지금 비밀번호 확인, 다른 기기는 로그아웃', async () => {
    const B2 = new Client('B2');
    await B2.post('/api/login', { name: 'Bora', password: 'password123' });
    let r = await B.post('/api/password', { old: 'wrong-wrong', new: 'new-password-1' });
    assert.strictEqual(r.status, 401);
    r = await B.post('/api/password', { old: 'password123', new: 'short' });
    assert.strictEqual(r.status, 400);
    r = await B.post('/api/password', { old: 'password123', new: 'new-password-1' });
    assert.strictEqual(r.status, 200);
    assert.strictEqual((await B2.get('/api/me')).json.user, null, '다른 기기 세션은 끊겨요');
    assert.strictEqual((await B.get('/api/me')).json.user.name, 'Bora');
    const t = new Client('t');
    assert.strictEqual((await t.post('/api/login', { name: 'Bora', password: 'password123' })).status, 401);
    assert.strictEqual((await t.post('/api/login', { name: 'Bora', password: 'new-password-1' })).status, 200);
  });

  await test('관리자: 비밀번호 초기화·삭제 (관리자만)', async () => {
    let r = await B.post('/api/admin/reset-password', { name: 'cc' });
    assert.strictEqual(r.status, 403);
    r = await A.post('/api/admin/reset-password', { name: '하늘' });
    assert.strictEqual(r.status, 400, '자기 자신은 안 돼요');
    r = await A.post('/api/admin/reset-password', { name: 'nobody' });
    assert.strictEqual(r.status, 404);
    r = await A.post('/api/admin/reset-password', { name: 'cc' });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.json.password.length, 12);
    const c = new Client('c');
    assert.strictEqual((await c.post('/api/login', { name: 'cc', password: 'password123' })).status, 401);
    assert.strictEqual((await c.post('/api/login', { name: 'cc', password: r.json.password })).status, 200);
    r = await A.post('/api/admin/delete-user', { name: '하늘' });
    assert.strictEqual(r.status, 400);
    r = await A.post('/api/admin/delete-user', { name: 'cc' });
    assert.strictEqual(r.status, 200);
    assert.strictEqual((await c.get('/api/me')).json.user, null, '삭제된 사람의 세션은 사라져요');
    r = await B.post('/api/admin/delete-user', { name: 'dd' });
    assert.strictEqual(r.status, 403);
  });

  await test('로그아웃하면 세션이 끝나요', async () => {
    const t = new Client('t');
    await t.post('/api/login', { name: 'Bora', password: 'new-password-1' });
    assert.strictEqual((await t.get('/api/users')).status, 200);
    await t.post('/api/logout', {});
    const cookieBefore = t.cookie;
    assert.strictEqual(cookieBefore, '');
    assert.strictEqual((await t.get('/api/users')).status, 401);
  });

  await test('이상한 JSON·다른 형식 요청도 서버가 죽지 않아요', async () => {
    let r = await A.req('POST', '/api/posts', undefined, { raw: '{not json', headers: { 'content-type': 'application/json' } });
    assert.strictEqual(r.status, 400);
    r = await A.req('POST', '/api/posts', undefined, { raw: 'title=x', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
    assert.strictEqual(r.status, 400);
    r = await A.post('/api/posts', { title: { a: 1 }, body: [] });
    assert.strictEqual(r.status, 400);
    r = await A.get('/api/me');
    assert.strictEqual(r.status, 200);
  });

  await test('마인드맵: 만들기·제목은 가운데 가지·목록에 표시', async () => {
    const tree = { t: '반도체', x: '<script>x</script>설명', c: [{ t: '다이오드', c: [] }, { t: '트랜지스터', c: [{ t: 'MOSFET', x: '글' }] }], junk: 1 };
    let r = await A.post('/api/posts', { kind: 'mindmap', title: '무시돼요', body: JSON.stringify(tree) });
    assert.strictEqual(r.status, 200);
    const id = r.json.id;
    r = await B.get('/api/posts/' + id);
    assert.strictEqual(r.json.post.kind, 'mindmap');
    assert.strictEqual(r.json.post.title, '반도체');
    const saved = JSON.parse(r.json.post.body);
    assert.strictEqual(saved.junk, undefined, '모르는 칸은 버려요');
    assert.strictEqual(saved.c[0].c, undefined, '빈 아래 가지는 저장 안 해요');
    assert.strictEqual(saved.c[1].c[0].x, '글');
    r = await B.get('/api/recent');
    const item = r.json.posts.find((p) => p.id === id);
    assert.strictEqual(item.kind, 'mindmap');
    assert.strictEqual(item.excerpt, null);
    r = await B.put('/api/posts/' + id, { title: 'x', body: JSON.stringify({ t: '해킹' }), version: 1 });
    assert.strictEqual(r.status, 403, '남의 마인드맵은 못 고쳐요');
  });

  await test('마인드맵: 잘못된 내용은 거절', async () => {
    const bad = [
      'not json',
      JSON.stringify([1, 2]),
      JSON.stringify({ t: '' }),
      JSON.stringify({ t: 'a'.repeat(81) }),
      JSON.stringify({ t: 'ok', x: 'a'.repeat(5001) }),
      JSON.stringify({ t: 'ok', c: 'x' }),
      JSON.stringify({ t: 'ok', c: [null] }),
    ];
    for (const body of bad) {
      const r = await A.post('/api/posts', { kind: 'mindmap', title: 't', body });
      assert.strictEqual(r.status, 400, body.slice(0, 30));
    }
    let deep = { t: 'leaf' };
    for (let i = 0; i < 12; i++) deep = { t: 'd' + i, c: [deep] };
    let r = await A.post('/api/posts', { kind: 'mindmap', title: 't', body: JSON.stringify(deep) });
    assert.strictEqual(r.status, 400, '13단계는 안 돼요');
    const many = { t: 'root', c: Array.from({ length: 500 }, (_, i) => ({ t: 'n' + i })) };
    r = await A.post('/api/posts', { kind: 'mindmap', title: 't', body: JSON.stringify(many) });
    assert.strictEqual(r.status, 400, '501개는 안 돼요');
    many.c.pop();
    r = await A.post('/api/posts', { kind: 'mindmap', title: 't', body: JSON.stringify(many) });
    assert.strictEqual(r.status, 200, '500개는 돼요');
    await A.del('/api/posts/' + r.json.id);
  });

  await test('공용 마인드맵: 다른 사람도 고치고, 충돌은 알려줘요', async () => {
    let r = await A.post('/api/posts', { kind: 'mindmap', shared: true, body: JSON.stringify({ t: '여행', c: [{ t: '숙소' }] }) });
    const id = r.json.id;
    r = await B.put('/api/posts/' + id, { body: JSON.stringify({ t: '여행', c: [{ t: '숙소' }, { t: '맛집' }] }), version: 1 });
    assert.strictEqual(r.status, 200);
    r = await A.put('/api/posts/' + id, { body: JSON.stringify({ t: '여행 계획' }), version: 1 });
    assert.strictEqual(r.status, 409);
    assert.strictEqual(r.json.current.kind, 'mindmap');
    assert.ok(r.json.current.body.includes('맛집'));
    r = await A.put('/api/posts/' + id, { body: 'not json', version: 2 });
    assert.strictEqual(r.status, 400, '마인드맵을 일반 글로 바꿔 쓸 수 없어요');
  });

  await test('정적 파일 / 상태 확인', async () => {
    const h = await fetch(base + '/healthz');
    assert.strictEqual(h.status, 200);
    const idx = await fetch(base + '/');
    assert.ok([200, 404].includes(idx.status));
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  server.close();
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
