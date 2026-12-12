import { Router } from 'express'
import rateLimit from 'express-rate-limit'
import * as controller from '../controllers/ai.controller'

export const AI_CHAT_RATE_LIMIT_WINDOW_MS = 5 * 60 * 1000
export const AI_CHAT_RATE_LIMIT_MAX = 15
export const AI_CHAT_RATE_LIMIT_MESSAGE =
  'Bạn đã gửi quá nhiều yêu cầu tư vấn AI. Vui lòng thử lại sau vài phút.'

export function createAiChatRateLimiter() {
  return rateLimit({
    windowMs: AI_CHAT_RATE_LIMIT_WINDOW_MS,
    max: AI_CHAT_RATE_LIMIT_MAX,
    standardHeaders: true,
    legacyHeaders: false,
    message: { success: false, message: AI_CHAT_RATE_LIMIT_MESSAGE },
  })
}

const router = Router()

router.post('/chat', createAiChatRateLimiter(), controller.chat)

export default router
