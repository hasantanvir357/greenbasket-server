import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import Product from '../models/Product.js';

const MAX_MESSAGE_LENGTH = 2000;
const MAX_HISTORY = 10;
const MAX_HISTORY_LENGTH = 1000;
const MAX_SUGGESTIONS = 8;
const MAX_CATALOG_FOR_PROMPT = 120;
const LLM_TIMEOUT_MS = 15000;

const dataPath = path.join(path.dirname(fileURLToPath(import.meta.url)), '../data/products.json');

const loadSeedProducts = () => {
  try {
    return JSON.parse(fs.readFileSync(dataPath, 'utf8'));
  } catch {
    return [];
  }
};

const isBangla = (text) => /[\u0980-\u09FF]/.test(text);

const effectivePrice = (p) => (p.discountPrice ?? p.price) ?? 0;

// ---------------------------------------------------------------------------
// Input validation
// ---------------------------------------------------------------------------
const validateBody = (body) => {
  const { message, history } = body || {};

  if (typeof message !== 'string' || !message.trim()) {
    return { error: 'message must be a non-empty string' };
  }
  if (message.length > MAX_MESSAGE_LENGTH) {
    return { error: `message must be at most ${MAX_MESSAGE_LENGTH} characters` };
  }

  let cleanHistory = [];
  if (history !== undefined && history !== null) {
    if (!Array.isArray(history)) return { error: 'history must be an array' };
    if (history.length > MAX_HISTORY) {
      return { error: `history must contain at most ${MAX_HISTORY} messages` };
    }
    for (const entry of history) {
      if (
        !entry ||
        (entry.role !== 'user' && entry.role !== 'assistant') ||
        typeof entry.content !== 'string' ||
        !entry.content.trim()
      ) {
        return { error: 'history entries must be { role: "user"|"assistant", content: "non-empty string" }' };
      }
      if (entry.content.length > MAX_HISTORY_LENGTH) {
        return { error: `each history message must be at most ${MAX_HISTORY_LENGTH} characters` };
      }
      cleanHistory.push({ role: entry.role, content: entry.content.trim() });
    }
  }

  return { message: message.trim(), history: cleanHistory };
};

// ---------------------------------------------------------------------------
// Catalog: approved + in-stock products from MongoDB (seed data merged so the
// assistant still works on a fresh database)
// ---------------------------------------------------------------------------
const fetchCatalog = async () => {
  let dbProducts = [];
  try {
    dbProducts = await Product.find({ approvalStatus: 'approved', stock: { $gt: 0 } })
      .select('name category price discountPrice unit stock image description isFeatured')
      .limit(300)
      .lean();
  } catch {
    dbProducts = []; // DB unavailable: serve seed catalog only
  }

  const seedProducts = loadSeedProducts().filter(
    (p) => (p.approvalStatus || 'approved') === 'approved' && (p.stock ?? 0) > 0
  );

  const byId = new Map();
  for (const p of [...dbProducts, ...seedProducts]) {
    const id = String(p._id || p.id);
    if (!byId.has(id)) byId.set(id, p);
  }
  return [...byId.values()];
};

const toSuggestion = (p) => ({
  id: String(p._id || p.id),
  name: p.name,
  price: p.price,
  discountPrice: p.discountPrice ?? null,
  unit: p.unit,
  image: p.image,
  category: p.category,
});

// ---------------------------------------------------------------------------
// Rule-based engine (fallback + suggestion picker)
// ---------------------------------------------------------------------------
const KEYWORD_GROUPS = [
  {
    keys: ['vegetable', 'vegetables', 'veggie', 'veggies', 'sabji', 'sabzi', 'salad', 'সবজি'],
    match: (p) => /vegetable/i.test(p.category || '') || /sabji|sabzi|সবজি/i.test(p.name),
  },
  {
    keys: ['fish', 'mach', 'মাছ'],
    match: (p) => /fish/i.test(p.category || '') || /mach|machh|fish/i.test(p.name),
  },
  {
    keys: ['meat', 'chicken', 'mutton', 'beef', 'duck', 'poultry', 'মাংস', 'মুরগি'],
    match: (p) => /meat/i.test(p.category || '') || /chicken|murgi|mangsho|beef|duck|hasher/i.test(p.name),
  },
  {
    keys: ['egg', 'eggs', 'ডিম'],
    match: (p) => /egg/i.test(p.category || ''),
  },
  {
    keys: ['milk', 'dairy', 'yogurt', 'curd', 'cheese', 'butter', 'doi', 'দুধ', 'দই'],
    match: (p) => /milk/i.test(p.category || ''),
  },
  {
    // 'আম' (mango) is intentionally omitted: it matches inside common words
    // like আমার/আমি and would wrongly pull fruits into every Bangla sentence
    keys: ['fruit', 'fruits', 'পেঁপে', 'ফল', 'কলা'],
    match: (p) => /fruit/i.test(p.category || ''),
  },
  {
    keys: ['rice', 'dal', 'lentil', 'flour', 'atta', 'oil', 'spice', 'salt', 'sugar', 'চাল', 'ভাত', 'ডাল', 'আটা', 'তেল', 'মশলা'],
    match: (p) => /rice|flour|oil|lentil|spice|grain|pulse/i.test(p.category || '') || /\b(rice|atta|dal|lentil|oil)\b/i.test(p.name),
  },
];

const BUDGET_WORDS = [
  'budget', 'under', 'below', 'within', 'affordable', 'cheap', 'cheapest', 'less than', 'maximum',
  'টাকা', 'taka', 'tk', '৳', 'বাজেট', 'কম দাম', 'সাশ্রয়ী', 'সস্তা',
];

// Extracts a budget amount like "under 500", "৳300", "500 taka", "৳৫০০"
const parseBudget = (message) => {
  const lower = message.toLowerCase();
  const hasBudgetWord = BUDGET_WORDS.some((w) => lower.includes(w));
  if (!hasBudgetWord) return null;

  const normalized = message.replace(/[০-৯]/g, (d) => String('০১২৩৪৫৬৭৮৯'.indexOf(d)));
  const match = normalized.match(/\d{2,6}/);
  if (!match) return null;

  const amount = Number(match[0]);
  return Number.isFinite(amount) && amount >= 10 ? amount : null;
};

const scoreProduct = (p, messageLower) => {
  let score = 0;
  const hay = `${p.name} ${p.category} ${p.description || ''}`.toLowerCase();

  for (const group of KEYWORD_GROUPS) {
    const keyHit = group.keys.some((k) => messageLower.includes(k));
    if (keyHit && group.match(p)) score += 6;
  }

  // Word overlap with product name/category (English tokens)
  const tokens = messageLower.split(/[^a-z0-9]+/).filter((t) => t.length >= 3);
  for (const token of tokens) {
    if (hay.includes(token)) score += 2;
  }

  // Bangla: the product name (or part of it) appears in the message
  if (isBangla(messageLower) && messageLower.includes((p.name || '').toLowerCase())) score += 5;

  return score;
};

const rankProducts = (message, catalog) =>
  catalog
    .map((p) => ({ p, score: scoreProduct(p, message.toLowerCase()) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || effectivePrice(a.p) - effectivePrice(b.p))
    .map((x) => x.p);

const pickSuggestions = (message, catalog) => {
  const budget = parseBudget(message);
  if (budget) {
    // Same combo the reply describes, so suggestions always fit the budget
    const { combo } = buildBudgetCombo(catalog, budget);
    if (combo.length) return combo.slice(0, MAX_SUGGESTIONS);
  }

  const ranked = rankProducts(message, catalog);
  if (ranked.length) return ranked.slice(0, MAX_SUGGESTIONS);

  // No keyword match: fall back to featured first, then cheapest
  return [...catalog]
    .sort((a, b) => Number(Boolean(b.isFeatured)) - Number(Boolean(a.isFeatured)) || effectivePrice(a) - effectivePrice(b))
    .slice(0, MAX_SUGGESTIONS);
};

const formatProduct = (p) => {
  const price = effectivePrice(p);
  const was = p.discountPrice != null && p.discountPrice < p.price ? ` (was ৳${p.price})` : '';
  return `- ${p.name} — ৳${price}/${p.unit}${was}`;
};

// Builds a budget combo: cheapest items, max 2 per category, total <= budget
const buildBudgetCombo = (catalog, budget) => {
  const perCategory = new Map();
  const combo = [];
  let total = 0;

  const sorted = [...catalog].sort((a, b) => effectivePrice(a) - effectivePrice(b));
  for (const p of sorted) {
    if (combo.length >= 6) break;
    const price = effectivePrice(p);
    if (total + price > budget) continue;
    const count = perCategory.get(p.category) || 0;
    if (count >= 2) continue;
    combo.push(p);
    perCategory.set(p.category, count + 1);
    total += price;
  }
  return { combo, total };
};

const buildRuleBasedReply = (message, catalog) => {
  const bangla = isBangla(message);
  const lower = message.toLowerCase();

  if (!catalog.length) {
    return bangla
      ? 'দুঃখিত, এইমুহূর্তে কোনো পণ্য পাওয়া যায়নি। একটু পরে আবার চেষ্টা করুন।'
      : 'Sorry, no products are available right now. Please try again later.';
  }

  // 1) Budget question -> affordable combo
  const budget = parseBudget(message);
  if (budget) {
    const { combo, total } = buildBudgetCombo(catalog, budget);
    if (combo.length) {
      const lines = combo.map(formatProduct);
      if (bangla) {
        return [
          `৳${budget}-এর মধ্যে গ্রিনবাস্কেট থেকে একটি সাশ্রয়ী কম্বো:`,
          ...lines,
          `মোট: ৳${total} — সবই স্টকে আছে।`,
        ].join('\n');
      }
      return [
        `Here is a budget-friendly GreenBasket combo within ৳${budget}:`,
        ...lines,
        `Total: ৳${total} — all in stock.`,
      ].join('\n');
    }
    const cheapest = [...catalog].sort((a, b) => effectivePrice(a) - effectivePrice(b)).slice(0, 3);
    return bangla
      ? [`৳${budget}-এ কিছু পাওয়া যায়নি, কিন্তু এগুলো সবচেয়ে সস্তা:`, ...cheapest.map(formatProduct)].join('\n')
      : [`Nothing fits ৳${budget}, but here are the cheapest picks:`, ...cheapest.map(formatProduct)].join('\n');
  }

  // 2) Category / keyword question
  const hitGroups = KEYWORD_GROUPS.filter((g) => g.keys.some((k) => lower.includes(k)));
  let matches = [];
  if (hitGroups.length) {
    matches = catalog.filter((p) => hitGroups.some((g) => g.match(p)));
  }
  if (!matches.length) matches = rankProducts(message, catalog);

  if (matches.length) {
    const picks = matches
      .sort((a, b) => Number(Boolean(b.isFeatured)) - Number(Boolean(a.isFeatured)) || effectivePrice(a) - effectivePrice(b))
      .slice(0, 6);
    if (bangla) {
      return ['গ্রিনবাস্কেটে আপনার জন্য এগুলো পাওয়া যাচ্ছে:', ...picks.map(formatProduct)].join('\n');
    }
    return ['Fresh picks at GreenBasket for you:', ...picks.map(formatProduct)].join('\n');
  }

  // 3) Greeting / general question -> friendly overview
  const categories = [...new Set(catalog.map((p) => p.category).filter(Boolean))].slice(0, 8);
  const featured = [...catalog]
    .sort((a, b) => Number(Boolean(b.isFeatured)) - Number(Boolean(a.isFeatured)) || effectivePrice(a) - effectivePrice(b))
    .slice(0, 3);

  if (bangla) {
    return [
      'আমি গ্রিনবাস্কেট গ্রোসারি সহায়ক। আমি রেসিপি, পণ্য ও বাজেট পরামর্শ দিতে পারি।',
      `এখন পাওয়া যাচ্ছে: ${categories.join(', ')}।`,
      'চেষ্টা করুন যেমন: "মাছ ৩০০ টাকার মধ্যে", "ডিম দিয়ে রেসিপি", "সবজি"।',
      'জনপ্রিয় পণ্য:',
      ...featured.map(formatProduct),
    ].join('\n');
  }
  return [
    "Hi! I'm the GreenBasket Grocery Assistant — I can suggest products, recipes, and budget combos.",
    `Available categories: ${categories.join(', ')}.`,
    'Try asking like: "fish under 300", "recipe with eggs", or "vegetables".',
    'Popular right now:',
    ...featured.map(formatProduct),
  ].join('\n');
};

// ---------------------------------------------------------------------------
// LLM path (Gemini / OpenRouter) — never required, failures fall back
// ---------------------------------------------------------------------------
const SYSTEM_PROMPT = `You are the GreenBasket Grocery Assistant for GreenBasket, an online grocery store in Bangladesh.
Rules:
- Reply in the same language as the user: Bangla if they write Bangla, otherwise English.
- Only recommend products from the catalog provided below. Never invent products or prices.
- Prices are in BDT (৳); use discountPrice when present, otherwise price.
- You may suggest recipes, shopping lists, and budget combos strictly using catalog items.
- Keep the answer short (max ~120 words), friendly, and practical.`;

const buildSystemPrompt = (catalog) => {
  const lines = catalog.map((p) => {
    const price = effectivePrice(p);
    const id = String(p._id || p.id);
    return `${id} | ${p.name} | ${p.category} | ৳${price}/${p.unit} | stock ${p.stock}`;
  });
  return `${SYSTEM_PROMPT}\n\nCatalog (id | name | category | price/unit | stock):\n${lines.join('\n')}`;
};

const postJSON = async (url, body, extraHeaders = {}) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LLM_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...extraHeaders },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      throw new Error(data?.error?.message || `LLM API error (HTTP ${res.status})`);
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
};

const callGemini = async (apiKey, systemPrompt, history, message) => {
  const model = process.env.GEMINI_MODEL || 'gemini-2.0-flash';
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const contents = [
    ...history.map((h) => ({ role: h.role === 'assistant' ? 'model' : 'user', parts: [{ text: h.content }] })),
    { role: 'user', parts: [{ text: message }] },
  ];
  const data = await postJSON(url, {
    systemInstruction: { parts: [{ text: systemPrompt }] },
    contents,
    generationConfig: { maxOutputTokens: 700, temperature: 0.6 },
  });
  const text = (data?.candidates?.[0]?.content?.parts || [])
    .map((part) => part.text || '')
    .join('')
    .trim();
  if (!text) throw new Error('Gemini returned an empty response');
  return text;
};

const callOpenRouter = async (apiKey, systemPrompt, history, message) => {
  const model = process.env.OPENROUTER_MODEL || 'openai/gpt-4o-mini';
  const data = await postJSON(
    'https://openrouter.ai/api/v1/chat/completions',
    {
      model,
      messages: [
        { role: 'system', content: systemPrompt },
        ...history,
        { role: 'user', content: message },
      ],
      max_tokens: 700,
    },
    { Authorization: `Bearer ${apiKey}` }
  );
  const text = data?.choices?.[0]?.message?.content?.trim();
  if (!text) throw new Error('OpenRouter returned an empty response');
  return text;
};

// Groq exposes an OpenAI-compatible chat completions API
const callGroq = async (apiKey, systemPrompt, history, message) => {
  const model = process.env.GROQ_MODEL || 'llama-3.1-8b-instant';
  const data = await postJSON(
    'https://api.groq.com/openai/v1/chat/completions',
    {
      model,
      messages: [
        { role: 'system', content: systemPrompt },
        ...history,
        { role: 'user', content: message },
      ],
      max_tokens: 700,
    },
    { Authorization: `Bearer ${apiKey}` }
  );
  const text = data?.choices?.[0]?.message?.content?.trim();
  if (!text) throw new Error('Groq returned an empty response');
  return text;
};

// ---------------------------------------------------------------------------
// POST /api/assistant - chat with the GreenBasket Grocery Assistant
// ---------------------------------------------------------------------------
export const chat = async (req, res) => {
  try {
    const { error, message, history } = validateBody(req.body);
    if (error) {
      return res.status(400).json({ success: false, message: error });
    }

    const catalog = await fetchCatalog();
    const systemPrompt = buildSystemPrompt(catalog.slice(0, MAX_CATALOG_FOR_PROMPT));

    let reply = null;
    let source = 'rules';

    const geminiKey = process.env.GEMINI_API_KEY;
    const openRouterKey = process.env.OPENROUTER_API_KEY;

    if (geminiKey) {
      try {
        reply = await callGemini(geminiKey, systemPrompt, history, message);
        source = 'gemini';
      } catch (err) {
        console.error('Gemini call failed:', err.message);
      }
    }
    if (!reply && openRouterKey) {
      try {
        reply = await callOpenRouter(openRouterKey, systemPrompt, history, message);
        source = 'openrouter';
      } catch (err) {
        console.error('OpenRouter call failed:', err.message);
      }
    }
    const groqKey = process.env.GROQ_API_KEY;
    if (!reply && groqKey) {
      try {
        reply = await callGroq(groqKey, systemPrompt, history, message);
        source = 'groq';
      } catch (err) {
        console.error('Groq call failed, using rule-based fallback:', err.message);
      }
    }
    if (!reply) {
      reply = buildRuleBasedReply(message, catalog);
    }

    const suggestedProducts = pickSuggestions(message, catalog).map(toSuggestion);

    return res.json({ success: true, reply, suggestedProducts, source });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: 'Failed to process message',
      error: error.message,
    });
  }
};
