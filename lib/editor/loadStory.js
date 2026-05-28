export async function loadStory({
  debugLog,
  router,
  supabase,
  getStoryIdFromRouter,
  hydratingStoryIdRef,
  hasHydratedFromSupabaseRef,
  setHydrated,
  hasAppliedInitialContentRef,
  hasLoadedChaptersRef,
  loadedStoryIdRef,
  setLoadingStory,
  setStoryRow,
  setStoryTitle,
  setStoryDescription,
  existingStoryDescriptionRef,
  globalCharacters,
  setGlobalCharacters,
  lastValidDescriptionRef,
  countWords,
  MAX_CHARACTER_DESCRIPTION_WORDS,
  storyCustomStyleTouchedRef,
  setStoryCustomStyle,
  mergeStorySettingsIntoChapter,
  setChapters,
  chapters,
  chaptersInitializedRef,
  mergeChapter,
  lastChaptersMutationAtRef,
  hasLoadedRealContentRef,
  editorRef,
  isHydratingContentRef,
  updateEditorStability,
  isProgrammaticUpdateRef,
  queueMicrotaskSafe,
  captureLastGenerationAnchor,
  latestContentRef,
  setHasCommittedChapterByIndex,
  selectedChapterIndex,
  setSelectedChapterIndex,
  setHasStarted,
  storyCustomStyle,
}) {
  debugLog('SUPABASE LOAD START');
  const loadStartedAt = Date.now();
  if (!router.isReady) return;

  const storyId = getStoryIdFromRouter();
  if (!storyId) return;

  // Only skip hydration if we've already hydrated THIS exact storyId.
  try {
    if (hasLoadedChaptersRef.current && loadedStoryIdRef.current === storyId) {
      debugLog('SUPABASE LOAD SKIPPED: already applied for story', { storyId });
      // Ensure hydration flags remain true when we skip a redundant load.
      // (Avoid leaving `hydrated` stuck false from a previous in-flight attempt.)
      try { hydratingStoryIdRef.current = storyId; } catch (e) {}
      try { hasHydratedFromSupabaseRef.current = true; } catch (e) {}
      try { setHydrated(true); } catch (e) {}
      return;
    }
  } catch (e) {}

  // This load is authoritative for hydration state (per-story).
  try { hydratingStoryIdRef.current = storyId; } catch (e) {}
  try { hasHydratedFromSupabaseRef.current = false; } catch (e) {}
  try { setHydrated(false); } catch (e) {}
  try { hasAppliedInitialContentRef.current = false; } catch (e) {}
  try { console.log('[EDITOR] loadStory starting supabase load for storyId:', storyId); } catch (e) {}

  setLoadingStory(true);

  // Debug helper for redirects to /plot — logs context before navigating
  const redirectToPlot = (reason, details = {}) => {
    try {
      console.group('%c[EDITOR → PLOT REDIRECT]', 'color:red;font-weight:bold');
    } catch (e) {}
    try { console.log('Reason:', reason); } catch (e) {}
    try { console.log('Story ID:', storyId); } catch (e) {}
    try { console.log('Story row:', storyRowDirect); } catch (e) {}
    try {
      console.log('Plot fields:', {
        plot_type: storyRowDirect?.plot_type,
        plot_outline: storyRowDirect?.plot_outline,
        custom_plot: storyRowDirect?.custom_plot,
      });
    } catch (e) {}
    try { console.log('Characters (JSON):', storyRowDirect?.characters); } catch (e) {}
    try { console.log('Chapters loaded:', chaptersData?.length); } catch (e) {}
    try { console.groupEnd(); } catch (e) {}
      // Redirect to plot with storyId so plot page can restore context
    try { router.replace(`/plot?storyId=${encodeURIComponent(storyId)}`); } catch (e) { console.warn('Redirect to plot failed:', e); }
  };
  try {
    // Fetch story row (including characters) as single source of truth for characters
    let storyRowDirect = null;
    let defaultCharacterIds = [];
    let defaultPresentCharactersPayload = [];
    let storyCharactersResolved = false;
    let hasStoryCharacters = false;
    try {
      try { console.log('STORY SELECT', { storyId, typeof: typeof storyId }); } catch (e) {}
      const { data: storyData, error: storyErr } = await supabase
        .from('stories')
        .select('title,description,characters')
        .eq('id', storyId)
        .maybeSingle();

      if (storyErr) {
        console.warn('[EDITOR] story metadata fetch failed during loadStory, continuing', storyErr);
      } else if (storyData) {
        storyRowDirect = storyData;
        setStoryRow(storyRowDirect);
        setStoryTitle(storyRowDirect.title || '', { reason: 'supabase:stories.select' });
        setStoryDescription(storyRowDirect.description || '', { reason: 'supabase:stories.select' });
        existingStoryDescriptionRef.current = storyRowDirect.description || '';
        storyCharactersResolved = Array.isArray(storyRowDirect.characters);

        if (Array.isArray(storyRowDirect.characters) && storyRowDirect.characters.length > 0) {
          hasStoryCharacters = true;
          const prevById = new Map((globalCharacters || []).map((g) => [g.id, g.description || '']));
          const normalized = storyRowDirect.characters.map((c, i) => {
            const id = c.id || (c.name ? (c.name.toLowerCase().replace(/\s+/g, '-') + '-' + i) : String(i));
            const name = c.name || '';
            const nextDesc = (c.description || '');
            const valid = countWords(nextDesc) <= MAX_CHARACTER_DESCRIPTION_WORDS;
            const desc = valid
              ? nextDesc
              : (prevById.get(id) ?? lastValidDescriptionRef.current[id] ?? '');
            if (valid) lastValidDescriptionRef.current[id] = nextDesc;
            return {
              id,
              name,
              description: desc,
              present: c.present !== false,
            };
          });
          setGlobalCharacters(normalized);
          try {
            defaultCharacterIds = Array.from(new Set(normalized.map((c) => c.id).filter(Boolean)));
            defaultPresentCharactersPayload = normalized.map((c) => ({
              id: c.id,
              name: c.name,
              description: c.description || '',
              present: defaultCharacterIds.includes(c.id),
            }));
          } catch (e) {
            defaultCharacterIds = [];
            defaultPresentCharactersPayload = [];
          }
        }
      }
    } catch (e) {
      console.warn('Failed to fetch story row for characters during loadStory (exception), continuing:', e);
    }

    const { data: chaptersData, error: chaptersError } = await supabase
      .from('chapters')
      .select('*')
      .eq('story_id', storyId)
      .order('chapter_number', { ascending: true });

    if (chaptersError) throw chaptersError;

    let settingsData = null;
    try {
      const { data, error } = await supabase
        .from('story_settings')
        .select('*')
        .eq('story_id', storyId)
        .maybeSingle();
      if (error) {
        // Missing optional settings row is valid — warn and continue
        console.warn('story_settings missing or returned error during loadStory:', error);
      } else {
        settingsData = data;
      }
    } catch (e) {
      // In case the client throws (HTTP 406 or similar), warn but continue loading editor
      console.warn('Failed to fetch story_settings (ignored):', e);
    }

    // Story-level custom writing style prompt.
    try {
      const nextCustomStyle = (typeof settingsData?.custom_style_prompt === 'string')
        ? settingsData.custom_style_prompt
        : '';
      if (!storyCustomStyleTouchedRef.current) {
        setStoryCustomStyle(nextCustomStyle, { reason: 'supabase:story_settings.select' });
      }
    } catch (e) {}

    // Hydrate story-level style settings into chapter state even if we later decide
    // not to replace chapters with server data (e.g., local non-empty content).
    if (settingsData) {
      try {
        setChapters((prev) => {
          if (!Array.isArray(prev)) return prev;
          return prev.map((ch) => mergeStorySettingsIntoChapter(ch, settingsData));
        });
      } catch (e) {
        // Non-fatal; editor can still load.
      }
    }

    if (chaptersData && chaptersData.length > 0) {
      const legacyPresenceRows = [];
      const loadedChapters = chaptersData.map(ch => {
        const hasExplicitPresence = Array.isArray(ch.present_characters);
        const presentIds = hasExplicitPresence
          ? ch.present_characters
              .filter(c => c.present !== false)
              .map(c => c.id)
          : [...defaultCharacterIds];

        if (!hasExplicitPresence && storyCharactersResolved) {
          legacyPresenceRows.push({
            chapterNumber: ch.chapter_number,
            presentCharacters: defaultPresentCharactersPayload,
          });
        }

        return {
          id: ch.id,
          title: ch.title,
          storyText: ch.content || '',
          description: ch.description || '',
          background: ch.background_info || '',
          location: ch.location || '',
          presentCharacterIds: presentIds,
        };
      });

      if (legacyPresenceRows.length > 0) {
        try {
          await Promise.all(
            legacyPresenceRows.map((row) =>
              supabase
                .from('chapters')
                .update({ present_characters: row.presentCharacters })
                .eq('story_id', storyId)
                .eq('chapter_number', row.chapterNumber)
            )
          );
        } catch (e) {
          console.warn('Failed to persist legacy chapter presence migration:', e);
        }
      }

      // Prefer server chapters when any chapter rows exist for this story_id.
      // IMPORTANT: do not keep extra local chapters beyond what the server returned.
      try {
        const prevHasContent = Array.isArray(chapters) && chapters.some((c) => c && c.storyText && c.storyText.trim());
        const hasServerChapters = Array.isArray(loadedChapters) && loadedChapters.length > 0;
        if (!hasServerChapters) {
          debugLog('SUPABASE LOAD IGNORED: no chapters returned');
        } else if (chaptersInitializedRef.current || prevHasContent) {
          // We may preserve local storyText (unsaved edits), but we MUST still hydrate
          // server metadata (title/description/location/background/presentCharacterIds)
          // so subsequent saves don't overwrite server values with defaults.
          chaptersInitializedRef.current = chaptersInitializedRef.current || prevHasContent;
          try {
            setChapters((prev) => {
              const prevArr = Array.isArray(prev) ? prev : [];
              const nextArr = Array.isArray(loadedChapters) ? loadedChapters : [];
              if (nextArr.length === 0) return prev;

              const pickStr = (a, b) => {
                const aa = (typeof a === 'string') ? a : '';
                if (aa.trim()) return aa;
                const bb = (typeof b === 'string') ? b : '';
                return bb;
              };

              return nextArr.map((incoming, i) => {
                const base = prevArr[i] || { memory: '', backups: [] };
                const merged = mergeChapter(base, incoming);

                // Preserve non-empty local content.
                const baseText = String(base?.storyText || '');
                const incomingText = String(incoming?.storyText || '');
                merged.storyText = baseText.trim() ? baseText : incomingText;

                // Prefer non-empty local metadata, otherwise hydrate from server.
                merged.title = pickStr(base?.title, incoming?.title);
                merged.description = pickStr(base?.description, incoming?.description);
                merged.location = pickStr(base?.location, incoming?.location);
                merged.background = pickStr(base?.background, incoming?.background);

                // presentCharacterIds: preserve explicit arrays (including empty),
                // but hydrate when missing.
                if (base.presentCharacterIds === undefined || base.presentCharacterIds === null) {
                  merged.presentCharacterIds = incoming?.presentCharacterIds;
                }

                return mergeStorySettingsIntoChapter(merged, settingsData);
              });
            });
          } catch (e) {}
        } else {
          // Apply server chapters (trust Supabase even if storyText is empty), BUT:
          // if the user mutated chapters locally while this load was in-flight,
          // merge server data into local state instead of clobbering it.
          const localMutatedAfterLoadStart = (() => {
            try { return (lastChaptersMutationAtRef.current || 0) > loadStartedAt; } catch (e) { return false; }
          })();

          setChapters((prev) => {
            const prevArr = Array.isArray(prev) ? prev : [];
            const nextArr = Array.isArray(loadedChapters) ? loadedChapters : [];

            const pickServerUnlessEmpty = (localVal, serverVal) => {
              const s = (typeof serverVal === 'string') ? serverVal : '';
              if (s.trim()) return s;
              const l = (typeof localVal === 'string') ? localVal : '';
              if (l.trim()) return l;
              return s;
            };

            const pickLocalUnlessEmpty = (localVal, serverVal) => {
              const l = (typeof localVal === 'string') ? localVal : '';
              if (l.trim()) return l;
              const s = (typeof serverVal === 'string') ? serverVal : '';
              // Treat whitespace-only server values as empty (Supabase often returns blanks).
              if (!s.trim()) return l;
              return s;
            };

            if (!localMutatedAfterLoadStart) {
              return nextArr.map((incoming, i) => {
                const base = prevArr[i] || { memory: '', backups: [] };
                const merged = mergeChapter(base, incoming);

                // Never overwrite local non-empty fields with empty server strings.
                merged.title = pickServerUnlessEmpty(base?.title, incoming?.title);
                merged.storyText = pickServerUnlessEmpty(base?.storyText, incoming?.storyText);
                merged.description = pickServerUnlessEmpty(base?.description, incoming?.description);
                merged.location = pickServerUnlessEmpty(base?.location, incoming?.location);
                merged.background = pickServerUnlessEmpty(base?.background, incoming?.background);

                return mergeStorySettingsIntoChapter(merged, settingsData);
              });
            }

            // Merge-by-index and preserve any extra local chapters beyond what the server returned.
            const maxLen = Math.max(prevArr.length, nextArr.length);
            const out = [];
            for (let i = 0; i < maxLen; i++) {
              const base = prevArr[i] || { memory: '', backups: [] };
              const incoming = nextArr[i];
              if (incoming) {
                const merged = mergeChapter(base, incoming);

                // Local mutations occurred after load start: do NOT clobber local edits.
                // Only hydrate missing/empty local fields from server.
                merged.title = pickLocalUnlessEmpty(base?.title, incoming?.title);
                merged.storyText = pickLocalUnlessEmpty(base?.storyText, incoming?.storyText);
                merged.description = pickLocalUnlessEmpty(base?.description, incoming?.description);
                merged.location = pickLocalUnlessEmpty(base?.location, incoming?.location);
                merged.background = pickLocalUnlessEmpty(base?.background, incoming?.background);

                out.push(mergeStorySettingsIntoChapter(merged, settingsData));
              } else if (base) {
                out.push(mergeStorySettingsIntoChapter(base, settingsData));
              }
            }
            return out;
          });

          if (!localMutatedAfterLoadStart) {
            try {
              // Restore committed state from server: any chapter with non-empty storyText is considered committed
              const committedMap = {};
              (loadedChapters || []).forEach((c, idx) => {
                try {
                  committedMap[idx] = !!(c && c.storyText && String(c.storyText).trim().length > 0);
                } catch (e) { committedMap[idx] = false; }
              });
              setHasCommittedChapterByIndex(committedMap);
            } catch (e) {}
          }

          try { hasLoadedRealContentRef.current = true; } catch (e) {}
          try { hasLoadedChaptersRef.current = true; loadedStoryIdRef.current = storyId; } catch (e) {}
          debugLog('SUPABASE LOAD SET CHAPTERS', {
            chapterCount: loadedChapters.length,
            nonEmpty: (loadedChapters || []).filter(c => (c.storyText || '').toString().trim().length > 0).length,
            preservedLocalMutations: localMutatedAfterLoadStart,
          });
          chaptersInitializedRef.current = Array.isArray(loadedChapters) && loadedChapters.some((c) => c && c.storyText && c.storyText.trim());

          // ALSO: ensure the initially-selected chapter content is applied to the editor (fallback path)
          // Only do this if there were no local mutations during hydration.
          if (!localMutatedAfterLoadStart) {
            try {
              if (editorRef.current) {
                const initialText = (loadedChapters[selectedChapterIndex] && loadedChapters[selectedChapterIndex].storyText) || '';
                try { isHydratingContentRef.current = true; } catch (e) {}
                try { updateEditorStability(); } catch (e) {}
                try {
                  isProgrammaticUpdateRef.current = true;
                  try { updateEditorStability(); } catch (e) {}
                  editorRef.current.commands.setContent(initialText);
                  queueMicrotaskSafe(() => {
                    try { isProgrammaticUpdateRef.current = false; } catch (e) {}
                    try { isHydratingContentRef.current = false; } catch (e) {}
                    try { captureLastGenerationAnchor(selectedChapterIndex); } catch (e) {}
                    try { updateEditorStability(); } catch (e) {}
                  });
                } catch (e) {
                  try { isProgrammaticUpdateRef.current = false; } catch (e2) {}
                }
                latestContentRef.current = initialText;
                try { hasAppliedInitialContentRef.current = true; } catch (e) {}
                try {
                  // If server provided initial content, mark chapter as committed.
                  // Do NOT clear unsynced edits here — that must be done only on explicit user commits.
                  if (initialText && String(initialText).trim().length > 0) {
                    setHasCommittedChapterByIndex((prev) => ({ ...prev, [selectedChapterIndex]: true }));
                  }
                } catch (e) {}
              }
            } catch (e) {
              console.warn('Failed to apply initial chapter content after Supabase load (fallback):', e);
            }

            // If the current selection is out of range after applying server chapters (e.g., after deletes), clamp it.
            try {
              const maxIdx = Math.max(0, (loadedChapters?.length || 1) - 1);
              if (selectedChapterIndex > maxIdx) setSelectedChapterIndex(maxIdx);
            } catch (e) {}
          }
        }
      } catch (e) {
        // fallback: set once (only if server has non-empty chapters)
        const serverNonEmpty = (loadedChapters || []).filter(c => (c.storyText || '').toString().trim().length > 0).length;
        if (serverNonEmpty > 0) {
          setChapters((prev) => {
            const prevArr = Array.isArray(prev) ? prev : [];
            const nextArr = Array.isArray(loadedChapters) ? loadedChapters : [];
            const maxLen = Math.max(prevArr.length, nextArr.length);
            const out = [];
            for (let i = 0; i < maxLen; i++) {
              const base = prevArr[i] || { memory: '', backups: [] };
              const incoming = nextArr[i];
              if (incoming) out.push(mergeChapter(base, incoming));
              else if (base) out.push(base);
            }
            return out;
          });
          try { hasLoadedRealContentRef.current = true; } catch (e) {}
          try { hasLoadedChaptersRef.current = true; loadedStoryIdRef.current = storyId; } catch (e) {}
          debugLog('SUPABASE LOAD SET CHAPTERS', {
            chapterCount: loadedChapters.length,
            nonEmpty: serverNonEmpty,
          });
          chaptersInitializedRef.current = Array.isArray(loadedChapters) && loadedChapters.some((c) => c && c.storyText && c.storyText.trim());
        } else {
          debugLog('SUPABASE LOAD FALLBACK IGNORED: server returned all-empty chapters');
        }
      }
    }

    // ALSO: fetch characters table directly by story_id (legacy/optional source).
    // Only use it if story.characters is empty.
    if (!hasStoryCharacters && (!Array.isArray(defaultCharacterIds) || defaultCharacterIds.length === 0)) {
      try {
        const { data: charactersData, error: charactersErr } = await supabase
          .from('characters')
          .select('*')
          .eq('story_id', storyId);
        if (charactersErr) {
          console.warn('[EDITOR HYDRATION] characters table fetch error (ignored):', charactersErr);
        } else if (Array.isArray(charactersData) && charactersData.length > 0) {
          try { console.log('[EDITOR HYDRATION] fetched characters table rows:', charactersData.length); } catch (e) {}
          const normalizedChars = charactersData.map((c, i) => ({
            id: c.id || (c.name ? (c.name.toLowerCase().replace(/\s+/g, '-') + '-' + i) : String(i)),
            name: c.name || '',
            description: c.description || '',
            present: c.present !== false,
          }));
          {
            const prevById = new Map((globalCharacters || []).map((g) => [g.id, g.description || '']));
            const hardened = normalizedChars.map((c) => {
              const nextDesc = (c.description || '');
              const valid = countWords(nextDesc) <= MAX_CHARACTER_DESCRIPTION_WORDS;
              const desc = valid
                ? nextDesc
                : (prevById.get(c.id) ?? lastValidDescriptionRef.current[c.id] ?? '');
              if (valid) lastValidDescriptionRef.current[c.id] = nextDesc;
              return { ...c, description: desc };
            });
            setGlobalCharacters(hardened);
            try {
              defaultCharacterIds = Array.from(new Set(hardened.map((c) => c.id).filter(Boolean)));
            } catch (e) {
              defaultCharacterIds = [];
            }
          }
        }
      } catch (e) {
        console.warn('[EDITOR HYDRATION] failed to fetch characters table (ignored):', e);
      }
    }

    if (!storyRowDirect) {
      console.warn('[EDITOR] story row not yet readable, continuing load');
    }

    // CRITICAL GUARD: Enforce plot-readiness invariant
    // The editor must only render if at least one chapter exists in Supabase.
    // This prevents users from bypassing plot selection and entering editor prematurely.
    // This guard runs AFTER hydration and Supabase chapter fetch complete.
    if (!chaptersData || chaptersData.length === 0) {
      console.warn('[EDITOR GATE] No chapters exist for story — redirecting to plot selection', { storyId, chaptersCount: chaptersData?.length || 0 });
      redirectToPlot('No chapters found — plot selection required', {
        storyId,
        chaptersData: chaptersData?.length || 0,
      });
      // Editor will not render because redirect happens before state updates complete
      return;
    }

    // Hydration completion must happen ONLY once: end of successful Supabase loadStory().
    try {
      if (hydratingStoryIdRef.current === storyId) {
        hasHydratedFromSupabaseRef.current = true;
        setHydrated(true);
      }
    } catch (e) {}

    console.log(
      '%c[EDITOR READY] All guards passed',
      'color:green;font-weight:bold',
      {
        storyId,
        chapters: chaptersData?.length,
        // (removed: characters array, only presentCharacterIds remains)
      }
    );

    try { updateEditorStability(); } catch (e) {}

    setHasStarted(true);

    // If story_settings was absent, create default settings in background (non-blocking)
    if (!settingsData) {
      (async () => {
        try {
          const defaultSettings = {
            story_id: storyId,
            tone: chapters?.[0]?.tone || '',
            writing_style: chapters?.[0]?.writingStyle || 'Default',
            custom_style_prompt: storyCustomStyle || '',
          };
          // Use upsert+ignoreDuplicates so we never overwrite an existing row.
          // This prevents "vanishing" custom_style_prompt if the initial fetch failed transiently.
          const { error: upsertErr } = await supabase
            .from('story_settings')
            .upsert([defaultSettings], { onConflict: 'story_id', ignoreDuplicates: true });
          if (upsertErr) {
            console.warn('Failed to create default story_settings (non-fatal):', upsertErr);
          } else {
            console.log('Created default story_settings for story:', storyId);
          }
        } catch (e) {
          console.warn('Failed to create story_settings (ignored):', e);
        }
      })();
    }
  } catch (error) {
    console.error('Failed to load story:', error);
    alert('Failed to load story: ' + error.message);
  }
  setLoadingStory(false);
}
