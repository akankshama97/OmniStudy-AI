import express from 'express';
import { handlePYQSearch, handlePYQPaperUpload } from '../controllers/pyqController.js';

const router = express.Router();

router.post('/search', handlePYQSearch);
router.post('/solve-pdf', handlePYQPaperUpload);

export default router;
