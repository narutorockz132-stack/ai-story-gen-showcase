import { useEffect } from 'react';

export function useAutosave({
  router,
  user,
  supabase,
  chapters,
  chaptersRef,
  selectedChapterIndex,
  editorContentOwnerIndexRef,
  latestContentRef,
  globalCharacters,
  storyTitle,
  storyDescription,
  storyCustomStyle,
  storyCustomStyleTouchedRef,
  isSavingRef,
  saveStatusRef,
  isEditorStableRef,
  isSwitchingChapter,
  hasHydratedFromSupabaseRef,
  hasLoadedRealContentRef,
  hasAppliedInitialContentRef,
  markSyncing,
  markSaved,
  markUnsaved,
  debugLog,
  getStoryIdFromRouter,
  safeTrimToWords,
  hasStarted,
}) {
  // 🔥 CRITICAL: Save reads from latestContentRef ONLY
  const immediateSaveChapter = async (chapterIndex, newText, { showStatus = false } = {}) => {
    debugLog('IMMEDIATE SAVE ATTEMPT', {
      chapterIndex,
      hydrated: hasHydratedFromSupabaseRef.current,
      stable: isEditorStableRef.current,
      switching: isSwitchingChapter.current,
    });
    if (isSwitchingChapter.current) {
      debugLog('IMMEDIATE SAVE BLOCKED: switching chapter');
      return false; // Never save during chapter switch
    }
    // Do not save unless the editor is stable
    if (!isEditorStableRef.current) {
      debugLog('IMMEDIATE SAVE BLOCKED: editor unstable');
      return false;
    }

    try {
      const finalStoryId = getStoryIdFromRouter();
      if (!finalStoryId) return false;
      // UI-only: we're actually attempting a Supabase write.
      try { if (showStatus) markSyncing(); } catch (e) {}
      const chapterNumber = chapterIndex + 1;
      const ch = (() => {
        try {
          const list = chaptersRef.current;
          if (Array.isArray(list) && list[chapterIndex]) return list[chapterIndex];
        } catch (e) {}
        return (Array.isArray(chapters) && chapters[chapterIndex]) ? chapters[chapterIndex] : {};
      })();

      // Build present_characters payload from globalCharacters and chapter's presentCharacterIds
      const presentCharacters = (Array.isArray(globalCharacters) ? globalCharacters.map((c) => ({
        id: c.id,
        name: c.name,
        description: safeTrimToWords(c.description || '', 150),
          present: Array.isArray(ch.presentCharacterIds) ? ch.presentCharacterIds.includes(c.id) : false,
      })) : []);

      // IMPORTANT: do NOT write default/empty metadata back to Supabase.
      // Only include fields that are explicitly present in state.
      const row = {
        story_id: finalStoryId,
        chapter_number: chapterNumber,
        content: newText,
      };

      const title = (typeof ch.title === 'string') ? ch.title.trim() : '';
      if (title) row.title = title;
      const description = (typeof ch.description === 'string') ? ch.description.trim() : '';
      if (description) row.description = description;
      const bg = (typeof ch.background === 'string') ? ch.background.trim() : '';
      if (bg) row.background_info = bg;
      const loc = (typeof ch.location === 'string') ? ch.location.trim() : '';
      if (loc) row.location = loc;

      if (Array.isArray(globalCharacters)) {
        row.present_characters = presentCharacters;
      }

      const { error: upsertErr } = await supabase
        .from('chapters')
        .upsert([row], { onConflict: 'story_id,chapter_number' });

      if (upsertErr) {
        console.warn('Immediate chapter upsert failed:', upsertErr);
        try { if (showStatus) markUnsaved(); } catch (e) {}
        return false;
      }

      // Even when we suppress the status UI during autosaves, end in a clean
      // "saved + hidden" state after a successful write.
      try { markSaved(); } catch (e) {}
      return true;
    } catch (e) {
      console.warn('Immediate save failed:', e);
      try { if (showStatus) markUnsaved(); } catch (e2) {}
      return false;
    }
  };

  // 🔥 CRITICAL: Main save function - reads from ref, writes to Supabase
  const saveStoryInternal = async ({ showAlert = false, isAuto = false, force = false, overrideChapters = null } = {}) => {
    if (!user) return;
    // Avoid autosave spam (and save indicator flashes) when there are no unsaved changes.
    if (isAuto && !force) {
      try {
        if (saveStatusRef.current !== 'unsaved') {
          debugLog('AUTOSAVE SKIPPED: no unsaved changes');
          return;
        }
      } catch (e) {}
    }
    debugLog('SAVE ATTEMPT', {
      hydrated: hasHydratedFromSupabaseRef.current,
      stable: isEditorStableRef.current,
      switching: isSwitchingChapter.current,
      isAuto,
      chapterCount: chapters?.length,
      nonEmpty: chapters?.filter(c => c.storyText?.trim()).length,
    });
    // Enforce single-writer + stability (unless force)
    if (isSavingRef.current) {
      debugLog('SAVE BLOCKED: already saving');
      return;
    }
    if (!force) {
      if (isSwitchingChapter.current) return; // Never save during chapter switch
      if (!isEditorStableRef.current) return; // Do not save unless editor is stable
    }

    isSavingRef.current = true;

    try {
      let hadSaveError = false;
      // Block autosaves until we've loaded real content from Supabase or user has typed
      if (isAuto && !hasLoadedRealContentRef.current) {
        debugLog('AUTOSAVE BLOCKED: no real content loaded yet');
        return;
      }
      // Also block autosaves until the editor has applied the initial content visibly
      if (isAuto && !hasAppliedInitialContentRef.current) {
        debugLog('AUTOSAVE BLOCKED: initial content not yet applied to editor');
        return;
      }
      if (!hasHydratedFromSupabaseRef.current && !force) {
        debugLog('SAVE BLOCKED: not hydrated');
        return;
      }
      if (!force) {
        if (!isEditorStableRef.current) {
          debugLog('SAVE BLOCKED: editor unstable');
          return;
        }
        if (isSwitchingChapter.current) {
          debugLog('SAVE BLOCKED: switching chapter');
          return;
        }
      }
      debugLog('SAVE COMMITTING TO SUPABASE');
      let finalStoryId = getStoryIdFromRouter();

      if (!finalStoryId) {
        if (!isAuto) {
          alert('No story id found. Please create a story on the Title page first.');
          try {
            router.push('/title');
          } catch (e) {
            console.warn('Redirect to title page failed:', e);
          }
        }
        return;
      } else {
        // UI-only: we're actually attempting a Supabase commit.
        // Avoid flashing the save indicator during autosaves (including when the user is running AI generations).
        try { if (!isAuto) markSyncing(); } catch (e) {}
        try { console.log('[EDITOR] saveStoryInternal updating story id:', finalStoryId); } catch (e) {}
        // IMPORTANT: Avoid clobbering story metadata with empty strings.
        // The story row fetch can fail transiently (or be blocked by RLS) while the
        // editor still hydrates chapters. In that scenario, `storyTitle/storyDescription`
        // may still be default '' and would overwrite the DB.
        const updateData = {
          updated_at: new Date().toISOString(),
          // Persist character presence at story level
          characters: globalCharacters.map((c) => ({
            id: c.id,
            name: c.name,
            description: safeTrimToWords(c.description || '', 150),
          })),
        };

        const storyTitleTrim = (typeof storyTitle === 'string') ? storyTitle.trim() : '';
        if (storyTitleTrim) updateData.title = storyTitleTrim;
        const storyDescriptionTrim = (typeof storyDescription === 'string') ? storyDescription.trim() : '';
        if (storyDescriptionTrim) updateData.description = storyDescriptionTrim;

        await supabase
          .from('stories')
          .update(updateData)
          .eq('id', finalStoryId);
      }

      const baseChapters = Array.isArray(overrideChapters)
        ? overrideChapters
        : (Array.isArray(chapters) ? chapters : []);

      const contentOwnerIndex = (typeof editorContentOwnerIndexRef.current === 'number')
        ? editorContentOwnerIndexRef.current
        : selectedChapterIndex;
      const clampedContentOwnerIndex = (baseChapters.length > 0)
        ? Math.min(Math.max(contentOwnerIndex, 0), baseChapters.length - 1)
        : contentOwnerIndex;

      // Update current chapter with latest content from TipTap (only when saving the live in-editor state).
      const updatedChapters = Array.isArray(overrideChapters)
        ? baseChapters
        : (() => {
            return baseChapters.map((ch, idx) => {
              if (idx === clampedContentOwnerIndex) {
                return { ...ch, storyText: latestContentRef.current };
              }
              return ch;
            });
          })();

      const memoryChapterText = (() => {
        try {
          const ch = Array.isArray(updatedChapters) ? updatedChapters[clampedContentOwnerIndex] : null;
          return String(ch?.storyText || latestContentRef.current || '');
        } catch (e) {
          return String(latestContentRef.current || '');
        }
      })();

      // Build DB rows for chapters table
      const chaptersToSave = (updatedChapters || []).map((ch, index) => ({
        story_id: finalStoryId,
        chapter_number: index + 1,
        content: ch.storyText || '',
        ...(typeof ch.title === 'string' && ch.title.trim() ? { title: ch.title.trim() } : {}),
        ...(typeof ch.description === 'string' && ch.description.trim() ? { description: ch.description.trim() } : {}),
        ...(typeof ch.background === 'string' && ch.background.trim() ? { background_info: ch.background.trim() } : {}),
        ...(typeof ch.location === 'string' && ch.location.trim() ? { location: ch.location.trim() } : {}),
        ...(Array.isArray(globalCharacters)
          ? {
              present_characters: globalCharacters.map(c => ({
                id: c.id,
                name: c.name,
                description: safeTrimToWords(c.description || '', 150),
                present: Array.isArray(ch.presentCharacterIds) ? ch.presentCharacterIds.includes(c.id) : false,
              })),
            }
          : {}),
      }));

      // Only upsert if we have anything at all, or if user manually clicked Save
      const hasAnyChapterContent = (chaptersToSave || []).some((row) => {
        const content = (row.content || '').trim();
        const title = (row.title || '').trim();
        const desc = (row.description || '').trim();
        const bg = (row.background_info || '').trim();
        const loc = (row.location || '').trim();
        return content || title || desc || bg || loc;
      });

      if (hasAnyChapterContent || !isAuto) {
        if (chaptersToSave.length > 0) {
          const { error: upsertErr } = await supabase
            .from('chapters')
            .upsert(chaptersToSave, { onConflict: 'story_id,chapter_number' });

          if (upsertErr) {
            hadSaveError = true;
            console.warn('Chapters upsert failed:', upsertErr);
          }
        }
      }

      // IMPORTANT: Upsert does not remove deleted chapters.
      // If the user deleted chapters locally, delete any trailing chapter rows in Supabase
      // so they cannot reappear after reload.
      try {
        const desiredCount = Array.isArray(chaptersToSave) ? chaptersToSave.length : 0;
        if (desiredCount > 0) {
          const { error: deleteErr } = await supabase
            .from('chapters')
            .delete()
            .eq('story_id', finalStoryId)
            .gt('chapter_number', desiredCount);
          if (deleteErr) {
            hadSaveError = true;
            console.warn('Chapters delete cleanup failed:', deleteErr);
          }
        }
      } catch (e) {
        hadSaveError = true;
        console.warn('Chapters delete cleanup failed (exception):', e);
      }

      // IMPORTANT: Avoid clobbering story_settings with empty defaults when the initial
      // story_settings fetch failed transiently.
      const settings = { story_id: finalStoryId };
      try {
        const toneTrim = (typeof chapters?.[0]?.tone === 'string') ? chapters[0].tone.trim() : '';
        if (toneTrim) settings.tone = toneTrim;

        const ws = (typeof chapters?.[0]?.writingStyle === 'string') ? chapters[0].writingStyle.trim() : '';
        if (ws) settings.writing_style = ws;

        const customTrim = (typeof storyCustomStyle === 'string') ? storyCustomStyle.trim() : '';
        // Only write custom_style_prompt if the user touched it OR it is non-empty.
        if (storyCustomStyleTouchedRef.current || customTrim) settings.custom_style_prompt = customTrim;
      } catch (e) {}

      // Only upsert if we have at least one field besides story_id.
      if (Object.keys(settings).length > 1) {
        try {
          await supabase
            .from('story_settings')
            .upsert(settings, { onConflict: 'story_id' });
        } catch (e) {
          hadSaveError = true;
          console.warn('Error upserting story_settings:', e);
        }
      }

      // UI-only: saved only if all detected writes succeeded.
      try {
        if (hadSaveError) markUnsaved();
        else markSaved();
      } catch (e) {}

      if (showAlert) alert('Story saved successfully!');
    } catch (error) {
      console.error('Save error:', error);
      try { markUnsaved(); } catch (e) {}
      if (showAlert) alert('Failed to save story: ' + (error.message || error));
    } finally {
      isSavingRef.current = false;
    }
  };

  // Periodic autosave (30s idle)
  useEffect(() => {
    if (!router.isReady) return;
    if (!user) return;
    if (!hasStarted && !router.query.story && !router.query.storyId) return;

    const hasMeaningfulChapters = Array.isArray(chapters) && chapters.some((ch) => {
      return (
        (ch.title && ch.title.trim()) ||
        (ch.description && ch.description.trim()) ||
        (ch.storyText && ch.storyText.trim()) ||
        (ch.background && ch.background.trim()) ||
        (ch.location && ch.location.trim())
      );
    });
    // NOTE: Do NOT gate rendering or autosave on characters.
    // Only require a story id or meaningful chapters to proceed.
    if (!router.query.story && !router.query.storyId && !hasMeaningfulChapters) {
      return;
    }

    // Autosave interval (every 10 seconds)
    const interval = setInterval(() => {
      debugLog('AUTOSAVE TICK', {
        hydrated: hasHydratedFromSupabaseRef.current,
        stable: isEditorStableRef.current,
        switching: isSwitchingChapter.current,
      });
      if (!isSwitchingChapter.current) {
        saveStoryInternal({ showAlert: false, isAuto: true });
      }
    }, 10000);

    const handleBeforeUnload = (e) => {
      if (hasMeaningfulChapters || router.query.story || router.query.storyId) {
        if (!isSwitchingChapter.current) {
          saveStoryInternal({ showAlert: false, isAuto: true });
        }
      }
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') {
        if (hasMeaningfulChapters || router.query.story || router.query.storyId) {
          if (!isSwitchingChapter.current) {
            saveStoryInternal({ showAlert: false, isAuto: true });
          }
        }
      }
    };

    window.addEventListener('beforeunload', handleBeforeUnload);
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      clearInterval(interval);
      window.removeEventListener('beforeunload', handleBeforeUnload);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [router.isReady, user, chapters, globalCharacters]);

  return { immediateSaveChapter, saveStoryInternal };
}
