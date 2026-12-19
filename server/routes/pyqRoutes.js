import express from 'express';
import { handlePYQSearch, handlePYQPaperUpload, startPdfJob, getPdfJobStatus } from '../controllers/pyqController.js';

const router = express.Router();

router.post('/search', handlePYQSearch);
router.post('/solve-pdf', handlePYQPaperUpload);
router.post('/start-pdf-job', startPdfJob);
router.get('/job/:jobId', getPdfJobStatus);

export default router;
