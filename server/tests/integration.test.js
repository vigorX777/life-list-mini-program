const test = require('node:test')
const assert = require('node:assert/strict')
const { createPool } = require('../src/db')
const { migrate } = require('../src/migrate')
const { createActionService } = require('../src/actions')
const { authenticate } = require('../src/auth')
const { sha256 } = require('../src/domain')

const integration = process.env.RUN_INTEGRATION === '1'

test('PostgreSQL 完成空间隔离、固定六类、版本冲突和提醒确认闭环', { skip: !integration }, async () => {
  const db = createPool()
  await migrate(db)
  const users = {}
  for (const name of ['alice', 'bob', 'outsider']) {
    const result = await db.query('INSERT INTO users(openid,display_name) VALUES($1,$2) RETURNING *', [`integration-${name}`, name])
    users[name] = result.rows[0]
  }
  const wechat = { checkTextSafety: async () => {} }
  const run = createActionService({ db, wechat })
  try {
    for (const user of Object.values(users)) await run({ action: 'bootstrap', payload: {}, user })
    const sessionToken = 'integration-session-token-that-is-long-enough-1234'
    await db.query("INSERT INTO sessions(user_id,token_hash,expires_at) VALUES($1,decode($2,'hex'),now()+interval '1 hour')", [users.alice.id, sha256(sessionToken)])
    const authenticated = await authenticate({ db, authorization: `Bearer ${sessionToken}` })
    assert.equal(authenticated.id, users.alice.id)
    await db.query('UPDATE sessions SET expires_at=now()-interval \'1 second\' WHERE user_id=$1', [users.alice.id])
    await assert.rejects(authenticate({ db, authorization: `Bearer ${sessionToken}` }), (error) => error.code === 'SESSION_EXPIRED')
    const aliceLists = await db.query('SELECT category FROM lists JOIN spaces ON spaces.id=lists.space_id WHERE spaces.personal_user_id=$1 ORDER BY sort_order', [users.alice.id])
    assert.deepEqual(aliceLists.rows.map((row) => row.category), ['watch', 'go', 'eat', 'learn', 'play', 'wish'])

    const { space } = await run({ action: 'createSpace', payload: { name: '集成测试空间' }, user: users.alice })
    const { invite } = await run({ action: 'createInvite', payload: { spaceId: space._id }, user: users.alice })
    const storedInvite = await db.query('SELECT encode(token_hash,\'hex\') token_hash FROM invites WHERE id=$1', [invite._id])
    assert.equal(storedInvite.rows[0].token_hash, sha256(invite.token))
    assert.notEqual(storedInvite.rows[0].token_hash, invite.token)
    await run({ action: 'joinSpace', payload: { token: invite.token, displayName: 'Bob' }, user: users.bob })
    await assert.rejects(
      run({ action: 'getSpaceOverview', payload: { spaceId: space._id }, user: users.outsider }),
      (error) => error.code === 'NOT_FOUND',
    )

    const editor = await run({ action: 'getItemEditorData', payload: { spaceId: space._id }, user: users.alice })
    assert.equal(editor.lists.length, 6)
    const { item } = await run({
      action: 'saveItem',
      payload: { spaceId: space._id, listId: editor.lists[0]._id, title: '一起看一场电影', note: '', planDate: '2026-09-01' },
      user: users.alice,
    })
    await run({
      action: 'saveItem',
      payload: { itemId: item._id, version: item.version, spaceId: space._id, listId: editor.lists[0]._id, title: '一起看一场老电影', note: '', planDate: '2026-09-01' },
      user: users.bob,
    })
    await assert.rejects(
      run({
        action: 'saveItem',
        payload: { itemId: item._id, version: item.version, spaceId: space._id, listId: editor.lists[0]._id, title: '过期编辑', note: '', planDate: '' },
        user: users.alice,
      }),
      (error) => error.code === 'CONFLICT',
    )

    const proposed = await run({
      action: 'proposeReminders', payload: { itemId: item._id, recipientUserIds: [users.bob.id], scheduledAt: new Date(Date.now() + 3600_000).toISOString() }, user: users.alice,
    })
    const replaced = await run({
      action: 'proposeReminders', payload: { itemId: item._id, recipientUserIds: [users.bob.id], scheduledAt: new Date(Date.now() + 7200_000).toISOString() }, user: users.alice,
    })
    const oldReminder = await db.query('SELECT status FROM reminders WHERE id=$1', [proposed.reminders[0]._id])
    assert.equal(oldReminder.rows[0].status, 'cancelled')
    await assert.rejects(
      run({ action: 'confirmReminder', payload: { reminderId: replaced.reminders[0]._id, accepted: true }, user: users.outsider }),
      (error) => error.code === 'FORBIDDEN',
    )
    const confirmed = await run({ action: 'confirmReminder', payload: { reminderId: replaced.reminders[0]._id, accepted: true }, user: users.bob })
    assert.equal(confirmed.status, 'scheduled')
  } finally {
    await db.end()
  }
})
