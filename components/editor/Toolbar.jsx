import React from 'react';
import {
  BookOpen,
  MessageSquare,
  Clapperboard,
  Flame,
  Image as LucideImage,
  Share2,
  StickyNote,
  Clock,
  CheckCircle,
  Maximize2,
  Save as LucideSave,
  CirclePlus,
  Settings,
} from 'lucide-react';

export default function Toolbar({
  handleSave,
  saving,
  setShowChapterSettings,
  router,
  setShowToneModal,
  showDirector,
  setShowDirector,
  setShowBackups,
  concludingChapter,
  onToggleConcludingChapter,
  visibleStoryChoices,
  updatingChoices,
  loading,
  isTypewriting,
  isApplyingContentRef,
  generateBranchChoices,
  latestContentRef,
}) {
  return (
    <div className="toolbar-sticky shrink-0 z-20 bg-zinc-900 editor-prose-font">
      <div className="h-20 max-sm:h-[66px] flex flex-col">
        <div className="flex-1 px-3 flex items-center gap-3">
          <div className="overflow-x-auto h-full flex-1 no-scrollbar">
            <div className="flex items-center justify-center gap-6 min-w-max h-full">
            <button
              onClick={handleSave}
              disabled={saving}
              className="flex flex-col items-center gap-1 hover:opacity-80 transition disabled:opacity-50"
            >
              <div className="w-10 h-10 bg-zinc-700/50 hover:bg-zinc-700 rounded-full flex items-center justify-center transition">
                <LucideSave size={20} strokeWidth={1.5} className="text-zinc-200" />
              </div>
              <span className="text-xs text-zinc-200">Save</span>
            </button>

            <button
              onClick={() => setShowChapterSettings(true)}
              className="flex flex-col items-center gap-1 hover:opacity-80 transition"
              title="Chapter Settings"
            >
              <div className="w-10 h-10 bg-zinc-700/50 hover:bg-zinc-700 rounded-full flex items-center justify-center transition">
                <Settings size={18} className="text-zinc-200" />
              </div>
              <span className="text-xs text-zinc-200">Settings</span>
            </button>

            <button
              onClick={() => router.push('/library')}
              className="flex flex-col items-center gap-1 hover:opacity-80 transition"
              aria-label="Library"
            >
              <div className="w-10 h-10 bg-zinc-700/50 hover:bg-zinc-700 rounded-full flex items-center justify-center transition">
                <BookOpen size={20} strokeWidth={1.5} className="text-zinc-200" />
              </div>
              <span className="text-xs text-zinc-200">Library</span>
            </button>

            <button className="flex flex-col items-center gap-1 hover:opacity-80 transition">
              <div className="w-10 h-10 bg-zinc-700/50 hover:bg-zinc-700 rounded-full flex items-center justify-center transition">
                <MessageSquare size={20} strokeWidth={1.5} className="text-zinc-200" />
              </div>
              <span className="text-xs text-zinc-200">AI Chat</span>
            </button>

            <button
              onClick={() => setShowToneModal(true)}
              className="flex flex-col items-center gap-1 hover:opacity-80 transition"
            >
              <div className="w-10 h-10 bg-zinc-700/50 hover:bg-zinc-700 rounded-full flex items-center justify-center transition">
                <Flame size={20} strokeWidth={1.5} className="text-zinc-200" />
              </div>
              <span className="text-xs text-zinc-200">Tone</span>
            </button>

            <button
              onClick={() => {
                setShowDirector(!showDirector);
              }}
              className="group flex flex-col items-center gap-1 hover:opacity-80 transition overflow-visible"
            >
              <div
                className={`w-10 h-10 rounded-full grid place-items-center leading-none transition overflow-visible ${
                  showDirector
                    ? 'bg-[#e43662] hover:brightness-110 md:shadow-[0_0_16px_rgba(228,54,98,0.65)] md:group-hover:shadow-[0_0_22px_rgba(228,54,98,0.9)] md:group-hover:ring-2 md:group-hover:ring-[#e43662]/35'
                    : 'bg-zinc-700/50 hover:bg-zinc-700 md:group-hover:shadow-[0_0_14px_rgba(228,54,98,0.35)]'
                }`}
              >
                <Clapperboard
                  size={20}
                  strokeWidth={1.5}
                  className={`block ${showDirector ? 'text-white' : 'text-zinc-200'}`}
                />
              </div>
              <span className="text-xs text-zinc-200">Director</span>
            </button>

            <button className="flex flex-col items-center gap-1 hover:opacity-80 transition">
              <div className="w-10 h-10 bg-zinc-700/50 hover:bg-zinc-700 rounded-full flex items-center justify-center transition">
                <LucideImage size={20} strokeWidth={1.5} className="text-zinc-200" />
              </div>
              <span className="text-xs text-zinc-200">Image</span>
            </button>

            <button className="flex flex-col items-center gap-1 hover:opacity-80 transition">
              <div className="w-10 h-10 bg-zinc-700/50 hover:bg-zinc-700 rounded-full flex items-center justify-center transition">
                <Share2 size={20} strokeWidth={1.5} className="text-zinc-200" />
              </div>
              <span className="text-xs text-zinc-200">Share</span>
            </button>

            <button className="flex flex-col items-center gap-1 hover:opacity-80 transition">
              <div className="w-10 h-10 bg-zinc-700/50 hover:bg-zinc-700 rounded-full flex items-center justify-center transition">
                <StickyNote size={20} strokeWidth={1.5} className="text-zinc-200" />
              </div>
              <span className="text-xs text-zinc-200">Notes</span>
            </button>

            <button
              onClick={() => setShowBackups(true)}
              className="flex flex-col items-center gap-1 hover:opacity-80 transition"
            >
              <div className="w-10 h-10 bg-zinc-700/50 hover:bg-zinc-700 rounded-full flex items-center justify-center transition">
                <Clock size={20} strokeWidth={1.5} className="text-zinc-200" />
              </div>
              <span className="text-xs text-zinc-200">History</span>
            </button>

            <button
              onClick={() => {
                try {
                  if (typeof onToggleConcludingChapter === 'function') onToggleConcludingChapter();
                } catch (e) {}
              }}
              aria-pressed={!!concludingChapter}
              title={concludingChapter ? 'Concluding chapter: ON' : 'Concluding chapter: OFF'}
              className="flex flex-col items-center gap-1 hover:opacity-80 transition"
            >
              <div
                className={`w-10 h-10 rounded-full flex items-center justify-center transition ${
                  concludingChapter ? 'bg-[#e43662] hover:brightness-110' : 'bg-zinc-700/50 hover:bg-zinc-700'
                }`}
              >
                <CheckCircle
                  size={20}
                  strokeWidth={1.5}
                  className={concludingChapter ? 'text-white' : 'text-zinc-200'}
                />
              </div>
              <span className="text-xs text-zinc-200">Conclude</span>
            </button>

            <button className="flex flex-col items-center gap-1 hover:opacity-80 transition">
              <div className="w-10 h-10 bg-zinc-700/50 hover:bg-zinc-700 rounded-full flex items-center justify-center transition">
                <Maximize2 size={20} strokeWidth={1.5} className="text-zinc-200" />
              </div>
              <span className="text-xs text-zinc-200">More</span>
            </button>
            </div>
          </div>

          {/* Mobile: keep "+ more" inline with toolbar to avoid changing layout above */}
          {!showDirector && visibleStoryChoices.length > 0 && !updatingChoices && (
            <button
              type="button"
              onClick={async () => {
                try {
                  const MAX_VISIBLE_CHOICES = 6;
                  if (Array.isArray(visibleStoryChoices) && visibleStoryChoices.length >= MAX_VISIBLE_CHOICES) return;
                  await generateBranchChoices(latestContentRef.current, {
                    appendChoices: true,
                    desiredCount: 2,
                  });
                } catch (e) {
                  console.error('Failed to generate additional choices:', e);
                }
              }}
              disabled={
                loading ||
                updatingChoices ||
                isTypewriting ||
                isApplyingContentRef.current ||
                (Array.isArray(visibleStoryChoices) && visibleStoryChoices.length >= 6)
              }
              className="sm:hidden shrink-0 editor-prose-font inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-zinc-700/40 hover:bg-zinc-700 text-sm text-zinc-300 transition disabled:opacity-60 disabled:cursor-not-allowed whitespace-nowrap"
              aria-label="More choices"
              title="More choices"
            >
              <span>More</span>
              <CirclePlus size={18} strokeWidth={2} className="text-zinc-200" />
            </button>
          )}
        </div>

        {/* Mobile-only bottom spacer so the toolbar content isn't flush to OS UI */}
        <div className="sm:hidden h-2" aria-hidden />
      </div>
      <div className="sm:hidden h-[max(env(safe-area-inset-bottom,0px),56px)]" aria-hidden />
    </div>
  );
}
