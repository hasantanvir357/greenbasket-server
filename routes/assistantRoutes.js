import express from 'express';
import { chat } from '../controllers/assistantController.js';

const router = express.Router();

// AI Grocery Assistant (public): { message, history } -> { reply, suggestedProducts }
router.post('/', chat);
router.post('/chat', chat); // convenience alias -> /api/assistant/chat

export default router;
