import mongoose from 'mongoose';

const NoteSchema = new mongoose.Schema({
  videoId: { type: String, required: true },
  videoUrl: { type: String, required: true },
  title: { type: String, required: true },
  chapter: { type: String },
  targetExam: { type: String },
  estReadTime: { type: String },
  channelTitle: { type: String, default: 'YouTube Creator' },
  language: { type: String, default: 'Hinglish' },
  overview: { type: String, required: true },
  cueColumn: [mongoose.Schema.Types.Mixed],
  quickSummary: [String],
  keyConcepts: [mongoose.Schema.Types.Mixed],
  formulas: [mongoose.Schema.Types.Mixed],
  solvedExamples: [mongoose.Schema.Types.Mixed],
  diagrams: [mongoose.Schema.Types.Mixed],
  shortcutsAndTricks: [String],
  commonMistakes: [mongoose.Schema.Types.Mixed],
  quickRevision: [String],
  importantPYQs: [mongoose.Schema.Types.Mixed],
  practiceMCQs: [mongoose.Schema.Types.Mixed],
  mindMapNodes: [String],
  createdAt: { type: Date, default: Date.now }
}, { strict: false });

export default mongoose.models.Note || mongoose.model('Note', NoteSchema);
