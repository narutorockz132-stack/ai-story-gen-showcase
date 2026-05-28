import { useEffect } from 'react';

export function useDirector({
  chapter,
  globalCharacters,
  safeTrimToWords,
  latestContentRef,
  dedupeChoices,
  setDirectorSuggestions,
  setGeneratingDirector,
  showDirector,
  directorSuggestions,
  generatingDirector,
  lastDirectorSuggestionsAttemptRef,
  selectedChapterIndex,
  insertionCommittedRef,
  setInsertionPhase,
  editorRef,
  animateTypewriter,
  appendAIText,
  cancelTypewriter,
  scrollEditorToEndAfterInsert,
  hasAppliedInitialContentRef,
  immediateSaveChapter,
  typingChapterIndexRef,
  debouncedChapterIndexRef,
  debouncedChapterIdRef,
  chaptersRef,
  setDebouncedContent,
  updateChapter,
  setLastGeneratedContentByChapter,
  setHasUnsyncedEditsByChapter,
  setHasCommittedChapterByIndex,
  getCanonicalStoryId,
  makeChoicesKey,
  clearCachedChoices,
  storyChoicesRef,
  maybeClearStoryChoices,
  maybeClearStoryChoicesForIndex,
  generateBranchChoices,
}) {
  const generateDirectorSuggestions = async () => {
    setGeneratingDirector(true);
    try {
      const globalsNow = Array.isArray(globalCharacters) ? globalCharacters : [];
      const presentIds = Array.isArray(chapter?.presentCharacterIds) ? chapter.presentCharacterIds : [];
      const presentNow = globalsNow.filter((c) => presentIds.includes(c.id));

      const mapForRequest = (c) => ({ name: c?.name, description: safeTrimToWords(c?.description || '', 150) });
      const charactersList = globalsNow
        .map(mapForRequest)
        .filter((c) => String(c?.name || '').trim().length > 0);
      const presentCharactersList = presentNow
        .map(mapForRequest)
        .filter((c) => String(c?.name || '').trim().length > 0);
      const presentCharactersProvided = true;

      const response = await fetch('/api/director', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          storyId: (() => {
            try { return getCanonicalStoryId(); } catch (e) { return null; }
          })(),
          chapterContent: latestContentRef.current,
          mode: 'suggestions',
          title: chapter?.title,
          description: chapter?.description,
          tone: chapter?.tone || '',
          location: chapter?.location,
          background: chapter?.background,
          writingStyle: chapter?.writingStyle,
          characters: charactersList,
          ...(presentCharactersProvided ? { presentCharacters: presentCharactersList } : {}),
        }),
      });

      const data = await response.json().catch(() => null);

      // Don't wipe existing suggestions on transient API failures.
      if (!response.ok) {
        console.error('Director suggestions request failed:', data);
        return;
      }

      if (data && Array.isArray(data.suggestions)) {
        const cleaned = dedupeChoices(data.suggestions);
        setDirectorSuggestions(cleaned);
      } else {
        setDirectorSuggestions([]);
      }
    } catch (err) {
      console.error(err);
      // Keep previous suggestions if we had them; avoids "suggestions disappear".
    } finally {
      setGeneratingDirector(false);
    }
  };

  // 🔥 CRITICAL: AI insert uses typewriter effect, then IMMEDIATE SAVE
  const handleDirectorSuggestionClick = async (suggestion) => {
    setGeneratingDirector(true);
    try {
      insertionCommittedRef.current = false;
      setInsertionPhase('ghosting');
      const globalsNow = Array.isArray(globalCharacters) ? globalCharacters : [];
      const presentIds = Array.isArray(chapter?.presentCharacterIds) ? chapter.presentCharacterIds : [];
      const presentNow = globalsNow.filter((c) => presentIds.includes(c.id));

      const mapForRequest = (c) => ({ name: c?.name, description: safeTrimToWords(c?.description || '', 150) });
      const charactersList = globalsNow
        .map(mapForRequest)
        .filter((c) => String(c?.name || '').trim().length > 0);
      const presentCharactersList = presentNow
        .map(mapForRequest)
        .filter((c) => String(c?.name || '').trim().length > 0);
      const presentCharactersProvided = true;

      const response = await fetch('/api/director', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          storyId: (() => {
            try { return getCanonicalStoryId(); } catch (e) { return null; }
          })(),
          chapterContent: latestContentRef.current,
          mode: 'expand',
          directorPrompt: suggestion,
          title: chapter?.title,
          description: chapter?.description,
          tone: chapter?.tone || '',
          location: chapter?.location,
          background: chapter?.background,
          writingStyle: chapter?.writingStyle,
          characters: charactersList,
          ...(presentCharactersProvided ? { presentCharacters: presentCharactersList } : {}),
        }),
      });

      const data = await response.json();

      if (data.content && editorRef.current) {
        const finalized = String(data.content || '');
        let didInsert = false;
        let insertionPromise = null;

        const insertFinalizedDirectorIntoEditor = async () => {
          if (didInsert) return true;
          if (insertionPromise) return insertionPromise;

          insertionPromise = (async () => {
            const ok = await appendAIText(finalized);
            if (ok) {
              didInsert = true;
              insertionCommittedRef.current = true;
            }
            return ok;
          })();

          return insertionPromise;
        };

        // Phase 1: Show typewriter animation (ghost paragraph only, no TipTap mutations)
        await animateTypewriter(finalized);

        // Phase 2: Insert real content atomically after animation completes
        const insertOk = await insertFinalizedDirectorIntoEditor();
        if (!insertOk) {
          console.warn('[DIRECTOR INSERT FAILED] appendAIText returned false');
          return;
        }

        // AFTER insertion + AFTER ghost finishes
        scrollEditorToEndAfterInsert();
        try {
          // Capture final content after insertion completes
          const finalText = editorRef.current.getHTML();
          latestContentRef.current = finalText;
          try { hasAppliedInitialContentRef.current = true; } catch (e) {}

          // IMMEDIATE SAVE after AI insert
          const saveOk = await immediateSaveChapter(selectedChapterIndex, finalText, { showStatus: false });
          if (!saveOk) {
            console.warn('[DIRECTOR INSERT] immediate save failed; leaving content + UI as-is');
            return;
          }

          // Update React state
          try { typingChapterIndexRef.current = selectedChapterIndex; } catch (e) {}
          try { debouncedChapterIndexRef.current = selectedChapterIndex; } catch (e) {}
          try { debouncedChapterIdRef.current = chaptersRef.current?.[selectedChapterIndex]?.id ?? null; } catch (e) {}
          setDebouncedContent(finalText);
          updateChapter({ memory: '' });
          setLastGeneratedContentByChapter((prev) => ({ ...prev, [selectedChapterIndex]: finalText }));
          setHasUnsyncedEditsByChapter((prev) => ({ ...prev, [selectedChapterIndex]: false }));
          setHasCommittedChapterByIndex((prev) => ({ ...prev, [selectedChapterIndex]: true }));

          // Director Mode changes the chapter content; any existing choices are now stale.
          // After a confirmed successful insert + save, clear unresolved choices and regenerate.
          try {
            const storyId = getCanonicalStoryId();
            if (storyId) {
              const key = makeChoicesKey(storyId, selectedChapterIndex);
              clearCachedChoices(key);
            }
          } catch (e) {}

          try { delete (storyChoicesRef.current || {})[selectedChapterIndex]; } catch (e) {}
          maybeClearStoryChoices('director-insert');
          maybeClearStoryChoicesForIndex('director-insert');

          // Defer to the next frame so editor/selection state is stable.
          try {
            if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
              await new Promise((resolve) => window.requestAnimationFrame(() => resolve()));
            } else {
              await new Promise((resolve) => setTimeout(resolve, 0));
            }
          } catch (e) {}

          if (insertionCommittedRef.current) {
            try {
              await generateBranchChoices(finalText, { desiredCount: 2, recentlyInsertedChoice: finalized });
            } catch (e) {
              console.warn('[DIRECTOR INSERT] choice regeneration failed (non-fatal)', e);
            }
          }

          if (!insertionCommittedRef.current) {
            console.warn('[DIRECTOR INSERT] suggestions skipped: insertion not committed');
            return;
          }
          await generateDirectorSuggestions();
        } catch (err) {
          console.error(err);
        }

        // Safety: if the animation was interrupted or an error happened before insertion,
        // force-insert so content is never lost (only the animation is skipped).
        if (!didInsert) {
          try {
            cancelTypewriter();
            await insertFinalizedDirectorIntoEditor();
            // AFTER insertion + AFTER ghost finishes
            scrollEditorToEndAfterInsert();
          } catch (e) {}
        }
      }
    } catch (err) {
      console.error(err);
    } finally {
      setGeneratingDirector(false);
      setInsertionPhase('idle');
    }
  };

  const handleCustomDirectorInput = async () => {
    if (!chapter.memory?.trim()) return;

    setGeneratingDirector(true);
    try {
      insertionCommittedRef.current = false;
      setInsertionPhase('ghosting');
      const globalsNow = Array.isArray(globalCharacters) ? globalCharacters : [];
      const presentIds = Array.isArray(chapter?.presentCharacterIds) ? chapter.presentCharacterIds : [];
      const presentNow = globalsNow.filter((c) => presentIds.includes(c.id));

      const mapForRequest = (c) => ({ name: c?.name, description: safeTrimToWords(c?.description || '', 150) });
      const charactersList = globalsNow
        .map(mapForRequest)
        .filter((c) => String(c?.name || '').trim().length > 0);
      const presentCharactersList = presentNow
        .map(mapForRequest)
        .filter((c) => String(c?.name || '').trim().length > 0);
      const presentCharactersProvided = true;

      const response = await fetch('/api/director', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          storyId: (() => {
            try { return getCanonicalStoryId(); } catch (e) { return null; }
          })(),
          chapterContent: latestContentRef.current,
          mode: 'expand',
          directorPrompt: chapter.memory,
          title: chapter?.title,
          description: chapter?.description,
          tone: chapter?.tone || '',
          location: chapter?.location,
          background: chapter?.background,
          writingStyle: chapter?.writingStyle,
          characters: charactersList,
          ...(presentCharactersProvided ? { presentCharacters: presentCharactersList } : {}),
        }),
      });

      const data = await response.json();

      if (data.content && editorRef.current) {
        const finalized = String(data.content || '');
        let didInsert = false;
        let insertionPromise = null;

        const insertFinalizedDirectorIntoEditor = async () => {
          if (didInsert) return true;
          if (insertionPromise) return insertionPromise;

          insertionPromise = (async () => {
            const ok = await appendAIText(finalized);
            if (ok) {
              didInsert = true;
              insertionCommittedRef.current = true;
            }
            return ok;
          })();

          return insertionPromise;
        };

        // Phase 1: Show typewriter animation (ghost paragraph only, no TipTap mutations)
        await animateTypewriter(finalized);

        // Phase 2: Insert real content atomically after animation completes
        const insertOk = await insertFinalizedDirectorIntoEditor();
        if (!insertOk) {
          console.warn('[DIRECTOR INSERT FAILED] appendAIText returned false');
          return;
        }

        // AFTER insertion + AFTER ghost finishes
        scrollEditorToEndAfterInsert();
        try {
          // Capture final content after insertion completes
          const finalText = editorRef.current.getHTML();
          latestContentRef.current = finalText;
          try { hasAppliedInitialContentRef.current = true; } catch (e) {}

          // IMMEDIATE SAVE after AI insert
          const saveOk = await immediateSaveChapter(selectedChapterIndex, finalText, { showStatus: false });
          if (!saveOk) {
            console.warn('[DIRECTOR INSERT] immediate save failed; leaving content + UI as-is');
            return;
          }

          // Update React state
          try { typingChapterIndexRef.current = selectedChapterIndex; } catch (e) {}
          try { debouncedChapterIndexRef.current = selectedChapterIndex; } catch (e) {}
          try { debouncedChapterIdRef.current = chaptersRef.current?.[selectedChapterIndex]?.id ?? null; } catch (e) {}
          setDebouncedContent(finalText);
          updateChapter({ memory: '' });
          setLastGeneratedContentByChapter((prev) => ({ ...prev, [selectedChapterIndex]: finalText }));
          setHasUnsyncedEditsByChapter((prev) => ({ ...prev, [selectedChapterIndex]: false }));
          setHasCommittedChapterByIndex((prev) => ({ ...prev, [selectedChapterIndex]: true }));

          // Director Mode changes the chapter content; any existing choices are now stale.
          // After a confirmed successful insert + save, clear unresolved choices and regenerate.
          try {
            const storyId = getCanonicalStoryId();
            if (storyId) {
              const key = makeChoicesKey(storyId, selectedChapterIndex);
              clearCachedChoices(key);
            }
          } catch (e) {}

          try { delete (storyChoicesRef.current || {})[selectedChapterIndex]; } catch (e) {}
          maybeClearStoryChoices('director-insert');
          maybeClearStoryChoicesForIndex('director-insert');

          // Defer to the next frame so editor/selection state is stable.
          try {
            if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
              await new Promise((resolve) => window.requestAnimationFrame(() => resolve()));
            } else {
              await new Promise((resolve) => setTimeout(resolve, 0));
            }
          } catch (e) {}

          if (insertionCommittedRef.current) {
            try {
              await generateBranchChoices(finalText, { desiredCount: 2, recentlyInsertedChoice: finalized });
            } catch (e) {
              console.warn('[DIRECTOR INSERT] choice regeneration failed (non-fatal)', e);
            }
          }

          if (!insertionCommittedRef.current) {
            console.warn('[DIRECTOR INSERT] suggestions skipped: insertion not committed');
            return;
          }
          await generateDirectorSuggestions();
        } catch (err) {
          console.error(err);
        }

        // Safety: if the animation was interrupted or an error happened before insertion,
        // force-insert so content is never lost (only the animation is skipped).
        if (!didInsert) {
          try {
            cancelTypewriter();
            await insertFinalizedDirectorIntoEditor();
            // AFTER insertion + AFTER ghost finishes
            scrollEditorToEndAfterInsert();
          } catch (e) {}
        }
      }
    } catch (err) {
      console.error(err);
    } finally {
      setGeneratingDirector(false);
      setInsertionPhase('idle');
    }
  };

  // Auto-generate director suggestions when Director Mode is toggled on
  useEffect(() => {
    if (!showDirector) return;
    if (directorSuggestions.length > 0) return;
    if (generatingDirector) return;

    const now = Date.now();
    if (now - lastDirectorSuggestionsAttemptRef.current < 4000) return;
    lastDirectorSuggestionsAttemptRef.current = now;

    generateDirectorSuggestions();
  }, [showDirector, directorSuggestions.length, generatingDirector, selectedChapterIndex]);

  return { generateDirectorSuggestions, handleDirectorSuggestionClick, handleCustomDirectorInput };
}
