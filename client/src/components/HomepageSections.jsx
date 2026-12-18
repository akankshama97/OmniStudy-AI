import React from 'react';
import {
  Link as LinkIcon,
  Zap,
  Download,
  FileText,
  Award,
  Globe2,
  Send,
  ArrowRight,
} from 'lucide-react';
import { getUI } from '../utils/i18n';

export function HowItWorks({ selectedLang }) {
  const { home } = getUI(selectedLang);
  const stepMeta = [
    {
      step: '01',
      icon: LinkIcon,
      color: 'text-indigo-600 dark:text-indigo-400',
      bg: 'bg-indigo-50 dark:bg-indigo-950/40',
      border: 'border-indigo-100 dark:border-indigo-900/50',
    },
    {
      step: '02',
      icon: Zap,
      color: 'text-violet-600 dark:text-violet-400',
      bg: 'bg-violet-50 dark:bg-violet-950/40',
      border: 'border-violet-100 dark:border-violet-900/50',
    },
    {
      step: '03',
      icon: Download,
      color: 'text-blue-600 dark:text-blue-400',
      bg: 'bg-blue-50 dark:bg-blue-950/40',
      border: 'border-blue-100 dark:border-blue-900/50',
    },
  ];
  const steps = stepMeta.map((meta, idx) => ({
    ...meta,
    title: home.howSteps[idx].title,
    desc: home.howSteps[idx].desc,
  }));

  return (
    <section aria-labelledby="how-it-works-heading" className="w-full max-w-4xl mx-auto px-3 sm:px-4 my-10">
      <div className="flex items-center gap-2 mb-2 justify-center">
        <span className="w-1.5 h-1.5 rounded-full bg-indigo-600 dark:bg-indigo-400" />
        <span className="text-xs font-bold uppercase tracking-widest text-indigo-600 dark:text-indigo-400 font-mono">
          {home.howEyebrow}
        </span>
      </div>
      <div className="text-center mb-8">
        <h2
          id="how-it-works-heading"
          className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white font-['Plus_Jakarta_Sans']"
        >
          {home.howHeading}
        </h2>
        <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 mt-1 max-w-lg mx-auto">
          {home.howSub}
        </p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        {steps.map(({ step, icon: Icon, title, desc, color, bg, border }) => (
          <div
            key={step}
            className="bg-white dark:bg-[#131B2E] border border-slate-200 dark:border-slate-800 rounded-2xl p-6 flex flex-col items-start text-left shadow-sm hover:shadow-md hover:shadow-indigo-500/5 hover:border-slate-300 dark:hover:border-slate-700 hover:-translate-y-0.5 transition-all duration-200"
          >
            <div className="flex items-center justify-between w-full mb-4">
              <div className={`w-10 h-10 rounded-xl ${bg} ${color} flex items-center justify-center border ${border}`}>
                <Icon className="w-5 h-5" aria-hidden="true" />
              </div>
              <span className="text-xs font-mono font-bold text-slate-300 dark:text-slate-600">
                {step}
              </span>
            </div>
            <h3 className="font-bold text-sm text-slate-900 dark:text-white mb-2 font-['Plus_Jakarta_Sans']">
              {title}
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed font-sans">
              {desc}
            </p>
          </div>
        ))}
      </div>
    </section>
  );
}

/* ─────────────────────────────────────────────
   2. FEATURES GRID – 4 Focused Interactive Cards
───────────────────────────────────────────── */
export function FeaturesGrid({ onNavigate, selectedLang }) {
  const { home } = getUI(selectedLang);
  const featureMeta = [
    {
      icon: FileText,
      color: 'text-indigo-600 dark:text-indigo-400',
      bg: 'bg-indigo-50 dark:bg-indigo-950/40',
      border: 'border-indigo-100 dark:border-indigo-900/50',
      path: '/notes',
    },
    {
      icon: Award,
      color: 'text-amber-600 dark:text-amber-400',
      bg: 'bg-amber-50 dark:bg-amber-950/40',
      border: 'border-amber-100 dark:border-amber-900/50',
      path: '/pyq',
    },
    {
      icon: Globe2,
      color: 'text-emerald-600 dark:text-emerald-400',
      bg: 'bg-emerald-50 dark:bg-emerald-950/40',
      border: 'border-emerald-100 dark:border-emerald-900/50',
      path: '/doubt-solver',
    },
    {
      icon: Download,
      color: 'text-blue-600 dark:text-blue-400',
      bg: 'bg-blue-50 dark:bg-blue-950/40',
      border: 'border-blue-100 dark:border-blue-900/50',
      path: '/notes',
    },
  ];
  const features = featureMeta.map((meta, idx) => ({
    ...meta,
    title: home.features[idx].title,
    desc: home.features[idx].desc,
  }));

  return (
    <section aria-labelledby="features-heading" className="w-full max-w-4xl mx-auto px-3 sm:px-4 mt-16 sm:mt-24 mb-10 pt-4 sm:pt-6">
      <div className="flex items-center gap-2 mb-2 justify-center">
        <span className="w-1.5 h-1.5 rounded-full bg-indigo-600 dark:bg-indigo-400" />
        <span className="text-xs font-bold uppercase tracking-widest text-indigo-600 dark:text-indigo-400 font-mono">
          {home.toolkitEyebrow}
        </span>
      </div>
      <div className="text-center mb-8">
        <h2
          id="features-heading"
          className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white font-['Plus_Jakarta_Sans']"
        >
          {home.toolkitHeading}
        </h2>
        <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 mt-1 max-w-lg mx-auto">
          {home.toolkitSub}
        </p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        {features.map(({ title, desc, icon: Icon, color, bg, border, path }) => (
          <a
            key={title}
            href={path}
            onClick={(e) => {
              if (onNavigate) {
                e.preventDefault();
                onNavigate(path);
              }
            }}
            className="bg-white dark:bg-[#131B2E] border border-slate-200 dark:border-slate-800 rounded-2xl p-5 flex gap-4 shadow-sm hover:shadow-md hover:shadow-indigo-500/10 hover:border-indigo-400 dark:hover:border-indigo-500 hover:-translate-y-0.5 transition-all duration-200 cursor-pointer text-decoration-none group"
          >
            <div className={`w-10 h-10 rounded-xl ${bg} ${color} flex items-center justify-center shrink-0 border ${border} group-hover:scale-105 transition-transform`}>
              <Icon className="w-5 h-5" aria-hidden="true" />
            </div>
            <div>
              <div className="flex items-center gap-1.5 mb-1">
                <h3 className="font-bold text-sm text-slate-900 dark:text-white font-['Plus_Jakarta_Sans'] group-hover:text-indigo-600 dark:group-hover:text-indigo-400 transition-colors">
                  {title}
                </h3>
                <span className="text-slate-400 group-hover:translate-x-0.5 transition-transform text-xs">→</span>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed font-sans">
                {desc}
              </p>
            </div>
          </a>
        ))}
      </div>
    </section>
  );
}

/* ─────────────────────────────────────────────
   3. TELEGRAM BOT REVISION CALLOUT
───────────────────────────────────────────── */
export function TelegramBanner({ selectedLang }) {
  const { home } = getUI(selectedLang);
  return (
    <section aria-labelledby="telegram-banner-heading" className="w-full max-w-4xl mx-auto px-3 sm:px-4 mt-12 sm:mt-16 mb-10">
      <div className="p-6 sm:p-7 md:p-8 rounded-2xl border border-slate-200 dark:border-slate-800 bg-gradient-to-br from-white to-slate-50/50 dark:from-[#131B2E] dark:to-[#0F1626] shadow-sm flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-5 sm:gap-6">
        <div className="flex items-start gap-4 flex-1">
          <div className="w-11 h-11 rounded-xl bg-sky-50 dark:bg-sky-950/40 text-sky-600 dark:text-sky-400 flex items-center justify-center shrink-0 border border-sky-100 dark:border-sky-900/50 mt-0.5" aria-hidden="true">
            <Send className="w-5 h-5" />
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h3 id="telegram-banner-heading" className="font-bold text-sm sm:text-base text-slate-900 dark:text-white font-['Plus_Jakarta_Sans']">
                {home.telegramHeading}
              </h3>
              <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border border-slate-200 dark:border-slate-700">
                @omnistudy_notes_bot
              </span>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 max-w-md font-sans leading-relaxed">
              {home.telegramDesc}
            </p>
          </div>
        </div>
        <a
          href="https://t.me/omnistudy_notes_bot"
          target="_blank"
          rel="noopener noreferrer"
          aria-label="Open OmniStudy Telegram Bot (opens in new tab)"
          className="group w-full sm:w-auto px-6 py-3 rounded-xl bg-slate-900 dark:bg-indigo-600 hover:bg-slate-800 dark:hover:bg-indigo-500 text-white font-bold text-xs sm:text-sm flex items-center justify-center gap-2 transition-all duration-200 shrink-0 cursor-pointer shadow-sm hover:shadow-md hover:-translate-y-0.5 min-h-[44px] font-sans whitespace-nowrap self-stretch sm:self-auto"
        >
          <span>{home.telegramBtn}</span>
          <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-0.5 transition-transform duration-200" aria-hidden="true" />
        </a>
      </div>
    </section>
  );
}

export default function HomepageSections({ onNavigate, selectedLang }) {
  return (
    <div className="space-y-4">
      <HowItWorks selectedLang={selectedLang} />
      <FeaturesGrid onNavigate={onNavigate} selectedLang={selectedLang} />
      <TelegramBanner selectedLang={selectedLang} />
      <div className="h-6 sm:h-8" aria-hidden="true" />
    </div>
  );
}
