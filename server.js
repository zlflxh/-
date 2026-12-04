'use strict';
// 친구들끼리 쓰는 온라인 메모장 서버.
//  - 초대 코드(INVITE_CODE)를 아는 사람만 가입
//  - 로그인한 사람만 글을 볼 수 있어요 (주소를 알아도 로그인 없이는 아무것도 안 보여요)
//  - 각자의 페이지, 댓글, 같이 쓰는 공용 페이지, '나만 보기' 글

const path = require('path');
const crypto = require('crypto');
const express = require('express');
const db = require('./db');

const PORT = Number(process.env.PORT) || 3000;
const MAX_USERS = Number(process.env.MAX_USERS) || 20;
const SESSION_DAYS = 30;
const MAX_POSTS_PER_USER = 500;
const MAX_COMMENTS_PER_POST = 300;
const TITLE_MAX = 100;
const BODY_MAX = 50000;
const COMMENT_MAX = 1000;
const MAP_MAX_NODES = 500;
const MAP_MAX_DEPTH = 12;
const MAP_NAME_MAX = 80;
const MAP_TEXT_MAX = 5000;
const MAP_BODY_MAX = 150000;

const NAME_RE = /^[0-9A-Za-z_ㄱ-ㆎ가-힣]{2,20}$/;

// ---------- 작은 도구들 ----------

function sha256(s) {
  return crypto.createHash('sha256').update(String(s)).digest('hex');
}

function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function scrypt(password, salt) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, 64, { N: 16384, r: 8, p: 1 }, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

async function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const key = await scrypt(password, salt);
  return { salt, hash: key.toString('hex') };
}

async function verifyPassword(password, salt, hash) {
  const key = await scrypt(password, salt);
  const expected = Buffer.from(hash, 'hex');
  return key.length === expected.length && crypto.timingSafeEqual(key, expected);
}

const DUMMY_SALT = crypto.randomBytes(16).toString('hex');

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

// 실패 횟수 제한 (서버 메모리에만 있어요. 서버가 재시작되면 초기화돼요.)
const fails = new Map();
function blocked(key, limit) {
  const e = fails.get(key);
  if (!e) return false;
  if (Date.now() > e.reset) {
    fails.delete(key);
    return false;
  }
  return e.count >= limit;
}
function addFail(key, windowMs) {
  const now = Date.now();
  const e = fails.get(key);
  if (!e || now > e.reset) fails.set(key, { count: 1, reset: now + windowMs });
  else e.count += 1;
  if (fails.size > 10000) fails.clear();
}
function clearFails(key) {
  fails.delete(key);
}

// IP 당 1분에 요청 수 제한
const hits = new Map();
function tooManyRequests(ip) {
  const now = Date.now();
  const e = hits.get(ip);
  if (!e || now > e.reset) {
    hits.set(ip, { count: 1, reset: now + 60000 });
    if (hits.size > 10000) hits.clear();
    return false;
  }
  e.count += 1;
  return e.count > 300;
}

class HttpError extends Error {
  constructor(status, message, extra) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function cleanText(s) {
  // 제어 문자 제거 (줄바꿈·탭은 남겨요)
  return String(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
}

function parseId(v) {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 2147483647) throw new HttpError(404, '찾을 수 없어요.');
  return n;
}

function validName(name) {
  if (typeof name !== 'string' || !NAME_RE.test(name)) {
    throw new HttpError(400, '이름은 2~20자의 한글, 영문, 숫자, 밑줄(_)만 쓸 수 있어요.');
  }
  return name;
}

function validPassword(pw) {
  if (typeof pw !== 'string' || pw.length < 8 || pw.length > 100) {
    throw new HttpError(400, '비밀번호는 8자 이상 100자 이하로 정해주세요.');
  }
  return pw;
}

function validPostInput(b) {
  if (!b || typeof b !== 'object') throw new HttpError(400, '잘못된 요청이에요.');
  const title = typeof b.title === 'string' ? cleanText(b.title).trim() : '';
  const body = typeof b.body === 'string' ? cleanText(b.body) : '';
  if (!title || title.length > TITLE_MAX) throw new HttpError(400, `제목은 1~${TITLE_MAX}자로 써주세요.`);
  if (body.length > BODY_MAX) throw new HttpError(400, `본문은 ${BODY_MAX}자까지 쓸 수 있어요.`);
  return { title, body };
}

// 마인드맵은 {"t": 가지 이름, "x": 가지 안의 글, "c": [아래 가지들]} 모양의 JSON 으로 저장해요.
// 받은 내용을 그대로 믿지 않고, 필요한 칸만 골라서 다시 만들어요.
function validMindmapInput(b) {
  if (!b || typeof b !== 'object') throw new HttpError(400, '잘못된 요청이에요.');
  let tree = null;
  try {
    tree = typeof b.body === 'string' ? JSON.parse(b.body) : null;
  } catch (e) {
    tree = null;
  }
  if (!tree || typeof tree !== 'object' || Array.isArray(tree)) throw new HttpError(400, '마인드맵 내용이 올바르지 않아요.');
  let count = 0;
  function clean(n, depth) {
    if (!n || typeof n !== 'object' || Array.isArray(n)) throw new HttpError(400, '마인드맵 내용이 올바르지 않아요.');
    if (++count > MAP_MAX_NODES) throw new HttpError(400, `가지는 ${MAP_MAX_NODES}개까지 만들 수 있어요.`);
    if (depth > MAP_MAX_DEPTH) throw new HttpError(400, `가지는 ${MAP_MAX_DEPTH}단계까지만 뻗을 수 있어요.`);
    const t = typeof n.t === 'string' ? cleanText(n.t).replace(/\s+/g, ' ').trim() : '';
    if (!t || t.length > MAP_NAME_MAX) throw new HttpError(400, `가지 이름은 1~${MAP_NAME_MAX}자로 써주세요.`);
    const x = typeof n.x === 'string' ? cleanText(n.x) : '';
    if (x.length > MAP_TEXT_MAX) throw new HttpError(400, `가지 안의 글은 ${MAP_TEXT_MAX}자까지 쓸 수 있어요.`);
    const out = { t };
    if (x.trim()) out.x = x;
    if (n.c !== undefined) {
      if (!Array.isArray(n.c)) throw new HttpError(400, '마인드맵 내용이 올바르지 않아요.');
      const kids = n.c.map((k) => clean(k, depth + 1));
      if (kids.length) out.c = kids;
    }
    return out;
  }
  const root = clean(tree, 1);
  const body = JSON.stringify(root);
  if (body.length > MAP_BODY_MAX) throw new HttpError(400, '마인드맵이 너무 커요.');
  return { title: root.t, body }; // 마인드맵의 제목은 가운데 가지 이름이에요
}

// ---------- 앱 ----------

function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1); // Render 같은 곳은 앞단에서 https 를 처리해요

  app.use((req, res, next) => {
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; " +
        "base-uri 'none'; form-action 'self'; frame-ancestors 'none'; object-src 'none'"
    );
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow'); // 검색에 안 뜨게
    res.setHeader('X-Frame-Options', 'DENY');
    next();
  });

  app.get('/healthz', (req, res) => res.type('text').send('ok'));

  const api = express.Router();

  api.use((req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    if (tooManyRequests(req.ip)) return res.status(429).json({ error: '요청이 너무 많아요. 잠시 뒤에 다시 해주세요.' });
    next();
  });

  api.use(express.json({ limit: '400kb' }));

  // 다른 사이트에서 몰래 요청을 보내는 것(CSRF)을 막아요.
  api.use((req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD') return next();
    if (req.get('x-requested-with') !== 'memo') return res.status(403).json({ error: '허용되지 않은 요청이에요.' });
    const origin = req.get('origin');
    if (origin) {
      let host = '';
      try {
        host = new URL(origin).host;
      } catch (e) {
        /* 아래에서 막혀요 */
      }
      if (host !== req.get('host')) return res.status(403).json({ error: '허용되지 않은 요청이에요.' });
    }
    next();
  });

  // 로그인 확인
  api.use(
    wrap(async (req, res, next) => {
      req.user = null;
      const token = parseCookies(req.headers.cookie).sid;
      if (token && /^[0-9a-f]{64}$/.test(token)) {
        const rows = await db.q(
          `SELECT u.id, u.name, u.is_owner FROM sessions s JOIN users u ON u.id = s.user_id
           WHERE s.token_hash = $1 AND s.expires_at > now()`,
          [sha256(token)]
        );
        if (rows[0]) {
          req.user = rows[0];
          req.sessionHash = sha256(token);
        }
      }
      next();
    })
  );

  const requireAuth = (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: '로그인이 필요해요.' });
    next();
  };
  const requireOwner = (req, res, next) => {
    if (!req.user || !req.user.is_owner) return res.status(403).json({ error: '관리자만 할 수 있어요.' });
    next();
  };

  async function startSession(req, res, userId) {
    const token = crypto.randomBytes(32).toString('hex');
    const expires = new Date(Date.now() + SESSION_DAYS * 86400000).toISOString();
    await db.q('DELETE FROM sessions WHERE expires_at < now()');
    await db.q('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3::timestamptz)', [
      sha256(token),
      userId,
      expires,
    ]);
    res.cookie('sid', token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: req.secure,
      path: '/',
      maxAge: SESSION_DAYS * 86400000,
    });
  }

  // ----- 계정 -----

  api.get('/me', (req, res) => {
    res.json({ user: req.user ? { id: req.user.id, name: req.user.name, isOwner: req.user.is_owner } : null });
  });

  api.post(
    '/register',
    wrap(async (req, res) => {
      const ipKey = `reg:${req.ip}`;
      if (blocked(ipKey, 10)) throw new HttpError(429, '시도가 너무 많아요. 잠시 뒤에 다시 해주세요.');
      const invite = process.env.INVITE_CODE;
      if (!invite) throw new HttpError(503, '아직 초대 코드가 설정되지 않아서 가입할 수 없어요.');
      const b = req.body || {};
      if (typeof b.invite !== 'string' || !safeEqual(b.invite.trim(), invite)) {
        addFail(ipKey, 15 * 60000);
        throw new HttpError(403, '초대 코드가 맞지 않아요.');
      }
      const name = validName(typeof b.name === 'string' ? b.name.trim() : b.name);
      const password = validPassword(b.password);
      const { salt, hash } = await hashPassword(password);
      const rows = await db.q(
        `INSERT INTO users (name, name_key, pass_salt, pass_hash, is_owner)
         SELECT $1, $2, $3, $4, (SELECT count(*) = 0 FROM users)
         WHERE (SELECT count(*) FROM users) < $5
         ON CONFLICT (name_key) DO NOTHING
         RETURNING id, name, is_owner`,
        [name, name.toLowerCase(), salt, hash, MAX_USERS]
      );
      if (!rows[0]) {
        const taken = await db.q('SELECT 1 FROM users WHERE name_key = $1', [name.toLowerCase()]);
        if (taken[0]) throw new HttpError(409, '이미 쓰고 있는 이름이에요.');
        throw new HttpError(403, '가입 인원이 가득 찼어요.');
      }
      await startSession(req, res, rows[0].id);
      res.json({ user: { id: rows[0].id, name: rows[0].name, isOwner: rows[0].is_owner } });
    })
  );

  api.post(
    '/login',
    wrap(async (req, res) => {
      const b = req.body || {};
      const name = typeof b.name === 'string' ? b.name.trim() : '';
      const password = typeof b.password === 'string' ? b.password : '';
      const ipKey = `login-ip:${req.ip}`;
      const nameKey = `login-name:${name.toLowerCase()}`;
      if (blocked(ipKey, 20) || blocked(nameKey, 8)) {
        throw new HttpError(429, '로그인 시도가 너무 많아요. 15분 뒤에 다시 해주세요.');
      }
      const rows = name.length <= 40 ? await db.q('SELECT * FROM users WHERE name_key = $1', [name.toLowerCase()]) : [];
      const u = rows[0];
      let ok = false;
      if (password.length <= 100) {
        // 이름이 없어도 같은 시간이 걸리게 해서, 있는 이름인지 추측하기 어렵게 해요.
        ok = u ? await verifyPassword(password, u.pass_salt, u.pass_hash) : (await scrypt(password, DUMMY_SALT), false);
      }
      if (!ok) {
        addFail(ipKey, 15 * 60000);
        addFail(nameKey, 15 * 60000);
        throw new HttpError(401, '이름이나 비밀번호가 맞지 않아요.');
      }
      clearFails(nameKey);
      await startSession(req, res, u.id);
      res.json({ user: { id: u.id, name: u.name, isOwner: u.is_owner } });
    })
  );

  api.post(
    '/logout',
    wrap(async (req, res) => {
      if (req.sessionHash) await db.q('DELETE FROM sessions WHERE token_hash = $1', [req.sessionHash]);
      res.clearCookie('sid', { path: '/' });
      res.json({ ok: true });
    })
  );

  api.post(
    '/password',
    requireAuth,
    wrap(async (req, res) => {
      const b = req.body || {};
      const key = `pw:${req.user.id}`;
      if (blocked(key, 8)) throw new HttpError(429, '시도가 너무 많아요. 잠시 뒤에 다시 해주세요.');
      const rows = await db.q('SELECT pass_salt, pass_hash FROM users WHERE id = $1', [req.user.id]);
      const okOld =
        typeof b.old === 'string' && b.old.length <= 100 && (await verifyPassword(b.old, rows[0].pass_salt, rows[0].pass_hash));
      if (!okOld) {
        addFail(key, 15 * 60000);
        throw new HttpError(401, '지금 비밀번호가 맞지 않아요.');
      }
      const next = validPassword(b.new);
      const { salt, hash } = await hashPassword(next);
      await db.q('UPDATE users SET pass_salt = $1, pass_hash = $2 WHERE id = $3', [salt, hash, req.user.id]);
      await db.q('DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2', [req.user.id, req.sessionHash]);
      clearFails(key);
      res.json({ ok: true });
    })
  );

  // ----- 목록 -----

  const POST_LIST_COLS = `p.id, p.title, p.kind, CASE WHEN p.kind = 'mindmap' THEN NULL ELSE left(p.body, 120) END AS excerpt,
     p.shared, p.private, p.updated_at,
     p.author_id, u.name AS author_name,
     (SELECT count(*)::int FROM comments c WHERE c.post_id = p.id) AS comment_count`;

  api.get(
    '/users',
    requireAuth,
    wrap(async (req, res) => {
      const rows = await db.q(
        `SELECT u.id, u.name, u.is_owner,
           (SELECT count(*)::int FROM posts p WHERE p.author_id = u.id AND NOT p.shared AND (NOT p.private OR p.author_id = $1)) AS post_count
         FROM users u ORDER BY u.created_at`,
        [req.user.id]
      );
      res.json({ users: rows });
    })
  );

  api.get(
    '/users/:name/posts',
    requireAuth,
    wrap(async (req, res) => {
      const name = String(req.params.name);
      const users = await db.q('SELECT id, name FROM users WHERE name_key = $1', [name.toLowerCase()]);
      if (!users[0]) throw new HttpError(404, '그런 사람이 없어요.');
      const posts = await db.q(
        `SELECT ${POST_LIST_COLS} FROM posts p JOIN users u ON u.id = p.author_id
         WHERE p.author_id = $1 AND NOT p.shared AND (NOT p.private OR p.author_id = $2)
         ORDER BY p.updated_at DESC LIMIT 200`,
        [users[0].id, req.user.id]
      );
      res.json({ user: users[0], posts });
    })
  );

  api.get(
    '/shared',
    requireAuth,
    wrap(async (req, res) => {
      const posts = await db.q(
        `SELECT ${POST_LIST_COLS} FROM posts p JOIN users u ON u.id = p.author_id
         WHERE p.shared ORDER BY p.updated_at DESC LIMIT 200`
      );
      res.json({ posts });
    })
  );

  api.get(
    '/recent',
    requireAuth,
    wrap(async (req, res) => {
      const posts = await db.q(
        `SELECT ${POST_LIST_COLS} FROM posts p JOIN users u ON u.id = p.author_id
         WHERE NOT p.private OR p.author_id = $1
         ORDER BY p.updated_at DESC LIMIT 15`,
        [req.user.id]
      );
      res.json({ posts });
    })
  );

  // ----- 글 -----

  async function loadPost(id, me) {
    const rows = await db.q(
      `SELECT p.id, p.title, p.body, p.kind, p.shared, p.private, p.version, p.created_at, p.updated_at,
         p.author_id, u.name AS author_name, e.name AS editor_name
       FROM posts p JOIN users u ON u.id = p.author_id LEFT JOIN users e ON e.id = p.last_editor_id
       WHERE p.id = $1`,
      [id]
    );
    const p = rows[0];
    // '나만 보기' 글은 쓴 사람 말고는 있는 줄도 몰라요.
    if (!p || (p.private && p.author_id !== me.id)) throw new HttpError(404, '글을 찾을 수 없어요.');
    return p;
  }

  api.post(
    '/posts',
    requireAuth,
    wrap(async (req, res) => {
      const kind = req.body && req.body.kind === 'mindmap' ? 'mindmap' : 'note';
      const { title, body } = kind === 'mindmap' ? validMindmapInput(req.body) : validPostInput(req.body);
      const shared = req.body.shared === true;
      const isPrivate = !shared && req.body.private === true;
      const cnt = await db.q('SELECT count(*)::int AS n FROM posts WHERE author_id = $1', [req.user.id]);
      if (cnt[0].n >= MAX_POSTS_PER_USER) throw new HttpError(403, `글은 ${MAX_POSTS_PER_USER}개까지 만들 수 있어요.`);
      const rows = await db.q(
        `INSERT INTO posts (author_id, shared, private, title, body, kind, last_editor_id)
         VALUES ($1, $2, $3, $4, $5, $6, $1) RETURNING id`,
        [req.user.id, shared, isPrivate, title, body, kind]
      );
      res.json({ id: rows[0].id });
    })
  );

  api.get(
    '/posts/:id',
    requireAuth,
    wrap(async (req, res) => {
      const p = await loadPost(parseId(req.params.id), req.user);
      const comments = await db.q(
        `SELECT c.id, c.body, c.created_at, c.author_id, u.name AS author_name
         FROM comments c JOIN users u ON u.id = c.author_id WHERE c.post_id = $1 ORDER BY c.created_at, c.id`,
        [p.id]
      );
      const me = req.user;
      res.json({
        post: {
          ...p,
          canEdit: p.author_id === me.id || p.shared,
          canDelete: p.author_id === me.id || me.is_owner,
        },
        comments: comments.map((c) => ({
          ...c,
          canDelete: c.author_id === me.id || p.author_id === me.id || me.is_owner,
        })),
      });
    })
  );

  api.put(
    '/posts/:id',
    requireAuth,
    wrap(async (req, res) => {
      const id = parseId(req.params.id);
      const p = await loadPost(id, req.user);
      if (!(p.author_id === req.user.id || p.shared)) throw new HttpError(403, '남의 글은 고칠 수 없어요.');
      const { title, body } = p.kind === 'mindmap' ? validMindmapInput(req.body) : validPostInput(req.body);
      const version = Number(req.body.version);
      if (!Number.isInteger(version)) throw new HttpError(400, '잘못된 요청이에요.');
      let isPrivate = p.private;
      if (p.shared) isPrivate = false;
      else if (p.author_id === req.user.id && typeof req.body.private === 'boolean') isPrivate = req.body.private;
      const rows = await db.q(
        `UPDATE posts SET title = $1, body = $2, private = $3, version = version + 1, last_editor_id = $4, updated_at = now()
         WHERE id = $5 AND version = $6 RETURNING version`,
        [title, body, isPrivate, req.user.id, id, version]
      );
      if (!rows[0]) {
        // 그 사이에 다른 사람이 먼저 고쳤어요.
        const cur = await loadPost(id, req.user);
        throw new HttpError(409, '그 사이에 다른 사람이 먼저 고쳤어요.', {
          current: { title: cur.title, body: cur.body, kind: cur.kind, version: cur.version, editor_name: cur.editor_name },
        });
      }
      res.json({ version: rows[0].version });
    })
  );

  api.delete(
    '/posts/:id',
    requireAuth,
    wrap(async (req, res) => {
      const p = await loadPost(parseId(req.params.id), req.user);
      if (!(p.author_id === req.user.id || req.user.is_owner)) throw new HttpError(403, '지울 수 없어요.');
      await db.q('DELETE FROM posts WHERE id = $1', [p.id]);
      res.json({ ok: true });
    })
  );

  // ----- 댓글 -----

  api.post(
    '/posts/:id/comments',
    requireAuth,
    wrap(async (req, res) => {
      const p = await loadPost(parseId(req.params.id), req.user);
      const body = typeof req.body?.body === 'string' ? cleanText(req.body.body).trim() : '';
      if (!body || body.length > COMMENT_MAX) throw new HttpError(400, `댓글은 1~${COMMENT_MAX}자로 써주세요.`);
      const cnt = await db.q('SELECT count(*)::int AS n FROM comments WHERE post_id = $1', [p.id]);
      if (cnt[0].n >= MAX_COMMENTS_PER_POST) throw new HttpError(403, '이 글에는 댓글을 더 달 수 없어요.');
      const rows = await db.q('INSERT INTO comments (post_id, author_id, body) VALUES ($1, $2, $3) RETURNING id', [
        p.id,
        req.user.id,
        body,
      ]);
      res.json({ id: rows[0].id });
    })
  );

  api.delete(
    '/comments/:id',
    requireAuth,
    wrap(async (req, res) => {
      const id = parseId(req.params.id);
      const rows = await db.q(
        `SELECT c.author_id AS comment_author, p.author_id AS post_author, p.private
         FROM comments c JOIN posts p ON p.id = c.post_id WHERE c.id = $1`,
        [id]
      );
      const c = rows[0];
      if (!c || (c.private && c.post_author !== req.user.id)) throw new HttpError(404, '댓글을 찾을 수 없어요.');
      if (!(c.comment_author === req.user.id || c.post_author === req.user.id || req.user.is_owner)) {
        throw new HttpError(403, '지울 수 없어요.');
      }
      await db.q('DELETE FROM comments WHERE id = $1', [id]);
      res.json({ ok: true });
    })
  );

  // ----- 관리자 (가장 먼저 가입한 사람) -----

  api.post(
    '/admin/reset-password',
    requireAuth,
    requireOwner,
    wrap(async (req, res) => {
      const name = validName(req.body?.name);
      const rows = await db.q('SELECT id FROM users WHERE name_key = $1', [name.toLowerCase()]);
      if (!rows[0]) throw new HttpError(404, '그런 사람이 없어요.');
      if (rows[0].id === req.user.id) throw new HttpError(400, '내 비밀번호는 "비밀번호 바꾸기"에서 바꿔주세요.');
      const alphabet = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
      let temp = '';
      for (let i = 0; i < 12; i++) temp += alphabet[crypto.randomInt(alphabet.length)];
      const { salt, hash } = await hashPassword(temp);
      await db.q('UPDATE users SET pass_salt = $1, pass_hash = $2 WHERE id = $3', [salt, hash, rows[0].id]);
      await db.q('DELETE FROM sessions WHERE user_id = $1', [rows[0].id]);
      res.json({ password: temp });
    })
  );

  api.post(
    '/admin/delete-user',
    requireAuth,
    requireOwner,
    wrap(async (req, res) => {
      const name = validName(req.body?.name);
      const rows = await db.q('SELECT id FROM users WHERE name_key = $1', [name.toLowerCase()]);
      if (!rows[0]) throw new HttpError(404, '그런 사람이 없어요.');
      if (rows[0].id === req.user.id) throw new HttpError(400, '자기 자신은 지울 수 없어요.');
      await db.q('DELETE FROM users WHERE id = $1', [rows[0].id]);
      res.json({ ok: true });
    })
  );

  api.use((req, res) => res.status(404).json({ error: '찾을 수 없어요.' }));

  api.use((err, req, res, next) => {
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message, ...(err.extra || {}) });
    if (err.type === 'entity.too.large') return res.status(413).json({ error: '내용이 너무 길어요.' });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: '잘못된 요청이에요.' });
    console.error('[error]', err);
    res.status(500).json({ error: '서버에 문제가 생겼어요. 잠시 뒤에 다시 해주세요.' });
  });

  app.use('/api', api);
  app.use(express.static(path.join(__dirname, 'public')));

  return app;
}

async function start(port = PORT) {
  await db.init();
  if (!process.env.INVITE_CODE) {
    console.warn('[경고] INVITE_CODE 가 없어요. 이 상태에서는 아무도 가입할 수 없어요.');
  } else if (process.env.INVITE_CODE.length < 6) {
    console.warn('[경고] INVITE_CODE 가 너무 짧아요. 6자 이상을 권해요.');
  }
  const app = createApp();
  return new Promise((resolve) => {
    const server = app.listen(port, () => {
      console.log(`메모장 서버가 켜졌어요: 포트 ${server.address().port}`);
      resolve(server);
    });
  });
}

if (require.main === module) {
  start().catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}

module.exports = { createApp, start };
