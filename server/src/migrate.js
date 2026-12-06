const fs = require('node:fs/promises')
const path = require('node:path')
const { createPool, withTransaction } = require('./db')

async function migrate(pool = createPool()) {
  await pool.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    name text PRIMARY KEY,
    applied_at timestamptz NOT NULL DEFAULT now()
  )`)
  const directory = path.join(__dirname, '..', 'migrations')
  const files = (await fs.readdir(directory)).filter((name) => name.endsWith('.sql')).sort()
  for (const name of files) {
    const exists = await pool.query('SELECT 1 FROM schema_migrations WHERE name = $1', [name])
    if (exists.rowCount) continue
    const sql = await fs.readFile(path.join(directory, name), 'utf8')
    await withTransaction(pool, async (client) => {
      await client.query(sql)
      await client.query('INSERT INTO schema_migrations(name) VALUES ($1)', [name])
    })
  }
}

if (require.main === module) {
  const pool = createPool()
  migrate(pool).then(() => pool.end()).catch(async (error) => {
    console.error('migration-failed', { message: error.message })
    await pool.end().catch(() => {})
    process.exitCode = 1
  })
}

module.exports = { migrate }
