import { searchExamPYQs, solvePYQPaperFromFile } from '../services/geminiService.js';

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
      language = 'Hinglish'
    } = req.body;

    if (!fileBase64) {
      return res.status(400).json({ error: 'Please upload a PYQ question paper PDF or image.' });
    }

    const allowed = ['application/pdf', 'image/png', 'image/jpeg', 'image/jpg', 'image/webp'];
    if (!allowed.includes(fileMimeType.toLowerCase())) {
      return res.status(400).json({ error: 'Unsupported file format. Please upload a PDF, PNG, JPG, or WebP file.' });
    }

    const solvedNote = await solvePYQPaperFromFile({
      fileBase64,
      fileMimeType,
      fileName,
      examOrUniversity,
      language
    });

    return res.json({
      success: true,
      note: solvedNote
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
