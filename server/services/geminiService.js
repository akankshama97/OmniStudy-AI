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
  'gemini-flash-lite-latest',
  'gemini-flash-latest',
  'gemini-pro-latest'
];

let cachedWorkingModel = null;
const modelDiscoveryCache = new Map();
const deadModelsSet = new Set();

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
 * Reads GEMINI_API_KEY (plus optional GEMINI_API_KEY_2 / comma-separated keys) from server env
 */
export function getApiKeys() {
  loadEnvIfNeeded();
  const rawList = [
    ...(String(process.env.GEMINI_API_KEY || '').split(',')),
    process.env.GEMINI_API_KEY_2 || '',
    process.env.GEMINI_API_KEY_3 || ''
  ]
    .map(k => k.trim())
    .filter(k => !isPlaceholderKey(k));

  const unique = Array.from(new Set(rawList));
  if (unique.length === 0) {
    const err = new Error('Server Gemini API key is not configured in server/.env.local.');
    err.code = 'MISSING_API_KEY';
    err.status = 500;
    throw err;
  }
  return unique;
}

export function getApiKey() {
  return getApiKeys()[0];
}

/**
 * Discover available models for this API key (cached for 10 mins per key),
 * automatically prioritizing evergreen -latest aliases and newest Gemini 3+ Flash models.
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
      .filter(n => /^gemini-(flash|pro|[0-9])/i.test(n) && !/banana|lyria|deep-research|robotics|image|tts|embedding|computer-use|antigravity|argon|live|aqa|gemma|exp/i.test(n));

    const scoreModel = (name) => {
      if (name === 'gemini-flash-lite-latest') return 1000;
      if (/^gemini-3.*flash-lite/i.test(name)) return 950;
      if (/^gemini-3.*flash/i.test(name)) return 900;
      if (name === 'gemini-flash-latest') return 850;
      if (/flash-lite/i.test(name)) return 700;
      if (/flash/i.test(name)) return 600;
      if (name === 'gemini-pro-latest') return 400;
      return 300;
    };

    const sorted = [...new Set([...valid, ...PRO_MODELS])]
      .filter(m => !deadModelsSet.has(m))
      .sort((a, b) => scoreModel(b) - scoreModel(a));

    const finalList = sorted.length ? sorted : PRO_MODELS;
    modelDiscoveryCache.set(cacheId, { models: finalList, ts: Date.now() });
    console.log(`[OmniStudy AI] Prioritizing Gemini models:`, finalList.slice(0, 5));
    return finalList;
  } catch (err) {
    console.warn('[OmniStudy AI] Model discovery warning:', err.message);
    return PRO_MODELS;
  }
}

/**
 * Executes a Gemini prompt over IPv4-enforced axios REST API with automatic
 * model rotation, 404 blacklisting, transient 429/503 retry, and multi-key failover.
 */
export async function executeGeminiPrompt(prompt, imagePart = null, isJson = true, options = {}) {
  const apiKeys = getApiKeys();
  const temperature = typeof options.temperature === 'number' ? options.temperature : 0.35;
  const requestedMaxTokens = typeof options.maxOutputTokens === 'number' ? options.maxOutputTokens : 24576;

  let lastError = null;
  const maxPasses = 2;

  for (let pass = 0; pass < maxPasses; pass++) {
    for (const apiKey of apiKeys) {
      const discovered = await discoverSupportedModels(apiKey);
      const baseQueue = (discovered.length ? discovered : PRO_MODELS).filter(m => !deadModelsSet.has(m));
      const rawQueue = baseQueue.length ? baseQueue : PRO_MODELS;
      const queue = cachedWorkingModel && !deadModelsSet.has(cachedWorkingModel)
        ? [cachedWorkingModel, ...rawQueue.filter(m => m !== cachedWorkingModel)]
        : rawQueue;

      for (const modelName of queue) {
        try {
          console.log(`[OmniStudy AI] Calling Gemini model: ${modelName}...`);
          const parts = [{ text: String(prompt) }];
          if (imagePart) {
            if (imagePart.fileData) {
              parts.push({ fileData: imagePart.fileData });
            } else if (imagePart.inlineData) {
              parts.push({ inlineData: imagePart.inlineData });
            }
          }

          const maxTokens = /2\.5|3\.|4\.|pro-latest|flash-latest|flash-lite-latest/i.test(modelName)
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
              timeout: options.timeout || 120000,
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
            if (apiKeys.length > 1) break; // Try next configured API key
            const authErr = new Error('Invalid or expired Gemini API Key configured on server.');
            authErr.status = 401;
            authErr.code = 'INVALID_API_KEY';
            throw authErr;
          }

          if ([404, 429, 503, 500, 400].includes(status) || /quota|not found|exceeded|recitation|demand|fetch failed|temporary|network|unavailable|timeout|ECONNRESET|ETIMEDOUT|Empty response/i.test(apiMsg)) {
            if (status === 404 || /not found|no longer available/i.test(apiMsg)) {
              deadModelsSet.add(modelName);
            } else if (status === 429 || /quota|exceeded/i.test(apiMsg)) {
              await new Promise(r => setTimeout(r, 1000));
            }
            continue;
          }
          throw wrappedErr;
        }
      }
    }

    if (pass + 1 < maxPasses) {
      const waitMs = 2500 * (pass + 1);
      console.log(`[OmniStudy AI] Retrying all active Gemini models after ${waitMs}ms transient backoff...`);
      await new Promise(r => setTimeout(r, waitMs));
    }
  }

  throw lastError || new Error('No working Gemini model could complete the request.');
}

/**
 * Uploads a large PDF/file once to the Gemini Files API so Stage 1 & all Stage 2 batches
 * can reference fileData.fileUri without re-uploading multi-MB base64 payloads or hitting the 20MB inline limit.
 */
export async function prepareGeminiFilePart(base64Data, mimeType = 'application/pdf', fileName = 'document.pdf') {
  const cleanMime = mimeType || 'application/pdf';
  const rawBase64 = base64Data.includes(',') ? base64Data.split(',')[1] : base64Data;

  // For small payloads (< 2 MB base64), inlineData is immediate and saves an upload round-trip
  if (rawBase64.length < 2_000_000) {
    return { inlineData: { data: rawBase64, mimeType: cleanMime } };
  }

  try {
    const apiKey = getApiKey();
    const fileBuffer = Buffer.from(rawBase64, 'base64');
    const boundary = `----OmniStudyBoundary${Date.now().toString(16)}`;
    const metaPart = Buffer.from(
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n` +
      `${JSON.stringify({ file: { display_name: String(fileName || 'document.pdf').slice(0, 120) } })}\r\n` +
      `--${boundary}\r\nContent-Type: ${cleanMime}\r\n\r\n`
    );
    const endPart = Buffer.from(`\r\n--${boundary}--\r\n`);
    const multipartBody = Buffer.concat([metaPart, fileBuffer, endPart]);

    const uploadRes = await axios.post(
      `https://generativelanguage.googleapis.com/upload/v1beta/files?uploadType=multipart&key=${encodeURIComponent(apiKey)}`,
      multipartBody,
      {
        httpsAgent: ipv4HttpsAgent,
        timeout: 120000,
        maxBodyLength: Infinity,
        maxContentLength: Infinity,
        headers: {
          'Content-Type': `multipart/related; boundary=${boundary}`,
          'X-Goog-Upload-Protocol': 'multipart'
        }
      }
    );

    let fileObj = uploadRes.data?.file || uploadRes.data;
    if (fileObj?.uri) {
      // Wait briefly if Gemini is still processing the uploaded PDF
      const startPoll = Date.now();
      while (fileObj.state === 'PROCESSING' && (Date.now() - startPoll) < 20000) {
        await new Promise(r => setTimeout(r, 1200));
        const checkRes = await axios.get(
          `https://generativelanguage.googleapis.com/v1beta/${fileObj.name}?key=${encodeURIComponent(apiKey)}`,
          { httpsAgent: ipv4HttpsAgent, timeout: 10000 }
        );
        fileObj = checkRes.data || fileObj;
      }

      if (fileObj.state !== 'FAILED') {
        console.log(`✓ [OmniStudy AI] Uploaded "${fileName}" to Gemini Files API (${Math.round(fileBuffer.length / 1024)} KB)`);
        return { fileData: { fileUri: fileObj.uri, mimeType: cleanMime } };
      }
    }
  } catch (uploadErr) {
    console.warn(`[OmniStudy AI] Gemini Files API upload skipped, falling back to inlineData (${uploadErr.message})`);
  }

  return { inlineData: { data: rawBase64, mimeType: cleanMime } };
}

/**
 * Finds the top-level JSON object boundaries without cutting off truncated JSON at an inner '}'.
 */
function sliceTopLevelJsonObject(text) {
  const firstBrace = text.indexOf('{');
  if (firstBrace === -1) return text;

  let depth = 0;
  let inStr = false;
  let esc = false;

  for (let i = firstBrace; i < text.length; i++) {
    const c = text[i];
    if (esc) {
      esc = false;
      continue;
    }
    if (c === '\\' && inStr) {
      esc = true;
      continue;
    }
    if (c === '"') {
      inStr = !inStr;
      continue;
    }
    if (!inStr) {
      if (c === '{') depth++;
      else if (c === '}') {
        depth--;
        if (depth === 0) {
          return text.slice(firstBrace, i + 1);
        }
      }
    }
  }

  // Truncated before root '}' closed: return from firstBrace to end so repairTruncatedJSON can close it
  return text.slice(firstBrace);
}

/**
 * State-machine JSON sanitizer that fixes common LLM JSON glitches:
 * - Unquoted property names (heading: "...") or single-quoted keys/strings
 * - Unescaped internal double quotes inside strings (e.g. SVG attributes or SQL queries)
 * - Literal newlines/tabs/control chars inside strings
 * - Invalid backslash escapes (e.g. LaTeX \alpha, \underline, \vec)
 * - JS comments (// and /* *\/) and trailing/missing commas
 */
export function sanitizeMalformedJson(input) {
  if (!input || typeof input !== 'string') return '{}';
  let out = '';
  let i = 0;
  const n = input.length;
  const stack = []; // tracks '{' or '['
  let inStr = false;
  let quoteChar = '"';
  let esc = false;
  let expectingKey = false; // true after '{' or ',' inside an object
  let lastTokenType = 'punct'; // 'punct' | 'key' | 'value'

  const skipWsAndComments = (pos) => {
    let p = pos;
    while (p < n) {
      const ch = input[p];
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
        p++;
      } else if (ch === '/' && input[p + 1] === '/') {
        p += 2;
        while (p < n && input[p] !== '\n') p++;
      } else if (ch === '/' && input[p + 1] === '*') {
        p += 2;
        while (p < n && !(input[p] === '*' && input[p + 1] === '/')) p++;
        p += 2;
      } else {
        break;
      }
    }
    return p;
  };

  while (i < n) {
    const c = input[i];

    if (inStr) {
      if (esc) {
        esc = false;
        if (c === 'u') {
          const hex = input.slice(i + 1, i + 5);
          if (/^[0-9a-fA-F]{4}$/.test(hex)) {
            out += '\\u' + hex;
            i += 5;
          } else {
            out += '\\\\u';
            i++;
          }
        } else if ('"\\/bfnrt'.includes(c)) {
          out += '\\' + c;
          i++;
        } else if (quoteChar === "'" && c === "'") {
          out += "'";
          i++;
        } else {
          out += '\\\\' + c;
          i++;
        }
        continue;
      }

      if (c === '\\') {
        esc = true;
        i++;
        continue;
      }

      if (c === '\n') {
        out += '\\n';
        i++;
        continue;
      }
      if (c === '\r') {
        if (input[i + 1] !== '\n') out += '\\r';
        i++;
        continue;
      }
      if (c === '\t') {
        out += '\\t';
        i++;
        continue;
      }
      if (c.charCodeAt(0) < 0x20) {
        i++;
        continue;
      }

      if (quoteChar === "'" && c === '"') {
        out += '\\"';
        i++;
        continue;
      }

      if (c === quoteChar) {
        if (quoteChar === '"') {
          const nextIdx = skipWsAndComments(i + 1);
          const nextChar = nextIdx < n ? input[nextIdx] : '';
          const validFollower =
            nextChar === '' ||
            nextChar === ',' ||
            nextChar === '}' ||
            nextChar === ']' ||
            (nextChar === ':' && expectingKey);

          if (!validFollower) {
            // Unescaped internal double quote (e.g. inside SVG or SQL string)
            out += '\\"';
            i++;
            continue;
          }
        }
        out += '"';
        inStr = false;
        lastTokenType = expectingKey ? 'key' : 'value';
        if (expectingKey) expectingKey = false;
        i++;
        continue;
      }

      out += c;
      i++;
      continue;
    }

    // Outside string: skip whitespace
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r') {
      out += c;
      i++;
      continue;
    }

    // Skip comments
    if (c === '/' && (input[i + 1] === '/' || input[i + 1] === '*')) {
      i = skipWsAndComments(i);
      continue;
    }

    // Remove trailing comma before '}' or ']'
    if (c === ',') {
      const nextIdx = skipWsAndComments(i + 1);
      if (nextIdx < n && (input[nextIdx] === '}' || input[nextIdx] === ']')) {
        i++;
        continue;
      }
      out += ',';
      expectingKey = stack[stack.length - 1] === '{';
      lastTokenType = 'punct';
      i++;
      continue;
    }

    if (c === '{') {
      if (lastTokenType === 'value') out += ',';
      stack.push('{');
      out += '{';
      expectingKey = true;
      lastTokenType = 'punct';
      i++;
      continue;
    }

    if (c === '[') {
      if (lastTokenType === 'value') out += ',';
      stack.push('[');
      out += '[';
      expectingKey = false;
      lastTokenType = 'punct';
      i++;
      continue;
    }

    if (c === '}' || c === ']') {
      if (stack.length > 0) stack.pop();
      out += c;
      expectingKey = false;
      lastTokenType = 'value';
      i++;
      continue;
    }

    if (c === ':') {
      out += ':';
      expectingKey = false;
      lastTokenType = 'punct';
      i++;
      continue;
    }

    if (c === '"' || c === "'") {
      if (lastTokenType === 'value') out += ',';
      inStr = true;
      quoteChar = c;
      out += '"';
      i++;
      continue;
    }

    // Unquoted object key (e.g. heading: "...")
    if (expectingKey && /[a-zA-Z_$]/.test(c)) {
      let end = i + 1;
      while (end < n && /[a-zA-Z0-9_$-]/.test(input[end])) end++;
      const afterIdent = skipWsAndComments(end);
      if (afterIdent < n && input[afterIdent] === ':') {
        if (lastTokenType === 'value') out += ',';
        out += `"${input.slice(i, end)}"`;
        expectingKey = false;
        lastTokenType = 'key';
        i = end;
        continue;
      }
    }

    // Numbers, booleans, null
    if (lastTokenType === 'value' && /[0-9tfn\-]/.test(c)) {
      out += ',';
    }
    const litMatch = input.slice(i).match(/^(?:true|false|null|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/);
    if (litMatch) {
      out += litMatch[0];
      lastTokenType = 'value';
      i += litMatch[0].length;
      continue;
    }

    out += c;
    i++;
  }

  return out;
}

/**
 * Automatically repairs truncated JSON responses (unclosed strings, dangling keys/colons, objects, arrays)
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
    if (c === '\\' && inStr) {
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

  let repaired = str.trimEnd();
  if (inStr) {
    // Avoid ending with a dangling backslash before closing quote
    if (repaired.endsWith('\\')) repaired = repaired.slice(0, -1);
    repaired += '"';
  }

  // Iteratively strip trailing incomplete fragments (trailing comma, "key":, or lone "key" inside an object)
  for (let pass = 0; pass < 5; pass++) {
    const prev = repaired;
    repaired = repaired.replace(/,\s*$/, '');
    // Dangling "key": with no value
    repaired = repaired.replace(/(?:,\s*)?"(?:\\.|[^"\\])*"\s*:\s*$/, '');
    // Dangling partial literal after ':' (e.g. "key": tru or "key": -)
    repaired = repaired.replace(/(?:,\s*)?"(?:\\.|[^"\\])*"\s*:\s*(?:[tfn][a-z]*|-)\s*$/i, '');
    // Lone "key" at end of an object (preceded by '{' or ',') with no ':'
    if (stack.length > 0 && stack[stack.length - 1] === '}') {
      repaired = repaired.replace(/([,{]\s*)"(?:\\.|[^"\\])*"\s*$/, '$1');
    }
    repaired = repaired.replace(/,\s*$/, '');
    if (repaired === prev) break;
  }

  while (stack.length > 0) {
    repaired += stack.pop();
  }
  return repaired;
}

/**
 * Robust JSON Parser with Markdown stripping, balanced slicing, state-machine sanitization & auto-repair
 */
export function cleanAndParseJSON(rawText) {
  if (!rawText) throw new Error('Empty response received from AI model.');
  let text = String(rawText).trim();

  if (text.startsWith('```')) {
    text = text.replace(/^```(?:json)?\s*/i, '');
    text = text.replace(/\s*```$/, '');
  }

  text = sliceTopLevelJsonObject(text);
  const trailingFixed = text.replace(/,\s*([}\]])/g, '$1');

  try {
    return JSON.parse(trailingFixed);
  } catch (err) {
    const candidates = [];

    try {
      candidates.push(trailingFixed.replace(/\\([^"\\/bfnrtu])/g, '\\\\$1'));
    } catch (_) {}

    const sanitized = sanitizeMalformedJson(text);
    candidates.push(sanitized);
    candidates.push(repairTruncatedJSON(trailingFixed));
    candidates.push(repairTruncatedJSON(sanitized));

    for (const candidate of candidates) {
      if (!candidate) continue;
      try {
        return JSON.parse(candidate);
      } catch (_) {}
    }

    throw new Error(`JSON parsing failed: ${err.message}. Response snippet: ${text.slice(0, 150)}...`);
  }
}

/**
 * Parses AI JSON output and automatically executes a fast Gemini JSON-repair pass if local parsing fails.
 */
async function parseJSONWithRepairRetry(rawText, schemaLabel = 'JSON object', expectedShapeHint = '') {
  try {
    return cleanAndParseJSON(rawText);
  } catch (firstErr) {
    console.warn(`[OmniStudy AI] ${schemaLabel} JSON parse warning (${firstErr.message.slice(0, 120)}). Running fast JSON repair...`);
    const snippet = String(rawText || '').slice(0, 28000);
    const repairPrompt = `Fix all JSON syntax errors (unescaped quotes, missing/extra commas, unquoted keys, or truncation) in the text below and return STRICT, VALID JSON ONLY${expectedShapeHint ? ` matching ${expectedShapeHint}` : ''}. Do NOT omit valid sections.\n\nBroken JSON:\n${snippet}`;
    const repairedRaw = await executeGeminiPrompt(repairPrompt, null, true, { temperature: 0.1, maxOutputTokens: 32768 });
    return cleanAndParseJSON(repairedRaw);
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
      if (trimmed.length < 12) continue;
      const normPt = trimmed.toLowerCase().replace(/[^a-z0-9\u0900-\u097f]/g, '');
      const normHead = (c.heading || '').toLowerCase().replace(/[^a-z0-9\u0900-\u097f]/g, '');
      if (normPt === normHead || tokenOverlapSimilarity(c.heading || '', trimmed) >= 0.85) continue;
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
  const parsed = await parseJSONWithRepairRetry(raw, 'Lecture Blueprint', '{ "chapter": "...", "subject": "...", "topics": [...] }');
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
2. DEEP & EXHAUSTIVE EXPLANATION (NEVER JUST HEADINGS):
   - "definitions": 1 to 2 crisp formal definitions or laws taught by the teacher.
   - "points": 6 to 10 substantial, self-contained teaching bullets (each 20–45 words). Explain HOW and WHY step-by-step, include concrete examples/cases/numbers from the lecture, and bold (**term**) key terms.
   - STRICT ANTI-HEADING RULE: NEVER output short heading labels, sub-headings, or bullet fragments like "Types of Bus:" without writing the full explanation right inside the point. Every point must teach real exam-ready substance.
3. ZERO REPETITION:
   - NEVER repeat a definition verbatim inside "points".
   - NEVER repeat the heading or the same idea across bullets or topics.
   - NEVER write content belonging to other topics outside your assigned list.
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
  const parsed = await parseJSONWithRepairRetry(raw, 'Topic Group Synthesis', '{ "concepts": [...] }');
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

  // Skip extra LLM round-trip when <= 2 diagrams are missing; validateAndHealNoteSchema fills concept-driven SVGs in 0ms
  if (needsUpgrade.length < 3) return concepts;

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
  videoDetails = {},
  onProgress = null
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

    const topicCount = Math.max(1, blueprint.topics.length);
    const plannedTopics = blueprint.topics.map((t, idx) => {
      const parsedStart = parseTimeToSec(t.startTime || '');
      const parsedEnd = parseTimeToSec(t.endTime || '');
      const startSec = parsedStart > 0 || idx === 0
        ? parsedStart
        : Math.floor((idx / topicCount) * totalDurationSec);
      const nextTopic = blueprint.topics[idx + 1];
      let endSec = parsedEnd > startSec
        ? parsedEnd
        : (nextTopic && parseTimeToSec(nextTopic.startTime) > startSec
            ? parseTimeToSec(nextTopic.startTime)
            : Math.min(totalDurationSec, Math.floor(((idx + 1) / topicCount) * totalDurationSec)));
      if (endSec <= startSec) endSec = Math.min(totalDurationSec, startSec + Math.max(120, Math.floor(totalDurationSec / topicCount)));
      return {
        ...t,
        idx,
        startSec,
        endSec,
        startTime: t.startTime || formatTime(startSec),
        endTime: t.endTime || formatTime(endSec)
      };
    });

    const allTopicHeadings = plannedTopics.map(t => `${t.heading} [${t.startTime}-${t.endTime}]`);
    const detectedChapter = blueprint.chapter || videoTitle.replace(/[-–|:].*$/, '').trim();
    const detectedExam = blueprint.targetExam || selectedExam;
    console.log(`[OmniStudy AI] ✍️ Stage 2: Synthesizing ${plannedTopics.length} non-overlapping topics + PYQs in parallel...`);
    if (onProgress) onProgress(`Synthesizing ${plannedTopics.length} detailed topics & PYQs...`);

    // Start PYQ search immediately in parallel with Stage 2 so we don't wait for Stage 2 to finish first
    const pyqPromise = searchExamPYQs(detectedChapter, detectedExam, language).catch(() => null);

    const groupSize = plannedTopics.length <= 6 ? 2 : 3;
    const groups = [];
    for (let i = 0; i < plannedTopics.length; i += groupSize) {
      groups.push(plannedTopics.slice(i, i + groupSize));
    }

    const extractedConcepts = [];
    const concurrency = 4;

    for (let g = 0; g < groups.length; g += concurrency) {
      const batch = groups.slice(g, g + concurrency);
      const batchResults = await Promise.all(batch.map(async (groupTopics) => {
        const minStart = Math.min(...groupTopics.map(t => t.startSec));
        const maxEnd = Math.max(...groupTopics.map(t => t.endSec));
        let slice = sliceTranscriptWindow(items, chunks, minStart, maxEnd);
        if (!slice || slice.length < 150) {
          const firstIdx = Math.min(...groupTopics.map(t => t.idx || 0));
          const lastIdx = Math.max(...groupTopics.map(t => t.idx || 0)) + 1;
          const charStart = Math.floor((firstIdx / topicCount) * fullTimestamped.length);
          const charEnd = Math.max(charStart + 12000, Math.ceil((lastIdx / topicCount) * fullTimestamped.length));
          slice = fullTimestamped.slice(Math.max(0, charStart - 400), Math.min(fullTimestamped.length, charEnd + 400));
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
        await new Promise(r => setTimeout(r, 200));
      }
    }

    if (extractedConcepts.length === 0) {
      throw new Error('Could not synthesize detailed concepts from the lecture transcript.');
    }

    if (onProgress) onProgress('Finalizing diagrams, Top 20 MCQs & Mind Map...');
    const upgradedConcepts = await upgradeTrivialDiagrams(extractedConcepts, blueprint.subject || selectedExam);

    const [pyqRes, mcqRes] = await Promise.allSettled([
      pyqPromise,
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

  // ── PATH B: No Subtitles Available -> 2-Stage Blueprint + Batched Synthesis (never single giant JSON!) ──
  console.log(`[OmniStudy AI] ⚠️ No captions found for "${videoTitle}". Running 2-stage structured synthesis from video chapters & description...`);
  const langInstruction = getLanguageInstruction(language);
  const durationMin = Math.max(1, Math.round(totalDurationSec / 60));
  const endTimeStr = formatTime(totalDurationSec);
  const chapterListText = Array.isArray(videoDetails.chapterTimestamps) && videoDetails.chapterTimestamps.length >= 2
    ? `TEACHER CHAPTERS FROM VIDEO:\n${videoDetails.chapterTimestamps.map(c => `- [${c.time}] ${c.title}`).join('\n')}`
    : '';
  const cleanDescription = (videoDetails.description || '').slice(0, 8000);

  const noCapBlueprintPrompt = `You are an expert academic note-architect. YouTube captions were unavailable for this video, so design a structured, non-overlapping syllabus outline covering EVERY topic implied by the lecture title, educator chapters, and description.

Lecture Title: "${videoTitle}"
Educator: "${videoDetails.author || 'Educator'}"
Target Exam: ${selectedExam}
Duration: ${durationMin} minutes (00:00 to ${endTimeStr})
Language: ${langInstruction}
${chapterListText}
Description:
"${cleanDescription}"

RULES:
1. Divide the lecture into 6 to 10 distinct, logically sequenced topics (covering every chapter timestamp above if provided).
2. Keep each topic specific and non-overlapping.
3. Also provide a 3-paragraph "overview", 5-6 "quickSummary" takeaways, 4 "cueColumn" questions, and 12-20 "mindMapNodes" ("Parent -> Child").

Return STRICT JSON ONLY:
{
  "chapter": "Exact Chapter / Lecture Topic Name",
  "subject": "Academic Subject",
  "targetExam": "${selectedExam === 'Auto-detect' ? 'Detected Target Exam' : selectedExam}",
  "teachingStyle": "Classroom Lecture & Exam Derivations",
  "overview": "Detailed 3-paragraph lecture overview...",
  "quickSummary": ["Takeaway 1", "Takeaway 2", "Takeaway 3", "Takeaway 4", "Takeaway 5"],
  "cueColumn": ["Revision Question 1?", "Revision Question 2?", "Revision Question 3?"],
  "mindMapNodes": ["Chapter -> Topic 1", "Chapter -> Topic 2"],
  "topics": [
    {
      "heading": "Specific Topic Name",
      "subheading": "Key mechanisms, theorems, or examples covered",
      "startTime": "00:00",
      "endTime": "08:00",
      "diagramType": "flowchart / block diagram / tree / architecture / table-visual",
      "diagramPlan": "Exact components and labels to illustrate"
    }
  ]
}`;

  const rawNoCapBp = await executeGeminiPrompt(noCapBlueprintPrompt, null, true, { temperature: 0.25, maxOutputTokens: 12288 });
  const noCapBlueprint = await parseJSONWithRepairRetry(rawNoCapBp, 'No-Caption Blueprint', '{ "chapter": "...", "subject": "...", "topics": [...] }');

  const noCapTopics = Array.isArray(noCapBlueprint?.topics) && noCapBlueprint.topics.length > 0
    ? noCapBlueprint.topics
    : [{ heading: videoTitle, subheading: 'Core Concepts & Exam Derivations', startTime: '00:00', endTime: endTimeStr }];

  const allNoCapHeadings = noCapTopics.map(t => `${t.heading} [${t.startTime || '00:00'}-${t.endTime || endTimeStr}]`);
  const metadataContext = `NO YOUTUBE CAPTIONS AVAILABLE — Synthesize comprehensive, textbook-accurate classroom notes strictly grounded in the lecture syllabus below:\nLecture Title: "${videoTitle}"\nEducator: ${videoDetails.author || 'Educator'}\n${chapterListText}\nDescription:\n${cleanDescription}`;
  const noCapChapter = noCapBlueprint.chapter || videoTitle.replace(/[-–|:].*$/, '').trim();
  const noCapExam = noCapBlueprint.targetExam || selectedExam;
  if (onProgress) onProgress(`Synthesizing ${noCapTopics.length} lecture concepts & PYQs...`);

  const noCapPyqPromise = searchExamPYQs(noCapChapter, noCapExam, language).catch(() => null);

  const noCapGroups = [];
  for (let i = 0; i < noCapTopics.length; i += 3) {
    noCapGroups.push(noCapTopics.slice(i, i + 3));
  }

  const noCapConcepts = [];
  for (let g = 0; g < noCapGroups.length; g += 4) {
    const batch = noCapGroups.slice(g, g + 4);
    const batchRes = await Promise.all(batch.map(async (groupTopics) => {
      try {
        return await synthesizeTopicGroup({
          groupTopics,
          allTopicHeadings: allNoCapHeadings,
          transcriptSlice: metadataContext,
          videoTitle,
          language,
          selectedExam,
          videoDetails
        });
      } catch (grpErr) {
        console.warn(`[OmniStudy AI] No-caption group retry individually (${grpErr.message})`);
        const out = [];
        for (const singleTopic of groupTopics) {
          try {
            const res = await synthesizeTopicGroup({
              groupTopics: [singleTopic],
              allTopicHeadings: allNoCapHeadings,
              transcriptSlice: metadataContext,
              videoTitle,
              language,
              selectedExam,
              videoDetails
            });
            out.push(...res);
          } catch (singleErr) {
            console.warn(`[OmniStudy AI] Single topic synthesis failed for "${singleTopic.heading}": ${singleErr.message}`);
          }
        }
        return out;
      }
    }));

    for (const r of batchRes) {
      if (Array.isArray(r)) noCapConcepts.push(...r);
    }
    if (g + 4 < noCapGroups.length) {
      await new Promise(r => setTimeout(r, 200));
    }
  }

  if (noCapConcepts.length === 0) {
    throw new Error('Could not synthesize notes from this video metadata. Please try again.');
  }

  if (onProgress) onProgress('Finalizing diagrams, Top 20 MCQs & Mind Map...');
  const upgradedNoCapConcepts = await upgradeTrivialDiagrams(noCapConcepts, noCapBlueprint.subject || selectedExam);

  const [noCapPyqRes, noCapMcqRes] = await Promise.allSettled([
    noCapPyqPromise,
    generateTop20MCQs(noCapChapter, noCapBlueprint.subject, noCapExam, upgradedNoCapConcepts, language)
  ]);

  const noCapPYQs = noCapPyqRes.status === 'fulfilled' && Array.isArray(noCapPyqRes.value?.pyqs)
    ? noCapPyqRes.value.pyqs.slice(0, 8)
    : [];
  const noCapMCQs = noCapMcqRes.status === 'fulfilled' && Array.isArray(noCapMcqRes.value)
    ? noCapMcqRes.value
    : createFallbackTop20MCQs(noCapChapter, noCapBlueprint.subject, noCapExam, upgradedNoCapConcepts, language);

  let noCapOverview = noCapBlueprint.overview || `Structured classroom study notes for ${videoTitle}.`;
  if (!noCapOverview.includes('captions')) {
    noCapOverview = `[Note: YouTube captions/subtitles were unavailable for this video, so these notes were structured from the lecture title, chapters, and description.]\n\n${noCapOverview}`;
  }

  const assembledNoCap = {
    title: videoTitle,
    chapter: noCapChapter,
    subject: noCapBlueprint.subject || 'Academic Subject',
    targetExam: noCapExam,
    teachingStyle: noCapBlueprint.teachingStyle || 'Classroom Lecture & Exam Derivations',
    detectedLanguage: language,
    estReadTime: `${Math.max(10, upgradedNoCapConcepts.length * 3)} mins read`,
    overview: noCapOverview,
    cueColumn: noCapBlueprint.cueColumn || [],
    quickSummary: noCapBlueprint.quickSummary || [],
    keyConcepts: upgradedNoCapConcepts,
    formulas: upgradedNoCapConcepts.flatMap(c => c.formulas || []),
    importantPYQs: noCapPYQs,
    practiceMCQs: noCapMCQs,
    mindMapNodes: noCapBlueprint.mindMapNodes || [],
    shortcutsAndTricks: upgradedNoCapConcepts.flatMap(c => c.teacher_tips || []).slice(0, 8),
    commonMistakes: upgradedNoCapConcepts.map(c => c.common_mistake).filter(Boolean).slice(0, 6),
    transcriptAvailable: false
  };

  const healedNoCap = validateAndHealNoteSchema(assembledNoCap, videoTitle, language, selectedExam);
  return verifyNotesGroundedness(healedNoCap, healedNoCap.keyConcepts, fullText);
};

export async function generatePlaylistEBookContent({ playlistTitle, videoTitles = [], selectedExam = 'Auto-detect', language = 'Hinglish' }) {
  const langInstruction = getLanguageInstruction(language);
  const videoListText = videoTitles.length > 0
    ? videoTitles.slice(0, 35).map((t, i) => `${i + 1}. ${t}`).join('\n')
    : `Full subject playlist on "${playlistTitle}"`;

  const prompt = `You are a senior university professor compiling comprehensive, exam-ready Classroom Notes for a complete YouTube Playlist.
Playlist Title: "${playlistTitle}"
Target Exam: ${selectedExam}
Language: ${langInstruction}

Playlist Lectures / Videos:
${videoListText}

RULES:
1. Organize ALL key topics from the playlist videos above into 8 to 12 detailed, non-overlapping concepts with unitNumber (1..5 where applicable).
2. NEVER write placeholder or generic template text. Every concept must contain 5-8 thorough teaching bullet points (20-40 words each), formal definitions, formulas, solved examples/tables where helpful, and labeled SVG diagrams (<svg viewBox="0 0 600 260" xmlns="http://www.w3.org/2000/svg">...</svg>).
3. Include a rich overview, quickSummary, formulas list, 6 importantPYQs, and mindMapNodes.

Return STRICT JSON ONLY matching the note schema (title, chapter, subject, targetExam, overview, quickSummary, keyConcepts, formulas, importantPYQs, mindMapNodes, shortcutsAndTricks).`;

  const raw = await executeGeminiPrompt(prompt, null, true, { temperature: 0.3, maxOutputTokens: 32768 });
  const parsed = await parseJSONWithRepairRetry(raw, 'Playlist E-Book', '{ "chapter": "...", "subject": "...", "keyConcepts": [...] }');
  if (Array.isArray(parsed.keyConcepts)) {
    parsed.keyConcepts = await upgradeTrivialDiagrams(parsed.keyConcepts, parsed.subject || selectedExam);
  }
  return validateAndHealNoteSchema(parsed, `${playlistTitle} — Master Notes`, language, selectedExam);
}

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
 * 2-Stage Universal PDF/Image Notes & Question Paper Solver:
 * Stage 1 scans EVERY page and detects whether the file is a Question Paper OR Study Notes/Textbook/Slides.
 * Stage 2 solves EVERY question OR synthesizes complete topper handwritten notes for EVERY topic in parallel batches.
 */
export const solvePYQPaperFromFile = async ({
  fileBase64,
  fileMimeType = 'application/pdf',
  fileName = 'Document.pdf',
  examOrUniversity = '',
  language = 'auto'
}) => {
  if (!fileBase64 || typeof fileBase64 !== 'string') {
    throw new Error('Uploaded PDF file data is required.');
  }

  const base64Data = fileBase64.includes(',') ? fileBase64.split(',')[1] : fileBase64;
  const cleanMime = fileMimeType || 'application/pdf';
  const targetExam = examOrUniversity?.trim() || 'Auto-detect from document';
  const isAutoLang = !language || /^(auto|same)/i.test(language.trim());

  const filePart = await prepareGeminiFilePart(base64Data, cleanMime, fileName);

  // Stage 1: Scan EVERY page of the PDF/image and extract either questions OR study topics
  const scanPrompt = `You are a meticulous academic document scanner. Read EVERY SINGLE PAGE (Page 1 through the last page) of the attached PDF/image (${fileName}).
Target Exam / University hint: ${targetExam}

Determine whether this document is:
- "question_paper": an exam paper / assignment / worksheet / quiz containing questions to solve.
- "study_notes": lecture notes, textbook chapter, slides, handbook, or syllabus explaining concepts/topics.

If it is a "question_paper", extract EVERY distinct question in order into "questions" (do NOT skip sub-parts like (a), (b), (c), OR questions, numericals, or MCQs).
If it is "study_notes" (no exam questions to solve), extract 5 to 12 logical, non-overlapping study topics covering the entire PDF from Page 1 to the last page into "topics" (and leave "questions": []).

Return STRICT JSON ONLY:
{
  "documentType": "question_paper or study_notes",
  "detectedLanguage": "English or Hindi or Hinglish (the exact primary language of the document)",
  "paperTitle": "Exact Document / Chapter / Paper Title",
  "subject": "Subject Name",
  "targetExam": "Exam / University & Year detected from header",
  "overview": "Crisp 2-paragraph summary of the document contents, syllabus, or marks distribution.",
  "quickSummary": [
    "Key takeaway or pattern insight 1",
    "Key takeaway or pattern insight 2",
    "Key takeaway or pattern insight 3"
  ],
  "shortcutsAndTricks": [
    "High-yield exam tip 1 specific to this document",
    "High-yield exam tip 2"
  ],
  "questions": [
    {
      "questionNumber": "Q1(a)",
      "section": "Section A",
      "marks": "2 Marks",
      "topic": "Short Topic Name (3-6 words)",
      "questionText": "Complete verbatim question text from the PDF (include given numerical values, formulas, options, etc.)",
      "needsDiagram": true,
      "needsTable": false
    }
  ],
  "topics": [
    {
      "topicNumber": "Topic 1",
      "pageRange": "Pages 1-3",
      "heading": "Specific Topic Name",
      "subheading": "Core mechanisms, definitions, derivations, or examples on these pages",
      "needsDiagram": true,
      "needsTable": false
    }
  ]
}`;

  console.log(`[OmniStudy AI] 📄 Stage 1: Scanning all pages of "${fileName}" (${cleanMime})...`);
  const scanRaw = await executeGeminiPrompt(scanPrompt, filePart, true, { temperature: 0.15, maxOutputTokens: 20480, timeout: 180000 });
  const scanData = await parseJSONWithRepairRetry(
    scanRaw,
    'PDF Page Scanner',
    '{ "documentType": "...", "detectedLanguage": "...", "paperTitle": "...", "questions": [...], "topics": [...] }'
  );

  const questionsList = Array.isArray(scanData?.questions) ? scanData.questions.filter(q => q && (q.questionText || q.topic)) : [];
  const topicsList = Array.isArray(scanData?.topics) ? scanData.topics.filter(t => t && (t.heading || t.subheading)) : [];

  if (questionsList.length === 0 && topicsList.length === 0) {
    throw new Error('Could not extract readable questions or study topics from this PDF/image. Please upload a clearer PDF or image.');
  }

  const detectedPaperLang = scanData.detectedLanguage || 'English';
  const resolvedLang = isAutoLang ? detectedPaperLang : language;

  const langInstruction = isAutoLang
    ? `CRITICAL LANGUAGE RULE: The uploaded document is in ${detectedPaperLang}. Write 100% of EVERY note/solution (headings, definitions, explanation steps, formulas, tables, diagram labels, tips) in pure ${detectedPaperLang}. Do NOT mix in Hindi/Hinglish if the document is English!`
    : `${getLanguageInstruction(resolvedLang)} Write ALL notes and solutions strictly in ${resolvedLang}.`;

  // ── BRANCH A: Study Notes / Lecture Slides / Book PDF -> Comprehensive Handwritten Notes ──
  if (questionsList.length === 0 && topicsList.length > 0) {
    console.log(`[OmniStudy AI] 📚 Detected Study Notes PDF (${topicsList.length} topics). Synthesizing complete handwritten notes (${resolvedLang})...`);

    const synthesizePdfTopicBatch = async (tBatch) => {
      const tSpec = tBatch.map((t, idx) => `
Topic #${idx + 1}:
- topicNumber: "${t.topicNumber || `Topic ${idx + 1}`}"
- pageRange: "${t.pageRange || 'Document'}"
- heading: "${t.heading}"
- subheading: "${t.subheading || ''}"
- visualHint: needsDiagram=${Boolean(t.needsDiagram)}, needsTable=${Boolean(t.needsTable)}`).join('\n');

      const notesPrompt = `You are a gold-medalist professor writing COMPLETE, EXAM-READY HANDWRITTEN STUDENT COPY NOTES from the attached PDF/image (${fileName}) for ONLY the assigned topics below.
Target Exam: ${scanData.targetExam || targetExam}
Subject: ${scanData.subject || 'Academic Subject'}
${langInstruction}

ASSIGNED TOPICS TO SYNTHESIZE FROM THE ATTACHED DOCUMENT (RETURN EXACTLY ${tBatch.length} CONCEPT OBJECTS):
${tSpec}

CRITICAL RULES:
1. 100% GROUNDED IN THE ATTACHED PDF: Extract all definitions, theorems, derivations, worked examples, numericals, tables, and diagrams actually taught in this PDF for these topics.
2. DEEP EXPLANATIONS:
   - "definitions": 1-2 formal definitions/theorems/laws from the PDF.
   - "points": 6-9 rich, self-contained teaching bullets (20-45 words each) explaining HOW and WHY with concrete details and **bolded** key terms.
   - "formulas": Exact equations from the PDF ([{ "name": "...", "formula": "...", "variables": "...", "units": "...", "conditions": "..." }]).
   - "solved_example": Include whenever the PDF contains a worked example, numerical, code trace, or derivation for this topic; otherwise null.
   - "table": Include comparison/summary table { "title": "...", "headers": [...], "rows": [[...]] } when applicable; otherwise null.
   - "diagram": Draw a clean labeled SVG (<svg viewBox="0 0 600 260" xmlns="http://www.w3.org/2000/svg">...</svg>) with >= 5 shapes and clear labels.
   - "teacher_tips": 1-2 exam memory/scoring tips.
   - "common_mistake": { "mistake": "...", "whyWrong": "...", "correction": "..." }.

Return STRICT JSON ONLY:
{
  "concepts": [
    {
      "timestamp_start": "Page 1-2",
      "timestamp_end": "PDF Notes",
      "heading": "Specific Topic Name",
      "subheading": "Sub-topics covered",
      "definitions": ["Formal definition..."],
      "points": ["Point 1...", "Point 2...", "Point 3...", "Point 4...", "Point 5...", "Point 6..."],
      "formulas": [],
      "solved_example": null,
      "table": null,
      "diagram": {
        "heading": "Diagram Title",
        "description": "What this diagram illustrates",
        "type": "svg",
        "svg_or_mermaid": "<svg viewBox=\\"0 0 600 260\\" xmlns=\\"http://www.w3.org/2000/svg\\">...</svg>"
      },
      "teacher_tips": ["Exam tip..."],
      "common_mistake": { "mistake": "...", "whyWrong": "...", "correction": "..." }
    }
  ]
}`;

      const rawBatch = await executeGeminiPrompt(notesPrompt, filePart, true, { temperature: 0.25, maxOutputTokens: 28672, timeout: 180000 });
      const parsedBatch = await parseJSONWithRepairRetry(rawBatch, 'PDF Notes Batch', '{ "concepts": [...] }');
      if (Array.isArray(parsedBatch?.concepts) && parsedBatch.concepts.length > 0) {
        return parsedBatch.concepts;
      }
      if (Array.isArray(parsedBatch?.solutions) && parsedBatch.solutions.length > 0) {
        return parsedBatch.solutions;
      }
      throw new Error('Empty PDF notes batch');
    };

    const topicBatches = [];
    for (let i = 0; i < topicsList.length; i += 3) {
      topicBatches.push(topicsList.slice(i, i + 3));
    }

    const pdfConcepts = [];
    for (let b = 0; b < topicBatches.length; b += 2) {
      const group = topicBatches.slice(b, b + 2);
      const groupRes = await Promise.all(group.map(async (tBatch) => {
        try {
          const resList = await synthesizePdfTopicBatch(tBatch);
          const valid = resList.filter(c => c && Array.isArray(c.points) && c.points.length >= 2);
          if (valid.length >= tBatch.length) return valid;
          if (valid.length > 0) return valid;
        } catch (batchErr) {
          console.warn(`[OmniStudy AI] PDF notes batch retry per-topic (${batchErr.message})`);
        }
        const individual = [];
        for (const singleT of tBatch) {
          try {
            const singleRes = await synthesizePdfTopicBatch([singleT]);
            if (singleRes && singleRes[0]) individual.push(singleRes[0]);
          } catch (tErr) {
            console.warn(`[OmniStudy AI] PDF topic warning (${singleT.heading}): ${tErr.message}`);
          }
        }
        return individual;
      }));

      for (const r of groupRes) {
        if (Array.isArray(r)) pdfConcepts.push(...r);
      }
      if (b + 2 < topicBatches.length) await new Promise(r => setTimeout(r, 400));
    }

    if (pdfConcepts.length === 0) {
      throw new Error('Could not synthesize notes from the uploaded PDF. Please try again.');
    }

    const upgradedPdfConcepts = await upgradeTrivialDiagrams(pdfConcepts, scanData.subject || targetExam);
    const noteTitle = scanData.paperTitle || fileName.replace(/\.[^.]+$/, '');
    const [pyqRes, mcqRes] = await Promise.allSettled([
      searchExamPYQs(noteTitle, scanData.targetExam || targetExam, resolvedLang),
      generateTop20MCQs(noteTitle, scanData.subject, scanData.targetExam || targetExam, upgradedPdfConcepts, resolvedLang)
    ]);

    const pdfPyqs = pyqRes.status === 'fulfilled' && Array.isArray(pyqRes.value?.pyqs) ? pyqRes.value.pyqs.slice(0, 8) : [];
    const pdfMcqs = mcqRes.status === 'fulfilled' && Array.isArray(mcqRes.value)
      ? mcqRes.value
      : createFallbackTop20MCQs(noteTitle, scanData.subject, scanData.targetExam || targetExam, upgradedPdfConcepts, resolvedLang);

    const assembledStudyPdf = {
      title: noteTitle,
      chapter: noteTitle,
      subject: scanData.subject || 'PDF Study Notes',
      targetExam: scanData.targetExam || targetExam,
      teachingStyle: 'Handwritten Study Notes from Uploaded PDF',
      detectedLanguage: resolvedLang,
      overview: scanData.overview || `Complete handwritten study notes extracted from ${fileName}.`,
      quickSummary: Array.isArray(scanData.quickSummary) ? scanData.quickSummary : [],
      cueColumn: upgradedPdfConcepts.slice(0, 6).map(c => `${c.heading || 'Topic'}`),
      keyConcepts: upgradedPdfConcepts,
      formulas: upgradedPdfConcepts.flatMap(c => c.formulas || []),
      importantPYQs: pdfPyqs,
      practiceMCQs: pdfMcqs,
      shortcutsAndTricks: Array.isArray(scanData.shortcutsAndTricks) ? scanData.shortcutsAndTricks : [],
      mindMapNodes: upgradedPdfConcepts.slice(0, 12).map(c => `${scanData.subject || noteTitle} -> ${c.heading}`)
    };

    const healedStudyPdf = validateAndHealNoteSchema(assembledStudyPdf, noteTitle, resolvedLang, assembledStudyPdf.targetExam);
    healedStudyPdf.language = resolvedLang;
    healedStudyPdf.detectedLanguage = resolvedLang;
    healedStudyPdf.isPYQPaper = true;
    healedStudyPdf.sourceFileName = fileName;
    console.log(`✓ [OmniStudy AI] Generated ${healedStudyPdf.keyConcepts.length} handwritten note topics from "${fileName}" (${resolvedLang})!`);
    return healedStudyPdf;
  }

  // ── BRANCH B: Question Paper PDF -> Solve all questions in batches of 3 ──
  const solveBatch = async (qBatch) => {
    const qSpec = qBatch.map((q, idx) => `
Question #${idx + 1}:
- questionNumber: "${q.questionNumber || `Q${idx + 1}`}"
- section: "${q.section || ''}"
- marks: "${q.marks || 'Exam Question'}"
- topic: "${q.topic || 'Core Topic'}"
- questionText: "${(q.questionText || q.topic || '').replace(/"/g, '\\"')}"
- visualHint: needsDiagram=${Boolean(q.needsDiagram)}, needsTable=${Boolean(q.needsTable)}`).join('\n');

    const solvePrompt = `You are a gold-medalist university professor writing COMPLETE, STEP-BY-STEP, EXAM-READY HANDWRITTEN COPY SOLUTIONS for the ${qBatch.length} question(s) below from the attached paper (${fileName}).
Target Exam: ${scanData.targetExam || targetExam}
Subject: ${scanData.subject || 'Academic Subject'}
${langInstruction}

QUESTIONS TO SOLVE (YOU MUST RETURN EXACTLY ${qBatch.length} SOLVED OBJECTS, ONE FOR EACH QUESTION BELOW):
${qSpec}

CRITICAL SOLUTION RULES:
1. NEVER SKIP OR SUMMARIZE: Solve every single question above thoroughly so a student can copy it directly in their answer sheet for full marks. Look at the attached PDF/image if the question references any circuit, figure, matrix, or equation.
2. NEVER REPEAT HEADINGS AS SOLUTIONS: Every bullet inside "points" must be a complete, detailed explanatory sentence or derivation step (20-45 words each).
3. DEPTH PROPORTIONAL TO MARKS:
   - "definitions": 1-2 crisp formal definitions/theorems/laws to write at the top of the answer.
   - "points": 5 to 10 clear, step-by-step solution points covering complete theory, logic, algorithm trace, derivation, or proof. Bold (**term**) key keywords examiners look for.
   - "formulas": Exact equations used in THIS answer ([{ "name": "...", "formula": "clean math", "variables": "...", "units": "...", "conditions": "..." }]).
   - "solved_example": MANDATORY whenever the question asks to solve/calculate/convert/derive/trace/evaluate anything — fill { "title": "...", "given": "...", "toFind": "...", "formula": "...", "steps": ["Step 1...", "Step 2..."], "solution": "...", "finalAnswer": "Exact boxed answer with units" }. Set null ONLY for pure theory.
   - "table": Whenever the question asks for differences/comparison/classification or truth table, return { "title": "...", "headers": [...], "rows": [[...]] }; otherwise null.
   - "diagram": Draw a clean labeled SVG (<svg viewBox="0 0 600 260" xmlns="http://www.w3.org/2000/svg">...</svg>) with >= 5 shapes and clear labels whenever useful for exam marks (especially blocks, circuits, flowcharts, trees, architecture, forces).
   - "teacher_tips": 1-2 practical scoring tips for this question.
   - "common_mistake": { "mistake": "...", "whyWrong": "...", "correction": "..." }.

Return STRICT JSON ONLY:
{
  "solutions": [
    {
      "questionNumber": "Q1(a)",
      "section": "Section A",
      "marks": "2 Marks",
      "questionText": "Exact question text...",
      "heading": "Q1(a) — Specific Topic Name",
      "subheading": "Section & Marks",
      "definitions": ["Formal statement / definition..."],
      "points": [
        "Step 1 of complete handwritten answer...",
        "Step 2...",
        "Step 3...",
        "Step 4...",
        "Step 5..."
      ],
      "formulas": [],
      "solved_example": null,
      "table": null,
      "diagram": {
        "heading": "Neat Labeled Diagram",
        "description": "Exam answer sheet diagram",
        "type": "svg",
        "svg_or_mermaid": "<svg viewBox=\\"0 0 600 260\\" xmlns=\\"http://www.w3.org/2000/svg\\">...</svg>"
      },
      "teacher_tips": ["Include neat labeled diagram and box the final formula"],
      "common_mistake": { "mistake": "...", "whyWrong": "...", "correction": "..." }
    }
  ]
}`;

    const rawSol = await executeGeminiPrompt(solvePrompt, filePart, true, { temperature: 0.22, maxOutputTokens: 28672, timeout: 180000 });
    const parsedSol = await parseJSONWithRepairRetry(rawSol, 'PDF Solutions Batch', '{ "solutions": [...] }');
    if (Array.isArray(parsedSol?.solutions) && parsedSol.solutions.length > 0) {
      return parsedSol.solutions;
    }
    if (Array.isArray(parsedSol?.keyConcepts) && parsedSol.keyConcepts.length > 0) {
      return parsedSol.keyConcepts;
    }
    throw new Error('Empty solution batch');
  };

  console.log(`[OmniStudy AI] ✍️ Stage 2: Solving all ${questionsList.length} extracted questions in parallel batches (${resolvedLang})...`);
  const batches = [];
  for (let i = 0; i < questionsList.length; i += 3) {
    batches.push(questionsList.slice(i, i + 3));
  }

  const solvedConcepts = [];
  const concurrency = 2;

  for (let b = 0; b < batches.length; b += concurrency) {
    const group = batches.slice(b, b + concurrency);
    const groupResults = await Promise.all(group.map(async (qBatch) => {
      try {
        const resList = await solveBatch(qBatch);
        const valid = resList.filter(s => s && ((Array.isArray(s.points) && s.points.length >= 2) || s.solved_example));
        if (valid.length >= qBatch.length) return valid;
      } catch (batchErr) {
        console.warn(`[OmniStudy AI] Batch solve retry per-question (${batchErr.message})`);
      }

      const individual = [];
      for (const singleQ of qBatch) {
        try {
          const singleRes = await solveBatch([singleQ]);
          if (singleRes && singleRes[0]) {
            individual.push(singleRes[0]);
          }
        } catch (qErr) {
          console.warn(`[OmniStudy AI] Question solve warning (${singleQ.questionNumber}): ${qErr.message}`);
        }
      }
      return individual;
    }));

    for (const r of groupResults) {
      if (Array.isArray(r)) solvedConcepts.push(...r);
    }

    if (b + concurrency < batches.length) {
      await new Promise(r => setTimeout(r, 400));
    }
  }

  if (solvedConcepts.length === 0) {
    throw new Error('Could not generate solutions for the extracted questions. Please try again.');
  }

  const qMetaMap = solvedConcepts.map((kc, idx) => ({
    questionNumber: kc.questionNumber || questionsList[idx]?.questionNumber || `Q${idx + 1}`,
    section: kc.section || questionsList[idx]?.section || '',
    marks: kc.marks || questionsList[idx]?.marks || '',
    questionText: kc.questionText || questionsList[idx]?.questionText || kc.subheading || kc.heading
  }));

  const normalizedConcepts = solvedConcepts.map((kc, idx) => ({
    ...kc,
    timestamp_start: kc.questionNumber || questionsList[idx]?.questionNumber || `Q${idx + 1}`,
    timestamp_end: kc.marks || questionsList[idx]?.marks || 'Solved',
    heading: kc.heading || `${qMetaMap[idx].questionNumber} — ${questionsList[idx]?.topic || 'Solution'}`,
    subheading: kc.marks ? `${kc.section ? kc.section + ' • ' : ''}${kc.marks}` : (kc.section || '')
  }));

  const upgradedConcepts = await upgradeTrivialDiagrams(normalizedConcepts, scanData.subject || targetExam);

  const assembledPaper = {
    title: scanData.paperTitle || `Solved Paper: ${fileName.replace(/\.[^.]+$/, '')}`,
    chapter: scanData.paperTitle || scanData.subject || fileName.replace(/\.[^.]+$/, ''),
    subject: scanData.subject || 'Question Paper Solutions',
    targetExam: scanData.targetExam || targetExam,
    teachingStyle: 'Detailed Handwritten Exam Solutions',
    detectedLanguage: resolvedLang,
    overview: scanData.overview || `Complete step-by-step handwritten exam solutions for ${upgradedConcepts.length} questions from ${fileName}.`,
    quickSummary: Array.isArray(scanData.quickSummary) ? scanData.quickSummary : [],
    cueColumn: upgradedConcepts.slice(0, 6).map(c => `${c.timestamp_start}: ${(c.heading || '').replace(/^\d+\.\s*/, '')}`),
    keyConcepts: upgradedConcepts,
    formulas: upgradedConcepts.flatMap(c => c.formulas || []),
    shortcutsAndTricks: Array.isArray(scanData.shortcutsAndTricks) ? scanData.shortcutsAndTricks : [],
    mindMapNodes: upgradedConcepts.slice(0, 12).map(c => `${scanData.subject || 'Paper'} -> ${c.heading}`)
  };

  const healed = validateAndHealNoteSchema(assembledPaper, assembledPaper.title, resolvedLang, assembledPaper.targetExam);
  healed.language = resolvedLang;
  healed.detectedLanguage = resolvedLang;
  healed.isPYQPaper = true;
  healed.sourceFileName = fileName;
  healed.keyConcepts = healed.keyConcepts.map((kc, idx) => ({
    ...kc,
    timestamp_start: qMetaMap[idx]?.questionNumber || kc.timestamp_start,
    timestamp_end: qMetaMap[idx]?.marks || kc.timestamp_end,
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
  healed.pyqSourceMessage = `Solved ${healed.keyConcepts.length} questions directly from "${fileName}".`;

  console.log(`✓ [OmniStudy AI] Solved all ${healed.keyConcepts.length} questions from "${fileName}" (${resolvedLang})!`);
  return healed;
};
