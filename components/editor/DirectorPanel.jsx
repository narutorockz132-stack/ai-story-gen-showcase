import React from 'react';
import { motion } from 'framer-motion';
import { SendHorizontal } from 'lucide-react';

export default function DirectorPanel({
  generatingDirector,
  directorSuggestions,
  handleDirectorSuggestionClick,
  chapter,
  updateChapter,
  handleCustomDirectorInput,
}) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: 20 }}
      className="flex flex-col w-full bg-transparent rounded-none px-0 pt-1 pb-2 max-sm:pb-1 md:pt-2 md:pb-2 max-sm:overflow-x-auto max-sm:overflow-y-hidden md:overflow-visible no-scrollbar"
    >
      {generatingDirector && directorSuggestions.length === 0 && (
        <div className="text-center text-zinc-400 py-6">
          <div className="inline-block animate-spin rounded-full h-6 w-6 border-t-2 border-b-2 border-[#e43662] mb-2"></div>
          <div className="text-sm">Generating suggestions...</div>
        </div>
      )}

      {directorSuggestions.length > 0 && (
        <div className="mb-1 max-sm:mb-0.5">
          <div className="flex max-sm:overflow-x-auto max-sm:overflow-y-hidden max-sm:gap-2 max-sm:py-1.5 max-sm:snap-x max-sm:snap-mandatory no-scrollbar md:px-0 md:grid md:grid-cols-2 md:gap-3">
            {directorSuggestions.map((suggestion, index) => (
              <button
                key={index}
                onClick={() => handleDirectorSuggestionClick(suggestion)}
                disabled={generatingDirector}
                className="max-sm:min-w-[220px] max-sm:flex-shrink-0 max-sm:snap-start min-h-[64px] max-sm:min-h-[54px] flex items-center justify-center text-center px-4 max-sm:px-2.5 py-3 max-sm:py-1.5 rounded-full bg-[#3B3C41] hover:bg-neutral-700 cursor-pointer"
              >
                <div className="editor-prose-font text-sm text-white leading-relaxed max-sm:leading-snug max-sm:line-clamp-1">
                  {suggestion}
                </div>
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="relative w-full py-1 max-sm:py-0 md:py-1 bg-transparent rounded-full md:rounded-lg min-h-[44px] max-sm:min-h-[36px] md:min-h-[44px] overflow-visible">
        <input
          type="text"
          className="w-full h-10 max-sm:h-9 md:h-10 bg-zinc-900 text-white px-4 max-sm:px-3 py-2 pr-12 max-sm:pr-10 rounded-lg border border-zinc-700 focus:border-[#e43662] focus:outline-none text-base max-sm:text-sm md:text-sm"
          value={chapter.memory || ''}
          onChange={(e) => updateChapter({ memory: e.target.value })}
          onKeyPress={(e) => {
            if (e.key === 'Enter' && !generatingDirector) {
              handleCustomDirectorInput();
            }
          }}
          placeholder="Write what happens next…"
          disabled={generatingDirector}
        />
        <button
          onClick={handleCustomDirectorInput}
          disabled={generatingDirector || !chapter.memory?.trim()}
          className="absolute right-1.5 max-sm:right-1 top-1/2 -translate-y-1/2 h-8 w-8 max-sm:h-7 max-sm:w-7 md:h-8 md:w-8 rounded-full bg-[#e43662] hover:brightness-110 disabled:opacity-50 text-white transition font-semibold grid place-items-center leading-none overflow-visible md:hover:shadow-[0_0_18px_rgba(228,54,98,0.85)] md:hover:ring-2 md:hover:ring-[#e43662]/35"
        >
          {generatingDirector ? '⏳' : <SendHorizontal size={14} strokeWidth={2.4} className="block" />}
        </button>
      </div>
    </motion.div>
  );
}
