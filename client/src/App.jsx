import React, { useState, useEffect, useRef, Component } from 'react';
import Navbar from './components/Navbar';
import YouTubeInput from './components/YouTubeInput';
import NotebookNotesView from './components/NotebookNotesView';
import MultilingualChatbot from './components/MultilingualChatbot';
import PYQFormulaHub from './components/PYQFormulaHub';
import SavedNotesList from './components/SavedNotesList';
import { processYouTubeVideo, translateNoteApi, checkBackendHealth } from './services/api';
import { SAMPLE_NOTES, SAMPLE_NOTES_MAP, getSampleNote } from './services/sampleNotes';
import { getUI, normalizeLangKey } from './utils/i18n';
import { Sparkles, RefreshCw, AlertTriangle, X, Shield, Info, Mail, ExternalLink } from 'lucide-react';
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
  
  const [currentNote, setCurrentNote] = useState(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isTranslating, setIsTranslating] = useState(false);
  const [error, setError] = useState(null);
  const [timestampTutorPrefill, setTimestampTutorPrefill] = useState(null);
  const [footerModal, setFooterModal] = useState(null);
  const noteLangCacheRef = useRef({});
  const ui = getUI(selectedLang).app;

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

  const hasDistinctSampleVariant = (sampleId, langKey) => {
    const entry = SAMPLE_NOTES_MAP[sampleId];
    if (!entry || !entry[langKey]) return false;
    if (langKey !== 'Hinglish' && entry[langKey] === entry.Hinglish) return false;
    return normalizeLangKey(entry[langKey].language || langKey) === langKey;
  };

  const translateAndStoreNote = async (sourceNote, targetLang) => {
    const normTarget = normalizeLangKey(targetLang);
    if (!sourceNote) return;

    const noteKey = sourceNote.videoId || sourceNote._id || sourceNote.title || 'active';
    const cacheKey = `${noteKey}__${normTarget}`;
    if (noteLangCacheRef.current[cacheKey]) {
      setCurrentNote(noteLangCacheRef.current[cacheKey]);
      return;
    }

    const sampleIds = ['dstl-full-playlist-ebook', 'coa-unit-1', 'kKKM8Y-u7ds', 'RBSGKlAoi3w', 'Cq_z9x6tWzA'];
    const matchedId = sampleIds.find((id) => sourceNote.videoId && sourceNote.videoId.includes(id));

    if (matchedId && hasDistinctSampleVariant(matchedId, normTarget)) {
      const updatedSample = getSampleNote(matchedId, normTarget);
      noteLangCacheRef.current[cacheKey] = updatedSample;
      setCurrentNote(updatedSample);
      return;
    }

    if (normalizeLangKey(sourceNote.language) === normTarget && sourceNote.language) {
      noteLangCacheRef.current[cacheKey] = sourceNote;
      return;
    }

    try {
      setIsTranslating(true);
      setError(null);
      const res = await translateNoteApi(sourceNote, normTarget);
      if (res && res.success && res.note) {
        noteLangCacheRef.current[cacheKey] = res.note;
        setCurrentNote(res.note);
        return;
      }
      throw new Error(res?.error || 'Failed to translate note.');
    } catch (err) {
      const errMsg = err.response?.data?.error || err.message || 'Could not translate note.';
      setError(errMsg);
    } finally {
      setIsTranslating(false);
    }
  };

  const handleChangeLanguage = async (newLang) => {
    const normTarget = normalizeLangKey(newLang);
    setSelectedLang(normTarget);
    try {
      localStorage.setItem('omnistudy_selected_lang', normTarget);
    } catch (e) {}

    if (currentNote) {
      await translateAndStoreNote(currentNote, normTarget);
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

    const normTarget = normalizeLangKey(selectedLang);
    const sampleIds = ['dstl-full-playlist-ebook', 'coa-unit-1', 'kKKM8Y-u7ds', 'RBSGKlAoi3w', 'Cq_z9x6tWzA'];
    const matchedSampleId = sampleIds.find(id => videoUrl.includes(id));
    if (matchedSampleId) {
      const baseSample = getSampleNote(matchedSampleId, normTarget);
      setCurrentNote(baseSample);
      setIsLoading(false);
      navigate('generator');
      if (!hasDistinctSampleVariant(matchedSampleId, normTarget)) {
        translateAndStoreNote(baseSample, normTarget);
      }
      return;
    }

    try {
      const result = await processYouTubeVideo(videoUrl, normTarget, selectedExam, maxMinutes);
      if (result.success && result.note) {
        noteLangCacheRef.current[`${result.note.videoId}__${normTarget}`] = result.note;
        setCurrentNote(result.note);
        navigate('generator');
        return;
      }
      throw new Error(result.error || 'Failed to process YouTube video.');
    } catch (err) {
      const errMsg = err.response?.data?.error || err.message || 'Something went wrong while generating notes.';
      setError(errMsg);
    } finally {
      setIsLoading(false);
    }
  };

  // Silently wake up hosted backend on initial page load to avoid cold-start delays
  useEffect(() => {
    checkBackendHealth().catch(() => {});
  }, []);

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
                  title={ui.backToInput}
                >
                  <span>{ui.backToInput}</span>
                </button>

                <div className="flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                  <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                    {ui.activeNotesLabel} <strong className="text-slate-900 dark:text-white font-bold">{currentNote.chapter || currentNote.title}</strong>
                  </span>
                </div>
              </div>

              {isTranslating && (
                <div className="max-w-6xl mx-auto px-4 mb-3">
                  <div className="p-3 rounded-xl border border-indigo-200 dark:border-indigo-800 bg-indigo-50/80 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 text-xs font-semibold flex items-center gap-2.5">
                    <RefreshCw className="w-4 h-4 animate-spin shrink-0" />
                    <span>{ui.translatingNote} ({selectedLang})</span>
                  </div>
                </div>
              )}

              {error && (
                <div className="max-w-6xl mx-auto px-4 mb-3">
                  <div className="p-3 rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300 text-xs flex items-center justify-between gap-2">
                    <span>{error}</span>
                    <button type="button" onClick={() => setError(null)} className="font-bold px-2 cursor-pointer">✕</button>
                  </div>
                </div>
              )}

              <NotebookNotesView
                note={currentNote}
                selectedLang={selectedLang}
                onChangeLanguage={handleChangeLanguage}
                onAskDoubtAboutTopic={handleOpenGeneralDoubt}
                onAskTimestampTutor={handleOpenTimestampTutor}
                onUpdateNote={handleUpdateNote}
                theme={theme}
                isDark={isDark}
                isLoading={isLoading || isTranslating}
              />
            </div>
          ) : (
            <>
              <YouTubeInput
                onProcessVideo={handleProcessVideo}
                onOpenPdfUpload={() => navigate('/pyq')}
                isLoading={isLoading}
                error={error}
                theme={theme}
                isDark={isDark}
                selectedLang={selectedLang}
                onChangeLanguage={handleChangeLanguage}
              />
              <HomepageSections onNavigate={navigate} selectedLang={selectedLang} />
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
            selectedLang={selectedLang}
            isActive={activeTab === 'saved'}
          />
        </div>
      </main>

      <footer className={`border-t py-8 mt-10 mb-16 md:mb-0 transition-colors w-full overflow-hidden ${
        isDark ? 'border-[#23314F] bg-[#131B2E] text-[#E2E8F0]' : 'border-[#E2E8F0] bg-white text-[#1E293B]'
      }`}>
        <div className="max-w-7xl mx-auto px-4 flex flex-col sm:flex-row items-center justify-between gap-5 text-center sm:text-left">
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
                {ui.footerTagline}
              </span>
            </div>
          </a>

          <div className="flex flex-col sm:flex-row items-center gap-3 sm:gap-6 w-full sm:w-auto">
            <nav className="flex items-center gap-2 sm:gap-4 flex-wrap justify-center font-sans" aria-label="Footer navigation">
              <button
                type="button"
                onClick={() => setFooterModal('about')}
                aria-label="About OmniStudy AI"
                className="text-slate-900 dark:text-slate-100 hover:text-[#2563EB] dark:hover:text-[#60A5FA] transition-colors font-bold text-xs sm:text-[13px] min-h-[44px] px-2.5 py-2 rounded-lg font-sans focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] cursor-pointer"
              >
                {ui.about}
              </button>
              <span className="text-slate-400 select-none font-bold" aria-hidden="true">·</span>
              <button
                type="button"
                onClick={() => setFooterModal('privacy')}
                aria-label="Privacy Policy"
                className="text-slate-900 dark:text-slate-100 hover:text-[#2563EB] dark:hover:text-[#60A5FA] transition-colors font-bold text-xs sm:text-[13px] min-h-[44px] px-2.5 py-2 rounded-lg font-sans focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] cursor-pointer"
              >
                {ui.privacy}
              </button>
              <span className="text-slate-400 select-none font-bold" aria-hidden="true">·</span>
              <button
                type="button"
                onClick={() => setFooterModal('contact')}
                aria-label="Contact and Support"
                className="text-slate-900 dark:text-slate-100 hover:text-[#2563EB] dark:hover:text-[#60A5FA] transition-colors font-bold text-xs sm:text-[13px] min-h-[44px] px-2.5 py-2 rounded-lg font-sans focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] cursor-pointer"
              >
                {ui.contact}
              </button>
            </nav>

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
              <span className="text-[#2563EB] dark:text-[#60A5FA] font-bold px-1">{ui.madeForStudents}</span>
            </div>
          </div>
        </div>

        <p className="text-center text-xs sm:text-[13px] text-slate-800 dark:text-slate-200 mt-4 font-semibold font-sans break-words px-4">
          {ui.footerCredit} <strong className="text-slate-950 dark:text-white font-extrabold">Akanksha Maurya</strong>
        </p>
      </footer>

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
