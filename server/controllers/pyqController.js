import { searchExamPYQs, solvePYQPaperFromFile } from '../services/geminiService.js';
import { persistNoteToStore } from './youtubeController.js';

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

export const handlePYQPaperUpload = async (req, res) => {
  try {
    const {
      fileBase64,
      fileMimeType = 'application/pdf',
      fileName = 'PYQ_Paper.pdf',
      examOrUniversity = '',
      language = 'auto'
    } = req.body;

    if (!fileBase64) {
      return res.status(400).json({ error: 'Please upload a PYQ question paper PDF or image.' });
    }

    const normalizedMime = normalizeUploadedMime(fileMimeType, fileName, fileBase64);
    const allowed = ['application/pdf', 'image/png', 'image/jpeg', 'image/webp'];
    if (!allowed.includes(normalizedMime)) {
      return res.status(400).json({ error: 'Unsupported file format. Please upload a PDF, PNG, JPG, or WebP file.' });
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

    return res.json({
      success: true,
      note: savedNote
    });
  } catch (error) {
    console.error('Error solving PYQ PDF paper:', error);
    const status = error.status === 401 || error.code === 'MISSING_API_KEY' || error.code === 'INVALID_API_KEY'
      ? 401
      : (error.status === 429 || /quota|rate limit/i.test(error.message || ''))
      ? 429
      : 500;
    return res.status(status).json({
      error: error.message || 'Failed to solve the uploaded PYQ paper. Please try again.',
      code: error.code || 'PYQ_PDF_ERROR'
    });
  }
};
