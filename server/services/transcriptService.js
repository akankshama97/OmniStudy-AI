import { YoutubeTranscript } from 'youtube-transcript';
import axios from 'axios';
import https from 'https';

const ipv4HttpsAgent = new https.Agent({ family: 4, keepAlive: true });

const DEFAULT_YT_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  'Accept-Language': 'en-US,en;q=0.9,hi;q=0.8',
  'Cookie': 'CONSENT=YES+cb.20210328-17-p0.en+FX+667; SOCS=CAI'
};

/**
 * Extracts YouTube Video ID from any URL format:
 * - https://www.youtube.com/watch?v=XXXX
 * - https://youtu.be/XXXX
 * - https://www.youtube.com/shorts/XXXX
 * - https://www.youtube.com/watch?v=XXXX&list=PL123&index=2
 * - https://m.youtube.com/watch?v=XXXX
 * - Direct 11-char ID
 */
export function extractVideoId(url) {
  if (!url) return null;
  const cleanUrl = url.trim();

  if (/^[a-zA-Z0-9_-]{11}$/.test(cleanUrl)) {
    return cleanUrl;
  }

  const regExp = /(?:youtu\.be\/|youtube\.com\/(?:embed\/|v\/|watch\?v=|watch\?.+&v=|shorts\/|live\/))([a-zA-Z0-9_-]{11})/i;
  const match = cleanUrl.match(regExp);
  if (match && match[1]) {
    return match[1];
  }

  try {
    const parsed = new URL(cleanUrl.startsWith('http') ? cleanUrl : `https://${cleanUrl}`);
    const vParam = parsed.searchParams.get('v');
    if (vParam && vParam.length === 11) {
      return vParam;
    }
  } catch (e) {}

  return null;
}

/**
 * Extracts YouTube Playlist ID from URL formats
 */
export function extractPlaylistId(url) {
  if (!url) return null;
  const cleanUrl = url.trim();

  if (/^PL[a-zA-Z0-9_-]{10,}/i.test(cleanUrl)) {
    return cleanUrl;
  }

  const match = cleanUrl.match(/[?&]list=([a-zA-Z0-9_-]+)/i);
  if (match && match[1]) {
    return match[1];
  }

  return null;
}

/**
 * Brace-balanced JSON extractor for inline script variables (e.g., ytInitialPlayerResponse)
 */
function extractJsonObject(html, marker) {
  if (!html || !marker) return null;
  const idx = html.indexOf(marker);
  if (idx === -1) return null;
  const braceStart = html.indexOf('{', idx + marker.length);
  if (braceStart === -1) return null;

  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = braceStart; i < html.length; i++) {
    const c = html[i];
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
      if (c === '{') depth++;
      else if (c === '}') {
        depth--;
        if (depth === 0) {
          try {
            return JSON.parse(html.slice(braceStart, i + 1));
          } catch (e) {
            return null;
          }
        }
      }
    }
  }
  return null;
}

/**
 * Fetches Playlist Title, Author, and Videos list from YouTube
 */
export async function fetchPlaylistDetails(playlistId) {
  try {
    const url = `https://www.youtube.com/playlist?list=${playlistId}`;
    const res = await axios.get(url, {
      headers: DEFAULT_YT_HEADERS,
      httpsAgent: ipv4HttpsAgent,
      timeout: 10000
    });
    const html = res.data;

    let playlistTitle = 'YouTube Playlist Subject';
    const titleMatch = html.match(/<title>(.*?)<\/title>/i);
    if (titleMatch && titleMatch[1]) {
      playlistTitle = titleMatch[1].replace(/- YouTube.*$/i, '').trim();
    }

    let channelName = 'YouTube Educator';
    const authorMatch = html.match(/"author":"(.*?)"/) || html.match(/"ownerChannelName":"(.*?)"/);
    if (authorMatch && authorMatch[1]) {
      channelName = authorMatch[1];
    }

    const videoMatches = [...html.matchAll(/"videoId":"([a-zA-Z0-9_-]{11})"/g)];
    const seen = new Set();
    const videoIds = [];
    for (const m of videoMatches) {
      if (m[1] && !seen.has(m[1])) {
        seen.add(m[1]);
        videoIds.push(m[1]);
      }
    }

    return {
      playlistId,
      playlistTitle: playlistTitle || 'Subject Master Playlist',
      channelName: channelName || 'Educator',
      videoIds: videoIds.slice(0, 15)
    };
  } catch (err) {
    console.warn(`[OmniStudy AI] Playlist metadata warning for ${playlistId}:`, err.message);
    return {
      playlistId,
      playlistTitle: 'Complete Subject Course',
      channelName: 'Educator',
      videoIds: []
    };
  }
}

/**
 * Parses seconds to MM:SS or HH:MM:SS format
 */
export function formatTime(seconds) {
  if (isNaN(seconds) || seconds < 0) return '00:00';
  const sec = Math.floor(seconds);
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  if (m >= 60) {
    const h = Math.floor(m / 60);
    const remM = m % 60;
    return `${h.toString().padStart(2, '0')}:${remM.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  }
  return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
}

/**
 * Parses time string (e.g. "01:25" or "1:05:30") to seconds
 */
export function timeToSeconds(timeStr) {
  if (!timeStr) return 0;
  const parts = timeStr.trim().split(':').map(Number);
  if (parts.length === 3) {
    return parts[0] * 3600 + parts[1] * 60 + parts[2];
  }
  if (parts.length === 2) {
    return parts[0] * 60 + parts[1];
  }
  return 0;
}

/**
 * Extracts chapter timestamps from a video description
 */
function parseChaptersFromDescription(description = '') {
  const chapterTimestamps = [];
  if (!description) return chapterTimestamps;
  const timestampRegex = /(?:\[|\(|•|-|\d+\.)?\s*(?:(\d{1,2}):)?(\d{1,2}):(\d{2})\s*(?:\]|\))?\s*[-–:|]?\s*([^\n\r]+)/gi;
  let tMatch;
  while ((tMatch = timestampRegex.exec(description)) !== null) {
    const timeStr = tMatch[1] ? `${tMatch[1]}:${tMatch[2]}:${tMatch[3]}` : `${tMatch[2]}:${tMatch[3]}`;
    const rawHeading = tMatch[4].trim().replace(/^[-–:|]\s*/, '').trim();
    if (rawHeading && rawHeading.length >= 3 && !/^(http|www|subscribe|like|share)/i.test(rawHeading)) {
      chapterTimestamps.push({
        time: timeStr,
        seconds: timeToSeconds(timeStr),
        title: rawHeading
      });
    }
  }
  return chapterTimestamps;
}

/**
 * Calls YouTube InnerTube player API via IPv4 axios to retrieve caption tracks and rich metadata
 */
async function fetchPlayerViaInnerTube(videoId) {
  const clients = [
    {
      clientName: 'ANDROID',
      clientVersion: '20.10.38',
      userAgent: 'com.google.android.youtube/20.10.38 (Linux; U; Android 14)'
    },
    {
      clientName: 'IOS',
      clientVersion: '20.10.4',
      userAgent: 'com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 17_5_1 like Mac OS X)'
    },
    {
      clientName: 'WEB_EMBEDDED_PLAYER',
      clientVersion: '1.20250101.01.00',
      userAgent: DEFAULT_YT_HEADERS['User-Agent']
    },
    {
      clientName: 'TVHTML5_SIMPLY_EMBEDDED_PLAYER',
      clientVersion: '2.0',
      userAgent: DEFAULT_YT_HEADERS['User-Agent']
    }
  ];

  let fallbackData = null;

  for (const c of clients) {
    try {
      const res = await axios.post(
        'https://www.youtube.com/youtubei/v1/player?prettyPrint=false',
        {
          context: {
            client: {
              clientName: c.clientName,
              clientVersion: c.clientVersion,
              hl: 'en',
              gl: 'IN'
            }
          },
          videoId
        },
        {
          headers: {
            'Content-Type': 'application/json',
            'User-Agent': c.userAgent
          },
          httpsAgent: ipv4HttpsAgent,
          timeout: 10000
        }
      );

      if (res.data) {
        const hasTracks = Array.isArray(res.data?.captions?.playerCaptionsTracklistRenderer?.captionTracks) &&
          res.data.captions.playerCaptionsTracklistRenderer.captionTracks.length > 0;
        if (hasTracks) {
          return res.data;
        }
        if (!fallbackData && (res.data.videoDetails || res.data.playabilityStatus)) {
          fallbackData = res.data;
        }
      }
    } catch (err) {
      // Try next InnerTube client profile
    }
  }
  return fallbackData;
}

/**
 * Fetches YouTube video metadata (title, thumbnail, author, description, duration, chapters)
 */
export async function getVideoDetails(videoId) {
  let title = `YouTube Lecture (${videoId})`;
  let author = 'YouTube Educator';
  let description = '';
  let durationSec = 0;
  let isPrivate = false;
  let isAgeRestricted = false;
  let chapterTimestamps = [];

  // 1. oEmbed endpoint (fast title + author)
  try {
    const oembedUrl = `https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${videoId}&format=json`;
    const response = await axios.get(oembedUrl, {
      httpsAgent: ipv4HttpsAgent,
      timeout: 8000
    });
    if (response.data) {
      title = response.data.title || title;
      author = response.data.author_name || author;
    }
  } catch (error) {
    if (error.response?.status === 401 || error.response?.status === 403) {
      isPrivate = true;
    }
  }

  // 2. Scrape watch page for rich metadata & chapter timestamps
  try {
    const pageRes = await axios.get(`https://www.youtube.com/watch?v=${videoId}`, {
      timeout: 10000,
      httpsAgent: ipv4HttpsAgent,
      headers: DEFAULT_YT_HEADERS
    });
    const html = pageRes.data;

    if (html.includes('This video is private')) isPrivate = true;
    if (html.includes('Sign in to confirm your age') || html.includes('age-restricted')) isAgeRestricted = true;

    const titleMatch = html.match(/<title>(.*?)<\/title>/);
    if (titleMatch && titleMatch[1]) {
      const clean = titleMatch[1].replace(/\s*-\s*YouTube\s*$/i, '').trim();
      if (clean && !/^youtube$/i.test(clean)) title = decodeXmlEntities(clean);
    }

    const descMatch = html.match(/<meta\s+name=["']description["']\s+content=["'](.*?)["']/i)
      || html.match(/<meta\s+property=["']og:description["']\s+content=["'](.*?)["']/i);
    if (descMatch && descMatch[1]) {
      description = decodeXmlEntities(descMatch[1]);
    }

    const durMatch = html.match(/"approxDurationMs":"(\d+)"/) || html.match(/"lengthSeconds":"(\d+)"/);
    if (durMatch && durMatch[1]) {
      const rawDur = parseInt(durMatch[1], 10);
      durationSec = html.includes(`"approxDurationMs":"${durMatch[1]}"`) ? Math.floor(rawDur / 1000) : rawDur;
    }

    const playerObj = extractJsonObject(html, 'ytInitialPlayerResponse');
    if (playerObj) {
      const vd = playerObj.videoDetails;
      if (vd) {
        if (vd.title) title = vd.title;
        if (vd.author) author = vd.author;
        if (vd.shortDescription && vd.shortDescription.length > description.length) {
          description = vd.shortDescription;
        }
        if (vd.lengthSeconds && !durationSec) {
          durationSec = parseInt(vd.lengthSeconds, 10) || 0;
        }
      }
      const status = playerObj.playabilityStatus?.status;
      if (status === 'LOGIN_REQUIRED' && /age/i.test(playerObj.playabilityStatus?.reason || '')) {
        isAgeRestricted = true;
      }
      if (status === 'ERROR' && /private/i.test(playerObj.playabilityStatus?.reason || '')) {
        isPrivate = true;
      }

      const markers = playerObj?.playerOverlays?.playerOverlayRenderer?.decoratedPlayerBarRenderer?.playerBar?.chapteredPlayerBarRenderer?.chapters;
      if (Array.isArray(markers) && markers.length >= 2) {
        chapterTimestamps = markers.map(m => {
          const r = m?.chapterRenderer;
          const startSec = Math.floor((r?.timeRangeStartMillis || 0) / 1000);
          return {
            time: formatTime(startSec),
            seconds: startSec,
            title: r?.title?.simpleText || 'Lecture Topic'
          };
        });
      }
    }

    if (chapterTimestamps.length < 2 && description) {
      chapterTimestamps = parseChaptersFromDescription(description);
    }
  } catch (pageErr) {}

  // 3. Fallback to InnerTube metadata if title or duration is still missing
  if ((!durationSec || title.startsWith('YouTube Lecture (')) && !isPrivate) {
    const inner = await fetchPlayerViaInnerTube(videoId);
    const vd = inner?.videoDetails;
    if (vd) {
      if (vd.title && title.startsWith('YouTube Lecture (')) title = vd.title;
      if (vd.author && author === 'YouTube Educator') author = vd.author;
      if (vd.shortDescription && vd.shortDescription.length > description.length) {
        description = vd.shortDescription;
      }
      if (vd.lengthSeconds && !durationSec) {
        durationSec = parseInt(vd.lengthSeconds, 10) || 0;
      }
      if (chapterTimestamps.length < 2 && description) {
        chapterTimestamps = parseChaptersFromDescription(description);
      }
    }
  }

  return {
    videoId,
    title,
    author,
    description,
    durationSec,
    durationFormatted: formatTime(durationSec),
    thumbnail: `https://img.youtube.com/vi/${videoId}/hqdefault.jpg`,
    isPrivate,
    isAgeRestricted,
    chapterTimestamps
  };
}

/**
 * Splits raw transcript items into clean chronological chunks with minor boundary overlap.
 */
export function chunkTranscript(items, chunkDurationSec = 300, overlapSec = 20) {
  if (!items || items.length === 0) return [];

  const chunks = [];
  const totalItems = items.length;
  let currentStartIdx = 0;

  while (currentStartIdx < totalItems) {
    const firstItem = items[currentStartIdx];
    const startSec = firstItem.offsetSec || firstItem.offset || 0;
    const targetEndSec = startSec + chunkDurationSec;

    const chunkItems = [];
    let nextStartIdx = totalItems;
    let lastSec = startSec;

    for (let i = currentStartIdx; i < totalItems; i++) {
      const it = items[i];
      const sec = it.offsetSec !== undefined ? it.offsetSec : (it.offset > 10000 ? it.offset / 1000 : it.offset);
      chunkItems.push({ ...it, offsetSec: sec });
      lastSec = sec;

      if (nextStartIdx === totalItems && sec >= (targetEndSec - overlapSec)) {
        nextStartIdx = i;
      }

      if (sec >= targetEndSec) {
        break;
      }
    }

    let timestampedText = '';
    let lastMarker = -999;
    for (const it of chunkItems) {
      if (it.offsetSec - lastMarker >= 35) {
        timestampedText += `\n[${formatTime(it.offsetSec)}] `;
        lastMarker = it.offsetSec;
      }
      timestampedText += `${it.text} `;
    }

    chunks.push({
      chunkIndex: chunks.length + 1,
      startTime: formatTime(startSec),
      endTime: formatTime(lastSec),
      startSec: Math.floor(startSec),
      endSec: Math.ceil(lastSec),
      text: timestampedText.trim(),
      rawText: chunkItems.map(c => c.text).join(' ')
    });

    if (nextStartIdx <= currentStartIdx || nextStartIdx >= totalItems) {
      break;
    }
    currentStartIdx = nextStartIdx;
  }

  return chunks;
}

function decodeXmlEntities(text) {
  if (!text) return '';
  return String(text)
    .replace(/<text[^>]*>/g, ' ')
    .replace(/<\/text>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(parseInt(dec, 10)))
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Parses YouTube timed text in XML (<text>), SRV3 (<p t="..." d="...">), or JSON3 format,
 * and cleans rolling ASR duplicate phrases.
 */
function parseCaptionPayload(payload) {
  if (!payload) return [];

  let items = [];

  // 1. JSON3 format
  if (typeof payload === 'object' && Array.isArray(payload.events)) {
    for (const ev of payload.events) {
      if (!Array.isArray(ev.segs)) continue;
      const text = ev.segs.map(s => s.utf8 || '').join('').replace(/\n/g, ' ').replace(/\s+/g, ' ').trim();
      if (text) {
        const offset = (ev.tStartMs || 0) / 1000;
        const duration = (ev.dDurationMs || 0) / 1000;
        items.push({ text, offset, offsetSec: offset, duration });
      }
    }
  } else {
    const rawStr = typeof payload === 'string' ? payload : String(payload);

    // 2. Classic <text start="sec" dur="sec">...</text>
    const textRegex = /<text\s+start=["']([\d.]+)["'](?:\s+dur=["']([\d.]+)["'])?[^>]*>([\s\S]*?)<\/text>/gi;
    let match;
    while ((match = textRegex.exec(rawStr)) !== null) {
      const offset = parseFloat(match[1]);
      const duration = match[2] ? parseFloat(match[2]) : 2;
      const text = decodeXmlEntities(match[3]);
      if (text) {
        items.push({ text, offset, offsetSec: offset, duration });
      }
    }

    // 3. SRV3 <p t="ms" d="ms"><s>...</s></p>
    if (items.length === 0) {
      const pRegex = /<p\s+t=["'](\d+)["'](?:\s+d=["'](\d+)["'])?[^>]*>([\s\S]*?)<\/p>/gi;
      while ((match = pRegex.exec(rawStr)) !== null) {
        const offset = parseInt(match[1], 10) / 1000;
        const duration = match[2] ? parseInt(match[2], 10) / 1000 : 2;
        const text = decodeXmlEntities(match[3]);
        if (text) {
          items.push({ text, offset, offsetSec: offset, duration });
        }
      }
    }
  }

  // Clean duplicate rolling ASR lines (exact consecutive duplicates)
  const deduped = [];
  for (const it of items) {
    const prev = deduped[deduped.length - 1];
    if (prev && prev.text.toLowerCase() === it.text.toLowerCase()) {
      continue;
    }
    deduped.push(it);
  }
  return deduped;
}

/**
 * Selects the best caption track prioritizing Indian educational languages (hi, hi-Latn, en, en-IN, etc.)
 */
function pickBestCaptionTrack(tracks = []) {
  if (!Array.isArray(tracks) || tracks.length === 0) return null;
  const preferredLangs = ['hi', 'hi-IN', 'hi-Latn', 'en', 'en-IN', 'en-US', 'en-GB'];

  // Prefer manual (non-asr) tracks in preferred languages first, then any track in preferred languages
  for (const lang of preferredLangs) {
    const manual = tracks.find(t => t.languageCode === lang && t.kind !== 'asr');
    if (manual) return manual;
  }
  for (const lang of preferredLangs) {
    const anyTrack = tracks.find(t => t.languageCode === lang || t.languageCode?.startsWith(lang + '-'));
    if (anyTrack) return anyTrack;
  }
  return tracks[0];
}

async function fetchTrackItems(track) {
  if (!track || !track.baseUrl) return null;
  try {
    const res = await axios.get(track.baseUrl, {
      httpsAgent: ipv4HttpsAgent,
      headers: DEFAULT_YT_HEADERS,
      timeout: 10000
    });
    const parsed = parseCaptionPayload(res.data);
    if (parsed.length > 0) return parsed;
  } catch (e) {}

  // Try json3 format fallback on the same baseUrl
  try {
    const sep = track.baseUrl.includes('?') ? '&' : '?';
    const res = await axios.get(`${track.baseUrl}${sep}fmt=json3`, {
      httpsAgent: ipv4HttpsAgent,
      headers: DEFAULT_YT_HEADERS,
      timeout: 10000
    });
    const parsed = parseCaptionPayload(res.data);
    if (parsed.length > 0) return parsed;
  } catch (e) {}

  return null;
}

/**
 * Custom IPv4-safe fetch wrapper for youtube-transcript fallback
 */
async function ipv4Fetch(url, options = {}) {
  const method = (options.method || 'GET').toUpperCase();
  const res = await axios({
    url: String(url),
    method,
    headers: options.headers || DEFAULT_YT_HEADERS,
    data: options.body,
    httpsAgent: ipv4HttpsAgent,
    timeout: 10000,
    validateStatus: () => true,
    transformResponse: [data => data]
  });
  return {
    ok: res.status >= 200 && res.status < 300,
    status: res.status,
    text: async () => (typeof res.data === 'string' ? res.data : JSON.stringify(res.data)),
    json: async () => (typeof res.data === 'string' ? JSON.parse(res.data) : res.data)
  };
}

export async function getTranscript(videoId, videoDetails = {}) {
  let items = null;

  // Strategy 1: YouTube InnerTube API (fast single-request track discovery, works even when watch HTML is heavy)
  try {
    const inner = await fetchPlayerViaInnerTube(videoId);
    const tracks = inner?.captions?.playerCaptionsTracklistRenderer?.captionTracks;
    if (Array.isArray(tracks) && tracks.length > 0) {
      const preferred = pickBestCaptionTrack(tracks);
      items = await fetchTrackItems(preferred);
      if ((!items || items.length === 0) && tracks.length > 1) {
        for (const alt of tracks.slice(0, 3)) {
          if (alt.baseUrl !== preferred?.baseUrl) {
            items = await fetchTrackItems(alt);
            if (items && items.length > 0) break;
          }
        }
      }
    }
  } catch (e) {}

  // Strategy 2: Watch page HTML scraping with brace-balanced JSON parsing + IPv4
  if (!items || items.length === 0) {
    try {
      const pageRes = await axios.get(`https://www.youtube.com/watch?v=${videoId}`, {
        timeout: 10000,
        httpsAgent: ipv4HttpsAgent,
        headers: DEFAULT_YT_HEADERS
      });
      const html = pageRes.data;
      let tracks = null;

      const playerResponse = extractJsonObject(html, 'ytInitialPlayerResponse');
      tracks = playerResponse?.captions?.playerCaptionsTracklistRenderer?.captionTracks;

      if (!tracks) {
        const captionTracksMatch = html.match(/"captionTracks":\s*(\[[\s\S]*?\])/);
        if (captionTracksMatch && captionTracksMatch[1]) {
          try {
            tracks = JSON.parse(captionTracksMatch[1]);
          } catch (e) {}
        }
      }

      if (Array.isArray(tracks) && tracks.length > 0) {
        const preferred = pickBestCaptionTrack(tracks);
        items = await fetchTrackItems(preferred);
        if ((!items || items.length === 0) && tracks.length > 1) {
          for (const alt of tracks.slice(0, 3)) {
            if (alt.baseUrl !== preferred?.baseUrl) {
              items = await fetchTrackItems(alt);
              if (items && items.length > 0) break;
            }
          }
        }
      }
    } catch (e) {}
  }

  // Strategy 3: youtube-transcript package with IPv4 fetch wrapper (no language filter first so it finds any track in 1 call)
  if (!items || items.length === 0) {
    try {
      const pkgItems = await YoutubeTranscript.fetchTranscript(videoId, { fetch: ipv4Fetch });
      if (Array.isArray(pkgItems) && pkgItems.length > 0) {
        items = pkgItems.map(item => ({
          ...item,
          offsetSec: item.offset > 10000 ? item.offset / 1000 : item.offset
        }));
      }
    } catch (e) {}
  }

  // If captions found and valid
  if (items && items.length > 0) {
    const fullText = items.map(item => item.text).join(' ');
    let chunks = [];

    if (videoDetails.chapterTimestamps && videoDetails.chapterTimestamps.length >= 3) {
      console.log(`[OmniStudy AI] Aligning chunks to ${videoDetails.chapterTimestamps.length} teacher-defined chapter timestamps.`);
      for (let i = 0; i < videoDetails.chapterTimestamps.length; i++) {
        const cur = videoDetails.chapterTimestamps[i];
        const next = videoDetails.chapterTimestamps[i + 1];
        const endSec = next ? next.seconds : (videoDetails.durationSec || (cur.seconds + 1200));
        const segmentItems = items.filter(it => (it.offsetSec || 0) >= cur.seconds && (it.offsetSec || 0) < endSec);
        const segmentText = segmentItems.map(it => `[${formatTime(it.offsetSec)}] ${it.text}`).join(' ');

        chunks.push({
          chunkIndex: i + 1,
          chapterTitle: cur.title,
          startTime: cur.time,
          endTime: next ? next.time : formatTime(endSec),
          startSec: cur.seconds,
          endSec: endSec,
          text: `Teacher Chapter Heading: "${cur.title}" [${cur.time} - ${next ? next.time : formatTime(endSec)}]\n${segmentText || cur.title}`,
          rawText: segmentItems.map(it => it.text).join(' ')
        });
      }
    } else {
      const lastItem = items[items.length - 1];
      const totalDurationSec = (lastItem?.offsetSec !== undefined)
        ? lastItem.offsetSec
        : (lastItem?.offset > 10000 ? lastItem.offset / 1000 : (lastItem?.offset || videoDetails.durationSec || 1800));

      const targetChunkCount = totalDurationSec >= 7200 ? 14 : totalDurationSec >= 3600 ? 10 : 7;
      const chunkDurationSec = Math.max(180, Math.ceil(totalDurationSec / targetChunkCount));
      const overlapSec = Math.min(20, Math.ceil(chunkDurationSec * 0.05));

      chunks = chunkTranscript(items, chunkDurationSec, overlapSec);
    }

    return {
      text: fullText,
      items,
      chunks,
      hasTranscript: true,
      wordCount: fullText.split(/\s+/).filter(Boolean).length
    };
  }

  // Fallback when video genuinely has no subtitles/captions available
  console.log(`[OmniStudy AI] Video ID ${videoId} has no direct subtitles available. Using chapter/metadata structure.`);
  const title = videoDetails.title || 'Educational Lecture';
  const author = videoDetails.author || 'YouTube Educator';
  const desc = videoDetails.description || '';

  let modularChunks = [];
  if (videoDetails.chapterTimestamps && videoDetails.chapterTimestamps.length >= 2) {
    for (let i = 0; i < videoDetails.chapterTimestamps.length; i++) {
      const cur = videoDetails.chapterTimestamps[i];
      const next = videoDetails.chapterTimestamps[i + 1];
      const endSec = next ? next.seconds : (videoDetails.durationSec || cur.seconds + 600);
      modularChunks.push({
        chunkIndex: i + 1,
        chapterTitle: cur.title,
        startTime: cur.time,
        endTime: formatTime(endSec),
        startSec: cur.seconds,
        endSec,
        text: `Teacher Chapter: "${cur.title}" [${cur.time} - ${formatTime(endSec)}]. Lecture: "${title}". Educator: ${author}.`
      });
    }
  } else {
    // IMPORTANT: Do NOT create 10 identical dummy chunks (that causes repetition). Create 1 clean context block.
    const totalSec = videoDetails.durationSec || 1800;
    modularChunks = [{
      chunkIndex: 1,
      startTime: '00:00',
      endTime: formatTime(totalSec),
      startSec: 0,
      endSec: totalSec,
      text: `Lecture Title: "${title}". Educator: ${author}. Duration: ${formatTime(totalSec)}. Description: ${desc.slice(0, 6000)}`
    }];
  }

  return {
    text: `Lecture: "${title}". Educator: ${author}. Description: ${desc}`,
    items: [],
    chunks: modularChunks,
    hasTranscript: false,
    wordCount: 0
  };
}

/**
 * Extracts a focused transcript snippet centered around a specific timestamp (e.g., 12:35)
 */
export async function getTranscriptSnippet(videoIdOrUrl, timestampStr, windowSeconds = 90) {
  const videoId = extractVideoId(videoIdOrUrl) || videoIdOrUrl;
  const targetSec = timeToSeconds(timestampStr || '00:00');
  const minSec = Math.max(0, targetSec - windowSeconds);
  const maxSec = targetSec + windowSeconds;

  try {
    const videoDetails = await getVideoDetails(videoId);
    const transcriptData = await getTranscript(videoId, videoDetails);

    if (!transcriptData || !transcriptData.items || transcriptData.items.length === 0) {
      if (transcriptData?.chunks && transcriptData.chunks.length > 0) {
        const matchedChunk = transcriptData.chunks.find(c => targetSec >= c.startSec && targetSec <= c.endSec) || transcriptData.chunks[0];
        return {
          videoTitle: videoDetails?.title || `Lecture (${videoId})`,
          timestamp: timestampStr || '00:00',
          snippet: matchedChunk.text || '',
          hasCaptions: false
        };
      }
      return {
        videoTitle: videoDetails?.title || `Lecture (${videoId})`,
        timestamp: timestampStr || '00:00',
        snippet: '',
        hasCaptions: false
      };
    }

    let relevantItems = transcriptData.items.filter(item => {
      const sec = item.offsetSec !== undefined ? item.offsetSec : (item.offset > 10000 ? item.offset / 1000 : item.offset);
      return sec >= minSec && sec <= maxSec;
    });

    if (relevantItems.length === 0) {
      const sorted = [...transcriptData.items].sort((a, b) => {
        const aSec = a.offsetSec || (a.offset > 10000 ? a.offset / 1000 : a.offset);
        const bSec = b.offsetSec || (b.offset > 10000 ? b.offset / 1000 : b.offset);
        return Math.abs(aSec - targetSec) - Math.abs(bSec - targetSec);
      });
      relevantItems = sorted.slice(0, 10).sort((a, b) => {
        const aSec = a.offsetSec || (a.offset > 10000 ? a.offset / 1000 : a.offset);
        const bSec = b.offsetSec || (b.offset > 10000 ? b.offset / 1000 : b.offset);
        return aSec - bSec;
      });
    }

    let formattedSnippet = '';
    let lastMarker = -999;
    for (const item of relevantItems) {
      const sec = item.offsetSec !== undefined ? item.offsetSec : (item.offset > 10000 ? item.offset / 1000 : item.offset);
      if (sec - lastMarker >= 25) {
        formattedSnippet += `\n[${formatTime(sec)}] `;
        lastMarker = sec;
      }
      formattedSnippet += `${item.text} `;
    }

    return {
      videoTitle: videoDetails?.title || `Lecture (${videoId})`,
      timestamp: timestampStr || '00:00',
      snippet: formattedSnippet.trim(),
      hasCaptions: true
    };
  } catch (err) {
    console.warn('[OmniStudy AI] getTranscriptSnippet error:', err.message);
    return {
      videoTitle: 'YouTube Lecture',
      timestamp: timestampStr || '00:00',
      snippet: '',
      hasCaptions: false
    };
  }
}
