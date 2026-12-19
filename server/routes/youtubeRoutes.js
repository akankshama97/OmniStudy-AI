import express from 'express';
import { processVideo, startVideoJob, getVideoJobStatus, getSavedNotes, getNoteById, translateNote, clearAllNotes, deleteNote, exportNoteToPdf, updateNote } from '../controllers/youtubeController.js';

const router = express.Router();

router.post('/process', processVideo);
router.post('/start-job', startVideoJob);
router.get('/job/:jobId', getVideoJobStatus);
router.post('/translate', translateNote);
router.post('/export-pdf', exportNoteToPdf);
router.get('/notes', getSavedNotes);
router.delete('/notes', clearAllNotes);
router.post('/notes/clear', clearAllNotes);
router.get('/note/:videoId', getNoteById);
router.put('/note', updateNote);
router.delete('/note/:id', deleteNote);

export default router;
