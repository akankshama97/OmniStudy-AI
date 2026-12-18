import React, { useState, useEffect, Component } from 'react';
import Navbar from './components/Navbar';
import YouTubeInput from './components/YouTubeInput';
import NotebookNotesView from './components/NotebookNotesView';
import MultilingualChatbot from './components/MultilingualChatbot';
import PYQFormulaHub from './components/PYQFormulaHub';
import SavedNotesList from './components/SavedNotesList';
import {
  processYouTubeVideo,
  translateNoteApi,
  checkBackendHealth,
  verifyGeminiApiKeyApi,
  getStoredApiKey,
  setStoredApiKey,
  CUSTOM_API_URL_STORAGE_KEY
} from './services/api';
import { SAMPLE_NOTES, SAMPLE_NOTES_MAP, getSampleNote } from './services/sampleNotes';
import { Sparkles, RefreshCw, AlertTriangle, X, Shield, Info, Mail, ExternalLink, KeyRound, CheckCircle2 } from 'lucide-react';
import HomepageSections from './components/HomepageSections';

// Routing Helpers for URL-synchronized multi-page navigation
export const pathToTab = (pathname) => {
  const p = (pathname || '').toLowerCase().replace(/\/$/, '') || '/';
  if (p === '/pyq' || p.startsWith('/pyq/')) return 'pyq';
  if (p === '/doubt-solver' || p === '/chatbot' || p === '/doubt') return 'chatbot';
  if (p === '/saved' || p === '/library' || p === '/saved-notes') return 'saved';
  return 'generator';
};

export const tabToPath = (tab) => {
  if (tab === 'pyq') return '/pyq';
  if (tab === 'chatbot') return '/doubt-solver';
  if (tab === 'saved') return '/saved';
  return '/notes';
};

class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, error: null };
  }
  static getDerivedStateFromError(error) {
    return { hasError: true, error };
  }
  componentDidCatch(error, info) {
    console.error('OmniStudy UI ErrorBoundary caught error:', error, info);
  }
  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen flex items-center justify-center p-6 bg-[#0B0F17] text-white">
          <div className="max-w-md p-8 rounded-3xl bg-[#131B2E] border border-red-500/30 text-center space-y-4">
            <div className="w-12 h-12 mx-auto rounded-2xl bg-red-500/20 text-red-400 flex items-center justify-center">
              <AlertTriangle className="w-6 h-6" />
            </div>
            <h2 className="text-xl font-bold">Something went wrong</h2>
            <p className="text-sm text-slate-400">
              {this.state.error?.message || 'A temporary display issue occurred. Refreshing will restore your notes.'}
            </p>
            <button
              onClick={() => { this.setState({ hasError: false, error: null }); window.location.reload(); }}
              className="px-5 py-2.5 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] text-white font-bold text-sm inline-flex items-center gap-2 cursor-pointer"
            >
              <RefreshCw className="w-4 h-4" />
              <span>Reload App</span>
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export default function App() {
  // Multi-page routing state synchronized with browser URL
  const [activeTab, setActiveTab] = useState(() => {
    if (typeof window !== 'undefined') {
      return pathToTab(window.location.pathname);
    }
    return 'generator';
  });

  const [selectedLang, setSelectedLang] = useState(() =>
    typeof window !== 'undefined' ? localStorage.getItem('omnistudy_selected_lang') || 'Hinglish' : 'Hinglish'
  );
  const [theme, setTheme] = useState(() =>
    typeof window !== 'undefined' ? localStorage.getItem('omni_theme') || 'system' : 'system'
  );
  const [systemIsDark, setSystemIsDark] = useState(() =>
    typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)').matches : false
  );
  
  // Default null so the rich homepage sections & sample cards are visible on landing
  const [currentNote, setCurrentNote] = useState(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState(null);
  const [timestampTutorPrefill, setTimestampTutorPrefill] = useState(null);
  const [footerModal, setFooterModal] = useState(null); // 'about' | 'privacy' | 'contact' | null

  // API Key & Backend Health State (enables instant setup on any new laptop)
  const [geminiConfigured, setGeminiConfigured] = useState(true);
  const [backendOnline, setBackendOnline] = useState(true);
  const [apiModalOpen, setApiModalOpen] = useState(false);
  const [apiKeyInput, setApiKeyInput] = useState(() => getStoredApiKey());
  const [customApiUrlInput, setCustomApiUrlInput] = useState(() => {
    try { return localStorage.getItem(CUSTOM_API_URL_STORAGE_KEY) || ''; } catch { return ''; }
  });
  const [apiKeyStatus, setApiKeyStatus] = useState(null); // { type: 'success'|'error'|'checking', msg }

  const refreshBackendHealth = async () => {
    try {
      const h = await checkBackendHealth();
      setBackendOnline(true);
      setGeminiConfigured(Boolean(h?.geminiConfigured || getStoredApiKey()));
    } catch (e) {
      setBackendOnline(false);
      // If local browser key is present, keep configured=true visually, else false
      setGeminiConfigured(Boolean(getStoredApiKey()));
    }
  };

  useEffect(() => {
    refreshBackendHealth();
  }, []);

  const handleSaveApiKeySettings = async (e) => {
    e.preventDefault();
    const trimmedKey = apiKeyInput.trim();
    const trimmedUrl = customApiUrlInput.trim();

    try {
      if (trimmedUrl) {
        localStorage.setItem(CUSTOM_API_URL_STORAGE_KEY, trimmedUrl);
      } else {
        localStorage.removeItem(CUSTOM_API_URL_STORAGE_KEY);
      }
    } catch (_) {}

    if (!trimmedKey) {
      setStoredApiKey('');
      setApiKeyStatus({ type: 'success', msg: 'Cleared custom browser API key. Using server default (.env) if configured.' });
      await refreshBackendHealth();
      return;
    }

    setApiKeyStatus({ type: 'checking', msg: 'Verifying Gemini API key with Google AI...' });
    try {
      const res = await verifyGeminiApiKeyApi(trimmedKey);
      if (res?.valid) {
        setStoredApiKey(trimmedKey);
        setGeminiConfigured(true);
        setBackendOnline(true);
        setError(null);
        setApiKeyStatus({ type: 'success', msg: `Verified! (${res.modelCount || 'Multiple'} Gemini models ready). You can generate notes now.` });
      } else {
        setApiKeyStatus({ type: 'error', msg: res?.error || 'Invalid Gemini API key.' });
      }
    } catch (err) {
      const msg = err.response?.data?.error || err.message || 'Could not reach backend to verify key.';
      // Still save locally if backend was temporarily unreachable so user doesn't lose input
      setApiKeyStatus({ type: 'error', msg });
    }
  };

  // Centralized navigation handler that updates both tab and browser history URL
  const navigate = (target, options = {}) => {
    let nextTab = 'generator';
    let nextPath = '/notes';

    if (typeof target === 'string') {
      if (target.startsWith('/')) {
        nextPath = target;
        nextTab = pathToTab(target);
      } else {
        nextTab = target;
        nextPath = tabToPath(target);
      }
    }

    if (options.resetNotes) {
      setCurrentNote(null);
    }

    setActiveTab(nextTab);
    if (typeof window !== 'undefined') {
      if (window.location.pathname !== nextPath) {
        window.history.pushState({ tab: nextTab }, '', nextPath);
      }
      window.scrollTo(0, 0);
    }
  };

  // Browser Back/Forward navigation listener (popstate)
  useEffect(() => {
    const handlePopState = () => {
      const tab = pathToTab(window.location.pathname);
      setActiveTab(tab);
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  // Dynamic document title based on current page and active note
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const titles = {
      generator: currentNote
        ? `${currentNote.chapter || currentNote.title || 'Notes'} - OmniStudy AI`
        : 'OmniStudy AI - Smart YouTube Notes & Blackboard Extractor',
      pyq: 'OmniStudy AI - Previous Year Questions (PYQs) & Formulas',
      chatbot: 'OmniStudy AI - Multilingual AI Doubt Solver & Tutor',
      saved: 'OmniStudy AI - Saved Notes Library'
    };
    document.title = titles[activeTab] || 'OmniStudy AI';
  }, [activeTab, currentNote]);

  // Close modals on Escape key
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        if (footerModal) setFooterModal(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [footerModal]);

  const handleOpenGeneralDoubt = () => {
    setTimestampTutorPrefill(null);
    navigate('chatbot');
  };

  const handleOpenTimestampTutor = (prefillData) => {
    setTimestampTutorPrefill(prefillData || { timestamp: '00:00', videoTitle: currentNote?.title || '' });
    navigate('chatbot');
  };

  // Listen to OS prefers-color-scheme changes
  useEffect(() => {
    if (!window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const handler = (e) => setSystemIsDark(e.matches);
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, []);

  const isDark = theme === 'system' ? systemIsDark : theme === 'dark';

  // Apply dark class to documentElement and body
  useEffect(() => {
    try {
      localStorage.setItem('omni_theme', theme);
    } catch (e) {}
    document.documentElement.classList.toggle('dark', isDark);
    document.body.className = isDark ? 'dark dark-mode' : 'light';
  }, [theme, isDark]);

  // Language switching helper
  const handleChangeLanguage = async (newLang) => {
    setSelectedLang(newLang);
    try {
      localStorage.setItem('omnistudy_selected_lang', newLang);
    } catch (e) {}

    // Only attempt note re-translation if actively on the notes generator tab
    if (activeTab !== 'generator' || !currentNote) return;

    // Check sample presets (presets and demos)
    const sampleIds = ['dstl-full-playlist-ebook', 'coa-unit-1', 'kKKM8Y-u7ds', 'RBSGKlAoi3w'];
    const matchedId = sampleIds.find(id => currentNote.videoId && currentNote.videoId.includes(id));

    if (matchedId) {
      const updatedSample = getSampleNote(matchedId, newLang);
      setCurrentNote(updatedSample);
      return;
    }

    // For custom notes, translate via backend API
    try {
      setIsLoading(true);
      const res = await translateNoteApi(currentNote, newLang);
      if (res && res.success && res.note) {
        setCurrentNote(res.note);
      }
    } catch (err) {
      console.warn('Note translation fallback:', err.message);
      setCurrentNote(prev => ({ ...prev, language: newLang }));
    } finally {
      setIsLoading(false);
    }
  };

  const handleUpdateNote = (updatedNote) => {
    if (!updatedNote) return;
    setCurrentNote(updatedNote);
    try {
      if (updatedNote.videoId) {
        localStorage.setItem(`omnistudy_edited_note_${updatedNote.videoId}`, JSON.stringify(updatedNote));
      }
      localStorage.setItem('omnistudy_current_active_note', JSON.stringify(updatedNote));
    } catch (e) {
      console.warn('LocalStorage save error:', e);
    }
  };

  const handleProcessVideo = async (videoUrl, selectedExam = 'Auto-detect', noteStyle = 'detailed', maxMinutes = null) => {
    setIsLoading(true);
    setError(null);

    // Preset sample cards load instant rich demo notes
    const sampleIds = ['dstl-full-playlist-ebook', 'coa-unit-1', 'kKKM8Y-u7ds', 'RBSGKlAoi3w'];
    const matchedSampleId = sampleIds.find(id => videoUrl.includes(id));
    if (matchedSampleId) {
      setCurrentNote(getSampleNote(matchedSampleId, selectedLang));
      setIsLoading(false);
      navigate('generator');
      return;
    }

    try {
      const result = await processYouTubeVideo(videoUrl, selectedLang, selectedExam, maxMinutes);
      if (result.success && result.note) {
        setCurrentNote(result.note);
        navigate('generator');
        return;
      }
      throw new Error(result.error || 'Failed to process YouTube video.');
    } catch (err) {
      const errCode = err.response?.data?.code || err.code;
      const errMsg = err.response?.data?.error || err.message || 'Something went wrong while generating notes.';
      setError(errMsg);
      if (errCode === 'MISSING_API_KEY' || errCode === 'INVALID_API_KEY' || err.response?.status === 401) {
        setGeminiConfigured(false);
        setApiModalOpen(true);
      }
    } finally {
      setIsLoading(false);
    }
  };

  // Handle URL query parameter from Chrome Extension or external link
  useEffect(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      const urlParam = params.get('url');
      if (urlParam) {
        handleProcessVideo(urlParam);
      }
    }
  }, []);

  const bg   = isDark ? 'app-bg-dark' : 'app-bg-light';
  const text = isDark ? 'text-[#F8FAFC]' : 'text-[#0F172A]';

  return (
    <ErrorBoundary>
      <div className={`min-h-screen flex flex-col font-sans w-full max-w-full overflow-x-hidden ${bg} ${text}`}
           style={{ transition: 'background 0.2s, color 0.2s' }}>

      {/* Navbar with Sun/Moon/System and Language Toggle + Multi-Page Routing */}
      <Navbar
        activeTab={activeTab}
        setActiveTab={setActiveTab}
        onNavigate={navigate}
        onResetNotes={() => {
          setCurrentNote(null);
          navigate('/notes', { resetNotes: true });
        }}
        selectedLang={selectedLang}
        setSelectedLang={handleChangeLanguage}
        theme={theme}
        setTheme={setTheme}
        isDark={isDark}
        geminiConfigured={geminiConfigured}
        onOpenApiSettings={() => {
          setApiKeyStatus(null);
          setApiModalOpen(true);
        }}
      />

      <main className="flex-1 w-full max-w-full overflow-x-hidden pb-16 md:pb-0">
        {/* ── Page 1: Notes Generator & Classroom Copy (Persistent, Never Unmounts) ── */}
        <div className={activeTab === 'generator' ? 'block animate-fade-slide-up w-full max-w-full overflow-x-hidden' : 'hidden'}>
          {currentNote ? (
            <div id="student-notes-section" className="relative animate-fade-slide-up">
              {/* Clean Top Workspace Navigation Bar */}
              <div className="max-w-6xl mx-auto px-4 my-4 flex items-center justify-between flex-wrap gap-3 border-b border-slate-200 dark:border-slate-800 pb-3">
                <button
                  type="button"
                  onClick={() => {
                    setCurrentNote(null);
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                  }}
                  className="px-4 py-2 rounded-xl text-xs font-bold border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#131B2E] text-slate-700 dark:text-slate-300 hover:border-indigo-500 hover:text-indigo-600 dark:hover:text-indigo-400 transition-all shadow-xs cursor-pointer flex items-center gap-1.5"
                  title="Return to Lecture Input and Sample Lectures"
                >
                  <span>← Back to Video Input / New Lecture</span>
                </button>

                <div className="flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                  <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                    Active Study Notes: <strong className="text-slate-900 dark:text-white font-bold">{currentNote.chapter || currentNote.title}</strong>
                  </span>
                </div>
              </div>

              <NotebookNotesView
                note={currentNote}
                selectedLang={selectedLang}
                onChangeLanguage={handleChangeLanguage}
                onAskDoubtAboutTopic={handleOpenGeneralDoubt}
                onAskTimestampTutor={handleOpenTimestampTutor}
                onUpdateNote={handleUpdateNote}
                theme={theme}
                isDark={isDark}
                isLoading={isLoading}
              />
            </div>
          ) : (
            <>
              <YouTubeInput
                onProcessVideo={handleProcessVideo}
                isLoading={isLoading}
                error={error}
                theme={theme}
                isDark={isDark}
                selectedLang={selectedLang}
                onChangeLanguage={handleChangeLanguage}
                geminiConfigured={geminiConfigured}
                onOpenApiSettings={() => {
                  setApiKeyStatus(null);
                  setApiModalOpen(true);
                }}
              />
              <HomepageSections onNavigate={navigate} />
            </>
          )}
        </div>

        {/* ── Page 2: Multilingual Doubt Solver & Timestamp AI Tutor ── */}
        <div className={activeTab === 'chatbot' ? 'block animate-fade-slide-up' : 'hidden'}>
          <MultilingualChatbot
            currentNote={currentNote}
            selectedLang={selectedLang}
            onChangeLanguage={handleChangeLanguage}
            theme={theme}
            isDark={isDark}
            timestampTutorPrefill={timestampTutorPrefill}
            onClearTimestampPrefill={() => setTimestampTutorPrefill(null)}
          />
        </div>

        {/* ── Page 3: PYQ Formula Hub & PDF Paper Handwritten Solver ── */}
        <div className={activeTab === 'pyq' ? 'block animate-fade-slide-up' : 'hidden'}>
          <PYQFormulaHub
            selectedLang={selectedLang}
            onChangeLanguage={handleChangeLanguage}
            theme={theme}
            isDark={isDark}
            geminiConfigured={geminiConfigured}
            onOpenApiSettings={() => {
              setApiKeyStatus(null);
              setApiModalOpen(true);
            }}
            onAskDoubtAboutTopic={handleOpenGeneralDoubt}
          />
        </div>

        {/* ── Page 4: Saved Notes Library ── */}
        <div className={activeTab === 'saved' ? 'block animate-fade-slide-up' : 'hidden'}>
          <SavedNotesList
            onSelectNote={(note) => {
              setCurrentNote(note);
              navigate('generator');
            }}
            onGoToGenerator={() => navigate('generator')}
            theme={theme}
            isDark={isDark}
          />
        </div>
      </main>

      {/* Footer with High-Contrast Readable Text and Accessible About / Privacy / Contact Links */}
      <footer className={`border-t py-8 mt-10 mb-16 md:mb-0 transition-colors w-full overflow-hidden ${
        isDark ? 'border-[#23314F] bg-[#131B2E] text-[#E2E8F0]' : 'border-[#E2E8F0] bg-white text-[#1E293B]'
      }`}>
        <div className="max-w-7xl mx-auto px-4 flex flex-col sm:flex-row items-center justify-between gap-5 text-center sm:text-left">
          {/* Brand */}
          <a
            href="/notes"
            onClick={(e) => {
              e.preventDefault();
              navigate('/notes');
            }}
            className="flex items-center gap-2.5 cursor-pointer text-decoration-none"
          >
            <div className="w-7 h-7 rounded-lg bg-[#2563EB] text-white flex items-center justify-center shadow-xs shrink-0">
              <Sparkles className="w-4 h-4 fill-white" aria-hidden="true" />
            </div>
            <div className="flex flex-col text-center sm:text-left">
              <span className={`font-extrabold text-sm sm:text-base font-sans ${isDark ? 'text-white' : 'text-[#0F172A]'}`}>
                OmniStudy AI
              </span>
              <span className="text-xs sm:text-[13px] text-slate-900 dark:text-slate-100 font-semibold font-sans break-words">
                YouTube Lecture to Student Copy Notes
              </span>
            </div>
          </a>

          {/* Right: Accessible Links + Exam badges (Wraps gracefully on 360px mobile) */}
          <div className="flex flex-col sm:flex-row items-center gap-3 sm:gap-6 w-full sm:w-auto">
            <nav className="flex items-center gap-2 sm:gap-4 flex-wrap justify-center font-sans" aria-label="Footer navigation">
              <button
                type="button"
                onClick={() => setFooterModal('about')}
                aria-label="About OmniStudy AI"
                className="text-slate-900 dark:text-slate-100 hover:text-[#2563EB] dark:hover:text-[#60A5FA] transition-colors font-bold text-xs sm:text-[13px] min-h-[44px] px-2.5 py-2 rounded-lg font-sans focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] cursor-pointer"
              >
                About
              </button>
              <span className="text-slate-400 select-none font-bold" aria-hidden="true">·</span>
              <button
                type="button"
                onClick={() => setFooterModal('privacy')}
                aria-label="Privacy Policy"
                className="text-slate-900 dark:text-slate-100 hover:text-[#2563EB] dark:hover:text-[#60A5FA] transition-colors font-bold text-xs sm:text-[13px] min-h-[44px] px-2.5 py-2 rounded-lg font-sans focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] cursor-pointer"
              >
                Privacy
              </button>
              <span className="text-slate-400 select-none font-bold" aria-hidden="true">·</span>
              <button
                type="button"
                onClick={() => setFooterModal('contact')}
                aria-label="Contact and Support"
                className="text-slate-900 dark:text-slate-100 hover:text-[#2563EB] dark:hover:text-[#60A5FA] transition-colors font-bold text-xs sm:text-[13px] min-h-[44px] px-2.5 py-2 rounded-lg font-sans focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] cursor-pointer"
              >
                Contact
              </button>
            </nav>

            {/* Exam and Students Badges: flex-wrap so it never cuts off on mobile */}
            <div className="flex flex-wrap items-center justify-center gap-1.5 text-xs sm:text-[13px] text-slate-900 dark:text-slate-100 font-semibold font-sans max-w-full">
              <span className="bg-slate-100 dark:bg-slate-800/90 px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700">JEE</span>
              <span className="text-slate-400 select-none">•</span>
              <span className="bg-slate-100 dark:bg-slate-800/90 px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700">NEET</span>
              <span className="text-slate-400 select-none">•</span>
              <span className="bg-slate-100 dark:bg-slate-800/90 px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700">CBSE</span>
              <span className="text-slate-400 select-none">•</span>
              <span className="bg-slate-100 dark:bg-slate-800/90 px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700">GATE</span>
              <span className="text-slate-400 select-none">•</span>
              <span className="bg-slate-100 dark:bg-slate-800/90 px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700">College</span>
              <span className="text-slate-400 select-none">•</span>
              <span className="text-[#2563EB] dark:text-[#60A5FA] font-bold px-1">Made for Students</span>
            </div>
          </div>
        </div>

        <p className="text-center text-xs sm:text-[13px] text-slate-800 dark:text-slate-200 mt-4 font-semibold font-sans break-words px-4">
          Made with ❤️ for students · Developed by <strong className="text-slate-950 dark:text-white font-extrabold">Akanksha Maurya</strong>
        </p>
      </footer>

      {/* Gemini API Key & Connection Settings Modal */}
      {apiModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="api-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-black/70 backdrop-blur-sm animate-fade-in"
          onClick={() => setApiModalOpen(false)}
        >
          <div
            className="relative w-full max-w-lg p-5 sm:p-7 rounded-3xl bg-white dark:bg-[#131B2E] border border-slate-200 dark:border-slate-700 shadow-2xl text-slate-800 dark:text-slate-200 animate-fade-slide-up"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-4 border-b border-slate-200 dark:border-slate-800">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-indigo-100 dark:bg-indigo-900/40 text-indigo-600 dark:text-indigo-400 flex items-center justify-center">
                  <KeyRound className="w-5 h-5" />
                </div>
                <div>
                  <h3 id="api-modal-title" className="text-base sm:text-lg font-bold text-slate-900 dark:text-white font-['Plus_Jakarta_Sans']">
                    Gemini API &amp; Server Settings
                  </h3>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Required when running on a new laptop without server/.env.local
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setApiModalOpen(false)}
                aria-label="Close settings modal"
                className="w-9 h-9 rounded-full flex items-center justify-center text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveApiKeySettings} className="py-4 space-y-4 text-xs">
              <div className="flex items-center gap-2 flex-wrap">
                <span className={`px-2.5 py-1 rounded-full font-semibold border ${
                  backendOnline
                    ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                    : 'bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300 border-red-200 dark:border-red-800'
                }`}>
                  {backendOnline ? '● Backend Server Online' : '● Backend Server Offline'}
                </span>
                <span className={`px-2.5 py-1 rounded-full font-semibold border ${
                  geminiConfigured
                    ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                    : 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800'
                }`}>
                  {geminiConfigured ? '● Gemini Key Active' : '● Gemini Key Missing'}
                </span>
              </div>

              <div>
                <label className="block font-bold text-slate-700 dark:text-slate-200 mb-1">
                  Google Gemini API Key
                </label>
                <input
                  type="password"
                  value={apiKeyInput}
                  onChange={(e) => setApiKeyInput(e.target.value)}
                  placeholder="AIzaSy... (Paste key from aistudio.google.com/apikey)"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] text-slate-900 dark:text-white focus:outline-none focus:border-indigo-500"
                />
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                  Stored locally in your browser only. Get a free key at{' '}
                  <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener noreferrer" className="text-indigo-600 dark:text-indigo-400 underline font-semibold">
                    aistudio.google.com/apikey
                  </a>.
                </p>
              </div>

              <div>
                <label className="block font-bold text-slate-700 dark:text-slate-200 mb-1">
                  Backend Server URL (Optional — leave blank for local dev)
                </label>
                <input
                  type="text"
                  value={customApiUrlInput}
                  onChange={(e) => setCustomApiUrlInput(e.target.value)}
                  placeholder="e.g. http://localhost:5000 or https://your-backend.onrender.com"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] text-slate-900 dark:text-white focus:outline-none focus:border-indigo-500"
                />
              </div>

              {apiKeyStatus && (
                <div className={`p-3 rounded-xl border flex items-start gap-2 ${
                  apiKeyStatus.type === 'success'
                    ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300'
                    : apiKeyStatus.type === 'error'
                    ? 'bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-800 text-red-700 dark:text-red-300'
                    : 'bg-indigo-50 dark:bg-indigo-950/40 border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300'
                }`}>
                  {apiKeyStatus.type === 'success' ? <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" /> : <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />}
                  <span>{apiKeyStatus.msg}</span>
                </div>
              )}

              <div className="pt-2 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setApiModalOpen(false)}
                  className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-bold cursor-pointer"
                >
                  Close
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold cursor-pointer"
                >
                  Verify &amp; Save
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Accessible Footer Info Modal (About / Privacy / Contact) */}
      {footerModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="footer-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-black/70 backdrop-blur-sm animate-fade-in"
          onClick={() => setFooterModal(null)}
        >
          <div
            className="relative w-full max-w-lg p-5 sm:p-7 rounded-3xl bg-white dark:bg-[#131B2E] border border-slate-200 dark:border-slate-700 shadow-2xl text-slate-800 dark:text-slate-200 animate-fade-slide-up"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="flex items-center justify-between pb-4 border-b border-slate-200 dark:border-slate-800">
              <div className="flex items-center gap-2.5">
                {footerModal === 'about' && (
                  <div className="w-8 h-8 rounded-xl bg-blue-100 dark:bg-blue-900/40 text-[#2563EB] dark:text-[#60A5FA] flex items-center justify-center">
                    <Info className="w-4 h-4" aria-hidden="true" />
                  </div>
                )}
                {footerModal === 'privacy' && (
                  <div className="w-8 h-8 rounded-xl bg-emerald-100 dark:bg-emerald-900/40 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
                    <Shield className="w-4 h-4" aria-hidden="true" />
                  </div>
                )}
                {footerModal === 'contact' && (
                  <div className="w-8 h-8 rounded-xl bg-sky-100 dark:bg-sky-900/40 text-sky-600 dark:text-sky-400 flex items-center justify-center">
                    <Mail className="w-4 h-4" aria-hidden="true" />
                  </div>
                )}
                <h3 id="footer-modal-title" className="text-base sm:text-lg font-bold text-slate-900 dark:text-white font-['Plus_Jakarta_Sans']">
                  {footerModal === 'about' && 'About OmniStudy AI'}
                  {footerModal === 'privacy' && 'Privacy Policy'}
                  {footerModal === 'contact' && 'Contact & Support'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setFooterModal(null)}
                aria-label="Close modal"
                className="w-10 h-10 rounded-full flex items-center justify-center text-slate-500 hover:text-slate-800 dark:hover:white hover:bg-slate-100 dark:hover:bg-slate-800 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] cursor-pointer"
              >
                <X className="w-5 h-5" aria-hidden="true" />
              </button>
            </div>

            {/* Modal Content */}
            <div className="py-4 text-xs sm:text-sm text-slate-600 dark:text-slate-300 space-y-3 leading-relaxed">
              {footerModal === 'about' && (
                <>
                  <p>
                    <strong>OmniStudy AI</strong> transforms any YouTube educational lecture or full playlist into comprehensive student-copy notes with blackboard SVG diagrams, mathematical equations, teacher tips, and top previous year exam questions (PYQs).
                  </p>
                  <div className="bg-slate-50 dark:bg-slate-900/60 p-3.5 rounded-2xl border border-slate-200 dark:border-slate-800 space-y-2">
                    <div className="font-semibold text-slate-900 dark:text-white text-xs">Key Highlights:</div>
                    <ul className="list-disc pl-4 space-y-1 text-xs">
                      <li>Automated blackboard text &amp; diagram extraction</li>
                      <li>KaTeX-formatted mathematical derivations</li>
                      <li>Multilingual toggle: English, हिंदी &amp; Hinglish</li>
                      <li>Integrated Telegram Bot for mobile revision</li>
                    </ul>
                  </div>
                  <p className="text-xs text-slate-500 dark:text-slate-400 pt-1">
                    Developed with dedication by <strong>Akanksha Maurya</strong> for students preparing for JEE, NEET, GATE, CBSE, and University Engineering exams.
                  </p>
                </>
              )}

              {footerModal === 'privacy' && (
                <>
                  <p>
                    Your privacy and academic integrity are our utmost priority. Here is how OmniStudy AI handles your data:
                  </p>
                  <ul className="space-y-2">
                    <li className="flex items-start gap-2">
                      <span className="text-emerald-500 font-bold shrink-0">✓</span>
                      <span><strong>Zero Data Selling:</strong> We never sell, rent, or monetize your study materials or search history.</span>
                    </li>
                    <li className="flex items-start gap-2">
                      <span className="text-emerald-500 font-bold shrink-0">✓</span>
                      <span><strong>Local-First Storage:</strong> Generated notes, bookmarks, and theme preferences are stored locally in your browser.</span>
                    </li>
                    <li className="flex items-start gap-2">
                      <span className="text-emerald-500 font-bold shrink-0">✓</span>
                      <span><strong>Public URLs Only:</strong> OmniStudy only processes public educational YouTube video URLs submitted by you.</span>
                    </li>
                  </ul>
                  <p className="text-xs text-slate-500 dark:text-slate-400 pt-2">
                    For privacy queries or data removal requests, contact us anytime at <span className="font-mono text-slate-700 dark:text-slate-300">privacy@omnistudy.ai</span>.
                  </p>
                </>
              )}

              {footerModal === 'contact' && (
                <>
                  <p>
                    Need assistance, want to suggest an exam syllabus, or report an issue? Reach out through any of our channels:
                  </p>
                  <div className="space-y-2.5 pt-1">
                    <a
                      href="mailto:contact@omnistudy.ai"
                      className="flex items-center justify-between p-3 rounded-xl border border-slate-200 dark:border-slate-800 hover:border-blue-400 dark:hover:border-blue-500 bg-slate-50 dark:bg-slate-900/60 hover:bg-blue-50/50 dark:hover:bg-blue-950/20 transition-all font-semibold text-xs sm:text-sm text-slate-900 dark:text-white"
                    >
                      <div className="flex items-center gap-2.5">
                        <Mail className="w-4 h-4 text-[#2563EB]" aria-hidden="true" />
                        <span>Email: contact@omnistudy.ai</span>
                      </div>
                      <ExternalLink className="w-4 h-4 text-slate-400" aria-hidden="true" />
                    </a>

                    <a
                      href="https://t.me/omnistudy_notes_bot"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-center justify-between p-3 rounded-xl border border-sky-200 dark:border-sky-800 hover:border-sky-400 bg-sky-50/50 dark:bg-sky-950/30 hover:bg-sky-50 dark:hover:bg-sky-950/50 transition-all font-semibold text-xs sm:text-sm text-[#0088cc] dark:text-sky-300"
                    >
                      <div className="flex items-center gap-2.5">
                        <span className="font-bold">✈</span>
                        <span>Telegram Bot: @omnistudy_notes_bot</span>
                      </div>
                      <ExternalLink className="w-4 h-4 text-sky-400" aria-hidden="true" />
                    </a>
                  </div>
                  <p className="text-xs text-slate-500 dark:text-slate-400 pt-2">
                    Lead Developer: <strong>Akanksha Maurya</strong>
                  </p>
                </>
              )}
            </div>

            {/* Modal Footer */}
            <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex justify-end">
              <button
                type="button"
                onClick={() => setFooterModal(null)}
                className="px-5 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 font-bold text-xs cursor-pointer min-h-[44px] transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB]"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
    </ErrorBoundary>
  );
}
