import axios from 'axios';

const API_BASE_URL = import.meta.env.VITE_API_URL
  ? `${import.meta.env.VITE_API_URL.replace(/\/$/, '')}/api`
  : '/api';

const api = axios.create({
  baseURL: API_BASE_URL,
  timeout: 240000,
  headers: {
    'Content-Type': 'application/json',
  },
});

api.interceptors.response.use(
  (response) => {
    const contentType = response.headers?.['content-type'] || '';
    if (typeof response.data === 'string' && contentType.includes('text/html') && response.config?.responseType !== 'blob') {
      const err = new Error('Backend server is unreachable. Please ensure the backend server is running and VITE_API_URL is configured.');
      err.code = 'BACKEND_UNREACHABLE';
      return Promise.reject(err);
    }
    return response;
  },
  (error) => {
    if (!error.response && (error.code === 'ERR_NETWORK' || /network error/i.test(error.message))) {
      error.message = 'Cannot connect to OmniStudy backend server. Please check your internet connection or try again in a moment.';
    }
    return Promise.reject(error);
  }
);

export const checkBackendHealth = async () => {
  const response = await api.get('/health', { timeout: 45000 });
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
  const response = await api.get('/youtube/notes', { params: { t: Date.now() } });
  return response.data;
};

export const clearAllSavedNotes = async () => {
  try {
    const response = await api.delete('/youtube/notes');
    return response.data;
  } catch (err) {
    const fallback = await api.post('/youtube/notes/clear');
    return fallback.data;
  }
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
  language = 'auto'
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
