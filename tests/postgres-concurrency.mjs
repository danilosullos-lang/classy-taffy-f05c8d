import assert from 'node:assert/strict';
import { Client } from 'pg';

const connectionString = process.env.DATABASE_URL;
assert.ok(connectionString, 'DATABASE_URL is required');
const admin = new Client({ connectionString });
const first = new Client({ connectionString });
const second = new Client({ connectionString });
const userId = '00000000-0000-4000-8000-000000000091';
const characterId = '10000000-0000-4000-8000-000000000091';

try {
  await Promise.all([admin.connect(), first.connect(), second.connect()]);
  await admin.query(
    `INSERT INTO aetheria_users (id,email,password_hash)
     VALUES ($1,$2,'ci-only-not-a-secret')
     ON CONFLICT (id) DO NOTHING`,
    [userId, 'concurrency-ci@example.invalid']
  );
  await admin.query(
    `INSERT INTO aetheria_characters
       (id,user_id,slot,name,race,class_id,level,map_id,revision)
     VALUES ($1,$2,0,'ConcurrencyCI','human','fighter',10,'talking_island',1)
     ON CONFLICT (id) DO UPDATE SET revision=1,level=10`,
    [characterId, userId]
  );

  for (const client of [first, second]) {
    await client.query('BEGIN');
    await client.query('SET ROLE aetheria_ci_rls');
    await client.query("SELECT set_config('app.user_id',$1,true)", [userId]);
  }

  const winner = await first.query(
    `UPDATE aetheria_characters SET revision=revision+1,level=11
     WHERE id=$1 AND user_id=$2 AND revision=1 RETURNING revision`,
    [characterId, userId]
  );
  assert.equal(winner.rowCount, 1, 'first transaction must acquire revision 1');

  // The second independent connection blocks on the row lock until the winner commits.
  const staleAttempt = second.query(
    `UPDATE aetheria_characters SET revision=revision+1,level=80
     WHERE id=$1 AND user_id=$2 AND revision=1 RETURNING revision`,
    [characterId, userId]
  );
  await first.query('COMMIT');
  const loser = await staleAttempt;
  assert.equal(loser.rowCount, 0, 'stale concurrent writer must update no rows');
  await second.query('ROLLBACK');

  const final = await admin.query(
    'SELECT revision,level FROM aetheria_characters WHERE id=$1',
    [characterId]
  );
  assert.deepEqual(final.rows[0], { revision: 2, level: 11 },
    'winner state must remain intact after stale writer resumes');
  console.log('Aetheria PostgreSQL concurrency: two independent RLS connections, one CAS winner, stale writer rejected.');
} finally {
  for (const client of [first, second]) {
    try { await client.query('ROLLBACK'); } catch {}
  }
  try {
    await admin.query('DELETE FROM aetheria_characters WHERE id=$1', [characterId]);
    await admin.query('DELETE FROM aetheria_users WHERE id=$1', [userId]);
  } catch {}
  await Promise.allSettled([first.end(), second.end(), admin.end()]);
}
