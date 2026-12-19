import { searchExamPYQs, solvePYQPaperFromFile } from '../services/geminiService.js';
import { persistNoteToStore } from './youtubeController.js';
import { startBackgroundJob, getBackgroundJob } from '../services/jobStore.js';

function normalizeUploadedMime(rawMime = '', fileName = '', base64Str = '') {
  const clean = String(rawMime || '').split(';')[0].trim().toLowerCase();
  const payload = base64Str.includes(',') ? base64Str.split(',')[1] : base64Str;

  // Magic-byte sniffing for mobile browsers that report application/octet-stream or empty MIME
  if (payload.startsWith('JVBERi0')) return 'application/pdf';
  if (payload.startsWith('/9j/')) return 'image/jpeg';
  if (payload.startsWith('iVBORw0KGgo')) return 'image/png';
  if (payload.startsWith('UklGR')) return 'image/webp';

  if (clean === 'application/x-pdf') return 'application/pdf';
  if (clean === 'image/jpg') return 'image/jpeg';
  if (['application/pdf', 'image/png', 'image/jpeg', 'image/webp'].includes(clean)) {
    return clean;
  }

  const ext = String(fileName || '').toLowerCase().split('.').pop();
  if (ext === 'pdf') return 'application/pdf';
  if (ext === 'png') return 'image/png';
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
  if (ext === 'webp') return 'image/webp';

  return clean || 'application/octet-stream';
}

export const handlePYQSearch = async (req, res) => {
  try {
    const { topic, examOrUniversity, language = 'Hinglish' } = req.body;

    if (!topic) {
      return res.status(400).json({ error: 'Topic or Subject is required.' });
    }

    const pyqData = await searchExamPYQs(topic, examOrUniversity, language);

    return res.json({
      success: true,
      data: pyqData
    });
  } catch (error) {
    console.error('Error searching PYQs:', error);
    const status = error.status === 401 || error.code === 'MISSING_API_KEY' || error.code === 'INVALID_API_KEY'
      ? 401
      : (error.status === 429 || /quota|rate limit/i.test(error.message || ''))
      ? 429
      : 500;
    return res.status(status).json({
      error: error.message || 'Failed to search PYQs and formulas.',
      code: error.code || 'PYQ_SEARCH_ERROR'
    });
  }
};

async function runPdfSolvingPipeline({
  fileBase64,
  fileMimeType = 'application/pdf',
  fileName = 'PYQ_Paper.pdf',
  examOrUniversity = '',
  language = 'auto'
}) {
  if (!fileBase64) {
    const err = new Error('Please upload a PYQ question paper PDF or image.');
    err.status = 400;
    throw err;
  }

  const normalizedMime = normalizeUploadedMime(fileMimeType, fileName, fileBase64);
  const allowed = ['application/pdf', 'image/png', 'image/jpeg', 'image/webp'];
  if (!allowed.includes(normalizedMime)) {
    const err = new Error('Unsupported file format. Please upload a PDF, PNG, JPG, or WebP file.');
    err.status = 400;
    throw err;
  }

  const solvedNote = await solvePYQPaperFromFile({
    fileBase64,
    fileMimeType: normalizedMime,
    fileName,
    examOrUniversity,
    language
  });

  const noteRecord = {
    ...solvedNote,
    noteVersion: 2,
    videoId: `pdf_${Date.now()}`,
    videoUrl: '',
    channelTitle: solvedNote.sourceFileName || fileName,
    createdAt: new Date()
  };
  const savedNote = await persistNoteToStore(noteRecord);
  return { success: true, note: savedNote };
}

export const startPdfJob = (req, res) => {
  const body = req.body || {};
  if (!body.fileBase64) {
    return res.status(400).json({ error: 'Please upload a PDF or image first.' });
  }
  const job = startBackgroundJob('pdf', () => runPdfSolvingPipeline(body));
  return res.json({ success: true, jobId: job.id, status: job.status, step: job.step });
};

export const getPdfJobStatus = (req, res) => {
  const job = getBackgroundJob(req.params.jobId);
  if (!job) {
    return res.status(404).json({ error: 'PDF job expired or not found.', code: 'JOB_NOT_FOUND' });
  }
  if (job.status === 'done') {
    return res.json({ success: true, status: 'done', step: job.step, ...job.result });
  }
  if (job.status === 'error') {
    return res.status(job.httpStatus || 500).json({ success: false, status: 'error', error: job.error, code: job.code });
  }
  return res.json({ success: true, status: 'running', step: job.step });
};

export const handlePYQPaperUpload = async (req, res) => {
  try {
    const result = await runPdfSolvingPipeline(req.body || {});
    return res.json(result);
  } catch (error) {
    console.error('Error solving PYQ PDF paper:', error);
    const status = error.status === 401 || error.code === 'MISSING_API_KEY' || error.code === 'INVALID_API_KEY'
      ? 401
      : (error.status === 429 || /quota|rate limit/i.test(error.message || ''))
      ? 429
      : (error.status === 400 ? 400 : 500);
    return res.status(status).json({
      error: error.message || 'Failed to solve the uploaded PYQ paper. Please try again.',
      code: error.code || 'PYQ_PDF_ERROR'
    });
  }
};
