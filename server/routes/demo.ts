import { Router, Request, Response } from 'express';
import { db } from '../db/database';
import { asksToBook, buildDemoAgent } from '../services/proof/demoAgentBuilder';
import { recordDemoEngagement } from '../services/proof/demoEngagementSignals';
import { allowPageScript } from '../middleware/securityHeaders';
import { LLMClient } from '../../lib/core/llmClient';
import { retrieveRelevantKnowledge } from '../services/knowledge/retriever';
import { safePromptData } from '../../agents/enrichment/lib/untrustedContent';
import { logger } from '../../lib/core/logger';

export const demoRouter = Router();

// In-memory sliding rate limiter per IP for public chat endpoints (30 req / min)
const ipRequestTimestamps = new Map<string, number[]>();
const sessionMessageCounts = new Map<string, number>();
const demoMessageCounts = new Map<string, number>();
let demoBudgetUsed = 0;

function checkRateLimit(ip: string, maxReq = 30, windowMs = 60000): boolean {
  const now = Date.now();
  let timestamps = ipRequestTimestamps.get(ip) || [];
  timestamps = timestamps.filter((t) => now - t < windowMs);
  if (timestamps.length >= maxReq) {
    ipRequestTimestamps.set(ip, timestamps);
    return false;
  }
  timestamps.push(now);
  ipRequestTimestamps.set(ip, timestamps);
  return true;
}

// ----------------------------------------------------------------------------
// Public Viewer & Chat Interface
// ----------------------------------------------------------------------------

demoRouter.get('/demo/:slug', async (req: Request, res: Response) => {
  const { slug } = req.params;
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');

  try {
    const agent = await db.getDemoAgentBySlug(slug);
    const nowIso = new Date().toISOString();
    if (!agent || agent.status !== 'published' || agent.expiresAt <= nowIso) {
      return res.status(404).send('Not found.');
    }

    // The user looks at a demo with ?preview. Only what the business does counts as interest.
    const preview = 'preview' in req.query;
    const nonce = allowPageScript(res);
    const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="robots" content="noindex, nofollow">
  <title>Interactive AI Assistant Demo - ${escapeHtml(agent.businessNameSnapshot)}</title>
  <style>
    :root {
      --bg: #F5F7FA;
      --card-bg: #FFFFFF;
      --text: #2C2924;
      --muted: #6B6357;
      --accent: #5B7F63;
      --accent-light: #E9F0E9;
      --border: #E2E8F0;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: var(--bg);
      color: var(--text);
      display: flex;
      justify-content: center;
      align-items: center;
      min-height: 100vh;
      padding: 16px;
    }
    .chat-container {
      width: 100%;
      max-width: 480px;
      height: 650px;
      background: var(--card-bg);
      border: 1px solid var(--border);
      border-radius: 16px;
      display: flex;
      flex-direction: column;
      box-shadow: 0 10px 30px rgba(0,0,0,0.06);
      overflow: hidden;
    }
    .chat-header {
      padding: 16px;
      background: #FFFFFF;
      border-bottom: 1px solid var(--border);
      display: flex;
      align-items: center;
      gap: 12px;
    }
    .avatar {
      width: 40px;
      height: 40px;
      border-radius: 50%;
      background: var(--accent-light);
      color: var(--accent);
      display: flex;
      align-items: center;
      justify-content: center;
      font-weight: 700;
      font-size: 16px;
    }
    .header-info h2 { font-size: 15px; font-weight: 600; }
    .header-info p { font-size: 12px; color: var(--accent); display: flex; items-center; gap: 4px; }
    .status-dot { width: 8px; height: 8px; border-radius: 50%; background: #22C55E; display: inline-block; }
    .chat-messages {
      flex: 1;
      padding: 16px;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .message {
      max-width: 80%;
      padding: 10px 14px;
      border-radius: 14px;
      font-size: 14px;
      line-height: 1.4;
    }
    .message.bot {
      background: #F1F5F9;
      color: var(--text);
      align-self: flex-start;
      border-bottom-left-radius: 4px;
    }
    .message.user {
      background: var(--accent);
      color: #FFFFFF;
      align-self: flex-end;
      border-bottom-right-radius: 4px;
    }
    .chat-input-area {
      padding: 12px;
      border-top: 1px solid var(--border);
      display: flex;
      gap: 8px;
      background: #FFFFFF;
    }
    .chat-input {
      flex: 1;
      padding: 10px 14px;
      border: 1px solid var(--border);
      border-radius: 24px;
      font-size: 14px;
      outline: none;
    }
    .chat-input:focus { border-color: var(--accent); }
    .send-btn {
      background: var(--accent);
      color: #FFFFFF;
      border: none;
      border-radius: 24px;
      padding: 0 16px;
      font-size: 14px;
      font-weight: 600;
      cursor: pointer;
    }
    .banner {
      font-size: 11px;
      text-align: center;
      padding: 6px;
      background: #FFFBEB;
      color: #92400E;
      border-bottom: 1px solid #FEF3C7;
    }
  </style>
</head>
<body>
  <div class="chat-container">
    <div class="banner">✨ Interactive Trial Demo &bull; 24/7 AI Customer Assistant</div>
    <div class="chat-header">
      <div class="avatar">${escapeHtml(agent.businessNameSnapshot.charAt(0))}</div>
      <div class="header-info">
        <h2>${escapeHtml(agent.businessNameSnapshot)}</h2>
        <p><span class="status-dot"></span> Online &bull; Instant Reply</p>
      </div>
    </div>
    <div class="chat-messages" id="messages">
      <div class="message bot">
        Hello! Welcome to <strong>${escapeHtml(agent.businessNameSnapshot)}</strong>. How can I help you today? You can ask about our services, timing, or request an appointment!
      </div>
    </div>
    <form class="chat-input-area" id="chat-form">
      <input type="text" id="user-input" class="chat-input" placeholder="Type a message..." required autocomplete="off">
      <button type="submit" class="send-btn" id="send-btn">Send</button>
    </form>
  </div>

  <script nonce="${nonce}">
    const form = document.getElementById('chat-form');
    const input = document.getElementById('user-input');
    const messages = document.getElementById('messages');
    const sendBtn = document.getElementById('send-btn');
    const slug = ${JSON.stringify(slug)};
    const preview = ${preview};
    const history = [];

    // Tools that check links in emails open the page too, but only for a moment.
    if (!preview) setTimeout(() => fetch('/api/demo/' + slug + '/seen', { method: 'POST' }).catch(() => {}), 3000);

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const text = input.value.trim();
      if (!text) return;

      // Append user message
      const userDiv = document.createElement('div');
      userDiv.className = 'message user';
      userDiv.textContent = text;
      messages.appendChild(userDiv);
      input.value = '';
      messages.scrollTop = messages.scrollHeight;

      sendBtn.disabled = true;

      try {
        const res = await fetch('/api/demo/' + slug + '/message', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ message: text, history: history.slice(-6), preview })
        });
        const data = await res.json();
        const botDiv = document.createElement('div');
        botDiv.className = 'message bot';
        botDiv.textContent = data.reply || data.error || 'Sorry, could not connect right now. Please try again.';
        messages.appendChild(botDiv);
        history.push({ from: 'visitor', text }, { from: 'assistant', text: botDiv.textContent });
      } catch (err) {
        const errDiv = document.createElement('div');
        errDiv.className = 'message bot';
        errDiv.textContent = 'Sorry, could not connect right now. Please try again.';
        messages.appendChild(errDiv);
      } finally {
        sendBtn.disabled = false;
        messages.scrollTop = messages.scrollHeight;
      }
    });
  </script>
</body>
</html>`;

    return res.send(html);
  } catch (err: any) {
    logger.error({ err: err.message, slug }, 'Error rendering demo chat page');
    return res.status(500).send('Internal server error.');
  }
});

demoRouter.post('/api/demo/:slug/seen', async (req: Request, res: Response) => {
  if (!checkRateLimit(req.ip || 'unknown')) return res.status(429).end();
  await recordDemoEngagement({ slug: req.params.slug, kind: 'view', visitorSessionId: req.ip })
    .catch((err: any) => logger.warn({ err: err?.message, slug: req.params.slug }, 'Could not count a visit to the demo'));
  res.status(204).end();
});

/** What was said before, so that an answer like "tomorrow at ten" makes sense. The page sends it along. */
function earlierLines(history: unknown): string {
  return (Array.isArray(history) ? history : []).slice(-6)
    .filter((line) => typeof line?.text === 'string')
    .map((line) => `${line.from === 'visitor' ? 'Customer' : 'Assistant'}: ${line.text.slice(0, 300)}`)
    .join('\n');
}

demoRouter.post('/api/demo/:slug/message', async (req: Request, res: Response) => {
  const { slug } = req.params;
  const ip = req.ip || 'unknown';
  const visitorSessionId = typeof req.body?.visitorSessionId === 'string' && req.body.visitorSessionId.length <= 200
    ? req.body.visitorSessionId
    : ip;

  if (!checkRateLimit(ip, 30, 60000)) {
    return res.status(429).json({ error: 'Too many requests. Please slow down.' });
  }

  if (!req.body?.message || typeof req.body.message !== 'string') {
    return res.status(400).json({ error: 'Message text is required.' });
  }
  const message = req.body.message.slice(0, 1000);

  try {
    const nowIso = new Date().toISOString();
    const agent = await db.getDemoAgentBySlug(slug);
    if (!agent || agent.status !== 'published' || agent.expiresAt <= nowIso) {
      return res.status(404).json({ error: 'Not found.' });
    }

    const sessionKey = `${agent.id}:${visitorSessionId}`;
    const sessionCap = Number(process.env.DEMO_MESSAGE_CAP_PER_SESSION || 30);
    const totalCap = Number(process.env.DEMO_MESSAGE_CAP_TOTAL || 200);
    if ((sessionMessageCounts.get(sessionKey) || 0) >= sessionCap || (demoMessageCounts.get(agent.id) || 0) >= totalCap) {
      return res.status(429).json({ error: 'Demo message limit reached.' });
    }

    const demoClient = await db.getClient(agent.demoClientId, { includeDemo: true });
    if (!demoClient) {
      return res.status(404).json({ error: 'Demo client configuration missing.' });
    }

    // Retrieve knowledge chunks
    const retrievedKb = await retrieveRelevantKnowledge(demoClient.id, message, { topK: 3 });

    const kbContext = retrievedKb.map((k) => `[${k.kind.toUpperCase()}] ${k.body}`).join('\n\n');

    const asksPrice = /\b(price|pricing|cost|fee|rate|how much|kitna|qeemat|قیمت)\b/i.test(message);
    const isBookingIntent = asksToBook(message);

    // Record engagement
    if (req.body.preview !== true) {
      await recordDemoEngagement({ slug, kind: isBookingIntent ? 'booking_intent' : 'message', visitorSessionId })
        .catch((err: any) => logger.warn({ err: err?.message, slug }, 'Could not count a message to the demo'));
    }
    sessionMessageCounts.set(sessionKey, (sessionMessageCounts.get(sessionKey) || 0) + 1);
    demoMessageCounts.set(agent.id, (demoMessageCounts.get(agent.id) || 0) + 1);

    const budgetCap = Number(process.env.DEMO_LLM_BUDGET_CAP || 0);
    if (budgetCap > 0 && demoBudgetUsed >= budgetCap) {
      return res.status(429).json({ error: 'Demo capacity is temporarily unavailable.' });
    }
    if (asksPrice) {
      demoBudgetUsed += 1;
      return res.json({
        reply: 'Our team will confirm pricing directly and can help arrange a consultation. Would you like to request a suitable time?',
        reachedBookingIntent: false,
      });
    }

    // LLM grounded response generation with strict price constraint
    const systemPrompt = `You are a polite, professional AI customer assistant for "${demoClient.businessName}".
Operating rules:
1. Answer politely and briefly, in the language that the customer uses.
2. Say only what the knowledge context below says. When it does not hold the answer, say that the team will answer, and ask for a name and a phone number.
3. PRICE CONSTRAINT: You MUST NEVER quote arbitrary service prices or exact rates. If asked about pricing, politely state that custom pricing and package quotes are provided directly by our management upon consultation or inquiry.
4. If the customer wants an appointment or consultation, confirm that their interest is noted and ask for their preferred day and time.

Knowledge Context:
${safePromptData('Knowledge Context', kbContext || 'No facts are known.')}`;

    const earlier = earlierLines(req.body.history);
    const reply = await LLMClient.generateRawText(
      'demo_agent',
      `${earlier && `${safePromptData('Conversation so far', earlier)}\n`}${safePromptData('Customer Message', message)}`,
      { systemInstruction: systemPrompt, temperature: 0.3, tier: 'CHAT', maxWaitMs: 3000 }
    ).catch((err: any) => {
      // The owner tries the demo once. It takes the request also when the free AI requests are used up.
      logger.warn({ err: err?.message, slug }, 'The demo answers without AI');
      return `Thank you, I will pass this on to the team at ${demoClient.businessName}. What is your name, and which phone number can they call you back on?`;
    });
    demoBudgetUsed += 1;

    return res.json({
      reply: reply.trim(),
      reachedBookingIntent: isBookingIntent,
    });
  } catch (err: any) {
    logger.error({ err: err.message, slug }, 'Error generating demo chat response');
    return res.status(500).json({ error: 'Failed to process message' });
  }
});

// ----------------------------------------------------------------------------
// Admin Endpoints
// ----------------------------------------------------------------------------

demoRouter.post('/api/admin/demo/generate', async (req: Request, res: Response) => {
  const { leadId, expiresInDays } = req.body;
  if (!leadId) {
    return res.status(400).json({ error: 'leadId is required.' });
  }

  try {
    const record = await buildDemoAgent({ leadId, expiresInDays });
    return res.status(201).json(record);
  } catch (err: any) {
    logger.error({ err: err.message, leadId }, 'Failed to generate demo agent');
    return res.status(500).json({ error: err.message || 'Failed to generate demo agent' });
  }
});

demoRouter.get('/api/admin/demo/lead/:leadId', async (req: Request, res: Response) => {
  try {
    const record = await db.getDemoAgentByLeadId(req.params.leadId);
    return res.json(record);
  } catch (err: any) {
    logger.error({ err: err.message, leadId: req.params.leadId }, 'Failed to get demo agent for lead');
    return res.status(500).json({ error: 'Failed to get demo agent' });
  }
});

function escapeHtml(str: string): string {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}
