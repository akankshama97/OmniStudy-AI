import React, { useState, useRef } from 'react';
import {
  Search, GraduationCap, FileSpreadsheet, Calculator,
  Loader2, Sparkles, Download, Copy, Check, ChevronDown,
  ChevronUp, Upload, FileText, X, AlertCircle, PenTool, ArrowLeft
} from 'lucide-react';
import { searchPYQs, solvePYQPdfApi, translateNoteApi } from '../services/api';
import { FormattedText } from '../utils/formatText';
import NotebookNotesView from './NotebookNotesView';

const POPULAR_SUBJECTS = [
  { name: "Newton's Laws of Motion & Friction", exam: "JEE Main / Class 11", icon: "⚛️" },
  { name: "Thermodynamics & Carnot Cycle", exam: "JEE / NEET / B.Tech", icon: "🔥" },
  { name: "Calculus: Integration & Definite Integrals", exam: "CBSE Class 12 / JEE", icon: "∫" },
  { name: "Binary Trees & BST Traversals", exam: "GATE / B.Tech CSE", icon: "🌳" },
  { name: "Chemical Bonding & VSEPR Theory", exam: "NEET / CBSE Class 11", icon: "🧪" },
  { name: "Digital Logic & Boolean Algebra", exam: "GATE / AKTU B.Tech", icon: "💻" }
];

const SAMPLE_EXAMS = [
  "JEE Main & Advanced",
  "NEET UG",
  "CBSE Class 12 Board",
  "AKTU B.Tech Semester",
  "SSC CGL",
  "GATE Computer Science",
  "College Semester Exam"
];

function KaTeXInline({ formula }) {
  const ref = React.useRef(null);
  React.useEffect(() => {
    if (ref.current) {
      if (typeof window !== 'undefined' && window.katex) {
        try {
          ref.current.innerHTML = window.katex.renderToString(formula || '', { throwOnError: false, displayMode: true });
        } catch (e) {
          ref.current.innerText = formula;
        }
      } else {
        ref.current.innerText = formula;
      }
    }
  }, [formula]);
  return <div ref={ref} className="font-mono text-center text-sm md:text-base font-bold my-1 overflow-x-auto" />;
}

export default function PYQFormulaHub({
  selectedLang = 'Hinglish',
  onChangeLanguage,
  theme = 'system',
  isDark = false,
  geminiConfigured = true,
  onOpenApiSettings,
  onAskDoubtAboutTopic
}) {
  const [hubMode, setHubMode] = useState('upload'); // 'upload' | 'search'

  // Topic Search State
  const [topic, setTopic] = useState('');
  const [exam, setExam] = useState('');
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState(null);
  const [searchError, setSearchError] = useState(null);
  const [expandedSolutions, setExpandedSolutions] = useState({});
  const [selectedOptions, setSelectedOptions] = useState({});
  const [copiedFormula, setCopiedFormula] = useState(null);

  // PYQ PDF Upload & Handwritten Solutions State
  const [selectedFile, setSelectedFile] = useState(null); // { name, size, mimeType, base64 }
  const [uploadExam, setUploadExam] = useState('');
  const [pdfLoading, setPdfLoading] = useState(false);
  const [pdfError, setPdfError] = useState(null);
  const [solvedPaper, setSolvedPaper] = useState(null);
  const [isDragging, setIsDragging] = useState(false);
  const fileInputRef = useRef(null);

  const handleFilePicked = (file) => {
    if (!file) return;
    setPdfError(null);

    const allowed = ['application/pdf', 'image/png', 'image/jpeg', 'image/jpg', 'image/webp'];
    if (!allowed.includes(file.type)) {
      setPdfError('Unsupported file format. Please upload a PDF (.pdf) or exam paper image (.png, .jpg, .webp).');
      return;
    }

    if (file.size > 15 * 1024 * 1024) {
      setPdfError('File size must be under 15 MB. Please compress or split large PDFs.');
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      setSelectedFile({
        name: file.name,
        size: file.size,
        mimeType: file.type || 'application/pdf',
        base64: reader.result
      });
    };
    reader.onerror = () => {
      setPdfError('Could not read the selected file. Please try again.');
    };
    reader.readAsDataURL(file);
  };

  const handleSolveUploadedPaper = async (e) => {
    if (e) e.preventDefault();
    if (!selectedFile) {
      setPdfError('Please select or drop a PYQ Question Paper PDF or image first.');
      return;
    }

    setPdfLoading(true);
    setPdfError(null);

    try {
      const res = await solvePYQPdfApi({
        fileBase64: selectedFile.base64,
        fileMimeType: selectedFile.mimeType,
        fileName: selectedFile.name,
        examOrUniversity: uploadExam,
        language: selectedLang
      });

      if (res?.success && res?.note) {
        setSolvedPaper(res.note);
        return;
      }
      throw new Error(res?.error || 'Failed to generate handwritten solutions for this paper.');
    } catch (err) {
      const errCode = err.response?.data?.code || err.code;
      const errMsg = err.response?.data?.error || err.message || 'Could not process the uploaded PYQ paper.';
      setPdfError(errMsg);
      if (errCode === 'MISSING_API_KEY' || errCode === 'INVALID_API_KEY' || err.response?.status === 401) {
        if (onOpenApiSettings) onOpenApiSettings();
      }
    } finally {
      setPdfLoading(false);
    }
  };

  const handleTranslateSolvedPaper = async (newLang) => {
    if (onChangeLanguage) onChangeLanguage(newLang);
    if (!solvedPaper) return;
    try {
      setPdfLoading(true);
      const res = await translateNoteApi(solvedPaper, newLang);
      if (res?.success && res?.note) {
        setSolvedPaper({ ...res.note, isPYQPaper: true, sourceFileName: solvedPaper.sourceFileName });
      }
    } catch (err) {
      console.warn('Solved paper translation notice:', err.message);
    } finally {
      setPdfLoading(false);
    }
  };

  const handleSearch = async (e, customTopic, customExam) => {
    if (e) e.preventDefault();
    const targetTopic = customTopic || topic;
    const targetExam = customExam || exam;

    if (!targetTopic.trim()) return;

    setLoading(true);
    setSearchError(null);

    try {
      const res = await searchPYQs(targetTopic, targetExam, selectedLang);
      if (res?.success && res?.data) {
        setResult(res.data);
      } else {
        throw new Error(res?.error || 'No PYQs returned.');
      }
    } catch (err) {
      const errCode = err.response?.data?.code || err.code;
      const errMsg = err.response?.data?.error || err.message || 'Failed to search PYQs.';
      setSearchError(errMsg);
      if (errCode === 'MISSING_API_KEY' || errCode === 'INVALID_API_KEY' || err.response?.status === 401) {
        if (onOpenApiSettings) onOpenApiSettings();
      }
    } finally {
      setLoading(false);
    }
  };

  const handleQuickSubjectClick = (subj) => {
    setTopic(subj.name);
    setExam(subj.exam);
    handleSearch(null, subj.name, subj.exam);
  };

  const toggleSolution = (idx) => {
    setExpandedSolutions(prev => ({ ...prev, [idx]: !prev[idx] }));
  };

  const copyFormula = (formulaText, idx) => {
    navigator.clipboard.writeText(formulaText);
    setCopiedFormula(idx);
    setTimeout(() => setCopiedFormula(null), 2000);
  };

  // If a solved PYQ paper is active in Upload mode, show the full Handwritten Notebook Solution Copy
  if (hubMode === 'upload' && solvedPaper) {
    return (
      <div className="max-w-6xl mx-auto my-4 sm:my-6 px-2 sm:px-4">
        <div className="mb-4 p-3.5 sm:p-4 rounded-2xl border border-indigo-200 dark:border-indigo-900/60 bg-indigo-50/70 dark:bg-indigo-950/30 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => setSolvedPaper(null)}
              className="px-3.5 py-2 rounded-xl text-xs font-bold border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#131B2E] text-slate-700 dark:text-slate-200 hover:border-indigo-500 flex items-center gap-1.5 cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Upload Another PYQ PDF</span>
            </button>
            <div className="text-xs">
              <span className="font-bold text-indigo-900 dark:text-indigo-200 block">
                ✍️ Handwritten Solutions Ready ({solvedPaper.keyConcepts?.length || 0} Questions Solved)
              </span>
              <span className="text-[11px] text-indigo-700 dark:text-indigo-300 font-mono">
                Source: {solvedPaper.sourceFileName || 'Uploaded Question Paper'}
              </span>
            </div>
          </div>

          <span className="text-[11px] font-bold px-3 py-1 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30">
            Click &ldquo;Download PDF&rdquo; below for Handwritten Answer Sheet PDF
          </span>
        </div>

        <NotebookNotesView
          note={solvedPaper}
          selectedLang={selectedLang}
          isLoading={pdfLoading}
          onChangeLanguage={handleTranslateSolvedPaper}
          onAskDoubtAboutTopic={onAskDoubtAboutTopic}
          onUpdateNote={(updated) => setSolvedPaper(updated)}
          theme={theme}
          isDark={isDark}
        />
      </div>
    );
  }

  return (
    <div className="max-w-6xl mx-auto my-6 sm:my-8 px-3 sm:px-4">

      {/* Header */}
      <div className="text-center mb-6 sm:mb-8">
        <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800 text-indigo-600 dark:text-indigo-400 text-xs font-semibold mb-2.5">
          <GraduationCap className="w-4 h-4" />
          <span>PYQ Paper Solver &amp; Formula Engine</span>
        </div>

        <h2 className="text-2xl sm:text-3xl md:text-4xl font-bold tracking-tight mb-2 text-[#0F172A] dark:text-[#F8FAFC] font-['Plus_Jakarta_Sans']">
          PYQ PDF to Handwritten Solutions &amp; Formula Hub
        </h2>

        <p className="text-[#334155] dark:text-[#CBD5E1] text-xs sm:text-sm md:text-base max-w-2xl mx-auto">
          Upload any Previous Year Question Paper PDF to generate complete, detailed handwritten-style answers with diagrams, or search topic-wise PYQs.
        </p>

        {/* Mode Switcher */}
        <div className="mt-5 flex flex-col sm:inline-flex sm:flex-row items-stretch sm:items-center w-full sm:w-auto bg-slate-100 dark:bg-slate-900/80 p-1 rounded-xl border border-slate-200 dark:border-slate-800 gap-1">
          <button
            type="button"
            onClick={() => setHubMode('upload')}
            className={`px-3.5 sm:px-4 py-2 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
              hubMode === 'upload'
                ? 'bg-white dark:bg-[#1B2640] text-indigo-600 dark:text-indigo-400 shadow-sm border border-slate-200/80 dark:border-slate-700'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <PenTool className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">📄 Upload PYQ PDF → Handwritten Solutions</span>
            <span className="text-[9px] px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-900/50 text-emerald-700 dark:text-emerald-300 font-bold shrink-0">NEW</span>
          </button>

          <button
            type="button"
            onClick={() => setHubMode('search')}
            className={`px-3.5 sm:px-4 py-2 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
              hubMode === 'search'
                ? 'bg-white dark:bg-[#1B2640] text-indigo-600 dark:text-indigo-400 shadow-sm border border-slate-200/80 dark:border-slate-700'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <Search className="w-3.5 h-3.5 shrink-0" />
            <span>🔍 Search Topic PYQs &amp; Formulas</span>
          </button>
        </div>
      </div>

      {/* ══════════════════════════════════════════════════════
          MODE 1: UPLOAD PYQ PDF -> HANDWRITTEN DETAILED SOLUTIONS
         ══════════════════════════════════════════════════════ */}
      {hubMode === 'upload' && (
        <form
          onSubmit={handleSolveUploadedPaper}
          className="p-5 sm:p-7 rounded-2xl border shadow-sm mb-8 space-y-5 bg-white dark:bg-[#131B2E] border-[#E2E8F0] dark:border-[#23314F]"
        >
          {/* Dropzone */}
          <div
            onDragOver={(e) => { e.preventDefault(); setIsDragging(true); }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDragging(false);
              const f = e.dataTransfer?.files?.[0];
              if (f) handleFilePicked(f);
            }}
            onClick={() => fileInputRef.current?.click()}
            className={`rounded-2xl border-2 border-dashed p-6 sm:p-8 text-center cursor-pointer transition-all ${
              isDragging
                ? 'border-indigo-500 bg-indigo-50/70 dark:bg-indigo-950/40'
                : selectedFile
                ? 'border-emerald-400 bg-emerald-50/40 dark:bg-emerald-950/20'
                : 'border-slate-300 dark:border-slate-700 bg-[#F8FAFC] dark:bg-[#0B0F17] hover:border-indigo-400'
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept="application/pdf,image/png,image/jpeg,image/webp"
              onChange={(e) => handleFilePicked(e.target.files?.[0])}
              className="hidden"
            />

            {selectedFile ? (
              <div className="flex flex-col items-center gap-2">
                <div className="w-12 h-12 rounded-2xl bg-emerald-100 dark:bg-emerald-900/50 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
                  <FileText className="w-6 h-6" />
                </div>
                <div className="font-bold text-sm text-slate-900 dark:text-white">
                  {selectedFile.name}
                </div>
                <div className="text-xs text-slate-500 dark:text-slate-400 font-mono">
                  {(selectedFile.size / (1024 * 1024)).toFixed(2)} MB • Ready for detailed handwritten solving
                </div>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelectedFile(null);
                    if (fileInputRef.current) fileInputRef.current.value = '';
                  }}
                  className="mt-1 px-3 py-1 rounded-lg text-xs font-semibold text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 inline-flex items-center gap-1"
                >
                  <X className="w-3.5 h-3.5" /> Remove File
                </button>
              </div>
            ) : (
              <div className="flex flex-col items-center gap-2">
                <div className="w-12 h-12 rounded-2xl bg-indigo-100 dark:bg-indigo-900/40 text-indigo-600 dark:text-indigo-400 flex items-center justify-center">
                  <Upload className="w-6 h-6" />
                </div>
                <div className="font-bold text-sm sm:text-base text-slate-900 dark:text-white">
                  Click to Upload or Drag &amp; Drop PYQ Question Paper PDF
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md">
                  Supports digital &amp; scanned PDFs (.pdf) or photos (.png, .jpg, .webp) up to 15 MB. Every question gets step-by-step handwritten copy solutions &amp; SVG diagrams!
                </p>
              </div>
            )}
          </div>

          {/* Exam / University Tag + Language Info */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="px-4 py-2.5 rounded-xl border border-[#E2E8F0] dark:border-[#23314F] bg-[#F8FAFC] dark:bg-[#0B0F17] focus-within:border-indigo-500">
              <label className="text-[10px] font-bold uppercase tracking-wider text-[#64748B] dark:text-[#94A3B8] block mb-1">
                Exam / University Pattern (Optional)
              </label>
              <input
                type="text"
                placeholder="e.g. AKTU B.Tech, CBSE 12th, GATE, JEE Main (or auto-detect)"
                value={uploadExam}
                onChange={(e) => setUploadExam(e.target.value)}
                className="w-full bg-transparent text-sm text-[#0F172A] dark:text-[#F8FAFC] focus:outline-none placeholder-slate-400 dark:placeholder-slate-500"
              />
            </div>

            <div className="px-4 py-2.5 rounded-xl border border-[#E2E8F0] dark:border-[#23314F] bg-[#F8FAFC] dark:bg-[#0B0F17] flex items-center justify-between gap-2">
              <div>
                <span className="text-[10px] font-bold uppercase tracking-wider text-[#64748B] dark:text-[#94A3B8] block">
                  Solution Language &amp; Style
                </span>
                <span className="text-sm font-bold text-indigo-600 dark:text-indigo-400">
                  ✍️ Handwritten Copy ({selectedLang})
                </span>
              </div>
              <span className="text-[11px] font-mono px-2.5 py-1 rounded-lg bg-indigo-500/10 text-indigo-600 dark:text-indigo-300 border border-indigo-500/20">
                SVG Diagrams + PDF Export
              </span>
            </div>
          </div>

          <div className="flex items-center gap-1.5 overflow-x-auto py-1">
            <span className="text-xs text-[#64748B] dark:text-[#94A3B8] shrink-0 font-medium">Quick Exam:</span>
            {SAMPLE_EXAMS.map((item, idx) => (
              <button
                key={idx}
                type="button"
                onClick={() => setUploadExam(item)}
                className={`text-xs px-2.5 py-1 rounded-full border transition-all shrink-0 cursor-pointer ${
                  uploadExam === item
                    ? 'bg-indigo-50 dark:bg-indigo-950/40 text-indigo-600 dark:text-indigo-400 border-indigo-400/40 font-semibold'
                    : 'bg-[#F1F5F9] dark:bg-[#1B2640] border-[#E2E8F0] dark:border-[#23314F] text-[#334155] dark:text-[#CBD5E1]'
                }`}
              >
                {item}
              </button>
            ))}
          </div>

          {pdfLoading && (
            <div className="p-4 rounded-xl border border-indigo-200 dark:border-indigo-900 bg-indigo-50/50 dark:bg-indigo-950/30 flex items-center gap-3 text-xs">
              <Loader2 className="w-5 h-5 animate-spin text-indigo-600 shrink-0" />
              <div>
                <div className="font-bold text-slate-900 dark:text-white">
                  Reading every page of {selectedFile?.name} &amp; writing detailed handwritten solutions...
                </div>
                <div className="text-slate-500 dark:text-slate-400 mt-0.5">
                  Extracting all questions, derivations, numerical steps, formulas, and exam-copy SVG diagrams (usually takes 15–40 seconds).
                </div>
              </div>
            </div>
          )}

          {pdfError && (
            <div className="p-3.5 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 text-red-700 dark:text-red-300 text-xs flex items-start gap-2.5">
              <AlertCircle className="w-4 h-4 text-red-500 shrink-0 mt-0.5" />
              <div className="flex-1 space-y-2">
                <p className="font-semibold">{pdfError}</p>
                {onOpenApiSettings && (!geminiConfigured || /api key|quota|401|missing/i.test(pdfError)) && (
                  <button
                    type="button"
                    onClick={onOpenApiSettings}
                    className="px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white font-bold text-xs cursor-pointer"
                  >
                    ⚙️ Add / Update Gemini API Key
                  </button>
                )}
              </div>
            </div>
          )}

          <div className="flex items-center justify-end">
            <button
              type="submit"
              disabled={pdfLoading || !selectedFile}
              className="w-full sm:w-auto px-6 py-3 rounded-xl bg-indigo-600 hover:bg-indigo-700 dark:bg-indigo-500 dark:hover:bg-indigo-600 text-white font-bold text-xs sm:text-sm flex items-center justify-center gap-2 shadow-sm disabled:opacity-50 transition-all cursor-pointer"
            >
              {pdfLoading ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin text-white" />
                  <span>Generating Handwritten Solutions...</span>
                </>
              ) : (
                <>
                  <PenTool className="w-4 h-4" />
                  <span>✍️ Generate Handwritten Detailed Solutions</span>
                </>
              )}
            </button>
          </div>
        </form>
      )}

      {/* ══════════════════════════════════════════════════════
          MODE 2: SEARCH TOPIC PYQS & FORMULAS
         ══════════════════════════════════════════════════════ */}
      {hubMode === 'search' && (
        <>
          <form
            onSubmit={handleSearch}
            className="p-4 sm:p-5 rounded-2xl border shadow-sm mb-6 space-y-3 sm:space-y-4 bg-white dark:bg-[#131B2E] border-[#E2E8F0] dark:border-[#23314F]"
          >
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div className="px-4 py-2.5 rounded-xl border border-[#E2E8F0] dark:border-[#23314F] bg-[#F8FAFC] dark:bg-[#0B0F17] focus-within:bg-white dark:focus-within:bg-[#0B0F17] focus-within:border-indigo-500">
                <label className="text-[10px] font-bold uppercase tracking-wider text-[#64748B] dark:text-[#94A3B8] block mb-1">
                  Subject or Topic Name *
                </label>
                <input
                  type="text"
                  placeholder="e.g. Newton's Laws, Binary Trees, Chemical Bonding, Calculus"
                  value={topic}
                  onChange={(e) => setTopic(e.target.value)}
                  className="w-full bg-transparent text-sm text-[#0F172A] dark:text-[#F8FAFC] focus:outline-none placeholder-slate-400 dark:placeholder-slate-500"
                  required
                />
              </div>

              <div className="px-4 py-2.5 rounded-xl border border-[#E2E8F0] dark:border-[#23314F] bg-[#F8FAFC] dark:bg-[#0B0F17] focus-within:bg-white dark:focus-within:bg-[#0B0F17] focus-within:border-indigo-500">
                <label className="text-[10px] font-bold uppercase tracking-wider text-[#64748B] dark:text-[#94A3B8] block mb-1">
                  Target Exam / University
                </label>
                <input
                  type="text"
                  placeholder="e.g. JEE Main, NEET, CBSE 12th, GATE, AKTU B.Tech"
                  value={exam}
                  onChange={(e) => setExam(e.target.value)}
                  className="w-full bg-transparent text-sm text-[#0F172A] dark:text-[#F8FAFC] focus:outline-none placeholder-slate-400 dark:placeholder-slate-500"
                />
              </div>
            </div>

            <div className="flex items-center gap-1.5 overflow-x-auto py-1">
              <span className="text-xs text-[#64748B] dark:text-[#94A3B8] shrink-0 font-medium">Quick Exam:</span>
              {SAMPLE_EXAMS.map((item, idx) => (
                <button
                  key={idx}
                  type="button"
                  onClick={() => setExam(item)}
                  className={`text-xs px-2.5 py-1 rounded-full border transition-all shrink-0 cursor-pointer ${
                    exam === item
                      ? 'bg-indigo-50 dark:bg-indigo-950/40 text-indigo-600 dark:text-indigo-400 border-indigo-400/40 font-semibold'
                      : 'bg-[#F1F5F9] dark:bg-[#1B2640] border-[#E2E8F0] dark:border-[#23314F] text-[#334155] dark:text-[#CBD5E1] hover:text-[#0F172A]'
                  }`}
                >
                  {item}
                </button>
              ))}
            </div>

            {searchError && (
              <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 text-red-700 dark:text-red-300 text-xs flex items-start gap-2">
                <AlertCircle className="w-4 h-4 text-red-500 shrink-0 mt-0.5" />
                <div className="flex-1 space-y-1.5">
                  <p>{searchError}</p>
                  {onOpenApiSettings && (!geminiConfigured || /api key|quota|401|missing/i.test(searchError)) && (
                    <button
                      type="button"
                      onClick={onOpenApiSettings}
                      className="px-3 py-1 rounded-lg bg-red-600 hover:bg-red-700 text-white font-bold text-xs cursor-pointer"
                    >
                      ⚙️ Add / Update Gemini API Key
                    </button>
                  )}
                </div>
              </div>
            )}

            <div className="flex items-center justify-end">
              <button
                type="submit"
                disabled={loading || !topic.trim()}
                className="w-full sm:w-auto px-6 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 dark:bg-indigo-500 dark:hover:bg-indigo-600 text-white font-semibold text-xs sm:text-sm flex items-center justify-center gap-2 shadow-sm disabled:opacity-50 transition-all cursor-pointer"
              >
                {loading ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin text-white" />
                    <span>Searching...</span>
                  </>
                ) : (
                  <>
                    <Search className="w-4 h-4" />
                    <span>Search TOP PYQs &amp; Formulas</span>
                  </>
                )}
              </button>
            </div>
          </form>

          {/* Popular Subjects Cards */}
          <div className="mb-8">
            <div className="flex items-center justify-between mb-3">
              <span className="text-xs font-bold uppercase tracking-wider text-[#2563EB] dark:text-[#60A5FA] font-mono flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5" />
                <span>Suggested Exam Topics</span>
              </span>
              <span className="text-[11px] text-slate-400 font-mono">
                Click any card to auto-search
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2.5">
              {POPULAR_SUBJECTS.map((subj, idx) => (
                <div
                  key={idx}
                  onClick={() => handleQuickSubjectClick(subj)}
                  className="p-3 rounded-xl border border-[#E2E8F0] dark:border-[#23314F] bg-white dark:bg-[#131B2E] hover:border-[#2563EB] dark:hover:border-[#3B82F6] hover:shadow-sm cursor-pointer transition-all flex items-center justify-between gap-2 group"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="text-lg shrink-0">{subj.icon}</span>
                    <div className="min-w-0">
                      <h4 className="text-xs font-bold text-[#0F172A] dark:text-[#F8FAFC] group-hover:text-[#2563EB] dark:group-hover:text-[#60A5FA] transition-colors truncate">
                        {subj.name}
                      </h4>
                      <span className="text-[10px] text-slate-400 font-mono">
                        {subj.exam}
                      </span>
                    </div>
                  </div>
                  <span className="text-[#2563EB] dark:text-[#60A5FA] text-xs font-bold shrink-0 opacity-0 group-hover:opacity-100 transition-opacity">
                    →
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* Search Results */}
          {result && (
            <div id="pyq-results-section" className="space-y-8 animate-fade-slide-up">

              <div className="p-5 rounded-2xl border shadow-sm flex items-center justify-between gap-4 flex-wrap bg-white dark:bg-[#131B2E] border-[#E2E8F0] dark:border-[#23314F]">
                <div>
                  <span className="text-xs font-mono font-bold uppercase tracking-wider text-emerald-600 dark:text-emerald-400">
                    EXAM DOSSIER READY
                  </span>
                  <h3 className="text-xl md:text-2xl font-bold mt-0.5 text-[#0F172A] dark:text-[#F8FAFC]">
                    {result.topic} ({result.examOrUniversity})
                  </h3>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    const cleanTitle = (result.topic || 'Exam_PYQs').replace(/[^a-zA-Z0-9_-]/g, '_');
                    const content = document.getElementById('pyq-results-section');
                    if (!content) return;
                    const blob = new Blob(['\ufeff', `<html><head><meta charset='utf-8'></head><body>${content.innerHTML}</body></html>`], { type: 'application/msword' });
                    const a = document.createElement('a');
                    a.href = URL.createObjectURL(blob);
                    a.download = `${cleanTitle}_Formula_PYQs.doc`;
                    a.click();
                  }}
                  className="px-4 py-2 rounded-xl bg-[#2563EB] hover:bg-blue-700 text-white text-xs font-bold flex items-center gap-2 cursor-pointer shadow-sm transition-all"
                >
                  <Download className="w-3.5 h-3.5" /> Download Sheet
                </button>
              </div>

              {result.formulaSheet && result.formulaSheet.length > 0 && (
                <div className="p-6 md:p-8 rounded-2xl border shadow-sm bg-white dark:bg-[#131B2E] border-[#E2E8F0] dark:border-[#23314F] text-[#0F172A] dark:text-[#F8FAFC]">
                  <div className="flex items-center gap-2 mb-6">
                    <Calculator className="w-5 h-5 text-[#2563EB] dark:text-[#60A5FA]" />
                    <h3 className="text-xl font-bold font-['Plus_Jakarta_Sans']">Formula Cheat Sheet</h3>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {result.formulaSheet.map((item, idx) => (
                      <div
                        key={idx}
                        className="p-4 rounded-xl border border-[#E2E8F0] dark:border-[#23314F] bg-[#F8FAFC] dark:bg-[#0B0F17] transition-all"
                      >
                        <div className="flex items-center justify-between mb-2">
                          <h4 className="font-bold text-sm text-[#2563EB] dark:text-[#60A5FA]">{item.title}</h4>
                          <button
                            type="button"
                            onClick={() => copyFormula(item.formula, idx)}
                            className="text-[10px] px-2 py-0.5 rounded bg-[#EFF6FF] dark:bg-[#3B82F6]/20 text-[#2563EB] dark:text-[#60A5FA] font-mono flex items-center gap-1"
                          >
                            {copiedFormula === idx ? <Check className="w-3 h-3 text-emerald-500" /> : <Copy className="w-3 h-3" />}
                            <span>{copiedFormula === idx ? 'Copied' : 'Copy'}</span>
                          </button>
                        </div>

                        <div className="p-3 rounded-xl bg-white dark:bg-[#131B2E] border border-[#E2E8F0] dark:border-[#23314F] text-center my-2 font-mono text-sm md:text-base font-bold text-[#0F172A] dark:text-[#F8FAFC]">
                          <KaTeXInline formula={item.formula} />
                        </div>

                        <p className="text-xs text-[#334155] dark:text-[#CBD5E1] mt-2">{item.explanation}</p>
                        {item.examTip && (
                          <p className="text-[11px] text-[#2563EB] dark:text-[#60A5FA] font-semibold mt-2 bg-[#EFF6FF] dark:bg-[#3B82F6]/10 p-2 rounded-lg border border-[#2563EB]/20">
                            ⭐ {item.examTip}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {result.pyqs && result.pyqs.length > 0 && (
                <div className="p-6 md:p-8 rounded-2xl border shadow-sm bg-white dark:bg-[#131B2E] border-[#E2E8F0] dark:border-[#23314F]">
                  <div className="flex items-center justify-between gap-2 mb-6">
                    <div className="flex items-center gap-2">
                      <FileSpreadsheet className="w-5 h-5 text-amber-500" />
                      <h3 className="text-xl font-bold text-[#0F172A] dark:text-[#F8FAFC]">
                        Target Exam Questions &amp; Solutions
                      </h3>
                    </div>
                    <span className="text-xs font-mono font-bold text-amber-500">{result.pyqs.length} Verified</span>
                  </div>

                  <div className="space-y-4">
                    {result.pyqs.map((pyq, idx) => {
                      const isExpanded = expandedSolutions[idx];
                      const chosenOpt = selectedOptions[idx];

                      return (
                        <div
                          key={idx}
                          className="rounded-2xl border border-[#E2E8F0] dark:border-[#23314F] overflow-hidden bg-[#F8FAFC] dark:bg-[#0B0F17]"
                        >
                          <div className="p-5">
                            <div className="flex items-center gap-2 mb-2 flex-wrap">
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/15 text-amber-600 dark:text-amber-400 border border-amber-500/30">
                                {pyq.examName || result.examOrUniversity}
                              </span>
                              <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-blue-500/15 text-blue-600 dark:text-blue-400 font-bold">
                                {pyq.year || 'Exam-pattern based'}
                              </span>
                            </div>

                            <h4 className="font-bold text-sm md:text-base leading-snug mb-3 text-[#0F172A] dark:text-[#F8FAFC]">
                              Q{idx + 1}. <FormattedText text={pyq.question} />
                            </h4>

                            {pyq.options && pyq.options.length > 0 && (
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mb-3">
                                {pyq.options.map((opt, oi) => {
                                  const isSelected = chosenOpt === oi;
                                  const isCorrect = (pyq.correctAnswer || '').includes(String.fromCharCode(65 + oi));
                                  let optClass = 'bg-white dark:bg-[#131B2E] border-[#E2E8F0] dark:border-[#23314F]';
                                  if (chosenOpt !== undefined) {
                                    if (isCorrect) optClass = 'bg-emerald-500/15 border-emerald-500 text-emerald-600 dark:text-emerald-400 font-bold';
                                    else if (isSelected) optClass = 'bg-red-500/15 border-red-500 text-red-600 dark:text-red-400';
                                  }

                                  return (
                                    <button
                                      key={oi}
                                      type="button"
                                      onClick={() => setSelectedOptions(prev => ({ ...prev, [idx]: oi }))}
                                      className={`p-2.5 rounded-xl border text-left text-xs transition-all flex items-start gap-2 ${optClass}`}
                                    >
                                      <span className="w-5 h-5 rounded-full border flex items-center justify-center font-bold text-[10px] shrink-0 mt-0.5">
                                        {String.fromCharCode(65 + oi)}
                                      </span>
                                      <span className="flex-1 min-w-0"><FormattedText text={opt} /></span>
                                    </button>
                                  );
                                })}
                              </div>
                            )}

                            <div className="flex items-center justify-between pt-2 border-t border-slate-200 dark:border-slate-800">
                              <span className="text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                                {chosenOpt !== undefined ? `Answer: ${pyq.correctAnswer}` : 'Click option to test'}
                              </span>
                              <button
                                type="button"
                                onClick={() => toggleSolution(idx)}
                                className="text-xs font-bold text-indigo-600 dark:text-indigo-400 flex items-center gap-1 cursor-pointer"
                              >
                                <span>{isExpanded ? 'Hide Solution' : 'View Solution'}</span>
                                {isExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                              </button>
                            </div>
                          </div>

                          {isExpanded && (
                            <div className="p-5 pt-3 border-t border-[#E2E8F0] dark:border-[#23314F] bg-white dark:bg-[#131B2E]">
                              <span className="text-xs font-mono font-bold text-emerald-600 dark:text-emerald-400 block mb-2">
                                Step-by-Step Marking Scheme Solution:
                              </span>
                              <div className="text-xs sm:text-sm font-sans whitespace-pre-wrap leading-relaxed bg-[#F8FAFC] dark:bg-[#0B0F17] p-3 rounded-xl border border-slate-200 dark:border-slate-800 text-slate-800 dark:text-slate-200">
                                <FormattedText text={pyq.solution} />
                              </div>

                              {pyq.shortTrick && (
                                <div className="mt-2.5 p-3 rounded-xl bg-orange-500/10 border border-orange-500/30 text-xs font-semibold text-orange-700 dark:text-orange-400">
                                  ⚡ <strong>Short Trick / Elimination:</strong> <FormattedText text={pyq.shortTrick} />
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

            </div>
          )}
        </>
      )}

    </div>
  );
}
