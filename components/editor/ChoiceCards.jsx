import React from 'react';
import { motion } from 'framer-motion';
import { MousePointerClick, CirclePlus } from 'lucide-react';

function normalizeChoiceCardDisplayText(text) {
  return String(text || '')
    .replace(/([.!?…]["”'])(["“])(?=(?:I|I'm|You|You're|We|We're|They|They're|He|He's|She|She's|It|It's|A|An|The|This|That|Maybe|No|Not|Yes|Yeah|Well|But|And|Because|What|Why|How|When|Where|Then|Trust|Exactly|Simple|Great|Smart|Sure|Fine|Relax)\b)/g, '$1 $2')
    .replace(/([.!?…])\s*(["“])\s+(?=(?:I|I'm|You|You're|We|We're|They|They're|He|He's|She|She's|It|It's|A|An|The|This|That|Maybe|No|Not|Yes|Yeah|Well|But|And|Because|What|Why|How|When|Where|Then|Trust|Exactly|Simple|Great|Smart|Sure|Fine|Relax)\b)/g, '$1 $2')
    .replace(/([.!?…]["”'])(?=[A-Z][A-Za-z'’-]{1,40}['’]s\s+[a-z][A-Za-z'’-]{1,40}\s+(?:buzzed|rang|vibrated|pinged|chirped|lit)\b)/g, '$1 ')
    .replace(/([.!?…]["”'])(?=(?:The|A|An)\s+[a-z][A-Za-z'’-]{1,40}\s+(?:buzzed|rang|vibrated|pinged|chirped|lit)\b)/g, '$1 ')
    .replace(/([.!?…]["”'])(?=(?:He|She|They|[A-Z][A-Za-z'’-]{1,40})\s+(?:paused|blinked|froze|smiled|frowned|grinned|exhaled|inhaled)\b)/g, '$1 ');
}

export default function ChoiceCards({
  visibleStoryChoices,
  updatingChoices,
  handleInsertGeneratedText,
  isTypewriting,
  isApplyingContentRef,
  truncateByWords,
  isMobile,
  loading,
  generateBranchChoices,
  latestContentRef,
}) {
  return (
    <>
      {(() => {
        try {
          console.log('RENDER CHOICES', visibleStoryChoices);
        } catch (e) {}
        return null;
      })()}
      <div className="bg-transparent rounded-lg py-2 max-sm:py-1 w-full overflow-visible">
        <div className="choice-cards-scroll flex max-sm:overflow-x-auto max-sm:gap-3 max-sm:pb-2 max-sm:snap-x max-sm:snap-mandatory md:px-0 md:flex-col md:space-y-3 md:overflow-visible">
          {visibleStoryChoices.map((choice, index) => {
            const choiceText = choice && typeof choice === 'object'
              ? normalizeChoiceCardDisplayText(choice.displayText || choice.text || '')
              : normalizeChoiceCardDisplayText(choice || '');
            return (
              <motion.button
                key={index}
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: index * 0.1 }}
                onClick={() => handleInsertGeneratedText(choice, index)}
                disabled={isTypewriting || isApplyingContentRef.current}
                className="group max-sm:min-w-[240px] max-sm:flex-shrink-0 max-sm:snap-start md:w-full flex items-center gap-3 p-3 max-sm:p-2.5 bg-[#3B3C41] rounded-full transition hover:bg-neutral-700 cursor-pointer text-left disabled:opacity-60 disabled:cursor-not-allowed overflow-visible"
              >
                <div className="editor-prose-font flex-1 text-sm text-white leading-relaxed">
                  {truncateByWords(choiceText, isMobile)}
                </div>
                <div className="flex-shrink-0 w-8 h-8 bg-[#e43662] rounded-full grid place-items-center leading-none transition overflow-visible md:group-hover:shadow-[0_0_18px_rgba(228,54,98,0.85)] md:group-hover:ring-2 md:group-hover:ring-[#e43662]/35">
                  <MousePointerClick size={18} strokeWidth={2.5} className="block text-white" />
                </div>
              </motion.button>
            );
          })}
        </div>

        {/* "+ more choices" button: only exists when choice cards are mounted (desktop/tablet). On mobile this lives inline with the toolbar to avoid layout shifts. */}
        <div className="mt-2 flex justify-end max-sm:hidden">
          <button
            type="button"
            onClick={async () => {
              try {
                const MAX_VISIBLE_CHOICES = 6;
                if (Array.isArray(visibleStoryChoices) && visibleStoryChoices.length >= MAX_VISIBLE_CHOICES) return;
                await generateBranchChoices(latestContentRef.current, { appendChoices: true, desiredCount: 2 });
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
            className="editor-prose-font inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-zinc-700/40 hover:bg-zinc-700 text-sm text-zinc-300 transition disabled:opacity-60 disabled:cursor-not-allowed"
            aria-label="More choices"
          >
            <span>More</span>
            <CirclePlus size={18} strokeWidth={2} className="text-zinc-200" />
          </button>
        </div>
      </div>
    </>
  );
}
