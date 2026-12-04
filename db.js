'use strict';
// 데이터베이스 연결.
//  - 실제 서비스: DATABASE_URL (Neon 같은 Postgres) 이 있어야 해요. 없으면 시작하지 않아요.
//    (서버 메모리에만 저장하면 재시작 때 글이 사라지니까, 조용히 넘어가지 않고 멈춰요.)
//  - 테스트 전용: USE_PGLITE=1 이면 메모리 안의 Postgres(PGlite)를 써요.

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (
     id SERIAL PRIMARY KEY,
     name TEXT NOT NULL,
     name_key TEXT NOT NULL UNIQUE,
     pass_salt TEXT NOT NULL,
     pass_hash TEXT NOT NULL,
     is_owner BOOLEAN NOT NULL DEFAULT FALSE,
     created_at TIMESTAMPTZ NOT NULL DEFAULT now()
   )`,
  `CREATE TABLE IF NOT EXISTS sessions (
     token_hash TEXT PRIMARY KEY,
     user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     expires_at TIMESTAMPTZ NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS posts (
     id SERIAL PRIMARY KEY,
     author_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     shared BOOLEAN NOT NULL DEFAULT FALSE,
     private BOOLEAN NOT NULL DEFAULT FALSE,
     title TEXT NOT NULL,
     body TEXT NOT NULL,
     version INTEGER NOT NULL DEFAULT 1,
     last_editor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
     created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
     updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
   )`,
  // 마인드맵 기능을 넣으면서 생긴 열. 이미 만들어진 데이터베이스에도 안전하게 추가돼요.
  `ALTER TABLE posts ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'note'`,
  `CREATE INDEX IF NOT EXISTS posts_author_idx ON posts (author_id, updated_at DESC)`,
  `CREATE INDEX IF NOT EXISTS posts_updated_idx ON posts (updated_at DESC)`,
  `CREATE TABLE IF NOT EXISTS comments (
     id SERIAL PRIMARY KEY,
     post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
     author_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     body TEXT NOT NULL,
     created_at TIMESTAMPTZ NOT NULL DEFAULT now()
   )`,
  `CREATE INDEX IF NOT EXISTS comments_post_idx ON comments (post_id, created_at)`,
];

let query;

async function init() {
  if (process.env.DATABASE_URL) {
    const { Pool } = require('pg');
    const pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      max: 5,
      // Neon 은 5분 쉬면 잠들어요. 오래된 연결을 붙잡고 있지 않도록 빨리 닫아요.
      idleTimeoutMillis: 10000,
      connectionTimeoutMillis: 20000,
    });
    pool.on('error', (e) => console.error('[db] idle client error:', e.message));
    query = async (text, params) => (await pool.query(text, params)).rows;
  } else if (process.env.USE_PGLITE === '1') {
    const { PGlite } = require('@electric-sql/pglite');
    const db = new PGlite();
    await db.waitReady;
    query = async (text, params) => (await db.query(text, params)).rows;
  } else {
    throw new Error(
      'DATABASE_URL 이 설정되지 않았어요. Neon 에서 받은 접속 주소를 Render 의 Environment 에 DATABASE_URL 로 넣어주세요.'
    );
  }
  for (const stmt of SCHEMA) await query(stmt);
}

module.exports = {
  init,
  q: (text, params) => query(text, params),
};
