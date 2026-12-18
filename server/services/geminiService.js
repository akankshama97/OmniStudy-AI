import dns from 'dns';
dns.setDefaultResultOrder('ipv4first');

import axios from 'axios';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import https from 'https';
import { formatTime } from './transcriptService.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ipv4HttpsAgent = new https.Agent({ family: 4, keepAlive: true });

const PRO_MODELS = [
  'gemini-2.5-flash',
  'gemini-flash-latest',
  'gemini-2.5-pro',
  'gemini-pro-latest',
  'gemini-2.0-flash',
  'gemini-2.5-flash-lite',
  'gemini-flash-lite-latest'
];

let cachedWorkingModel = null;
const modelDiscoveryCache = new Map();

function loadEnvIfNeeded() {
  if (!process.env.GEMINI_API_KEY) {
    dotenv.config({ path: path.resolve(__dirname, '../.env.local') });
    dotenv.config({ path: path.resolve(__dirname, '../.env') });
    dotenv.config({ path: path.resolve(process.cwd(), '.env.local') });
    dotenv.config({ path: path.resolve(process.cwd(), '.env') });
  }
}

function isPlaceholderKey(key) {
  if (!key || typeof key !== 'string') return true;
  const k = key.trim();
  return k === '' || k.startsWith('<') || k === 'your_gemini_api_key_here' || k.length < 20;
}

/**
 * Reads GEMINI_API_KEY from server environment (.env.local / .env)
 */
export function getApiKey() {
  loadEnvIfNeeded();
  const key = process.env.GEMINI_API_KEY;
  if (isPlaceholderKey(key)) {
    const err = new Error('Server Gemini API key is not configured in server/.env.local.');
    err.code = 'MISSING_API_KEY';
    err.status = 500;
    throw err;
  }
  return key.trim();
}

/**
 * Discover available models for this API key (cached for 10 mins per key)
 */
async function discoverSupportedModels(apiKey) {
  const cacheId = apiKey.slice(0, 12);
  const cached = modelDiscoveryCache.get(cacheId);
  if (cached && (Date.now() - cached.ts) < 10 * 60 * 1000) {
    return cached.models;
  }

  try {
    const res = await axios.get(
      `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}&pageSize=200`,
      { timeout: 8000, httpsAgent: ipv4HttpsAgent }
    );
    const valid = (res.data?.models || [])
      .filter(m => m.supportedGenerationMethods?.includes('generateContent'))
      .map(m => m.name.replace(/^models\//, ''))
      .filter(n => /^gemini-(flash|pro|[0-9])/i.test(n) && !/banana|lyria|deep-research|robotics|image|tts|embedding|computer-use|antigravity|argon|live|aqa|gemma/i.test(n));

    const ordered = [
      ...PRO_MODELS.filter(m => valid.includes(m)),
      ...valid.filter(m => !PRO_MODELS.includes(m))
    ];

    const finalList = ordered.length ? ordered : PRO_MODELS;
    modelDiscoveryCache.set(cacheId, { models: finalList, ts: Date.now() });
    console.log(`[OmniStudy AI] Prioritizing Gemini models:`, finalList.slice(0, 4));
    return finalList;
  } catch (err) {
    console.warn('[OmniStudy AI] Model discovery warning:', err.message);
    return PRO_MODELS;
  }
}

/**
 * Executes a Gemini prompt over IPv4-enforced axios REST API so it works reliably
 * across all laptops, OSes, and ISPs (eliminating Node undici/fetch IPv6 failures).
 */
export async function executeGeminiPrompt(prompt, imagePart = null, isJson = true, options = {}) {
  const apiKey = getApiKey();
  const discovered = await discoverSupportedModels(apiKey);
  const baseQueue = discovered.length ? discovered : PRO_MODELS;
  const queue = cachedWorkingModel
    ? [cachedWorkingModel, ...baseQueue.filter(m => m !== cachedWorkingModel)]
    : baseQueue;

  const temperature = typeof options.temperature === 'number' ? options.temperature : 0.35;
  const requestedMaxTokens = typeof options.maxOutputTokens === 'number' ? options.maxOutputTokens : 24576;

  let lastError = null;

  for (const modelName of queue) {
    try {
      console.log(`[OmniStudy AI] Calling Gemini model: ${modelName}...`);
      const parts = [{ text: String(prompt) }];
      if (imagePart && imagePart.inlineData) {
        parts.push({ inlineData: imagePart.inlineData });
      }

      // Gemini 2.5 models support up to 65536 output tokens; older 2.0/1.5 cap at 8192
      const maxTokens = /2\.5|pro-latest|flash-latest/i.test(modelName)
        ? Math.min(65536, requestedMaxTokens)
        : Math.min(8192, requestedMaxTokens);

      const payload = {
        contents: [{ role: 'user', parts }],
        generationConfig: {
          temperature,
          topP: 0.9,
          maxOutputTokens: maxTokens,
          ...(isJson ? { responseMimeType: 'application/json' } : {})
        }
      };

      const res = await axios.post(
        `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${encodeURIComponent(apiKey)}`,
        payload,
        {
          httpsAgent: ipv4HttpsAgent,
          timeout: 120000,
          headers: { 'Content-Type': 'application/json' }
        }
      );

      const candidate = res.data?.candidates?.[0];
      const textParts = candidate?.content?.parts || [];
      const text = textParts.map(p => p.text || '').join('').trim();

      if (!text) {
        const blockReason = res.data?.promptFeedback?.blockReason || candidate?.finishReason || 'Empty response';
        throw new Error(`Model ${modelName} returned empty content (${blockReason})`);
      }

      cachedWorkingModel = modelName;
      console.log(`✓ [OmniStudy AI] Success with: ${modelName} (${text.length} chars)`);
      return text;
    } catch (err) {
      const status = err.response?.status || err.status;
      const apiMsg = err.response?.data?.error?.message || err.message || 'Unknown error';
      console.warn(`✗ ${modelName} encountered: [${status || err.code || 'ERR'}] ${apiMsg.slice(0, 180)}`);

      const wrappedErr = new Error(apiMsg);
      wrappedErr.status = status;
      wrappedErr.code = err.code;
      lastError = wrappedErr;
      cachedWorkingModel = null;

      if (/API_KEY_INVALID|API key not valid|API key expired/i.test(apiMsg)) {
        const authErr = new Error('Invalid or expired Gemini API Key configured on server.');
        authErr.status = 401;
        authErr.code = 'INVALID_API_KEY';
        throw authErr;
      }

      if ([404, 429, 503, 500, 400].includes(status) || /quota|not found|exceeded|recitation|demand|fetch failed|temporary|network|unavailable|timeout|ECONNRESET|ETIMEDOUT|Empty response/i.test(apiMsg)) {
        if (status === 429 || /quota|exceeded/i.test(apiMsg)) {
          console.log(`[OmniStudy AI] Rate limit (429) on ${modelName}. Waiting 1.8s before rotating model...`);
          await new Promise(r => setTimeout(r, 1800));
        }
        continue;
      }
      throw wrappedErr;
    }
  }

  throw lastError || new Error('No working Gemini model could complete the request.');
}

/**
 * Automatically repairs truncated JSON responses (unclosed strings, objects, arrays)
 */
export function repairTruncatedJSON(str) {
  if (!str) return '{}';
  let inStr = false;
  let esc = false;
  const stack = [];

  for (let i = 0; i < str.length; i++) {
    const c = str[i];
    if (esc) {
      esc = false;
      continue;
    }
    if (c === '\\') {
      esc = true;
      continue;
    }
    if (c === '"') {
      inStr = !inStr;
      continue;
    }
    if (!inStr) {
      if (c === '{') stack.push('}');
      else if (c === '[') stack.push(']');
      else if (c === '}' || c === ']') {
        if (stack.length > 0 && stack[stack.length - 1] === c) {
          stack.pop();
        }
      }
    }
  }

  let repaired = str.trim();
  if (inStr) repaired += '"';
  repaired = repaired.replace(/,\s*$/, '');
  while (stack.length > 0) {
    repaired += stack.pop();
  }
  return repaired;
}

/**
 * Robust JSON Parser with Markdown stripping, bracket slicing & auto-repair
 */
export function cleanAndParseJSON(rawText) {
  if (!rawText) throw new Error('Empty response received from AI model.');
  let text = rawText.trim();

  if (text.startsWith('```')) {
    text = text.replace(/^```(?:json)?\s*/i, '');
    text = text.replace(/\s*```$/, '');
  }

  const firstBrace = text.indexOf('{');
  const lastBrace = text.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
    text = text.substring(firstBrace, lastBrace + 1);
  } else if (firstBrace !== -1) {
    text = text.substring(firstBrace);
  }

  text = text.replace(/,\s*([}\]])/g, '$1');

  try {
    return JSON.parse(text);
  } catch (err) {
    try {
      const fixedBackslashes = text.replace(/\\([^"\\/bfnrtu])/g, '\\\\$1');
      return JSON.parse(fixedBackslashes);
    } catch (e1) {}

    try {
      const repaired = repairTruncatedJSON(text);
      return JSON.parse(repaired);
    } catch (e2) {}

    try {
      const fixedAndRepaired = repairTruncatedJSON(text.replace(/\\([^"\\/bfnrtu])/g, '\\\\$1'));
      return JSON.parse(fixedAndRepaired);
    } catch (e3) {}

    try {
      const sanitized = text.replace(/\r\n/g, '\n').replace(/\n/g, '\\n');
      return JSON.parse(sanitized);
    } catch (e4) {}

    throw new Error(`JSON parsing failed: ${err.message}. Response snippet: ${text.slice(0, 150)}...`);
  }
}

/**
 * Sanitizes and validates an SVG diagram string to ensure it is genuinely rich,
 * self-contained, and not a lazy single-box placeholder.
 */
function sanitizeSvg(rawSvg) {
  if (!rawSvg || typeof rawSvg !== 'string') return '';
  let svg = rawSvg.trim();
  if (svg.startsWith('```')) {
    svg = svg.replace(/^```(?:xml|svg|html)?\s*/i, '').replace(/\s*```$/, '').trim();
  }
  const startIdx = svg.indexOf('<svg');
  const endIdx = svg.lastIndexOf('</svg>');
  if (startIdx === -1 || endIdx === -1) return '';
  svg = svg.slice(startIdx, endIdx + 6);
  // Strip any script tags for safety
  svg = svg.replace(/<script[\s\S]*?<\/script>/gi, '');
  if (!svg.includes('xmlns=')) {
    svg = svg.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
  }
  if (!svg.includes('viewBox=')) {
    svg = svg.replace('<svg', '<svg viewBox="0 0 600 260"');
  }
  return svg;
}

function isValidRichSvg(rawSvg) {
  const svg = sanitizeSvg(rawSvg);
  if (!svg) return false;
  const shapeMatches = svg.match(/<(rect|circle|ellipse|line|polyline|polygon|path)\b/gi) || [];
  const textMatches = svg.match(/<text\b/gi) || [];
  // Must have at least 4 graphical primitives and at least 3 text labels (rejects lazy 1-box placeholders)
  return shapeMatches.length >= 4 && textMatches.length >= 3;
}

function escapeXml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function wrapShortLines(text = '', maxChars = 22, maxLines = 2) {
  const clean = String(text || '').replace(/\*\*/g, '').replace(/[`*_#]/g, '').trim();
  if (!clean) return ['Concept Step'];
  const words = clean.split(/\s+/);
  const lines = [];
  let current = '';
  for (const w of words) {
    if ((current + ' ' + w).trim().length <= maxChars) {
      current = (current + ' ' + w).trim();
    } else {
      if (current) lines.push(current);
      current = w;
      if (lines.length >= maxLines) break;
    }
  }
  if (current && lines.length < maxLines) lines.push(current);
  if (lines.length === maxLines && words.join(' ').length > lines.join(' ').length + 3) {
    lines[maxLines - 1] = lines[maxLines - 1].slice(0, Math.max(4, maxChars - 2)) + '..';
  }
  return lines;
}

/**
 * Generates domain-matched SVG diagrams or a dynamic concept-driven architecture/flow SVG
 * built directly from the concept's actual points, definitions, and formulas (never generic placeholders).
 */
export function generateFallbackDiagram(heading = '', subject = 'General', concept = null) {
  const h = (heading || '').toLowerCase();
  const s = (subject || '').toLowerCase();

  // 1. Venn Diagram
  if (/venn|set\b|union|intersection|subset|disjoint|probability/i.test(h)) {
    return {
      heading: heading || 'Venn Diagram Representation',
      description: 'Two-set Venn diagram illustrating Set A, Set B, Universal Set U, and Intersection (A ∩ B).',
      type: 'svg',
      labels: ['Set A', 'Set B', 'A ∩ B', 'Universal Set U'],
      svg_or_mermaid: `<svg viewBox="0 0 540 220" xmlns="http://www.w3.org/2000/svg">
  <rect x="20" y="20" width="500" height="180" rx="12" fill="rgba(30,41,59,0.05)" stroke="#64748b" stroke-width="2" stroke-dasharray="4 4"/>
  <text x="45" y="48" font-family="'Plus Jakarta Sans',sans-serif" font-size="14" font-weight="bold" fill="#64748b">Universal Set U</text>
  <circle cx="210" cy="115" r="75" fill="rgba(59,130,246,0.18)" stroke="#3b82f6" stroke-width="2.5"/>
  <circle cx="310" cy="115" r="75" fill="rgba(16,185,129,0.18)" stroke="#10b981" stroke-width="2.5"/>
  <text x="175" y="118" font-family="'Plus Jakarta Sans',sans-serif" font-size="14" font-weight="bold" fill="#2563eb">Set A</text>
  <text x="345" y="118" font-family="'Plus Jakarta Sans',sans-serif" font-size="14" font-weight="bold" fill="#059669">Set B</text>
  <text x="260" y="118" text-anchor="middle" font-family="'Plus Jakarta Sans',sans-serif" font-size="12" font-weight="bold" fill="#7c3aed">A ∩ B</text>
</svg>`,
      isStandardDiagram: true,
      timestamp: concept?.timestamp_start || '00:00'
    };
  }

  // 2. Hasse / Poset / Lattice
  if (/hasse|poset|partial order|lattice|chain|antichain/i.test(h)) {
    if (/lattice/i.test(h)) {
      return {
        heading: heading || 'Lattice Structure Diagram (LUB & GLB)',
        description: 'Hasse diagram representation of a Lattice showing Join / LUB (a ∨ b) and Meet / GLB (a ∧ b) with Top (1) and Bottom (0).',
        type: 'svg',
        labels: ['Top 1', 'a', 'b', 'Bottom 0', 'LUB (a ∨ b)', 'GLB (a ∧ b)'],
        svg_or_mermaid: `<svg viewBox="0 0 540 220" xmlns="http://www.w3.org/2000/svg">
  <line x1="270" y1="35" x2="190" y2="105" stroke="#2563EB" stroke-width="2.5"/>
  <line x1="270" y1="35" x2="350" y2="105" stroke="#2563EB" stroke-width="2.5"/>
  <line x1="190" y1="105" x2="270" y2="175" stroke="#2563EB" stroke-width="2.5"/>
  <line x1="350" y1="105" x2="270" y2="175" stroke="#2563EB" stroke-width="2.5"/>
  <circle cx="270" cy="35" r="14" fill="#2563EB"/>
  <text x="270" y="40" text-anchor="middle" font-size="12" font-weight="bold" fill="#FFFFFF">1</text>
  <circle cx="190" cy="105" r="14" fill="#10B981"/>
  <text x="190" y="110" text-anchor="middle" font-size="12" font-weight="bold" fill="#FFFFFF">a</text>
  <circle cx="350" cy="105" r="14" fill="#F59E0B"/>
  <text x="350" y="110" text-anchor="middle" font-size="12" font-weight="bold" fill="#FFFFFF">b</text>
  <circle cx="270" cy="175" r="14" fill="#64748B"/>
  <text x="270" y="180" text-anchor="middle" font-size="12" font-weight="bold" fill="#FFFFFF">0</text>
  <rect x="25" y="65" width="130" height="70" rx="8" fill="rgba(37,99,235,0.08)" stroke="#2563EB" stroke-width="1.5"/>
  <text x="35" y="85" font-size="11" font-weight="bold" fill="#2563EB">Join (LUB):</text>
  <text x="35" y="102" font-size="11" fill="#1E3A8A">a ∨ b = 1 (Top)</text>
  <text x="35" y="122" font-size="10" fill="#64748B">Least Upper Bound</text>
  <rect x="385" y="65" width="130" height="70" rx="8" fill="rgba(16,185,129,0.08)" stroke="#10B981" stroke-width="1.5"/>
  <text x="395" y="85" font-size="11" font-weight="bold" fill="#059669">Meet (GLB):</text>
  <text x="395" y="102" font-size="11" fill="#14532D">a ∧ b = 0 (Bottom)</text>
  <text x="395" y="122" font-size="10" fill="#64748B">Greatest Lower Bound</text>
</svg>`,
        isStandardDiagram: true,
        timestamp: concept?.timestamp_start || '00:00'
      };
    }
    return {
      heading: heading || 'Hasse Diagram (Partial Order Relation Poset)',
      description: 'Hasse diagram of a POSET showing vertices and covering edges without self-loops or transitive edges.',
      type: 'svg',
      labels: ['Maximal Element', 'Minimal Element', 'Covering Relation'],
      svg_or_mermaid: `<svg viewBox="0 0 540 220" xmlns="http://www.w3.org/2000/svg">
  <line x1="270" y1="40" x2="200" y2="105" stroke="#2563EB" stroke-width="2.5"/>
  <line x1="270" y1="40" x2="340" y2="105" stroke="#2563EB" stroke-width="2.5"/>
  <line x1="200" y1="105" x2="270" y2="170" stroke="#2563EB" stroke-width="2.5"/>
  <line x1="340" y1="105" x2="270" y2="170" stroke="#2563EB" stroke-width="2.5"/>
  <circle cx="270" cy="40" r="14" fill="#EF4444"/>
  <text x="270" y="45" text-anchor="middle" font-size="12" font-weight="bold" fill="#FFFFFF">d</text>
  <text x="295" y="45" font-size="11" font-weight="bold" fill="#DC2626">Maximal / Greatest</text>
  <circle cx="200" cy="105" r="14" fill="#3B82F6"/>
  <text x="200" y="110" text-anchor="middle" font-size="12" font-weight="bold" fill="#FFFFFF">b</text>
  <circle cx="340" cy="105" r="14" fill="#3B82F6"/>
  <text x="340" y="110" text-anchor="middle" font-size="12" font-weight="bold" fill="#FFFFFF">c</text>
  <circle cx="270" cy="170" r="14" fill="#10B981"/>
  <text x="270" y="175" text-anchor="middle" font-size="12" font-weight="bold" fill="#FFFFFF">a</text>
  <text x="295" y="175" font-size="11" font-weight="bold" fill="#059669">Minimal / Least</text>
</svg>`,
      isStandardDiagram: true,
      timestamp: concept?.timestamp_start || '00:00'
    };
  }

  // 3. Binary Tree / BST / Heap / Tree Data Structure
  if (/\bbst\b|binary tree|tree traversal|avl|heap|b-tree|trie/i.test(h)) {
    return {
      heading: heading || 'Hierarchical Tree Structure',
      description: 'Tree diagram illustrating Root, Left/Right child pointers, and Leaf nodes.',
      type: 'svg',
      labels: ['Root', 'Left Subtree', 'Right Subtree', 'Leaf Nodes'],
      svg_or_mermaid: `<svg viewBox="0 0 540 220" xmlns="http://www.w3.org/2000/svg">
  <defs><marker id="trArr" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="#2563EB"/></marker></defs>
  <line x1="252" y1="54" x2="165" y2="96" stroke="#2563EB" stroke-width="2" marker-end="url(#trArr)"/>
  <line x1="288" y1="54" x2="375" y2="96" stroke="#2563EB" stroke-width="2" marker-end="url(#trArr)"/>
  <line x1="138" y1="124" x2="90" y2="166" stroke="#10B981" stroke-width="2" marker-end="url(#trArr)"/>
  <line x1="166" y1="124" x2="210" y2="166" stroke="#10B981" stroke-width="2" marker-end="url(#trArr)"/>
  <line x1="374" y1="124" x2="330" y2="166" stroke="#F59E0B" stroke-width="2" marker-end="url(#trArr)"/>
  <line x1="402" y1="124" x2="450" y2="166" stroke="#F59E0B" stroke-width="2" marker-end="url(#trArr)"/>
  <circle cx="270" cy="42" r="20" fill="rgba(37,99,235,0.15)" stroke="#2563EB" stroke-width="2.5"/>
  <text x="270" y="47" text-anchor="middle" font-size="13" font-weight="bold" fill="#2563EB">Root</text>
  <circle cx="152" cy="110" r="19" fill="rgba(16,185,129,0.15)" stroke="#10B981" stroke-width="2.2"/>
  <text x="152" y="115" text-anchor="middle" font-size="12" font-weight="bold" fill="#059669">Left</text>
  <circle cx="388" cy="110" r="19" fill="rgba(245,158,11,0.15)" stroke="#F59E0B" stroke-width="2.2"/>
  <text x="388" y="115" text-anchor="middle" font-size="12" font-weight="bold" fill="#D97706">Right</text>
  <circle cx="85" cy="180" r="16" fill="rgba(59,130,246,0.12)" stroke="#3B82F6" stroke-width="2"/>
  <text x="85" y="185" text-anchor="middle" font-size="11" font-weight="bold" fill="#1D4ED8">L1</text>
  <circle cx="215" cy="180" r="16" fill="rgba(59,130,246,0.12)" stroke="#3B82F6" stroke-width="2"/>
  <text x="215" y="185" text-anchor="middle" font-size="11" font-weight="bold" fill="#1D4ED8">L2</text>
  <circle cx="325" cy="180" r="16" fill="rgba(59,130,246,0.12)" stroke="#3B82F6" stroke-width="2"/>
  <text x="325" y="185" text-anchor="middle" font-size="11" font-weight="bold" fill="#1D4ED8">R1</text>
  <circle cx="455" cy="180" r="16" fill="rgba(59,130,246,0.12)" stroke="#3B82F6" stroke-width="2"/>
  <text x="455" y="185" text-anchor="middle" font-size="11" font-weight="bold" fill="#1D4ED8">R2</text>
</svg>`,
      isStandardDiagram: true,
      timestamp: concept?.timestamp_start || '00:00'
    };
  }

  // 4. Free Body Diagram (Physics only when heading/subject actually relates to mechanics)
  if (/force|newton|fbd|gravity|friction|equilibrium|pulley|tension|incline/i.test(h)) {
    return {
      heading: heading || 'Free Body Diagram (FBD)',
      description: 'Force resolution showing Normal Force (N), Weight (W = mg), Applied Force (F), and Friction (f).',
      type: 'svg',
      labels: ['Normal Force (N)', 'Weight (W = mg)', 'Applied Force (F)', 'Frictional Force (f)'],
      svg_or_mermaid: `<svg viewBox="0 0 540 220" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <marker id="fbdArrow" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="#ef4444"/></marker>
    <marker id="blueArrow" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="#3b82f6"/></marker>
  </defs>
  <line x1="80" y1="175" x2="460" y2="175" stroke="#64748b" stroke-width="3"/>
  <rect x="220" y="95" width="100" height="80" rx="8" fill="rgba(59,130,246,0.18)" stroke="#3b82f6" stroke-width="2.5"/>
  <text x="270" y="140" text-anchor="middle" font-size="15" font-weight="bold" fill="#0F172A">Mass m</text>
  <path d="M 270 95 L 270 35" stroke="#3b82f6" stroke-width="3" marker-end="url(#blueArrow)"/>
  <text x="282" y="45" font-size="12" font-weight="bold" fill="#2563eb">N (Normal)</text>
  <path d="M 270 175 L 270 212" stroke="#ef4444" stroke-width="3" marker-end="url(#fbdArrow)"/>
  <text x="282" y="208" font-size="12" font-weight="bold" fill="#dc2626">W = mg</text>
  <path d="M 320 135 L 420 135" stroke="#3b82f6" stroke-width="3" marker-end="url(#blueArrow)"/>
  <text x="425" y="132" font-size="12" font-weight="bold" fill="#2563eb">F_app</text>
  <path d="M 220 170 L 130 170" stroke="#f59e0b" stroke-width="3" marker-end="url(#blueArrow)"/>
  <text x="115" y="160" font-size="12" font-weight="bold" fill="#d97706">f_friction</text>
</svg>`,
      isStandardDiagram: true,
      timestamp: concept?.timestamp_start || '00:00'
    };
  }

  // 5. Dynamic Concept-Driven Schematic built from the actual concept's heading, points & formula!
  const cleanHead = escapeXml(wrapShortLines(heading || 'Lecture Topic', 42, 1)[0]);
  const pts = Array.isArray(concept?.points) ? concept.points : [];
  const defs = Array.isArray(concept?.definitions) ? concept.definitions : [];
  const firstFormula = Array.isArray(concept?.formulas) && concept.formulas[0]?.formula
    ? concept.formulas[0].formula
    : (concept?.solved_example?.formula || '');

  const step1Lines = wrapShortLines(defs[0] || pts[0] || 'Core Definition & Basis', 20, 2);
  const step2Lines = wrapShortLines(pts[1] || pts[0] || 'Key Mechanism & Steps', 20, 2);
  const step3Lines = wrapShortLines(pts[2] || pts[1] || 'Properties & Conditions', 20, 2);
  const bottomBanner = escapeXml(wrapShortLines(firstFormula ? `Formula: ${firstFormula}` : (concept?.subheading || pts[3] || 'Verified Classroom Concept Flow'), 56, 1)[0]);

  return {
    heading: heading || 'Concept Schematic Breakdown',
    description: `Visual breakdown of ${heading || 'this topic'} showing core foundation, working mechanism, and key outcome from the lecture.`,
    type: 'svg',
    labels: [step1Lines.join(' '), step2Lines.join(' '), step3Lines.join(' ')],
    svg_or_mermaid: `<svg viewBox="0 0 600 250" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <marker id="dynArr" viewBox="0 0 10 10" refX="6" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 0 L 10 5 L 0 10 z" fill="#2563EB"/>
    </marker>
  </defs>
  <rect x="16" y="14" width="568" height="36" rx="8" fill="rgba(37,99,235,0.10)" stroke="#2563EB" stroke-width="1.8"/>
  <text x="300" y="37" text-anchor="middle" font-size="13" font-weight="bold" fill="#1E3A8A">${cleanHead}</text>

  <rect x="20" y="74" width="160" height="96" rx="10" fill="rgba(59,130,246,0.10)" stroke="#2563EB" stroke-width="2"/>
  <text x="100" y="96" text-anchor="middle" font-size="11" font-weight="bold" fill="#2563EB">1. FOUNDATION</text>
  <line x1="35" y1="104" x2="165" y2="104" stroke="#93C5FD" stroke-width="1"/>
  <text x="100" y="126" text-anchor="middle" font-size="11" font-weight="bold" fill="#0F172A">${escapeXml(step1Lines[0] || '')}</text>
  <text x="100" y="145" text-anchor="middle" font-size="10.5" fill="#334155">${escapeXml(step1Lines[1] || '')}</text>

  <line x1="180" y1="122" x2="215" y2="122" stroke="#2563EB" stroke-width="2.5" marker-end="url(#dynArr)"/>

  <rect x="220" y="74" width="160" height="96" rx="10" fill="rgba(16,185,129,0.10)" stroke="#10B981" stroke-width="2"/>
  <text x="300" y="96" text-anchor="middle" font-size="11" font-weight="bold" fill="#059669">2. WORKING / LOGIC</text>
  <line x1="235" y1="104" x2="365" y2="104" stroke="#6EE7B7" stroke-width="1"/>
  <text x="300" y="126" text-anchor="middle" font-size="11" font-weight="bold" fill="#0F172A">${escapeXml(step2Lines[0] || '')}</text>
  <text x="300" y="145" text-anchor="middle" font-size="10.5" fill="#334155">${escapeXml(step2Lines[1] || '')}</text>

  <line x1="380" y1="122" x2="415" y2="122" stroke="#2563EB" stroke-width="2.5" marker-end="url(#dynArr)"/>

  <rect x="420" y="74" width="160" height="96" rx="10" fill="rgba(245,158,11,0.10)" stroke="#F59E0B" stroke-width="2"/>
  <text x="500" y="96" text-anchor="middle" font-size="11" font-weight="bold" fill="#D97706">3. KEY TAKEAWAY</text>
  <line x1="435" y1="104" x2="565" y2="104" stroke="#FCD34D" stroke-width="1"/>
  <text x="500" y="126" text-anchor="middle" font-size="11" font-weight="bold" fill="#0F172A">${escapeXml(step3Lines[0] || '')}</text>
  <text x="500" y="145" text-anchor="middle" font-size="10.5" fill="#334155">${escapeXml(step3Lines[1] || '')}</text>

  <rect x="40" y="192" width="520" height="38" rx="8" fill="rgba(15,23,42,0.05)" stroke="#64748B" stroke-width="1.5" stroke-dasharray="4 3"/>
  <text x="300" y="215" text-anchor="middle" font-size="11.5" font-weight="bold" fill="#0F172A">${bottomBanner}</text>
</svg>`,
    isStandardDiagram: false,
    timestamp: concept?.timestamp_start || '00:00'
  };
}

/**
 * Generates 20 resilient, syllabus-grounded practice MCQs from extracted lecture data
 */
export function createFallbackTop20MCQs(chapter, subject = 'General', targetExam = 'Academic Exam', concepts = [], language = 'Hinglish') {
  const isHindi = (language || '').toLowerCase().includes('hindi');
  const isHinglish = (language || '').toLowerCase().includes('hinglish');

  const safeConcepts = Array.isArray(concepts) && concepts.length > 0 ? concepts : [
    { heading: `${chapter} Fundamentals`, points: [`Core principle of ${chapter}`], definitions: [`Definition of ${chapter}`] }
  ];

  const mcqs = [];

  for (let i = 1; i <= 20; i++) {
    const cIdx = (i - 1) % safeConcepts.length;
    const c = safeConcepts[cIdx];
    const cHeading = c.heading || chapter;
    const cPoint = (c.points && c.points[0]) || (c.definitions && c.definitions[0]) || `Key principle of ${cHeading}`;

    if (i <= 5) {
      mcqs.push({
        id: i,
        question: isHindi
          ? `लेक्चर के अनुसार, "${cHeading}" का मुख्य सिद्धांत (Core Principle) क्या है?`
          : isHinglish
          ? `Lecture ke anusar, "${cHeading}" ka primary concept kya hai?`
          : `According to the lecture, what is the fundamental principle of "${cHeading}"?`,
        options: [
          `Option A: ${cPoint.slice(0, 85)}`,
          `Option B: Applicable only when input parameters remain zero`,
          `Option C: Independent of the system conditions taught in class`,
          `Option D: Always produces constant output regardless of state`
        ],
        correctAnswer: `Option A: ${cPoint.slice(0, 85)}`,
        correctOptionIndex: 0,
        solution: isHinglish
          ? `Concept breakdown: [${c.timestamp_start || '00:00'}] pe educator ne explain kiya ki ${cPoint.slice(0, 120)}.`
          : isHindi
          ? `व्याख्या: [${c.timestamp_start || '00:00'}] पर शिक्षक ने बताया कि ${cPoint.slice(0, 120)}.`
          : `Explanation: As explained at [${c.timestamp_start || '00:00'}], ${cPoint.slice(0, 120)}.`,
        topicTag: cHeading,
        difficulty: 'Easy'
      });
    } else if (i <= 12) {
      const p2 = (c.points && c.points[1]) || cPoint;
      const formulaItem = c.formulas && c.formulas[0];
      mcqs.push({
        id: i,
        question: isHindi
          ? `"${cHeading}" के संदर्भ में कौन सा कथन या संबंध सही है?`
          : isHinglish
          ? `"${cHeading}" ke baare me lecture ke hisaab se kaun sa statement / relation sahi hai?`
          : `Regarding "${cHeading}", which statement or relationship is accurate per the lecture?`,
        options: [
          `Option A: Unrelated to the boundary rules discussed`,
          `Option B: ${formulaItem ? `${formulaItem.name}: ${formulaItem.formula}` : p2.slice(0, 85)}`,
          `Option C: Holds only in reverse order without prerequisites`,
          `Option D: Contradicts the primary definition taught in class`
        ],
        correctAnswer: `Option B: ${formulaItem ? `${formulaItem.name}: ${formulaItem.formula}` : p2.slice(0, 85)}`,
        correctOptionIndex: 1,
        solution: isHinglish
          ? `Lecture verification: ${formulaItem ? `${formulaItem.name} = ${formulaItem.formula}` : p2.slice(0, 120)}`
          : isHindi
          ? `सत्यापन: ${formulaItem ? `${formulaItem.name} = ${formulaItem.formula}` : p2.slice(0, 120)}`
          : `Verified from lecture: ${formulaItem ? `${formulaItem.name} = ${formulaItem.formula}` : p2.slice(0, 120)}`,
        topicTag: cHeading,
        difficulty: 'Medium'
      });
    } else if (i <= 17) {
      const p3 = (c.points && c.points[2]) || (c.points && c.points[1]) || cPoint;
      mcqs.push({
        id: i,
        question: isHindi
          ? `अनुप्रयोग प्रश्न (${cHeading}): लेक्चर में बताए गए उदाहरण के अनुसार मुख्य निष्कर्ष क्या है?`
          : isHinglish
          ? `Application Question (${cHeading}): Lecture ke explanation ke hisaab se sahi behavior kya hoga?`
          : `Applied Check (${cHeading}): Based on the lecture explanation, which outcome is correct?`,
        options: [
          `Option A: Remains unchanged under all transformations`,
          `Option B: ${p3.slice(0, 85)}`,
          `Option C: Drops to zero immediately`,
          `Option D: Ignores all intermediate steps`
        ],
        correctAnswer: `Option B: ${p3.slice(0, 85)}`,
        correctOptionIndex: 1,
        solution: isHinglish
          ? `Step-by-step logic: ${p3.slice(0, 120)}`
          : isHindi
          ? `विश्लेषण: ${p3.slice(0, 120)}`
          : `Step-by-step logic: ${p3.slice(0, 120)}`,
        topicTag: cHeading,
        difficulty: 'Medium'
      });
    } else {
      const mistake = c.common_mistake;
      const trap = mistake?.mistake || `Missing boundary conditions or key constraints in ${cHeading}`;
      mcqs.push({
        id: i,
        question: isHindi
          ? `परीक्षा चेतावनी: "${cHeading}" के प्रश्नों में विद्यार्थी अक्सर कौन सी गलती करते हैं?`
          : isHinglish
          ? `Exam Alert: "${cHeading}" ke questions solve karte waqt sabse common mistake kya hoti hai?`
          : `Exam Trap: What is a common mistake students make on "${cHeading}"?`,
        options: [
          `Option A: ${trap.slice(0, 85)}`,
          `Option B: Writing neat step-by-step labels`,
          `Option C: Checking constraints before finalizing`,
          `Option D: Following standard notation`
        ],
        correctAnswer: `Option A: ${trap.slice(0, 85)}`,
        correctOptionIndex: 0,
        solution: isHinglish
          ? `Teacher tip: ${mistake?.correction || 'Hamesha lecture me bataye gaye constraints aur notation verify karein.'}`
          : isHindi
          ? `शिक्षक सुझाव: ${mistake?.correction || 'हमेशा मानक नियमों और शर्तों की जांच करें।'}`
          : `Teacher Tip: ${mistake?.correction || 'Always verify the lecture constraints and notation.'}`,
        topicTag: cHeading,
        difficulty: 'Hard'
      });
    }
  }

  return mcqs;
}

/**
 * Normalizes a string for similarity comparison
 */
function normalizeForCompare(str = '') {
  return String(str || '')
    .toLowerCase()
    .replace(/\*\*|`|[*_#]/g, '')
    .replace(/[^a-z0-9\u0900-\u097f\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenOverlapSimilarity(a = '', b = '') {
  const na = normalizeForCompare(a);
  const nb = normalizeForCompare(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  const stop = new Set(['the', 'is', 'are', 'in', 'of', 'and', 'to', 'a', 'an', 'for', 'with', 'ke', 'ki', 'ka', 'ko', 'me', 'hai', 'aur', 'se', 'par', 'this', 'that']);
  const ta = new Set(na.split(' ').filter(w => w.length > 2 && !stop.has(w)));
  const tb = new Set(nb.split(' ').filter(w => w.length > 2 && !stop.has(w)));
  if (ta.size === 0 || tb.size === 0) return na === nb ? 1 : 0;
  let common = 0;
  for (const w of ta) if (tb.has(w)) common++;
  return common / Math.min(ta.size, tb.size);
}

/**
 * Global Anti-Repetition & Deduplication Engine across ALL concepts (not just adjacent ones!)
 */
export function deduplicateAndMergeConcepts(rawConcepts = [], videoTitle = '') {
  if (!Array.isArray(rawConcepts) || rawConcepts.length === 0) return [];

  const cleanVideoTitle = (videoTitle || '').toLowerCase().replace(/[-–|:].*$/, '').trim();
  const normV = cleanVideoTitle.replace(/[^a-z0-9]/g, '');

  const cleaned = rawConcepts.map((c) => {
    let heading = (c.heading || '').trim();
    heading = heading.replace(/^(\d+[\.\:\-]\s*|(part|topic|concept|module|segment)\s*\d+[\.\:\-]?\s*)/i, '').trim();

    const normH = heading.toLowerCase().replace(/[^a-z0-9]/g, '');
    const isMatchingTitle = normH === normV || (normH.length > 6 && normV.length > 6 && normH === normV);

    if (!heading || isMatchingTitle) {
      if (c.subheading && c.subheading.length > 5 && c.subheading.toLowerCase().replace(/[^a-z0-9]/g, '') !== normV) {
        heading = c.subheading.trim();
      } else if (Array.isArray(c.definitions) && c.definitions[0]) {
        heading = c.definitions[0].replace(/^📌\s*/, '').split(/[:\-–]/)[0].slice(0, 60).trim();
      } else if (Array.isArray(c.points) && c.points[0]) {
        heading = c.points[0].replace(/\*\*/g, '').split(/[:\-–]/)[0].slice(0, 60).trim();
      } else {
        heading = 'Core Lecture Concept';
      }
    }

    return { ...c, heading };
  });

  // Merge duplicate or near-duplicate concepts across the ENTIRE array
  const merged = [];
  for (const cur of cleaned) {
    const existingIdx = merged.findIndex(prev => {
      const prevH = prev.heading.toLowerCase().replace(/[^a-z0-9\u0900-\u097f]/g, '');
      const curH = cur.heading.toLowerCase().replace(/[^a-z0-9\u0900-\u097f]/g, '');
      if (prevH && curH && prevH === curH) return true;
      return tokenOverlapSimilarity(prev.heading, cur.heading) >= 0.82;
    });

    if (existingIdx !== -1) {
      const prev = merged[existingIdx];
      prev.points = [...(prev.points || []), ...(cur.points || [])];
      prev.definitions = [...(prev.definitions || []), ...(cur.definitions || [])];
      if (Array.isArray(cur.formulas)) {
        prev.formulas = [...(prev.formulas || []), ...cur.formulas];
      }
      if (cur.solved_example && !prev.solved_example) {
        prev.solved_example = cur.solved_example;
      }
      if (cur.table && !prev.table) {
        prev.table = cur.table;
      }
      if (cur.diagram && isValidRichSvg(cur.diagram.svg_or_mermaid) && !isValidRichSvg(prev.diagram?.svg_or_mermaid)) {
        prev.diagram = cur.diagram;
      }
      if (Array.isArray(cur.teacher_tips)) {
        prev.teacher_tips = [...(prev.teacher_tips || []), ...cur.teacher_tips];
      }
      if (cur.timestamp_end) {
        prev.timestamp_end = cur.timestamp_end;
      }
    } else {
      merged.push({ ...cur });
    }
  }

  // Global point/definition deduplication so NO sentence/idea repeats across concepts or inside a concept
  const globalSeenPoints = [];
  const dedupedConcepts = merged.map((c, idx) => {
    const uniqueDefs = [];
    for (const d of (Array.isArray(c.definitions) ? c.definitions : [])) {
      if (!d || typeof d !== 'string') continue;
      const isDup = uniqueDefs.some(ex => tokenOverlapSimilarity(ex, d) >= 0.82)
        || globalSeenPoints.some(ex => tokenOverlapSimilarity(ex, d) >= 0.88);
      if (!isDup) {
        uniqueDefs.push(d.trim());
        globalSeenPoints.push(d.trim());
      }
    }

    const uniquePoints = [];
    for (const p of (Array.isArray(c.points) ? c.points : [])) {
      if (!p || typeof p !== 'string') continue;
      const trimmed = p.trim();
      if (trimmed.length < 8) continue;
      const dupWithDef = uniqueDefs.some(d => tokenOverlapSimilarity(d, trimmed) >= 0.8);
      const dupWithPoint = uniquePoints.some(ep => tokenOverlapSimilarity(ep, trimmed) >= 0.8)
        || globalSeenPoints.some(gp => tokenOverlapSimilarity(gp, trimmed) >= 0.85);
      if (!dupWithDef && !dupWithPoint) {
        uniquePoints.push(trimmed);
        globalSeenPoints.push(trimmed);
      }
    }

    const uniqueTips = [];
    for (const t of (Array.isArray(c.teacher_tips) ? c.teacher_tips : [])) {
      if (!t || typeof t !== 'string') continue;
      if (!uniqueTips.some(et => tokenOverlapSimilarity(et, t) >= 0.8)) {
        uniqueTips.push(t.trim());
      }
    }

    const uniqueFormulas = [];
    const seenF = new Set();
    for (const f of (Array.isArray(c.formulas) ? c.formulas : [])) {
      if (!f || !f.formula) continue;
      const key = `${(f.name || '').toLowerCase().trim()}_${f.formula.toLowerCase().replace(/\s+/g, '')}`;
      if (!seenF.has(key)) {
        seenF.add(key);
        uniqueFormulas.push(f);
      }
    }

    return {
      ...c,
      heading: `${idx + 1}. ${c.heading.replace(/^\d+[\.\:\-\s]*/, '')}`,
      definitions: uniqueDefs,
      points: uniquePoints,
      teacher_tips: uniqueTips,
      formulas: uniqueFormulas
    };
  });

  return dedupedConcepts;
}

/**
 * Validates, deduplicates, and aligns all note fields with the React UI and PDF exporter schemas.
 */
export function validateAndHealNoteSchema(data, fallbackTitle = 'Lecture Master Notes', language = 'Hinglish', detectedExam = 'Auto-detect') {
  if (!data || typeof data !== 'object') data = {};

  const cleanTitle = (data.title || fallbackTitle).replace(/[-–|:].*$/, '').trim();
  const chapter = data.chapter || cleanTitle || 'Core Concepts';
  const subject = data.subject || 'Academic Subject';
  const targetExam = (data.targetExam && data.targetExam !== 'Auto-detect') ? data.targetExam : (detectedExam !== 'Auto-detect' ? detectedExam : 'Academic Exam');
  const teachingStyle = data.teachingStyle || 'Classroom Blackboard & Derivation';

  const rawConcepts = Array.isArray(data.keyConcepts) ? data.keyConcepts : [];
  const dedupedRaw = deduplicateAndMergeConcepts(rawConcepts, fallbackTitle);

  const concepts = dedupedRaw.map((kc, idx) => {
    let heading = kc.heading || `${idx + 1}. ${chapter}`;

    const points = Array.isArray(kc.points)
      ? kc.points.filter(p => p && typeof p === 'string' && !/governing physical or theoretical boundary conditions/i.test(p))
      : [];

    const definitions = Array.isArray(kc.definitions)
      ? kc.definitions.filter(d => d && typeof d === 'string' && !/establishes the operational relationship/i.test(d))
      : [];

    const teacherTips = Array.isArray(kc.teacher_tips)
      ? kc.teacher_tips.filter(t => t && typeof t === 'string')
      : [];

    // Validate diagram; upgrade trivial or missing diagrams with concept-driven rich SVG
    let diagram = null;
    if (kc.diagram && isValidRichSvg(kc.diagram.svg_or_mermaid)) {
      diagram = {
        ...kc.diagram,
        type: 'svg',
        heading: kc.diagram.heading || heading.replace(/^\d+\.\s*/, ''),
        svg_or_mermaid: sanitizeSvg(kc.diagram.svg_or_mermaid),
        timestamp: kc.diagram.timestamp || kc.timestamp_start || '00:00'
      };
    } else if (kc.diagram && kc.diagram.type === 'mermaid' && kc.diagram.svg_or_mermaid) {
      // Keep valid mermaid if present, but prefer SVG for PDF compatibility
      diagram = generateFallbackDiagram(heading, subject, kc);
      if (diagram) diagram.timestamp = kc.timestamp_start || '00:00';
    } else {
      diagram = generateFallbackDiagram(heading, subject, kc);
      if (diagram) diagram.timestamp = kc.timestamp_start || '00:00';
    }

    // Align solved_example fields for BOTH UI (title, given, toFind, formula, solution, answer) and steps/finalAnswer
    let solvedExample = null;
    const rawEx = kc.solved_example;
    if (rawEx && typeof rawEx === 'object' && !/parameter a = 10/i.test(rawEx.given || '')) {
      const hasSteps = Array.isArray(rawEx.steps) && rawEx.steps.length > 0;
      const hasSolution = typeof rawEx.solution === 'string' && rawEx.solution.trim().length > 0;
      const hasFinal = Boolean(rawEx.finalAnswer || rawEx.answer);

      if (hasSteps || hasSolution || hasFinal) {
        const solutionText = hasSolution
          ? rawEx.solution
          : (hasSteps ? rawEx.steps.map((s, si) => `Step ${si + 1}: ${s}`).join('\n') : '');
        const finalAns = rawEx.finalAnswer || rawEx.answer || '';

        solvedExample = {
          title: rawEx.title || `Solved Example: ${heading.replace(/^\d+\.\s*/, '')}`,
          given: rawEx.given || '',
          toFind: rawEx.toFind || '',
          formula: rawEx.formula || '',
          steps: hasSteps ? rawEx.steps : (hasSolution ? rawEx.solution.split('\n').filter(Boolean) : []),
          solution: solutionText,
          answer: finalAns,
          finalAnswer: finalAns,
          short_trick: rawEx.short_trick || ''
        };
      }
    }

    return {
      timestamp_start: kc.timestamp_start || formatTime(idx * 300),
      timestamp_end: kc.timestamp_end || formatTime((idx + 1) * 300),
      heading,
      subheading: kc.subheading || '',
      points,
      definitions,
      formulas: kc.formulas || [],
      teacher_tips: teacherTips,
      common_mistake: kc.common_mistake && kc.common_mistake.mistake ? kc.common_mistake : null,
      solved_example: solvedExample,
      diagram,
      table: (kc.table && Array.isArray(kc.table.headers) && kc.table.headers.length > 0) ? kc.table : null
    };
  });

  // Deduplicate global formulas strictly taught in the lecture
  const rawFormulas = [
    ...(Array.isArray(data.formulas) ? data.formulas : []),
    ...concepts.flatMap(c => c.formulas || [])
  ];
  const formulas = [];
  const seenFormulaKeys = new Set();
  for (const f of rawFormulas) {
    if (!f || !f.name || !f.formula || /governing formula/i.test(f.name)) continue;
    const key = f.formula.toLowerCase().replace(/\s+/g, '');
    if (!seenFormulaKeys.has(key)) {
      seenFormulaKeys.add(key);
      formulas.push({
        name: f.name,
        formula: f.formula,
        variables: f.variables || '',
        units: f.units || '',
        conditions: f.conditions || '',
        whenToUse: f.whenToUse || f.conditions || ''
      });
    }
  }

  // Normalize PYQs so both examName/exam, correctAnswer/answer, solution/explanation exist
  const rawPyqs = Array.isArray(data.importantPYQs) ? data.importantPYQs : [];
  const validPyqs = rawPyqs
    .filter(q => q && q.question && !/which of the following correctly describes the governing behavior of/i.test(q.question))
    .map(q => ({
      examName: q.examName || q.exam || targetExam || 'Exam PYQ',
      exam: q.exam || q.examName || targetExam || 'Exam PYQ',
      year: q.year || 'Exam-pattern based',
      marks: q.marks || '10 Marks',
      question: q.question,
      options: Array.isArray(q.options) && q.options.length >= 2 ? q.options : [],
      correctAnswer: q.correctAnswer || q.answer || '',
      answer: q.answer || q.correctAnswer || '',
      solution: q.solution || q.explanation || '',
      explanation: q.explanation || q.solution || '',
      shortTrick: q.shortTrick || '',
      difficulty: q.difficulty || 'Medium'
    }));
  const hasRealPyqs = validPyqs.length > 0;
  const pyqSourceMessage = hasRealPyqs
    ? 'Verified exam-pattern questions matched with this lecture.'
    : 'No PYQs were generated for this lecture.';

  // Deduplicate quickSummary & shortcuts
  const quickSummary = [];
  for (const s of (Array.isArray(data.quickSummary) ? data.quickSummary : [])) {
    if (s && typeof s === 'string' && !quickSummary.some(ex => tokenOverlapSimilarity(ex, s) >= 0.8)) {
      quickSummary.push(s.trim());
    }
  }

  const shortcutsAndTricks = [];
  for (const t of (Array.isArray(data.shortcutsAndTricks) ? data.shortcutsAndTricks : [])) {
    if (t && typeof t === 'string' && !shortcutsAndTricks.some(ex => tokenOverlapSimilarity(ex, t) >= 0.8)) {
      shortcutsAndTricks.push(t.trim());
    }
  }

  const rawMindMap = Array.isArray(data.mindMapNodes) ? data.mindMapNodes : [];
  const mindMapNodes = rawMindMap.length >= 4 ? rawMindMap : [
    ...concepts.slice(0, 8).map(c => `${chapter} -> ${c.heading.replace(/^\d+\.\s*/, '')}`)
  ];

  // Validate Top 20 Practice MCQs
  const rawMCQs = Array.isArray(data.practiceMCQs) ? data.practiceMCQs : [];
  let practiceMCQs = rawMCQs.map((q, qIdx) => {
    const opts = Array.isArray(q.options) && q.options.length >= 4
      ? q.options.slice(0, 4)
      : ['Option A', 'Option B', 'Option C', 'Option D'];

    let corrIdx = typeof q.correctOptionIndex === 'number' && q.correctOptionIndex >= 0 && q.correctOptionIndex <= 3
      ? q.correctOptionIndex
      : (typeof q.correctAnswer === 'string' && q.correctAnswer.match(/[A-D]/i)
          ? ['a', 'b', 'c', 'd'].indexOf(q.correctAnswer.match(/[A-D]/i)[0].toLowerCase())
          : 0);
    if (corrIdx < 0 || corrIdx > 3) corrIdx = 0;

    return {
      id: q.id || qIdx + 1,
      question: q.question || `Practice Question ${qIdx + 1} on ${chapter}`,
      options: opts,
      correctAnswer: q.correctAnswer || opts[corrIdx] || 'Option A',
      correctOptionIndex: corrIdx,
      solution: q.solution || 'Detailed step-by-step solution verified with lecture concepts.',
      topicTag: q.topicTag || chapter,
      difficulty: q.difficulty || (qIdx < 5 ? 'Easy' : qIdx < 15 ? 'Medium' : 'Hard')
    };
  });

  if (practiceMCQs.length < 20) {
    const fallbackMCQs = createFallbackTop20MCQs(chapter, subject, targetExam, concepts, language);
    practiceMCQs = [...practiceMCQs, ...fallbackMCQs.slice(practiceMCQs.length, 20)];
  }

  return {
    noteVersion: 2,
    title: data.title || fallbackTitle,
    chapter,
    subject,
    targetExam,
    teachingStyle,
    detectedLanguage: data.detectedLanguage || language,
    estReadTime: data.estReadTime || `${Math.max(8, concepts.length * 3)} mins read`,
    overview: data.overview || `Detailed classroom copy notes synthesized from lecture transcript for ${chapter}.`,
    cueColumn: Array.isArray(data.cueColumn) ? data.cueColumn : [],
    quickSummary,
    keyConcepts: concepts,
    formulas,
    importantPYQs: validPyqs,
    practiceMCQs: practiceMCQs.slice(0, 20),
    pyqSourceMessage,
    hasRealPyqs,
    mindMapNodes,
    shortcutsAndTricks,
    commonMistakes: Array.isArray(data.commonMistakes) ? data.commonMistakes : [],
    transcriptAvailable: data.transcriptAvailable !== false
  };
}

function getLanguageInstruction(language = 'Hinglish') {
  const norm = (language || 'Hinglish').toLowerCase();
  if (norm === 'hindi') {
    return 'Write ENTIRELY in clear, natural Hindi (Devanagari script) with standard English technical terms in brackets where helpful.';
  }
  if (norm === 'english') {
    return 'Write ENTIRELY in crystal-clear, academic English.';
  }
  return 'Write in natural, conversational Hinglish (clear English technical terms mixed with natural Hindi explanations in Roman/Latin script, exactly how top Indian educators teach).';
}

function buildFullTimestampedTranscript(items = [], chunks = [], fullText = '') {
  if (Array.isArray(items) && items.length > 0) {
    let out = '';
    let lastMarker = -999;
    for (const it of items) {
      const sec = it.offsetSec !== undefined ? it.offsetSec : (it.offset > 10000 ? it.offset / 1000 : it.offset || 0);
      if (sec - lastMarker >= 30) {
        out += `\n[${formatTime(sec)}] `;
        lastMarker = sec;
      }
      out += `${it.text} `;
    }
    return out.trim().slice(0, 320000);
  }
  if (Array.isArray(chunks) && chunks.length > 0) {
    return chunks.map(c => `[${c.startTime} - ${c.endTime}] ${c.text}`).join('\n\n').slice(0, 320000);
  }
  return (fullText || '').slice(0, 320000);
}

function sliceTranscriptWindow(items = [], chunks = [], startSec = 0, endSec = 600) {
  const padStart = Math.max(0, startSec - 10);
  const padEnd = endSec + 15;

  if (Array.isArray(items) && items.length > 0) {
    const filtered = items.filter(it => {
      const sec = it.offsetSec !== undefined ? it.offsetSec : (it.offset > 10000 ? it.offset / 1000 : it.offset || 0);
      return sec >= padStart && sec <= padEnd;
    });
    if (filtered.length > 0) {
      return buildFullTimestampedTranscript(filtered, [], '');
    }
  }

  if (Array.isArray(chunks) && chunks.length > 0) {
    const overlapping = chunks.filter(c => (c.endSec || 999999) >= padStart && (c.startSec || 0) <= padEnd);
    if (overlapping.length > 0) {
      return overlapping.map(c => `[${c.startTime} - ${c.endTime}] ${c.text}`).join('\n\n');
    }
  }
  return '';
}

function parseTimeToSec(t) {
  if (!t || typeof t !== 'string') return 0;
  const p = t.trim().split(':').map(Number);
  if (p.length === 3 && !p.some(isNaN)) return p[0] * 3600 + p[1] * 60 + p[2];
  if (p.length === 2 && !p.some(isNaN)) return p[0] * 60 + p[1];
  return 0;
}

/**
 * Stage 1: Lecture Blueprint & Chronological Topic Outline
 * Plans exact, non-overlapping topics from 00:00 to the end of the video so Stage 2 never repeats anything.
 */
async function generateLectureBlueprint(fullTranscript, videoTitle, language, selectedExam, videoDetails, totalDurationSec) {
  const langInstruction = getLanguageInstruction(language);
  const durationMin = Math.max(1, Math.round(totalDurationSec / 60));
  const endTimeStr = formatTime(totalDurationSec);

  let minTopics = 4;
  let maxTopics = 7;
  if (durationMin >= 55) {
    minTopics = 10;
    maxTopics = 15;
  } else if (durationMin >= 22) {
    minTopics = 6;
    maxTopics = 10;
  }

  const chapterHint = Array.isArray(videoDetails.chapterTimestamps) && videoDetails.chapterTimestamps.length >= 2
    ? `\nVIDEO CHAPTER TIMESTAMPS FROM EDUCATOR:\n${videoDetails.chapterTimestamps.map(c => `- [${c.time}] ${c.title}`).join('\n')}\n`
    : '';

  const prompt = `You are a meticulous academic note-architect. Read the ENTIRE lecture transcript below and create a strictly chronological, non-overlapping topic outline that mirrors the exact lecture flow from 00:00 to ${endTimeStr}.

Lecture Title: "${videoTitle}"
Educator: "${videoDetails.author || 'Educator'}"
Target Exam: ${selectedExam}
Total Duration: ${durationMin} minutes (00:00 to ${endTimeStr})
Language: ${langInstruction}
${chapterHint}
FULL LECTURE TRANSCRIPT:
"""
${fullTranscript}
"""

STRICT BLUEPRINT RULES:
1. 100% LECTURE FIDELITY: Include ONLY topics actually taught by the teacher in this transcript. Do NOT invent outside topics.
2. ZERO REPETITION & DISJOINT TIMESTAMPS: Divide the timeline from 00:00 to ${endTimeStr} into ${minTopics} to ${maxTopics} distinct, non-overlapping chronological topics. Every topic must have a unique, specific academic heading (NEVER repeat the video title or write generic headings like "Part 1" or "Introduction continued").
3. FULL TIMELINE COVERAGE: Cover the beginning, middle, AND end of the lecture proportionally up to ${endTimeStr}.
4. Also write a rich 3-paragraph "overview", 5-7 distinct "quickSummary" takeaways, 4-5 "cueColumn" revision questions, and a hierarchical "mindMapNodes" array (14-24 items using "Parent -> Child" format).

Return STRICT JSON ONLY:
{
  "chapter": "Specific Chapter/Topic Name",
  "subject": "Academic Subject Name",
  "targetExam": "${selectedExam === 'Auto-detect' ? 'Detected Target Exam' : selectedExam}",
  "teachingStyle": "Detected Teaching Style",
  "overview": "Detailed 3-paragraph summary of what the teacher actually taught from start to finish...",
  "quickSummary": ["Distinct takeaway 1", "Distinct takeaway 2", "Distinct takeaway 3", "Distinct takeaway 4", "Distinct takeaway 5"],
  "cueColumn": ["Sharp revision question 1?", "Sharp revision question 2?", "Sharp revision question 3?"],
  "mindMapNodes": ["Chapter -> Topic 1", "Topic 1 -> Subtopic A"],
  "topics": [
    {
      "heading": "Exact specific topic name taught here",
      "subheading": "What specific sub-concepts, derivations, or examples are taught",
      "startTime": "00:00",
      "endTime": "06:30",
      "diagramType": "flowchart / block diagram / tree / graph / architecture / circuit / FBD / table-visual",
      "diagramPlan": "Exact elements and labels to draw for this topic"
    }
  ]
}`;

  const raw = await executeGeminiPrompt(prompt, null, true, { temperature: 0.25, maxOutputTokens: 16384 });
  const parsed = cleanAndParseJSON(raw);
  if (!parsed || !Array.isArray(parsed.topics) || parsed.topics.length === 0) {
    throw new Error('Blueprint pass returned empty topics.');
  }
  return parsed;
}

/**
 * Stage 2: Deep Section-by-Section Synthesis for 2-3 topics at a time.
 * Because each call only handles 2-3 topics and receives the exact transcript slice,
 * it produces deeply detailed notes, exact lecture examples, and rich custom SVGs without truncation or repetition.
 */
async function synthesizeTopicGroup({
  groupTopics,
  allTopicHeadings,
  transcriptSlice,
  videoTitle,
  language,
  selectedExam,
  videoDetails
}) {
  const langInstruction = getLanguageInstruction(language);

  const topicsSpec = groupTopics.map((t, i) => `
Topic ${i + 1}:
- Heading: "${t.heading}"
- Subheading: "${t.subheading || ''}"
- Time Window: [${t.startTime} to ${t.endTime}]
- Planned Diagram Type: ${t.diagramType || 'Concept Diagram'} (${t.diagramPlan || t.heading})`).join('\n');

  const prompt = `You are an elite university topper & professor writing EXHAUSTIVE, CRYSTAL-CLEAR, HANDWRITTEN-STYLE CLASSROOM COPY NOTES for ONLY the assigned topics below.

Lecture Title: "${videoTitle}"
Educator: "${videoDetails.author || 'Educator'}"
Target Exam: ${selectedExam}
Language Requirement: ${langInstruction}

FULL LECTURE OUTLINE (For context ONLY — DO NOT cover topics outside your assigned list):
${allTopicHeadings.map((h, i) => `${i + 1}. ${h}`).join('\n')}

YOUR ASSIGNED TOPICS FOR THIS CALL (Generate detailed notes ONLY for these ${groupTopics.length} topics):
${topicsSpec}

EXACT TRANSCRIPT SEGMENT FOR THESE TOPICS:
"""
${transcriptSlice}
"""

CRITICAL QUALITY & FIDELITY RULES:
1. STRICT LECTURE GROUNDING ("Jo lecture me ho same to same vaise notes"):
   - Capture EVERY concept, definition, intuition, reasoning ("WHY"), derivation step, analogy, numerical, or code example that the educator ACTUALLY spoke or demonstrated in this transcript segment.
   - Use the educator's exact examples, numbers, variables, and terminology. Do NOT invent outside theories or unrelated textbook fluff.
2. DEEP & EXHAUSTIVE DETAIL:
   - "definitions": 1 to 3 crisp formal definitions actually dictated/explained by the teacher.
   - "points": 7 to 12 rich, thorough, step-by-step bullet points per topic. Explain HOW and WHY each step works, bold (**term**) key technical terms, and include concrete examples from the lecture.
   - Write mathematical expressions cleanly in natural readable form (e.g., F = m * a, T(n) = 2*T(n/2) + O(n), a^2 + b^2 = c^2). Avoid broken raw LaTeX backslashes unless simple.
3. ZERO REPETITION:
   - NEVER repeat a definition verbatim inside "points".
   - NEVER repeat the same point or idea twice in different words.
   - NEVER write content belonging to the other topics in the outline.
4. FORMULAS & SOLVED EXAMPLES (STRICTLY FROM LECTURE):
   - "formulas": Include ONLY formulas/equations actually derived or stated in this segment (set [] if purely conceptual/descriptive).
   - "solved_example": Include ONLY if the teacher actually solved a numerical, derivation, or code trace in this segment, using the exact problem & values from the lecture (set null if none). Must include title, given, toFind, formula, steps (array), solution (full text), and finalAnswer.
   - "table": Include a comparison/truth/complexity table { title, headers, rows } whenever the teacher compares items or tabulates values; otherwise null.
5. DETAILED, CUSTOM, TOPIC-SPECIFIC SVG DIAGRAM (MANDATORY FOR EVERY TOPIC):
   - Generate a genuine, rich, self-contained SVG (<svg viewBox="0 0 600 260" xmlns="http://www.w3.org/2000/svg">...</svg>) illustrating what the teacher drew or explained for THIS specific topic (e.g., system block diagram with arrows, flowchart with decision nodes, tree/graph nodes, memory blocks, circuit, axes/plot, FBD forces, Venn diagram, state machine, etc.).
   - MUST contain at least 5 distinct shapes (rect, circle, line, path, polygon) and clear non-overlapping <text> labels (font-size 10-13, positioned cleanly inside boxes or beside arrows, >= 16px margin).
   - Use colors: Blue (#2563EB), Green (#10B981), Red (#EF4444), Amber (#F59E0B), Dark Slate (#0F172A), soft transparent fills (rgba(37,99,235,0.10)).
   - NEVER draw a lazy single-box placeholder!

Return STRICT JSON ONLY:
{
  "concepts": [
    {
      "timestamp_start": "00:00",
      "timestamp_end": "06:30",
      "heading": "Exact assigned heading",
      "subheading": "Specific focus",
      "definitions": ["Exact formal definition from lecture..."],
      "points": [
        "Detailed point 1...",
        "Detailed point 2...",
        "Detailed point 3...",
        "Detailed point 4...",
        "Detailed point 5...",
        "Detailed point 6...",
        "Detailed point 7..."
      ],
      "formulas": [
        { "name": "Formula Name", "formula": "clean formula", "variables": "meaning", "units": "units", "conditions": "when used" }
      ],
      "solved_example": null,
      "table": null,
      "diagram": {
        "heading": "Specific Diagram Title",
        "description": "2-line explanation of how this diagram works and how to draw it in exams",
        "type": "svg",
        "labels": ["Label 1", "Label 2", "Label 3"],
        "svg_or_mermaid": "<svg viewBox=\\"0 0 600 260\\" xmlns=\\"http://www.w3.org/2000/svg\\">...</svg>",
        "timestamp": "00:00"
      },
      "teacher_tips": ["Exam tip or memory hook mentioned by teacher"],
      "common_mistake": {
        "mistake": "Common mistake to avoid on this topic",
        "whyWrong": "Why marks are lost",
        "correction": "Correct approach"
      }
    }
  ]
}`;

  const raw = await executeGeminiPrompt(prompt, null, true, { temperature: 0.3, maxOutputTokens: 24576 });
  const parsed = cleanAndParseJSON(raw);
  if (parsed && Array.isArray(parsed.concepts) && parsed.concepts.length > 0) {
    return parsed.concepts;
  }
  if (parsed && parsed.heading) {
    return [parsed];
  }
  throw new Error('Topic group synthesis returned empty concepts.');
}

/**
 * Repairs any concepts whose SVG diagram was missing or too trivial by asking Gemini in a single batch call.
 */
async function upgradeTrivialDiagrams(concepts = [], subject = 'General') {
  const needsUpgrade = [];
  concepts.forEach((c, idx) => {
    if (!c.diagram || !isValidRichSvg(c.diagram.svg_or_mermaid)) {
      needsUpgrade.push({ idx, concept: c });
    }
  });

  if (needsUpgrade.length === 0) return concepts;

  try {
    const batchPrompt = `Generate detailed, clean, self-contained SVG diagrams (viewBox="0 0 600 260") for these ${needsUpgrade.length} lecture concepts (${subject}).
Each SVG must have >= 6 graphical elements (boxes, circles, arrows with <marker>, lines, labels) with ZERO overlapping text and clear visual structure matching the exact topic.

Topics:
${needsUpgrade.map(item => `ID ${item.idx}: "${item.concept.heading}" — Key points: ${(item.concept.points || []).slice(0, 3).join('; ')}`).join('\n')}

Return STRICT JSON ONLY:
{
  "diagrams": [
    {
      "id": 0,
      "heading": "Diagram Title",
      "description": "What the diagram shows",
      "svg": "<svg viewBox=\\"0 0 600 260\\" xmlns=\\"http://www.w3.org/2000/svg\\">...</svg>"
    }
  ]
}`;

    const raw = await executeGeminiPrompt(batchPrompt, null, true, { temperature: 0.25, maxOutputTokens: 16384 });
    const parsed = cleanAndParseJSON(raw);
    if (parsed && Array.isArray(parsed.diagrams)) {
      for (const d of parsed.diagrams) {
        const target = concepts[d.id];
        if (target && isValidRichSvg(d.svg)) {
          target.diagram = {
            heading: d.heading || target.heading,
            description: d.description || `Diagram illustrating ${target.heading}`,
            type: 'svg',
            labels: target.diagram?.labels || [],
            svg_or_mermaid: sanitizeSvg(d.svg),
            timestamp: target.timestamp_start || '00:00'
          };
        }
      }
    }
  } catch (err) {
    console.warn('[OmniStudy AI] Diagram upgrade pass skipped:', err.message);
  }

  return concepts;
}

/**
 * Generates comprehensive handwritten student-copy notes using Gemini.
 * Uses the 2-stage Blueprint + Batched Section Synthesis pipeline for full-duration fidelity,
 * deep classroom explanations, zero repetition, and rich custom diagrams.
 */
export const generateNotesFromTranscript = async (
  transcriptInput,
  videoTitle,
  language = 'Hinglish',
  selectedExam = 'Auto-detect',
  hasTranscriptFlag = true,
  videoDetails = {}
) => {
  let chunks = [];
  let items = [];
  let fullText = '';
  let hasTranscript = hasTranscriptFlag;

  if (transcriptInput && typeof transcriptInput === 'object') {
    chunks = Array.isArray(transcriptInput.chunks) ? transcriptInput.chunks : [];
    items = Array.isArray(transcriptInput.items) ? transcriptInput.items : [];
    fullText = transcriptInput.text || '';
    if (typeof transcriptInput.hasTranscript === 'boolean') {
      hasTranscript = transcriptInput.hasTranscript;
    }
  } else if (typeof transcriptInput === 'string') {
    fullText = transcriptInput;
  }

  const totalDurationSec = videoDetails.durationSec
    || (items.length > 0 ? Math.ceil(items[items.length - 1].offsetSec || 1800) : 0)
    || (chunks.length > 0 ? Math.ceil(chunks[chunks.length - 1].endSec || 1800) : 1800);

  // ── PATH A: Full Transcript Available -> 2-Stage Chronological Deep Synthesis ──
  if (hasTranscript && (items.length > 0 || fullText.length > 250)) {
    const fullTimestamped = buildFullTimestampedTranscript(items, chunks, fullText);
    console.log(`[OmniStudy AI] 📚 Stage 1: Building chronological blueprint for "${videoTitle}" (${Math.round(totalDurationSec / 60)} mins, ${fullTimestamped.length} chars)...`);

    const blueprint = await generateLectureBlueprint(
      fullTimestamped,
      videoTitle,
      language,
      selectedExam,
      videoDetails,
      totalDurationSec
    );

    const plannedTopics = blueprint.topics.map((t, idx) => {
      const startSec = parseTimeToSec(t.startTime || '00:00');
      const nextTopic = blueprint.topics[idx + 1];
      let endSec = t.endTime ? parseTimeToSec(t.endTime) : (nextTopic ? parseTimeToSec(nextTopic.startTime) : totalDurationSec);
      if (endSec <= startSec) endSec = Math.min(totalDurationSec, startSec + 300);
      return {
        ...t,
        startSec,
        endSec,
        startTime: t.startTime || formatTime(startSec),
        endTime: t.endTime || formatTime(endSec)
      };
    });

    const allTopicHeadings = plannedTopics.map(t => `${t.heading} [${t.startTime}-${t.endTime}]`);
    console.log(`[OmniStudy AI] ✍️ Stage 2: Synthesizing ${plannedTopics.length} non-overlapping topics in detail...`);

    // Group into batches of 2-3 topics per Gemini call
    const groupSize = plannedTopics.length <= 6 ? 2 : 3;
    const groups = [];
    for (let i = 0; i < plannedTopics.length; i += groupSize) {
      groups.push(plannedTopics.slice(i, i + groupSize));
    }

    const extractedConcepts = [];
    const concurrency = 2;

    for (let g = 0; g < groups.length; g += concurrency) {
      const batch = groups.slice(g, g + concurrency);
      const batchResults = await Promise.all(batch.map(async (groupTopics) => {
        const minStart = Math.min(...groupTopics.map(t => t.startSec));
        const maxEnd = Math.max(...groupTopics.map(t => t.endSec));
        let slice = sliceTranscriptWindow(items, chunks, minStart, maxEnd);
        if (!slice || slice.length < 80) {
          slice = fullTimestamped.slice(0, 35000);
        }

        try {
          return await synthesizeTopicGroup({
            groupTopics,
            allTopicHeadings,
            transcriptSlice: slice,
            videoTitle,
            language,
            selectedExam,
            videoDetails
          });
        } catch (groupErr) {
          console.warn(`[OmniStudy AI] Group synthesis retry individually (${groupErr.message})`);
          const fallbackOut = [];
          for (const singleTopic of groupTopics) {
            const singleSlice = sliceTranscriptWindow(items, chunks, singleTopic.startSec, singleTopic.endSec) || slice;
            try {
              const res = await synthesizeTopicGroup({
                groupTopics: [singleTopic],
                allTopicHeadings,
                transcriptSlice: singleSlice,
                videoTitle,
                language,
                selectedExam,
                videoDetails
              });
              fallbackOut.push(...res);
            } catch (singleErr) {
              console.warn(`[OmniStudy AI] Single topic synthesis failed for "${singleTopic.heading}": ${singleErr.message}`);
            }
          }
          return fallbackOut;
        }
      }));

      for (const r of batchResults) {
        if (Array.isArray(r)) extractedConcepts.push(...r);
      }

      if (g + concurrency < groups.length) {
        await new Promise(r => setTimeout(r, 600));
      }
    }

    if (extractedConcepts.length === 0) {
      throw new Error('Could not synthesize detailed concepts from the lecture transcript.');
    }

    // Upgrade any missing/trivial SVG diagrams
    const upgradedConcepts = await upgradeTrivialDiagrams(extractedConcepts, blueprint.subject || selectedExam);

    const detectedChapter = blueprint.chapter || videoTitle.replace(/[-–|:].*$/, '').trim();
    const detectedExam = blueprint.targetExam || selectedExam;

    // Run PYQs and Top 20 MCQs in parallel to keep generation fast
    console.log(`[OmniStudy AI] 🎯 Stage 3: Generating PYQs & Top 20 Practice MCQs for "${detectedChapter}"...`);
    const [pyqRes, mcqRes] = await Promise.allSettled([
      searchExamPYQs(detectedChapter, detectedExam, language),
      generateTop20MCQs(detectedChapter, blueprint.subject, detectedExam, upgradedConcepts, language)
    ]);

    let topPYQs = [];
    if (pyqRes.status === 'fulfilled' && Array.isArray(pyqRes.value?.pyqs)) {
      topPYQs = pyqRes.value.pyqs.slice(0, 8);
    }

    let top20MCQs = [];
    if (mcqRes.status === 'fulfilled' && Array.isArray(mcqRes.value)) {
      top20MCQs = mcqRes.value;
    } else {
      top20MCQs = createFallbackTop20MCQs(detectedChapter, blueprint.subject, detectedExam, upgradedConcepts, language);
    }

    const assembledNote = {
      title: videoTitle,
      chapter: detectedChapter,
      subject: blueprint.subject || 'Academic Subject',
      targetExam: detectedExam,
      teachingStyle: blueprint.teachingStyle || 'Classroom Blackboard & Derivations',
      detectedLanguage: language,
      estReadTime: `${Math.max(10, upgradedConcepts.length * 3)} mins read`,
      overview: blueprint.overview,
      cueColumn: blueprint.cueColumn || [],
      quickSummary: blueprint.quickSummary || [],
      keyConcepts: upgradedConcepts,
      formulas: upgradedConcepts.flatMap(c => c.formulas || []),
      importantPYQs: topPYQs,
      practiceMCQs: top20MCQs,
      mindMapNodes: blueprint.mindMapNodes || [],
      shortcutsAndTricks: upgradedConcepts.flatMap(c => c.teacher_tips || []).slice(0, 8),
      commonMistakes: upgradedConcepts.map(c => c.common_mistake).filter(Boolean).slice(0, 6),
      transcriptAvailable: true
    };

    const healed = validateAndHealNoteSchema(assembledNote, videoTitle, language, selectedExam);
    return verifyNotesGroundedness(healed, upgradedConcepts, fullText);
  }

  // ── PATH B: No Subtitles Available (Fallback using Chapters + Metadata without repetition) ──
  console.log(`[OmniStudy AI] ⚠️ No captions found for "${videoTitle}". Generating structured notes from video chapters & description...`);
  const langInstruction = getLanguageInstruction(language);
  const chapterListText = Array.isArray(videoDetails.chapterTimestamps) && videoDetails.chapterTimestamps.length >= 2
    ? `TEACHER CHAPTERS FROM VIDEO:\n${videoDetails.chapterTimestamps.map(c => `- [${c.time}] ${c.title}`).join('\n')}`
    : '';

  const noCaptionPrompt = `You are an expert academic professor. YouTube captions were disabled/unavailable for this video, so create clean, well-structured, non-repetitive study notes strictly based on the lecture's title, chapters, and description.

Lecture Title: "${videoTitle}"
Educator: "${videoDetails.author || 'Educator'}"
Target Exam: ${selectedExam}
Duration: ${Math.round(totalDurationSec / 60)} minutes
Language: ${langInstruction}
${chapterListText}
Description:
"${(videoDetails.description || '').slice(0, 6000)}"

RULES:
1. Create 5 to 8 distinct, non-overlapping concepts covering the topic/chapters logically.
2. NEVER repeat the same topic or bullet point.
3. For each concept include definitions, 6-8 detailed points, relevant formulas (if mathematical/scientific), teacher tips, common_mistake, and a detailed custom SVG diagram (<svg viewBox="0 0 600 260" xmlns="http://www.w3.org/2000/svg">...</svg> with >= 5 shapes and >= 3 labels).
4. Also include overview, quickSummary, formulas, importantPYQs (5 questions), and mindMapNodes.

Return STRICT JSON ONLY matching the note schema:
{
  "chapter": "Chapter Name",
  "subject": "Subject",
  "targetExam": "${selectedExam}",
  "teachingStyle": "Conceptual & Exam-Oriented",
  "overview": "Detailed overview...",
  "quickSummary": ["Takeaway 1", "Takeaway 2", "Takeaway 3", "Takeaway 4"],
  "cueColumn": ["Question 1?", "Question 2?"],
  "keyConcepts": [
    {
      "heading": "1. Specific Topic",
      "subheading": "Focus area",
      "timestamp_start": "00:00",
      "timestamp_end": "08:00",
      "definitions": ["Definition..."],
      "points": ["Point 1...", "Point 2...", "Point 3...", "Point 4...", "Point 5...", "Point 6..."],
      "formulas": [],
      "solved_example": null,
      "table": null,
      "diagram": {
        "heading": "Diagram Title",
        "description": "What this diagram shows",
        "type": "svg",
        "svg_or_mermaid": "<svg viewBox=\\"0 0 600 260\\" xmlns=\\"http://www.w3.org/2000/svg\\">...</svg>"
      },
      "teacher_tips": ["Exam tip..."],
      "common_mistake": { "mistake": "...", "whyWrong": "...", "correction": "..." }
    }
  ],
  "formulas": [],
  "importantPYQs": [],
  "mindMapNodes": ["Chapter -> Topic 1", "Chapter -> Topic 2"],
  "shortcutsAndTricks": [],
  "commonMistakes": []
}`;

  const rawNoCap = await executeGeminiPrompt(noCaptionPrompt, null, true, { temperature: 0.35, maxOutputTokens: 24576 });
  const parsedNoCap = cleanAndParseJSON(rawNoCap);
  parsedNoCap.transcriptAvailable = false;
  if (parsedNoCap.overview && !parsedNoCap.overview.includes('captions')) {
    parsedNoCap.overview = `[Note: YouTube captions/subtitles were unavailable for this video, so these notes were structured from the lecture title, chapters, and description.]\n\n${parsedNoCap.overview}`;
  }
  const healedNoCap = validateAndHealNoteSchema(parsedNoCap, videoTitle, language, selectedExam);
  return verifyNotesGroundedness(healedNoCap, healedNoCap.keyConcepts, fullText);
};

function verifyNotesGroundedness(note, extractedChunks, fullText) {
  if (!note || !Array.isArray(note.keyConcepts)) return note;
  note.keyConcepts = note.keyConcepts.map(kc => {
    if (Array.isArray(kc.points)) {
      kc.points = kc.points.filter(p => {
        if (!p || typeof p !== 'string') return false;
        if (/governing physical or theoretical boundary conditions/i.test(p)) return false;
        if (/physical significance and practical applications/i.test(p)) return false;
        return true;
      });
    }
    return kc;
  });
  return note;
}

/**
 * Solves student doubts with step-by-step explanations and image support.
 */
export const solveStudentDoubt = async (
  question,
  videoContext = null,
  language = 'Hinglish',
  imageBase64 = null,
  imageMimeType = 'image/jpeg'
) => {
  const normLang = (language || 'Hinglish').toLowerCase();
  let langInstruction = '';
  if (normLang.includes('hindi')) {
    langInstruction = 'CRITICAL LANGUAGE RULE: You MUST write your ENTIRE explanation in HINDI using Devanagari script (शुद्ध और सरल हिन्दी). Explain every single point in Hindi. Do NOT write sentences in English.';
  } else if (normLang.includes('eng')) {
    langInstruction = 'CRITICAL LANGUAGE RULE: You MUST write your ENTIRE explanation in clear, academic, student-friendly ENGLISH. Do NOT mix any Hindi words or Devanagari script.';
  } else {
    langInstruction = 'CRITICAL LANGUAGE RULE: You MUST write in natural, engaging HINGLISH (conversational Hindi written in Roman/Latin script + standard English technical terms).';
  }

  let contextStr = '';
  if (videoContext) {
    const title = typeof videoContext === 'string' ? videoContext : videoContext.title;
    const overview = typeof videoContext === 'object' && videoContext.overview ? videoContext.overview : '';
    contextStr = `Current Lecture Topic: "${title}". ${overview ? `Context: ${overview}` : ''}\n`;
  }

  const prompt = `You are OmniStudy AI, an expert, encouraging personal tutor for Indian students.
${contextStr}Student Question: "${question || 'Please analyze this attached problem image and solve it step by step.'}"
Language Style: ${langInstruction}

Provide a direct, crystal-clear, step-by-step explanation:
1. Core intuition / direct answer in simple words.
2. Step-by-step mathematical working or derivation with formulas formatted in clean, natural readable plain text (e.g. F = m * a, v = u + a * t).
3. Any relevant diagram reference or key visual relationship.
4. Practical exam tip / speed trick / common student mistake to avoid.

Keep your tone motivating and academic.`;

  let imagePart = null;
  if (imageBase64) {
    const base64Data = imageBase64.includes(',') ? imageBase64.split(',')[1] : imageBase64;
    imagePart = {
      inlineData: {
        data: base64Data,
        mimeType: imageMimeType || 'image/jpeg'
      }
    };
  }

  return await executeGeminiPrompt(prompt, imagePart, false);
};

/**
 * Generates Top 20 high-yield comprehensive practice MCQs directly tested from the lecture.
 */
export const generateTop20MCQs = async (
  chapter,
  subject = 'General',
  targetExam = 'Academic Exam',
  extractedConcepts = [],
  language = 'Hinglish'
) => {
  const langInstruction = language.toLowerCase() === 'hinglish'
    ? 'Use Hinglish for question explanations, short tricks and options where appropriate, keeping formal technical terms in English.'
    : language.toLowerCase() === 'hindi'
    ? 'Use Hindi (Devanagari script) with technical terms in English in brackets.'
    : 'Use clear, formal academic English.';

  const conceptSummaries = (extractedConcepts || []).slice(0, 14).map((c, idx) =>
    `Concept ${idx + 1}: ${c.heading} [${c.timestamp_start || ''}]. Points: ${(c.points || []).slice(0, 3).join('; ')}`
  ).join('\n');

  const prompt = `You are a chief exam question setter (${targetExam}).
Create a test bank of EXACTLY 20 DISTINCT MULTIPLE CHOICE QUESTIONS (MCQs) grounded strictly in these lecture concepts:
Chapter: "${chapter}"
Subject: "${subject}"
Target Exam: "${targetExam}"
Language: ${langInstruction}

Lecture Concepts:
${conceptSummaries}

DISTRIBUTION:
- Q1-Q5: Easy (Definitions & Core Concepts)
- Q6-Q12: Medium (Mechanisms, Properties & Formulas)
- Q13-Q17: Medium/Hard (Applied Cases & Examples from Lecture)
- Q18-Q20: Hard (Tricky Edge Cases & Common Traps)

Return STRICT JSON ONLY:
{
  "mcqs": [
    {
      "id": 1,
      "question": "Unique question text...",
      "options": ["Option A text", "Option B text", "Option C text", "Option D text"],
      "correctAnswer": "Option A: Option A text",
      "correctOptionIndex": 0,
      "solution": "Step-by-step explanation...",
      "topicTag": "Topic Name",
      "difficulty": "Easy"
    }
  ]
}`;

  try {
    const rawResponse = await executeGeminiPrompt(prompt, null, true, { temperature: 0.35, maxOutputTokens: 16384 });
    const parsed = cleanAndParseJSON(rawResponse);
    if (parsed && Array.isArray(parsed.mcqs) && parsed.mcqs.length >= 10) {
      return parsed.mcqs.slice(0, 20);
    }
  } catch (err) {
    console.warn('[OmniStudy AI] MCQ generation warning, using structured fallback:', err.message);
  }

  return createFallbackTop20MCQs(chapter, subject, targetExam, extractedConcepts, language);
};

/**
 * Searches and curates 6-8 exam PYQs with 4 options, solutions, and short tricks.
 */
export const searchExamPYQs = async (
  topic,
  examOrUniversity = '',
  language = 'Hinglish'
) => {
  const target = examOrUniversity || 'CBSE / University / JEE';
  const langInstruction = language.toLowerCase() === 'hinglish'
    ? 'Use Hinglish for explanations and exam tips, while keeping formulas and question statements formal.'
    : 'Use English for questions, solutions, and explanations.';

  const isAKTU = /aktu|abdul kalam|b\.?tech|semester|university|college/i.test(target) || /aktu|b\.?tech/i.test(topic);
  const examGuidelines = isAKTU
    ? `SPECIAL AKTU B.Tech Exam Instructions:
- Format past questions matching AKTU semester papers (e.g. "AKTU B.Tech 2022-23", "AKTU 2023-24").
- Tag marks: "10 Marks (Section C)", "7 Marks (Section B)", or "2 Marks (Section A)".`
    : `Curate past exam questions matching ${target} papers.`;

  const prompt = `You are a premier Indian exam preparation faculty member and PYQ specialist.
Curate past exam questions and formula cheat sheets for:
Topic: "${topic}"
Target Exam / University: "${target}"
Language instruction: ${langInstruction}

${examGuidelines}

Return STRICT JSON ONLY:
{
  "topic": "${topic}",
  "examOrUniversity": "${target}",
  "formulaSheet": [
    {
      "title": "Formula / Law Name",
      "formula": "Clean natural formula string",
      "explanation": "Brief meaning",
      "examTip": "Shortcut or trap"
    }
  ],
  "pyqs": [
    {
      "examName": "${isAKTU ? 'AKTU B.Tech' : 'Exact Exam Name'}",
      "year": "${isAKTU ? '2022-23' : '2023'}",
      "question": "Question text...",
      "options": ["Option A text", "Option B text", "Option C text", "Option D text"],
      "correctAnswer": "Option B: ...",
      "solution": "Step-by-step model answer...",
      "shortTrick": "Scoring trick...",
      "marks": "${isAKTU ? '10 Marks (Section C)' : '4 Marks'}",
      "frequency": "Repeated in 2021, 2022, 2023",
      "recurrenceYears": [2021, 2022, 2023],
      "probability": 90,
      "difficulty": "Medium"
    }
  ],
  "studyStrategy": "Actionable 2-sentence revision strategy."
}

Include 6 to 8 distinct questions.`;

  const rawResponse = await executeGeminiPrompt(prompt, null, true, { temperature: 0.35, maxOutputTokens: 16384 });
  try {
    return cleanAndParseJSON(rawResponse);
  } catch (err) {
    console.warn('[OmniStudy AI] PYQ parse warning, executing fast repair prompt...', err.message);
    const repairPrompt = `Fix any syntax errors in this text and return STRICT, VALID JSON ONLY with { "pyqs": [...] }:\n\n${rawResponse.slice(0, 10000)}`;
    const repairedRes = await executeGeminiPrompt(repairPrompt, null, true, { temperature: 0.1, maxOutputTokens: 16384 });
    return cleanAndParseJSON(repairedRes);
  }
};

/**
 * Translates an existing study note into Hinglish, Hindi, or English using parallel batches.
 */
export const translateNoteContent = async (note, targetLanguage = 'Hindi') => {
  const normTarget = targetLanguage.toLowerCase().includes('hindi')
    ? 'Hindi'
    : targetLanguage.toLowerCase().includes('eng')
    ? 'English'
    : 'Hinglish';

  const langInstruction = normTarget === 'Hindi'
    ? 'Translate all prose into natural Hindi (Devanagari script). Keep mathematical symbols, equations, code identifiers, and standard technical terms readable.'
    : normTarget === 'English'
    ? 'Translate all prose into crystal-clear academic English suitable for university/competitive exams.'
    : 'Translate all prose into natural, easy Hinglish (conversational Hindi written in Roman script + English technical terms).';

  const metaPayload = {
    title: note.title || '',
    chapter: note.chapter || '',
    subject: note.subject || '',
    targetExam: note.targetExam || '',
    teachingStyle: note.teachingStyle || '',
    overview: note.overview || '',
    cueColumn: note.cueColumn || [],
    quickSummary: note.quickSummary || [],
    formulas: note.formulas || [],
    importantPYQs: note.importantPYQs || [],
    mindMapNodes: note.mindMapNodes || [],
    shortcutsAndTricks: note.shortcutsAndTricks || [],
    commonMistakes: note.commonMistakes || []
  };

  const translateChunkPrompt = (label, data) => `You are an expert bilingual academic translator.
Target Language: ${normTarget}
Rule: ${langInstruction}
- Preserve JSON keys, mathematical formulas/KaTeX notation, numbers, timestamps, and arrays/object shapes verbatim.
- Translate ONLY natural-language text values (headings, definitions, bullet points, derivations, examples, tips, PYQs, table cells).
- Return STRICT VALID JSON ONLY matching the exact structure of the input "${label}".

Input JSON:
${JSON.stringify(data)}`;

  const concepts = Array.isArray(note.keyConcepts) ? note.keyConcepts : [];
  const conceptBatches = [];
  for (let i = 0; i < concepts.length; i += 4) {
    const slice = concepts.slice(i, i + 4).map((c) => ({
      ...c,
      diagram: c.diagram
        ? {
            heading: c.diagram.heading || '',
            description: c.diagram.description || '',
            type: c.diagram.type || 'svg',
            timestamp: c.diagram.timestamp || ''
          }
        : null
    }));
    conceptBatches.push(slice);
  }

  const mcqs = Array.isArray(note.practiceMCQs) ? note.practiceMCQs : [];

  const tasks = [
    executeGeminiPrompt(translateChunkPrompt('metadata', metaPayload), null, true, { temperature: 0.2, maxOutputTokens: 16384 })
      .then((raw) => cleanAndParseJSON(raw)),
    ...conceptBatches.map((batch) =>
      executeGeminiPrompt(translateChunkPrompt('keyConcepts', { keyConcepts: batch }), null, true, { temperature: 0.2, maxOutputTokens: 16384 })
        .then((raw) => {
          const obj = cleanAndParseJSON(raw);
          return Array.isArray(obj) ? obj : (obj.keyConcepts || batch);
        })
    ),
    mcqs.length > 0
      ? executeGeminiPrompt(translateChunkPrompt('practiceMCQs', { practiceMCQs: mcqs }), null, true, { temperature: 0.2, maxOutputTokens: 12288 })
          .then((raw) => {
            const obj = cleanAndParseJSON(raw);
            return Array.isArray(obj) ? obj : (obj.practiceMCQs || mcqs);
          })
          .catch(() => mcqs)
      : Promise.resolve([])
  ];

  const [translatedMeta, ...rest] = await Promise.all(tasks);
  const translatedMcqs = rest.pop() || [];
  const flatConcepts = rest.flat().map((kc, idx) => {
    const orig = concepts[idx];
    if (orig?.diagram?.svg_or_mermaid) {
      return {
        ...kc,
        diagram: {
          ...(kc.diagram || {}),
          ...orig.diagram,
          heading: kc.diagram?.heading || orig.diagram.heading,
          description: kc.diagram?.description || orig.diagram.description
        }
      };
    }
    return kc;
  });

  const combined = {
    ...note,
    ...translatedMeta,
    keyConcepts: flatConcepts.length > 0 ? flatConcepts : concepts,
    practiceMCQs: Array.isArray(translatedMcqs) && translatedMcqs.length > 0 ? translatedMcqs : mcqs
  };

  const healed = validateAndHealNoteSchema(combined, combined.title || note.title, normTarget, note.targetExam);
  return {
    ...healed,
    noteVersion: 2,
    language: normTarget,
    videoId: note.videoId,
    videoUrl: note.videoUrl,
    channelTitle: note.channelTitle,
    isPlaylist: note.isPlaylist,
    isEBook: note.isEBook,
    isPYQPaper: note.isPYQPaper,
    sourceFileName: note.sourceFileName,
    units: note.units,
    totalUnits: note.totalUnits
  };
};

/**
 * Timestamp-based AI Tutor for students watching a YouTube lecture.
 */
export const solveTimestampTutorQuery = async ({
  videoTitle = '',
  timestamp = '00:00',
  transcriptSnippet = '',
  studentDoubt = '',
  language = 'Hinglish'
}) => {
  const normLang = (language || 'Hinglish').toLowerCase();

  let prompt = '';
  if (normLang.includes('hindi')) {
    prompt = `आप एक विशेषज्ञ AI ट्यूटर हैं। छात्र टाइमस्टैम्प [${timestamp || '00:00'}] पर अटका है।
- वीडियो शीर्षक: "${videoTitle || 'यूट्यूब लेक्चर'}"
- टाइमस्टैम्प: [${timestamp || '00:00'}]
- ट्रांसक्रिप्ट: """${transcriptSnippet || '(उपलब्ध नहीं)'}"""
- प्रश्न: "${studentDoubt || 'इस टाइमस्टैम्प पर क्या समझाया जा रहा है, विस्तार से बताएं।'}"

नियम: पूरा उत्तर केवल हिन्दी (देवनागरी) में दें। हर चरण का कारण (WHY) बताएं, सरल गणितीय रूप में सूत्र लिखें, एक उदाहरण दें, और अंत में एक अभ्यास प्रश्न पूछें।`;
  } else if (normLang.includes('eng')) {
    prompt = `You are an expert academic AI tutor helping a student stuck at timestamp [${timestamp || '00:00'}].
- Video Title: "${videoTitle || 'Lecture Video'}"
- Timestamp: [${timestamp || '00:00'}]
- Transcript: """${transcriptSnippet || '(No transcript snippet available)'}"""
- Student Doubt: "${studentDoubt || 'What is being explained at this timestamp? Please explain step-by-step.'}"

Rules: Answer ENTIRELY in clear English. Explain the core idea, the WHY behind every step, give a relatable analogy, and end with a quick check question.`;
  } else {
    prompt = `Tum ek friendly senior AI tutor ho. Ek student lecture me timestamp [${timestamp || '00:00'}] pe stuck ho gaya.
- Video Title: "${videoTitle || 'YouTube Lecture'}"
- Timestamp: [${timestamp || '00:00'}]
- Transcript: """${transcriptSnippet || '(No transcript provided)'}"""
- Student Doubt: "${studentDoubt || 'Is timestamp par kya explain kiya jaa raha hai, detail me samjhao.'}"

Rules: Natural Hinglish me reply do. Har step ka WHY samjhao, formulas clean readable form me likho, ek real-life analogy do, aur end me ek quick check question poochho.`;
  }

  return await executeGeminiPrompt(prompt, null, false);
};

/**
 * Solves an uploaded PYQ Question Paper PDF or Image into detailed, handwritten-copy quality solutions
 * with step-by-step derivations, formulas, exam tips, and custom SVG diagrams.
 */
export const solvePYQPaperFromFile = async ({
  fileBase64,
  fileMimeType = 'application/pdf',
  fileName = 'PYQ_Question_Paper.pdf',
  examOrUniversity = '',
  language = 'auto'
}) => {
  if (!fileBase64 || typeof fileBase64 !== 'string') {
    throw new Error('Uploaded PYQ file data is required.');
  }

  const base64Data = fileBase64.includes(',') ? fileBase64.split(',')[1] : fileBase64;
  const cleanMime = fileMimeType || 'application/pdf';
  const targetExam = examOrUniversity?.trim() || 'Auto-detect from paper header';
  const isAutoLang = !language || /^(auto|same)/i.test(language.trim());

  const langInstruction = isAutoLang
    ? `CRITICAL LANGUAGE MATCHING RULE:
- Detect the exact language in which the questions in this uploaded PDF/image are written.
- If the question paper is in ENGLISH: write 100% of EVERYTHING (title, chapter, overview, quickSummary, headings, definitions, points, solved_example, table, teacher_tips, common_mistake, and diagram labels) in pure, clear academic ENGLISH. Do NOT use any Hindi or Hinglish words!
- If the question paper is in HINDI (Devanagari): write 100% of EVERYTHING in clear Hindi (Devanagari script), keeping standard mathematical symbols/units clear.
- If the question paper is in another language or bilingual: write the solution in the exact same primary language as the questions.`
    : `${getLanguageInstruction(language)} Write ALL sections strictly in this requested language.`;

  const filePart = {
    inlineData: {
      data: base64Data,
      mimeType: cleanMime
    }
  };

  const prompt = `You are a university gold-medalist professor writing COMPLETE, EXHAUSTIVE, EXAM-READY HANDWRITTEN COPY SOLUTIONS for EVERY SINGLE QUESTION in the attached Previous Year Question Paper (${fileName}).

Target Exam / University: ${targetExam}
${langInstruction}

CRITICAL INSTRUCTIONS:
1. READ EVERY PAGE & EVERY QUESTION:
   - Scan all pages of the attached question paper carefully (Section A, B, C, sub-parts (a), (b), OR/choice questions, numericals, derivations, diagrams, MCQs).
   - Do NOT skip questions or summarize multiple questions together. Solve EVERY distinct question found in the paper in order!
2. EXACT QUESTION FIDELITY:
   - For each question, capture its exact question number (e.g. "Q1 (a)", "Q2", "Section B - Q3"), marks (e.g. "2 Marks", "10 Marks"), and exact question statement in "subheading" / "questionText".
   - Set "heading" to "<Question No.> — <Core Topic Name>".
3. TOPPER HANDWRITTEN ANSWER-SHEET DEPTH:
   - Write each solution so a student can copy it directly into their semester/board exam answer sheet and score full marks:
   - "definitions": Formal laws, statements, or core definitions to write at the start of the answer (1-2 crisp items).
   - "points": 6 to 12 detailed, step-by-step solution points explaining the complete theory, derivation, algorithm trace, or proof clearly. Bold (**term**) key keywords that examiners underline.
   - "formulas": Exact equations/formulas used in solving THIS question (clean natural math like F = m * a, AMAT = t_hit + Miss_Rate * t_penalty). Set [] if purely descriptive.
   - "solved_example": If the question involves a numerical calculation, proof, truth table, or code dry-run, put the structured calculation here with "title", "given", "toFind", "formula", "steps" (array), "solution" (complete steps), and "finalAnswer" (boxed answer with units). Otherwise null.
   - "table": If the question asks to differentiate/compare items or needs a truth/comparison table, include { "title": "...", "headers": [...], "rows": [[...]] }; otherwise null.
   - "diagram": Draw a clean, detailed, exam-copy SVG diagram (<svg viewBox="0 0 600 260" xmlns="http://www.w3.org/2000/svg">...</svg>) with >= 5 shapes (rect, circle, line, path, polygon), arrows, and non-overlapping text labels illustrating what the student should draw in the exam copy!
   - "teacher_tips": 1-2 scoring tips (keywords/steps the examiner checks for full marks).
   - "common_mistake": { "mistake": "...", "whyWrong": "...", "correction": "..." }.
4. ZERO REPETITION: Do not duplicate points across questions or repeat definitions verbatim inside points.

Return STRICT JSON ONLY:
{
  "detectedLanguage": "English or Hindi or Hinglish (matching the uploaded paper)",
  "title": "Solved PYQ Paper: ${fileName.replace(/\.[^.]+$/, '')}",
  "chapter": "Paper Title / Subject Name detected from PDF",
  "subject": "Detected Subject",
  "targetExam": "Detected Exam/University & Year",
  "teachingStyle": "Solved PYQ Handwritten Answer Copy",
  "overview": "Comprehensive 2-3 paragraph summary of the question paper pattern, sections, weightage, and key topics covered.",
  "quickSummary": [
    "High-weightage insight 1 from this paper",
    "High-weightage insight 2",
    "High-weightage insight 3"
  ],
  "cueColumn": ["Key question 1", "Key question 2"],
  "keyConcepts": [
    {
      "questionNumber": "Q1(a)",
      "section": "Section A",
      "marks": "2 Marks",
      "questionText": "Exact question text from the PDF...",
      "heading": "Q1(a) — Core Topic Name",
      "subheading": "Exact Question: ...",
      "timestamp_start": "Q1(a)",
      "timestamp_end": "2 Marks",
      "definitions": ["Core formal definition / statement..."],
      "points": [
        "Step 1 of detailed answer...",
        "Step 2...",
        "Step 3...",
        "Step 4...",
        "Step 5...",
        "Step 6..."
      ],
      "formulas": [],
      "solved_example": null,
      "table": null,
      "diagram": {
        "heading": "Exam Diagram Title",
        "description": "Neat labeled diagram to draw in exam answer sheet",
        "type": "svg",
        "labels": ["Label 1", "Label 2"],
        "svg_or_mermaid": "<svg viewBox=\\"0 0 600 260\\" xmlns=\\"http://www.w3.org/2000/svg\\">...</svg>",
        "timestamp": "Q1(a)"
      },
      "teacher_tips": ["Key scoring point examiner checks"],
      "common_mistake": {
        "mistake": "Common mistake in this question",
        "whyWrong": "Why marks get deducted",
        "correction": "Correct way to write it"
      }
    }
  ],
  "formulas": [],
  "mindMapNodes": ["Paper -> Section A", "Paper -> Section B"],
  "shortcutsAndTricks": ["Paper solving strategy 1", "Time management tip 2"],
  "commonMistakes": []
}`;

  console.log(`[OmniStudy AI] 📄 Solving uploaded PYQ paper: "${fileName}" (${cleanMime}) | Language mode: ${language}...`);
  const raw = await executeGeminiPrompt(prompt, filePart, true, { temperature: 0.25, maxOutputTokens: 65536 });
  const parsed = cleanAndParseJSON(raw);

  if (!parsed || !Array.isArray(parsed.keyConcepts) || parsed.keyConcepts.length === 0) {
    throw new Error('Could not extract questions from this PDF/image. Please ensure the file is readable and contains exam questions.');
  }

  const resolvedLang = isAutoLang ? (parsed.detectedLanguage || 'English') : language;

  const qMetaMap = parsed.keyConcepts.map(kc => ({
    questionNumber: kc.questionNumber || '',
    section: kc.section || '',
    marks: kc.marks || '',
    questionText: kc.questionText || kc.subheading || ''
  }));

  parsed.keyConcepts = await upgradeTrivialDiagrams(parsed.keyConcepts, parsed.subject || targetExam);
  const healed = validateAndHealNoteSchema(parsed, `Solved PYQ: ${fileName}`, resolvedLang, parsed.targetExam || targetExam);

  healed.language = resolvedLang;
  healed.detectedLanguage = resolvedLang;
  healed.isPYQPaper = true;
  healed.sourceFileName = fileName;
  healed.keyConcepts = healed.keyConcepts.map((kc, idx) => ({
    ...kc,
    questionNumber: qMetaMap[idx]?.questionNumber || `Q${idx + 1}`,
    section: qMetaMap[idx]?.section || '',
    marks: qMetaMap[idx]?.marks || '',
    questionText: qMetaMap[idx]?.questionText || kc.subheading || kc.heading
  }));

  healed.importantPYQs = healed.keyConcepts.map((kc) => ({
    examName: healed.targetExam || 'University Exam',
    year: fileName.replace(/\.[^.]+$/, ''),
    marks: kc.marks || 'Exam Question',
    question: kc.questionText || kc.heading,
    options: [],
    correctAnswer: kc.solved_example?.finalAnswer || kc.definitions?.[0] || '',
    solution: [...(kc.definitions || []), ...(kc.points || [])].join('\n• '),
    shortTrick: kc.teacher_tips?.[0] || '',
    difficulty: 'Medium'
  }));
  healed.hasRealPyqs = healed.importantPYQs.length > 0;
  healed.pyqSourceMessage = `Solved ${healed.keyConcepts.length} questions directly from uploaded PYQ paper "${fileName}".`;

  console.log(`✓ [OmniStudy AI] Solved ${healed.keyConcepts.length} questions from "${fileName}" (${resolvedLang})!`);
  return healed;
};
