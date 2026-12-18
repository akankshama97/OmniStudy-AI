import axios from 'axios';

export const API_KEY_STORAGE_KEY = 'omnistudy_gemini_api_key';
export const CUSTOM_API_URL_STORAGE_KEY = 'omnistudy_custom_api_url';

export function getStoredApiKey() {
  try {
    return (typeof window !== 'undefined' && localStorage.getItem(API_KEY_STORAGE_KEY)) || '';
  } catch (e) {
    return '';
  }
}

export function setStoredApiKey(key) {
  try {
    if (typeof window === 'undefined') return;
    if (key && key.trim()) {
      localStorage.setItem(API_KEY_STORAGE_KEY, key.trim());
    } else {
      localStorage.removeItem(API_KEY_STORAGE_KEY);
    }
  } catch (e) {}
}

export function getApiBaseUrl() {
  if (import.meta.env.VITE_API_URL) {
    return `${import.meta.env.VITE_API_URL.replace(/\/$/, '')}/api`;
  }
  try {
    const custom = typeof window !== 'undefined' && localStorage.getItem(CUSTOM_API_URL_STORAGE_KEY);
    if (custom && custom.trim()) {
      return `${custom.trim().replace(/\/$/, '')}/api`;
    }
  } catch (e) {}
  return '/api';
}

const api = axios.create({
  baseURL: getApiBaseUrl(),
  timeout: 240000, // 4 minutes timeout so deep 2-stage note synthesis for long lectures never drops prematurely
  headers: {
    'Content-Type': 'application/json',
  },
});

// Attach dynamic baseURL and user-provided Gemini API key (if configured in UI) to every request
api.interceptors.request.use((config) => {
  config.baseURL = getApiBaseUrl();
  const userKey = getStoredApiKey();
  if (userKey) {
    config.headers['x-gemini-api-key'] = userKey;
  }
  return config;
});

// Guard against SPA HTML responses when backend server is unreachable or VITE_API_URL is missing on static hosts
api.interceptors.response.use(
  (response) => {
    const contentType = response.headers?.['content-type'] || '';
    if (typeof response.data === 'string' && contentType.includes('text/html') && response.config?.responseType !== 'blob') {
      const err = new Error('Backend server is unreachable (received HTML instead of API JSON). Make sure the backend server is running (`npm run dev`) or VITE_API_URL is set.');
      err.code = 'BACKEND_UNREACHABLE';
      return Promise.reject(err);
    }
    return response;
  },
  (error) => {
    if (!error.response && (error.code === 'ERR_NETWORK' || /network error/i.test(error.message))) {
      error.message = 'Cannot connect to OmniStudy backend server. Please make sure `npm run dev` (or backend server on port 5000) is running.';
    }
    return Promise.reject(error);
  }
);

export const checkBackendHealth = async () => {
  const response = await api.get('/health', { timeout: 45000 });
  return response.data;
};

export const verifyGeminiApiKeyApi = async (apiKey) => {
  const response = await api.post('/health/verify-key', { apiKey }, { timeout: 12000 });
  return response.data;
};

export const processYouTubeVideo = async (videoUrl, language = 'Hinglish', selectedExam = 'Auto-detect', maxMinutes = null, forceRefresh = false) => {
  const response = await api.post('/youtube/process', {
    videoUrl,
    language,
    selectedExam,
    maxMinutes,
    forceRefresh
  });
  return response.data;
};

export const fetchSavedNotes = async () => {
  const response = await api.get('/youtube/notes');
  return response.data;
};

export const clearAllSavedNotes = async () => {
  const response = await api.delete('/youtube/notes');
  return response.data;
};

export const deleteSavedNote = async (id) => {
  const response = await api.delete(`/youtube/note/${id}`);
  return response.data;
};

export const updateNoteApi = async (note) => {
  const response = await api.put('/youtube/note', { note });
  return response.data;
};

export const solveDoubt = async (question, videoContext = null, language = 'Hinglish', imageBase64 = null, imageMimeType = 'image/jpeg') => {
  const response = await api.post('/chat/doubt', {
    question,
    videoContext,
    language,
    imageBase64,
    imageMimeType
  });
  return response.data;
};

export const solveTimestampTutorApi = async ({
  videoTitle,
  timestamp,
  transcriptSnippet,
  studentDoubt,
  language = 'Hinglish',
  videoId = null,
  videoUrl = null
}) => {
  const response = await api.post('/chat/timestamp-tutor', {
    videoTitle,
    timestamp,
    transcriptSnippet,
    studentDoubt,
    language,
    videoId,
    videoUrl
  });
  return response.data;
};

export const fetchTranscriptSnippetApi = async (videoId, timestamp = '00:00', windowSeconds = 90) => {
  const response = await api.get('/chat/transcript-snippet', {
    params: { videoId, timestamp, windowSeconds }
  });
  return response.data;
};

export const searchPYQs = async (topic, examOrUniversity = '', language = 'Hinglish') => {
  const response = await api.post('/pyq/search', {
    topic,
    examOrUniversity,
    language
  });
  return response.data;
};

export const solvePYQPdfApi = async ({
  fileBase64,
  fileMimeType = 'application/pdf',
  fileName = 'PYQ_Paper.pdf',
  examOrUniversity = '',
  language = 'Hinglish'
}) => {
  const response = await api.post('/pyq/solve-pdf', {
    fileBase64,
    fileMimeType,
    fileName,
    examOrUniversity,
    language
  });
  return response.data;
};

export const translateNoteApi = async (note, targetLanguage = 'Hindi') => {
  const response = await api.post('/youtube/translate', {
    note,
    targetLanguage
  });
  return response.data;
};

export const downloadNotePdfApi = async (note) => {
  const response = await api.post('/youtube/export-pdf', { note }, { responseType: 'blob' });
  return response.data;
};
