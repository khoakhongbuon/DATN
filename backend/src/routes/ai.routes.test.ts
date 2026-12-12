import assert from 'node:assert/strict'
import express from 'express'
import { test } from 'node:test'
import {
  AI_CHAT_RATE_LIMIT_MAX,
  AI_CHAT_RATE_LIMIT_MESSAGE,
  createAiChatRateLimiter,
} from './ai.routes'

test('AI chat rate limiter allows up to 15 requests and returns 429 Vietnamese message on the 16th', async () => {
  const app = express()
  app.use('/api/ai/chat', createAiChatRateLimiter(), (_req, res) => {
    res.json({ success: true })
  })

  const server = app.listen(0)
  try {
    const address = server.address()
    assert.ok(address && typeof address === 'object')
    const url = `http://127.0.0.1:${address.port}/api/ai/chat`

    for (let i = 0; i < AI_CHAT_RATE_LIMIT_MAX; i++) {
      const response = await fetch(url, { method: 'POST' })
      assert.equal(response.status, 200)
    }

    const blocked = await fetch(url, { method: 'POST' })
    assert.equal(blocked.status, 429)
    const payload = await blocked.json() as { success: boolean; message: string }
    assert.deepEqual(payload, {
      success: false,
      message: AI_CHAT_RATE_LIMIT_MESSAGE,
    })
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})
