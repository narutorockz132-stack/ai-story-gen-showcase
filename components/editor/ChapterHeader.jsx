import React from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Plus, Trash2 } from 'lucide-react';

export default function ChapterHeader({
  showSaveStatus,
  saveStatus,
  setSelectedChapterIndex,
  selectedChapterIndex,
  chapters,
  showChapterDropdown,
  setShowChapterDropdown,
  lastGenerateMetrics,
  summarizeOpenRouterMetrics,
  formatInt,
  moveChapter,
  addChapter,
  setShowConfirmDelete,
}) {
  return (
    <div className="relative">
      <div
        className={
          `absolute right-0 sm:-right-14 top-1/2 -translate-y-1/2 flex items-center gap-2 text-xs sm:text-sm editor-prose-font transition-opacity duration-300 pointer-events-none select-none max-sm:hidden ` +
          (showSaveStatus ? 'opacity-100' : 'opacity-0 pointer-events-none')
        }
        aria-live="polite"
      >
        {saveStatus === 'unsaved' && (
          <span className="inline-block w-1.5 h-1.5 rounded-full bg-zinc-500" />
        )}
        {saveStatus === 'syncing' && (
          <span className="inline-block w-3 h-3 border-2 border-zinc-500 border-t-transparent rounded-full animate-spin" />
        )}
        <span className={saveStatus === 'saved' ? 'text-emerald-400/80' : 'text-zinc-400 italic'}>
          {saveStatus === 'unsaved' ? 'Unsaved' : saveStatus === 'syncing' ? 'Syncing' : 'Saved'}
        </span>
      </div>

      <div
        className="w-full px-6 py-1 max-sm:pt-0 max-sm:pb-2 flex items-center justify-between bg-transparent hover:bg-transparent active:bg-transparent transition-colors"
        style={{ WebkitTapHighlightColor: 'transparent' }}
      >
        <button
          onClick={() => setSelectedChapterIndex(Math.max(0, selectedChapterIndex - 1))}
          disabled={selectedChapterIndex === 0}
          className="text-white hover:text-white disabled:text-white disabled:opacity-30 px-2 focus:outline-none focus:ring-0 focus-visible:outline-none focus-visible:ring-0"
          aria-label="Previous chapter"
          style={{ WebkitTapHighlightColor: 'transparent' }}
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            fill="none"
            viewBox="0 0 24 24"
            strokeWidth={1.5}
            stroke="currentColor"
            className="w-6 h-6"
          >
            <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 19.5 8.25 12l7.5-7.5" />
          </svg>
        </button>

        <button
          onClick={() => setShowChapterDropdown(!showChapterDropdown)}
          className="flex-1 text-center focus:outline-none focus:ring-0 focus-visible:outline-none focus-visible:ring-0"
          aria-expanded={showChapterDropdown}
          style={{ WebkitTapHighlightColor: 'transparent' }}
        >
          <div
            className="text-[13px] sm:text-[15px] font-extrabold text-white"
            style={{ fontFamily: "'Pangram', system-ui, -apple-system, sans-serif", fontWeight: 900 }}
          >
            CHAPTER {selectedChapterIndex + 1}
          </div>
        </button>

        <button
          onClick={() => setSelectedChapterIndex(Math.min(chapters.length - 1, selectedChapterIndex + 1))}
          disabled={selectedChapterIndex === chapters.length - 1}
          className="text-white disabled:opacity-30 px-2 focus:outline-none focus:ring-0 focus-visible:outline-none focus-visible:ring-0"
          aria-label="Next chapter"
          style={{ WebkitTapHighlightColor: 'transparent' }}
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            fill="none"
            viewBox="0 0 24 24"
            strokeWidth={1.5}
            stroke="currentColor"
            className="w-6 h-6"
          >
            <path strokeLinecap="round" strokeLinejoin="round" d="m8.25 4.5 7.5 7.5-7.5 7.5" />
          </svg>
        </button>
      </div>

      {/* Inset divider under the header (does not affect arrow/button layout). */}
      <div aria-hidden className="mx-6 max-sm:mx-4 h-px bg-white/20" />

      {lastGenerateMetrics && (
        <div className="px-6 pt-1 pb-2 text-[11px] text-zinc-400 editor-prose-font select-none max-sm:hidden">
          {(() => {
            const g = summarizeOpenRouterMetrics(lastGenerateMetrics);

            const genLine = g
              ? (Number.isFinite(Number(g.repairApproxPromptTokens)) ||
                  Number.isFinite(Number(g.continuationApproxPromptTokens)))
                ? `Gen ~${formatInt(g.totalApproxPromptTokens)} tok (repair ~${formatInt(g.repairApproxPromptTokens)} / cont ~${formatInt(g.continuationApproxPromptTokens)})`
                : `Gen ~${formatInt(g.totalApproxPromptTokens)} tok (${formatInt(g.callsCount)} call${g.callsCount === 1 ? '' : 's'})`
              : null;

            const modelSuffix = (() => {
              const models = [...new Set([...(g?.models || [])])];
              if (!models.length) return '';
              return ` · ${models.join(' | ')}`;
            })();

            const line = [genLine].filter(Boolean).join(' · ');
            return line ? `${line}${modelSuffix}` : null;
          })()}
        </div>
      )}

      <AnimatePresence>
        {showChapterDropdown && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            className="absolute top-full left-0 right-0 bg-zinc-800 border-b border-zinc-700 z-[80] max-h-[400px] overflow-y-auto"
          >
            {chapters.map((ch, idx) => (
              <div
                key={ch.id}
                className={`flex items-center justify-between px-6 py-3 hover:bg-zinc-700/50 transition border-b border-zinc-700/50 ${
                  idx === selectedChapterIndex ? 'bg-zinc-700/30' : ''
                }`}
              >
                <button
                  onClick={() => {
                    setSelectedChapterIndex(idx);
                    setShowChapterDropdown(false);
                  }}
                  className="flex-1 text-left"
                >
                  <div className="text-xs text-zinc-400">Chapter {idx + 1}</div>
                  <div className="font-medium">{ch.title || `Chapter ${idx + 1}`}</div>
                </button>
                <div className="flex items-center gap-2">
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      moveChapter(idx, idx - 1);
                    }}
                    disabled={idx === 0}
                    className="text-zinc-400 hover:text-white disabled:opacity-30 px-2"
                  >
                    ▲
                  </button>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      moveChapter(idx, idx + 1);
                    }}
                    disabled={idx === chapters.length - 1}
                    className="text-zinc-400 hover:text-white disabled:opacity-30 px-2"
                  >
                    ▼
                  </button>
                </div>
              </div>
            ))}
            <div className="p-3 bg-zinc-900/50 flex items-center justify-end gap-3">
              <button
                onClick={() => {
                  addChapter();
                  setShowChapterDropdown(false);
                }}
                className="flex items-center gap-2 text-sm text-zinc-300 hover:text-white px-3 py-1 rounded-md transition bg-transparent hover:bg-zinc-800/50"
                title="Add chapter"
              >
                <Plus size={14} />
                <span className="hidden sm:inline">Add</span>
              </button>

              <button
                onClick={() => setShowConfirmDelete(true)}
                disabled={chapters.length <= 1}
                className="flex items-center gap-2 text-sm text-zinc-400 hover:text-red-400 px-3 py-1 rounded-md transition bg-transparent hover:bg-zinc-800/50 disabled:opacity-30"
                title="Delete chapter"
              >
                <Trash2 size={14} />
                <span className="hidden sm:inline">Delete</span>
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
