import axios from 'axios';

const API_BASE_URL = import.meta.env.VITE_API_URL
  ? `${import.meta.env.VITE_API_URL.replace(/\/$/, '')}/api`
  : '/api';

const api = axios.create({
  baseURL: API_BASE_URL,
  timeout: 420000,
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

const isTransientNetworkError = (error) => {
  const status = error?.response?.status;
  return (
    !error?.response ||
    error?.code === 'ERR_NETWORK' ||
    error?.code === 'ECONNABORTED' ||
    status === 502 ||
    status === 503 ||
    status === 504
  );
};

let activeWakePromise = null;

export const checkBackendHealth = async () => {
  if (!activeWakePromise) {
    activeWakePromise = api
      .get('/health', { timeout: 80000 })
      .then((res) => res.data)
      .finally(() => {
        activeWakePromise = null;
      });
  }
  return activeWakePromise;
};

const wakeBackendAndRun = async (requestFn) => {
  try {
    return await requestFn();
  } catch (error) {
    if (!isTransientNetworkError(error)) {
      throw error;
    }
    try {
      await checkBackendHealth();
    } catch {
      // Retry request once even if health ping timed out near cold-start completion
    }
    return await requestFn();
  }
};

const pollBackgroundJob = async (jobStatusPath, onStatus, maxWaitMs = 420000) => {
  const startedAt = Date.now();
  let transientErrors = 0;

  while (Date.now() - startedAt < maxWaitMs) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    try {
      const response = await api.get(jobStatusPath, { timeout: 30000 });
      transientErrors = 0;
      const job = response.data;
      if (job?.step && typeof onStatus === 'function') {
        onStatus(job.step, job);
      }
      if (job?.status === 'done') {
        return job;
      }
      if (job?.status === 'error') {
        throw new Error(job.error || 'Background job failed.');
      }
    } catch (err) {
      if (err?.response?.status === 404) {
        throw new Error('Processing session expired while server restarted. Please try again.');
      }
      if (isTransientNetworkError(err) && transientErrors < 5) {
        transientErrors += 1;
        continue;
      }
      throw err;
    }
  }

  throw new Error('Processing timed out after 7 minutes. Please try again.');
};

export const processYouTubeVideo = async (
  videoUrl,
  language = 'Hinglish',
  selectedExam = 'Auto-detect',
  maxMinutes = null,
  forceRefresh = false,
  onStatus = null
) => {
  const payload = {
    videoUrl,
    language,
    selectedExam,
    maxMinutes,
    forceRefresh,
  };

  try {
    const startResponse = await wakeBackendAndRun(() =>
      api.post('/youtube/start-job', payload, { timeout: 85000 })
    );
    const data = startResponse.data;
    if (data?.status === 'done' && data?.note) {
      return data;
    }
    if (data?.jobId) {
      if (data.step && typeof onStatus === 'function') {
        onStatus(data.step, data);
      }
      return await pollBackgroundJob(`/youtube/job/${data.jobId}`, onStatus);
    }
    return data;
  } catch (err) {
    if (err?.response?.status === 404) {
      const fallbackResponse = await wakeBackendAndRun(() =>
        api.post('/youtube/process', payload)
      );
      return fallbackResponse.data;
    }
    throw err;
  }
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
  language = 'auto',
  onStatus = null
}) => {
  const payload = {
    fileBase64,
    fileMimeType,
    fileName,
    examOrUniversity,
    language
  };

  try {
    const startResponse = await wakeBackendAndRun(() =>
      api.post('/pyq/start-pdf-job', payload, { timeout: 85000 })
    );
    const data = startResponse.data;
    if (data?.status === 'done' && data?.solvedPaper) {
      return data;
    }
    if (data?.jobId) {
      if (data.step && typeof onStatus === 'function') {
        onStatus(data.step, data);
      }
      return await pollBackgroundJob(`/pyq/job/${data.jobId}`, onStatus);
    }
    return data;
  } catch (err) {
    if (err?.response?.status === 404) {
      const fallbackResponse = await wakeBackendAndRun(() =>
        api.post('/pyq/solve-pdf', payload)
      );
      return fallbackResponse.data;
    }
    throw err;
  }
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
