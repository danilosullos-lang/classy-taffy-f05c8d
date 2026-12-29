import assert from 'node:assert/strict';
import pg from 'pg';
import { createCharactersHandler } from '../api/characters.js';

const { Client } = pg;
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('DATABASE_URL is required for the PostgreSQL API integration test.');

const USER_ONE = '00000000-0000-4000-8000-000000000001';
const USER_TWO = '00000000-0000-4000-8000-000000000002';
const CHARACTER_ONE = '10000000-0000-4000-8000-000000000001';
const CHARACTER_TWO = '10000000-0000-4000-8000-000000000002';
const ROLE = 'aetheria_api_ci';

function response() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    status(code) { this.statusCode = code; return this; },
    setHeader(name, value) { this.headers[name] = value; return this; },
    end(body) { this.body = JSON.parse(body); }
  };
}

async function invoke(handler, { method = 'GET', userId = USER_ONE, body } = {}) {
  const res = response();
  const req = { method, headers: userId ? { 'x-test-user': userId } : {}, body };
  await handler(req, res);
  return res;
}

function makeSql(client) {
  function sql(strings, ...values) {
    const text = strings.reduce(
      (out, part, index) => out + part + (index < values.length ? '$' + (index + 1) : ''),
      ''
    );
    return { text, values };
  }

  sql.transaction = async statements => {
    await client.query('BEGIN');
    try {
      const results = [];
      for (const statement of statements) {
        results.push(await client.query(statement.text, statement.values));
      }
      await client.query('COMMIT');
      return results.map(result => result.rows);
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    }
  };
  return sql;
}

const client = new Client({ connectionString: databaseUrl, application_name: 'aetheria-characters-api-ci' });
await client.connect();

try {
  await client.query(`
    DO $role$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${ROLE}') THEN
        CREATE ROLE ${ROLE} NOLOGIN NOSUPERUSER NOBYPASSRLS;
      END IF;
    END
    $role$
  `);
  await client.query(`ALTER ROLE ${ROLE} NOLOGIN NOSUPERUSER NOBYPASSRLS`);
  await client.query(`GRANT USAGE ON SCHEMA public TO ${ROLE}`);
  await client.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON aetheria_characters TO ${ROLE}`);

  await client.query(
    'DELETE FROM aetheria_characters WHERE id = ANY($1::uuid[]) OR LOWER(name) = ANY($2::text[])',
    [[CHARACTER_ONE, CHARACTER_TWO], ['apifixtureone', 'apifixturetwo', 'apicreatedhero']]
  );
  await client.query('DELETE FROM aetheria_users WHERE id = ANY($1::uuid[])', [[USER_ONE, USER_TWO]]);
  await client.query(
    `INSERT INTO aetheria_users (id,email,password_hash)
     VALUES ($1,$2,$3),($4,$5,$3)
     ON CONFLICT (id) DO UPDATE SET email=EXCLUDED.email`,
    [USER_ONE, 'api-user-one@example.invalid', 'ci-fixture-not-a-secret',
      USER_TWO, 'api-user-two@example.invalid']
  );
  await client.query(
    `INSERT INTO aetheria_characters
       (id,user_id,slot,name,race,class_id,level,map_id,position,vitals,character_data,revision)
     VALUES
       ($1,$2,0,'ApiFixtureOne','human','fighter',10,'talking_island','{"x":1,"y":0,"z":2}'::jsonb,'{"hp":100,"mp":50}'::jsonb,'{}'::jsonb,1),
       ($3,$4,0,'ApiFixtureTwo','elf','archer',12,'talking_island','{"x":3,"y":0,"z":4}'::jsonb,'{"hp":100,"mp":50}'::jsonb,'{}'::jsonb,1)`,
    [CHARACTER_ONE, USER_ONE, CHARACTER_TWO, USER_TWO]
  );

  const roleState = await client.query(
    'SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1',
    [ROLE]
  );
  assert.equal(roleState.rows[0].rolsuper, false, 'API test role must not be a superuser');
  assert.equal(roleState.rows[0].rolbypassrls, false, 'API test role must not bypass RLS');

  await client.query(`SET ROLE ${ROLE}`);
  const sql = makeSql(client);
  const handler = createCharactersHandler({
    getDb: () => sql,
    authenticate: async req => {
      const id = req.headers['x-test-user'];
      if (!id) throw Object.assign(new Error('unauthorized'), { status: 401 });
      return { id };
    }
  });

  let res = await invoke(handler, { userId: USER_ONE });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.characters.map(row => row.id), [CHARACTER_ONE],
    'GET must expose only the authenticated user\'s character');

  res = await invoke(handler, { userId: USER_TWO });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.characters.map(row => row.id), [CHARACTER_TWO],
    'a second authenticated user must see only its own character');

  const newCharacter = {
    slot: 1, name: 'ApiCreatedHero', race: 'human', classId: 'fighter',
    level: 1, mapId: 'talking_island', position: { x: 5, y: 0, z: 6 },
    vitals: { hp: 100, mp: 50 }, data: { xp: 0 }, expectedRevision: 0
  };
  res = await invoke(handler, { method: 'PUT', userId: USER_ONE, body: newCharacter });
  assert.equal(res.statusCode, 200, 'a free slot must create a character');
  assert.ok(res.body.character.id, 'created character must receive a database UUID');
  assert.equal(res.body.character.revision, 1, 'new character must start at revision 1');
  const createdId = res.body.character.id;

  res = await invoke(handler, {
    method: 'PUT', userId: USER_ONE,
    body: { ...newCharacter, id: createdId, expectedRevision: 1, level: 2 }
  });
  assert.equal(res.statusCode, 200, 'the current revision must update successfully');
  assert.equal(res.body.character.revision, 2);
  assert.equal(res.body.character.level, 2);

  res = await invoke(handler, {
    method: 'PUT', userId: USER_ONE,
    body: { ...newCharacter, id: createdId, expectedRevision: 1, level: 3 }
  });
  assert.equal(res.statusCode, 409, 'a stale revision must be rejected by the real database');
  assert.equal(res.body.error, 'character_revision_conflict');

  res = await invoke(handler, {
    method: 'PUT', userId: USER_ONE,
    body: { ...newCharacter, id: CHARACTER_TWO, expectedRevision: 1, slot: 0, name: 'CrossOwnerTry', level: 80 }
  });
  assert.equal(res.statusCode, 409, 'RLS must prevent updating another user\'s character');

  res = await invoke(handler, {
    method: 'PUT', userId: USER_ONE,
    body: { ...newCharacter, slot: 0, name: 'OccupiedSlotTry' }
  });
  assert.equal(res.statusCode, 409, 'an occupied slot must remain create-only');

  res = await invoke(handler, {
    method: 'PUT', userId: USER_ONE,
    body: { ...newCharacter, slot: 2, name: 'apifixturetwo' }
  });
  assert.equal(res.statusCode, 409, 'case-insensitive unique-name races must become HTTP 409');
  assert.equal(res.body.error, 'character_conflict');

  res = await invoke(handler, { userId: null });
  assert.equal(res.statusCode, 401, 'missing authenticated identity must be rejected');

  res = await invoke(handler, { method: 'DELETE', userId: USER_ONE });
  assert.equal(res.statusCode, 405);
  assert.equal(res.headers.Allow, 'GET, PUT');

  const unscoped = await client.query('SELECT count(*)::int AS count FROM aetheria_characters');
  assert.equal(unscoped.rows[0].count, 0,
    'transaction-local app.user_id must not leak into the next request');

  await client.query('RESET ROLE');
  const ownerCheck = await client.query(
    'SELECT user_id, level, revision FROM aetheria_characters WHERE id = $1',
    [CHARACTER_TWO]
  );
  assert.equal(ownerCheck.rows[0].user_id, USER_TWO, 'cross-user update must not change row ownership');
  assert.equal(ownerCheck.rows[0].level, 12, 'cross-user update must not change the other character');
  assert.equal(ownerCheck.rows[0].revision, 1, 'cross-user update must not advance the other revision');

  console.log('Aetheria characters API + PostgreSQL: GET isolation, create, update, stale revision, cross-user RLS, occupied slot, case-insensitive uniqueness, auth, method guard and transaction-local scope passed.');
} finally {
  await client.query('RESET ROLE').catch(() => {});
  await client.query(
    'DELETE FROM aetheria_characters WHERE id = ANY($1::uuid[]) OR LOWER(name) = ANY($2::text[])',
    [[CHARACTER_ONE, CHARACTER_TWO], ['apifixtureone', 'apifixturetwo', 'apicreatedhero']]
  ).catch(() => {});
  await client.query('DELETE FROM aetheria_users WHERE id = ANY($1::uuid[])', [[USER_ONE, USER_TWO]]).catch(() => {});
  await client.end();
}
