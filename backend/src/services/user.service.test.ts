import assert from 'node:assert/strict'
import { test } from 'node:test'
import { updateUser, type UpdateUserDependencies } from './user.service'

function createMockDeps(options: {
  user?: { id: string; email: string } | null
  failUpdate?: boolean
} = {}) {
  const existingUser = options.user === undefined ? { id: 'user-1', email: 'user@example.com' } : options.user
  let sessions = [
    { id: 'sess-1', userId: 'user-1' },
    { id: 'sess-2', userId: 'user-1' },
    { id: 'sess-other', userId: 'user-2' },
  ]
  let transactionCalls = 0
  let nonTxUpdates = 0

  const deps: UpdateUserDependencies = {
    findUserById: async (id) => (existingUser && existingUser.id === id ? existingUser : null),
    findUserByEmail: async () => null,
    hashPassword: async (password) => `hashed:${password}`,
    updateUserRecord: async (id, data) => {
      nonTxUpdates += 1
      return { id, ...data }
    },
    transaction: async (callback) => {
      transactionCalls += 1
      const snapshot = [...sessions]
      try {
        return await callback({
          updateUser: async (id, data) => {
            if (options.failUpdate) throw new Error('DB write failed')
            return { id, ...data }
          },
          deleteUserSessions: async (userId) => {
            sessions = sessions.filter((session) => session.userId !== userId)
          },
        })
      } catch (error) {
        sessions = snapshot
        throw error
      }
    },
  }

  return {
    deps,
    getSessions: () => sessions,
    getTransactionCalls: () => transactionCalls,
    getNonTxUpdates: () => nonTxUpdates,
  }
}

test('updateUser revokes all sessions of the target user inside a transaction when password changes', async () => {
  const { deps, getSessions, getTransactionCalls, getNonTxUpdates } = createMockDeps()

  const updated = await updateUser('user-1', { password: 'NewPass123' }, 'admin-1', deps) as Record<string, unknown>

  assert.equal(updated.password, 'hashed:NewPass123')
  assert.equal(getTransactionCalls(), 1)
  assert.equal(getNonTxUpdates(), 0)
  assert.deepEqual(getSessions(), [{ id: 'sess-other', userId: 'user-2' }])
})

test('updateUser keeps existing sessions when updating non-password fields', async () => {
  const { deps, getSessions, getTransactionCalls, getNonTxUpdates } = createMockDeps()

  const updated = await updateUser('user-1', { name: 'Updated Name', phone: '0901234567' }, 'admin-1', deps) as Record<string, unknown>

  assert.equal(updated.name, 'Updated Name')
  assert.equal(getTransactionCalls(), 0)
  assert.equal(getNonTxUpdates(), 1)
  assert.equal(getSessions().length, 3)
})

test('updateUser does not revoke sessions if the password update fails inside the transaction', async () => {
  const { deps, getSessions, getTransactionCalls } = createMockDeps({ failUpdate: true })

  await assert.rejects(
    updateUser('user-1', { password: 'NewPass123' }, 'admin-1', deps),
    { message: 'DB write failed' },
  )

  assert.equal(getTransactionCalls(), 1)
  assert.equal(getSessions().length, 3)
})

test('updateUser rejects invalid passwords before starting any transaction or session revocation', async () => {
  const { deps, getSessions, getTransactionCalls } = createMockDeps()

  await assert.rejects(
    updateUser('user-1', { password: 'onlyletters' }, 'admin-1', deps),
    (error: unknown) => {
      assert.deepEqual(error, {
        status: 400,
        message: 'Password must be 8 to 12 characters and include both letters and numbers',
      })
      return true
    },
  )

  assert.equal(getTransactionCalls(), 0)
  assert.equal(getSessions().length, 3)
})
