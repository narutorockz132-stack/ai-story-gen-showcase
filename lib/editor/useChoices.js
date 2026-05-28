export function useChoices({
  setUpdatingChoices,
  setLoading,
  setGenerationOverlay,
  setHasStoryChanged,
  latestContentRef,
  editorRef,
  htmlToPlainText,
  generationCursorByChapterRef,
  selectedChapterIndex,
  chapter,
  chapters,
  globalCharacters,
  safeTrimToWords,
  computeNeedsDialogueAttribution,
  computeNeedsPostAttributionBeat,
  storyChoices,
  storyCustomStyle,
  getCanonicalStoryId,
  concludingChapter,
  choicesDiagEnabled,
  makeChoicesKey,
  writeCachedChoices,
  storyChoicesSourceRef,
  storyChoicesRef,
  setStoryChoices,
  setStoryChoicesForIndex,
  updateEditorStability,
  setLastGenerateMetrics,
  dedupeChoices,
  logChoicesStage,
  previewChoicesForLog,
  setLastGeneratedContentByChapter,
  setHasUnsyncedEditsByChapter,
  setHasCommittedChapterByIndex,
}) {
  const sanitizeChoiceClientText = (text) => String(text || '')
    .replace(/\\+"/g, '"')
    .replace(/\\+'/g, "'")
    .replace(/\.(?:[\s.]*\.)+/g, '...')
    .replace(/(?:\.(?:\s+\.)){2,}/g, '...')
    .replace(/\.\.\s+\./g, '...')
    .replace(/\.\s+\.\./g, '...')
    .trim();

  // AI Generation
  const generateBranchChoices = async (overrideChapterContent, options = {}) => {
    const appendChoices = options && options.appendChoices === true;
    const desiredCountRaw = options && typeof options.desiredCount === 'number' ? options.desiredCount : null;
    if (!(typeof desiredCountRaw === 'number' && Number.isFinite(desiredCountRaw) && desiredCountRaw > 0)) {
      throw new Error('generateBranchChoices requires options.desiredCount (positive number)');
    }
    const desiredCount = Math.max(1, Math.min(10, Math.floor(desiredCountRaw)));

    if (!appendChoices) {
      setUpdatingChoices(true);
    }
    setLoading(true);
    try { setGenerationOverlay(null); } catch (e) {}
    setHasStoryChanged(false); // Clear dirty state when generating new choices

    try {
      let didSetChoices = false;
      const chapterContentForRequest =
        typeof overrideChapterContent === 'string' ? overrideChapterContent : (latestContentRef.current || '');

      try {
        const ed = editorRef.current;
        if (ed && ed.state && ed.state.doc) {
          console.log('[DOC DEBUG] docSize:', ed.state.doc.content.size);
          console.log(
            '[DOC DEBUG] docEnd:',
            ed.state.doc.textBetween(
              Math.max(0, ed.state.doc.content.size - 120),
              ed.state.doc.content.size,
              '\n',
              '\n'
            )
          );
        }
      } catch (e) {}

      // Build generation snapshot from the LIVE editor cursor (same tick).
      const anchorState = (() => {
        try {
          const ed = editorRef.current;
          if (!ed) return null;
          const doc = ed.state.doc;
          const docSize = typeof doc?.content?.size === 'number' ? doc.content.size : 0;
          const sel = ed.state.selection;
          let anchor = (typeof sel?.from === 'number') ? sel.from : docSize;
          if (!Number.isFinite(anchor)) anchor = docSize;
          anchor = Math.max(0, Math.min(docSize, Math.floor(anchor)));

          const isWordCharLocal = (ch) => {
            try {
              const c = String(ch || '');
              if (!c) return false;
              return /^[A-Za-z0-9']$/.test(c);
            } catch (e) {
              return false;
            }
          };

          const cursorAtEnd = anchor >= Math.max(0, docSize - 1);

          const docEnd = docSize;
          const fullText = doc.textBetween(0, docEnd, '\n\n', '\n\n');
          // Generation context must not be sliced at the cursor.
          // Cursor is used for insertion only.
          const textSoFar = fullText;
          const fullTextToCursor = fullText;

          // Cursor context for mid-word detection.
          const cursorPrevChar = anchor > 0 ? doc.textBetween(anchor - 1, anchor, '', '') : '';
          const cursorNextChar = doc.textBetween(anchor, Math.min(docSize, anchor + 1), '', '');
          const isMidWord = isWordCharLocal(cursorPrevChar) && isWordCharLocal(cursorNextChar);
          const midWordFragment = (() => {
            try {
              let left = '';
              let i = anchor;
              while (i > 0) {
                const ch = doc.textBetween(i - 1, i, '', '');
                if (!isWordCharLocal(ch)) break;
                left = ch + left;
                i -= 1;
              }

              let right = '';
              let j = anchor;
              while (j < docSize) {
                const ch = doc.textBetween(j, Math.min(docSize, j + 1), '', '');
                if (!isWordCharLocal(ch)) break;
                right += ch;
                j += 1;
              }

              return (left + right).trim();
            } catch (e) {
              return '';
            }
          })();

          // Store insertion point as a collapsed range at the same anchor.
          return {
            from: anchor,
            to: anchor,
            head: anchor,
            textSoFar,
            fullTextToCursor,
            cursorAtEnd,
            insertionPoint: anchor,
            cursorPrevChar,
            cursorNextChar,
            isMidWord,
            midWordFragment,
          };
        } catch (e) {
          return null;
        }
      })();

      const fallbackTextSoFar = htmlToPlainText(chapterContentForRequest);
      const generationState = anchorState || { from: null, to: null, textSoFar: fallbackTextSoFar };

      try {
        generationCursorByChapterRef.current = {
          ...(generationCursorByChapterRef.current || {}),
          [selectedChapterIndex]: generationState,
        };
      } catch (e) {}

      const globalsForFallback = Array.isArray(globalCharacters) ? globalCharacters : [];
      const fallbackCharactersList = globalsForFallback
        .map((c) => ({ name: c?.name, description: safeTrimToWords(c?.description || '', 150) }))
        .filter((c) => String(c?.name || '').trim().length > 0);

      const fallbackPresentIds = Array.isArray(chapter?.presentCharacterIds) ? chapter.presentCharacterIds : [];
      const presentCharacters = globalsForFallback.filter((c) => fallbackPresentIds.includes(c.id));
      const fallbackPresentCharactersList = presentCharacters
        .map((c) => ({ name: c?.name, description: safeTrimToWords(c?.description || '', 150) }))
        .filter((c) => String(c?.name || '').trim().length > 0);

      // Determine modes BEFORE generation.
      // (Attribution/beat are not branch-direction choices; used only for UX tagging.)
      const needsDialogueAttribution = computeNeedsDialogueAttribution(generationState.textSoFar);
      const needsPostAttributionBeat = !needsDialogueAttribution && computeNeedsPostAttributionBeat(generationState.textSoFar);

      const getChoiceText = (item) => {
        if (item && typeof item === 'object') return String(item.text || '');
        return String(item || '');
      };

      const tokenizeForSimilarity = (s) => {
        const t = String(s || '')
          .toLowerCase()
          .replace(/[^a-z0-9'\s]/g, ' ')
          .replace(/\s+/g, ' ')
          .trim();
        if (!t) return [];
        return t.split(' ').filter(Boolean);
      };

      const jaccardSimilarity = (a, b) => {
        const A = new Set(tokenizeForSimilarity(a));
        const B = new Set(tokenizeForSimilarity(b));
        if (A.size === 0 || B.size === 0) return 0;
        let inter = 0;
        for (const x of A) if (B.has(x)) inter++;
        const union = A.size + B.size - inter;
        return union > 0 ? inter / union : 0;
      };

      const makeRequest = async () => {
        const debugGen = (() => {
          try {
            if (typeof window === 'undefined') return false;
            const sp = new URLSearchParams(window.location.search);
            const v = sp.get('debugGen') ?? sp.get('debug');
            return v === '1' || v === 'true';
          } catch (e) {
            return false;
          }
        })();

        const debugChoices = choicesDiagEnabled();

        const apiUrl = debugGen ? '/api/generate?debug=1' : '/api/generate';

        const requestNonce = (() => {
          try {
            // Force variation across repeated "More" clicks even if textSoFar is identical.
            // Server uses this only as a diversity seed (not persisted).
            return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
          } catch (e) {
            return String(Date.now());
          }
        })();

        const priorChoicesForAppend = (() => {
          try {
            if (!appendChoices) return [];
            const existing = Array.isArray(storyChoices) ? storyChoices : [];
            return existing
              .map((c) => (c && typeof c === 'object' ? String(c.text || '') : String(c || '')))
              .map((t) => t.trim())
              .filter(Boolean)
              .slice(-6);
          } catch (e) {
            return [];
          }
        })();

        // IMPORTANT: derive characters at request-time to avoid stale closures when
        // the user edits character names/descriptions and immediately generates.
        const { charactersForRequest, presentCharactersForRequest, presentCharactersProvided } = (() => {
          try {
            const chNow = (Array.isArray(chapters) && chapters[selectedChapterIndex]) ? chapters[selectedChapterIndex] : chapter;
            const globalsNow = Array.isArray(globalCharacters) ? globalCharacters : [];
            const presentIds = Array.isArray(chNow?.presentCharacterIds) ? chNow.presentCharacterIds : [];
            const presentNow = globalsNow.filter((c) => presentIds.includes(c.id));

            const mapForRequest = (c) => ({
              name: c?.name,
              description: safeTrimToWords(c?.description || '', 150),
            });

            const charactersForRequest = globalsNow
              .map(mapForRequest)
              .filter((c) => String(c?.name || '').trim().length > 0);

            const presentCharactersForRequest = presentNow
              .map(mapForRequest)
              .filter((c) => String(c?.name || '').trim().length > 0);

            return {
              charactersForRequest,
              presentCharactersForRequest,
              presentCharactersProvided: true,
            };
          } catch (e) {
            return {
              charactersForRequest: fallbackCharactersList,
              presentCharactersForRequest: fallbackPresentCharactersList,
              presentCharactersProvided: true,
            };
          }
        })();

        // Debug log: compare what user sees vs what API receives.
        try {
          console.log('[GEN DEBUG before /api/generate]', {
            apiUrl,
            from: typeof generationState?.from === 'number' ? generationState.from : null,
            to: typeof generationState?.to === 'number' ? generationState.to : null,
            textSoFarTail: String(generationState.textSoFar || '').slice(-80),
            needsDialogueAttribution,
            needsPostAttributionBeat,
          });
        } catch (e) {}

        const response = await fetch(apiUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            storyId: (() => {
              try { return getCanonicalStoryId(); } catch (e) { return null; }
            })(),
            choiceRequest: true,
            concludingChapter: concludingChapter === true,
            desiredCount,
            seedNonce: requestNonce,
            priorChoices: priorChoicesForAppend,
            recentlyInsertedChoice: (options && typeof options.recentlyInsertedChoice === 'string') ? options.recentlyInsertedChoice : null,
            insertionPoint: (typeof generationState.insertionPoint === 'number') ? generationState.insertionPoint : null,
            title: chapter.title,
            description: chapter.description,
            // Full cast (world bible) + explicit scene cast for enforcement.
            characters: charactersForRequest,
            ...(presentCharactersProvided ? { presentCharacters: presentCharactersForRequest } : {}),
            // Compatibility: send full chapter content too, but generation is driven by textSoFar.
            chapterContent: chapterContentForRequest,
            textSoFar: generationState.textSoFar,
            tone: chapter.tone || '',
            location: chapter.location,
            background: chapter.background,
            writingStyle: chapter.writingStyle,
            customStyle: storyCustomStyle,
          }),
        });

        // Debug: capture the raw response body so “blank choices” can be diagnosed
        // even when JSON parsing fails or the UI swallows an error.
        const rawText = await response.text().catch(() => '');
        let data = null;
        try {
          data = rawText ? JSON.parse(rawText) : null;
        } catch (e) {
          data = null;
        }

        if (debugGen || debugChoices) {
          try {
            const serverChoicesCount = Array.isArray(data?.choices) ? data.choices.length : null;
            const serverTextLen = typeof data?.text === 'string' ? data.text.length : null;
            const preview = String(rawText || '').replace(/\s+/g, ' ').trim();
            console.log('[CHOICES] /api/generate response', {
              ok: response.ok,
              status: response.status,
              hasJson: !!data,
              serverChoicesCount,
              serverTextLen,
              bodyPreview: preview.length > 420 ? preview.slice(0, 420) + '…' : preview,
            });
          } catch (e) {}
        }

        if (!response.ok) {
          const msg = data?.error?.message || data?.error || `HTTP ${response.status}`;
          throw new Error(typeof msg === 'string' ? msg : JSON.stringify(msg));
        }
        // Back-compat: either {text} or {choices:[{text,...}]}
        if (Array.isArray(data?.choices) && data.choices.length > 0) {
          const choices = data.choices
            .map((c) => {
              const tt = sanitizeChoiceClientText(c?.text);
              if (!tt) return null;
              const dt = sanitizeChoiceClientText(c?.displayText);
              return {
                text: tt,
                closedDialogueThisTurn: c?.closedDialogueThisTurn === true,
                ...(dt ? { displayText: dt } : {}),
              };
            })
            .filter(Boolean);

          if ((debugGen || debugChoices) && (!choices || choices.length === 0)) {
            try {
              console.warn('[CHOICES] parsed 0 choices from server payload', {
                serverChoicesCount: Array.isArray(data?.choices) ? data.choices.length : null,
                serverTextLen: typeof data?.text === 'string' ? data.text.length : null,
              });
            } catch (e) {}
          }
          return { choices, metrics: data?.metrics ?? null };
        }

        const t = String(data?.text || '');
        return {
          text: t,
          closedDialogueThisTurn: data?.closedDialogueThisTurn === true,
          metrics: data?.metrics ?? null,
        };
      };

      const v = await makeRequest();
      try {
        if (v && typeof v === 'object' && 'metrics' in v) {
          setLastGenerateMetrics(v.metrics || null);
        }
      } catch (e) {}
      let choices = (() => {
        if (v && typeof v === 'object' && Array.isArray(v.choices)) {
          return v.choices
            .map((c) => {
              const text = sanitizeChoiceClientText(getChoiceText(c));
              if (!text) return null;
              const closedDialogueThisTurn = !!(c && typeof c === 'object' && c.closedDialogueThisTurn);
              const displayText = (c && typeof c === 'object') ? sanitizeChoiceClientText(c.displayText) : '';
              return { text, closedDialogueThisTurn, ...(displayText ? { displayText } : {}) };
            })
            .filter(Boolean);
        }

        const text = sanitizeChoiceClientText(getChoiceText(v));
        if (!text) return [];
        const closedDialogueThisTurn = !!(v && typeof v === 'object' && v.closedDialogueThisTurn);
        return [{ text, closedDialogueThisTurn }];
      })();

      // Keep only as many as requested.
      choices = (Array.isArray(choices) ? choices : []).slice(0, desiredCount);

      logChoicesStage('after-trim-fulfilled', choices, { source: 'raw' });

      if (choicesDiagEnabled()) {
        try {
          console.log('[CHOICES] after-trim sample', { sample: previewChoicesForLog(choices, 3) });
        } catch (e) {}
      }

      const rawChoicesInitial = Array.isArray(choices) ? choices.slice() : [];

      // No regeneration / multi-call: the editor treats the first response as authoritative.

      // Tag choices for UX classification as early as possible.
      // Keep items typed until render.
      choices = dedupeChoices(choices);
      logChoicesStage('after-dedupe-initial', choices, { source: 'dedupe' });
      const earlyChoiceType = needsDialogueAttribution ? 'attribution' : (needsPostAttributionBeat ? 'beat' : 'normal');
      const earlyChoiceItems = choices
        .map((t) => {
          const text = sanitizeChoiceClientText(getChoiceText(t));
          if (!text) return null;
          const closedDialogueThisTurn = !!(t && typeof t === 'object' && t.closedDialogueThisTurn);
          const displayText = (t && typeof t === 'object') ? sanitizeChoiceClientText(t.displayText) : '';
          return { text, type: earlyChoiceType, closedDialogueThisTurn, ...(displayText ? { displayText } : {}) };
        })
        .filter(Boolean);

      logChoicesStage('after-tag-early', earlyChoiceItems, { source: 'tag-early', needsDialogueAttribution, needsPostAttributionBeat });

      // IMPORTANT: treat the API response as authoritative.
      // Do not trim/rewrite choice text on the client (UI may still truncate for display).

      // Final dedupe can accidentally collapse distinct options after trimming
      // (e.g., two choices share the same first N sentences and trimming removes divergence).
      // Never allow this step to reduce us below the requested desiredCount.
      const beforeFinalDedupe = Array.isArray(choices) ? choices.slice() : [];
      const dedupedFinal = dedupeChoices(beforeFinalDedupe);
      if (
        Array.isArray(dedupedFinal) &&
        Array.isArray(beforeFinalDedupe) &&
        dedupedFinal.length > 0 &&
        beforeFinalDedupe.length > 0 &&
        dedupedFinal.length < Math.min(desiredCount, beforeFinalDedupe.length)
      ) {
        choices = beforeFinalDedupe;
        logChoicesStage('after-dedupe-final(skipped-preserve-count)', choices, { source: 'dedupe', desiredCount });
      } else {
        choices = dedupedFinal;
        logChoicesStage('after-dedupe-final', choices, { source: 'dedupe' });
      }

      // No multi-call/refill: if filters would drop everything, keep the original set.
      if (Array.isArray(choices) && choices.length === 0 && rawChoicesInitial.length > 0) {
        choices = rawChoicesInitial.slice(0, desiredCount);
        logChoicesStage('after-filter-fallback-to-raw', choices, { source: 'fallback' });
      }

      if (choicesDiagEnabled() && Array.isArray(choices) && choices.length === 0) {
        try {
          console.warn('[CHOICES] 0 choices after client filters', {
            desiredCount,
            rawCount: rawChoicesInitial.length,
            rawSample: previewChoicesForLog(rawChoicesInitial, 2),
          });
        } catch (e) {}
      }

      // Tag choices for UX classification.
      const choiceType = needsDialogueAttribution ? 'attribution' : (needsPostAttributionBeat ? 'beat' : 'normal');
      let choiceItems = choices
        .map((t) => {
          const text = sanitizeChoiceClientText(getChoiceText(t));
          if (!text) return null;
          const displayText = (t && typeof t === 'object') ? sanitizeChoiceClientText(t.displayText) : '';
          return { text, type: choiceType, ...(displayText ? { displayText } : {}) };
        })
        .filter(Boolean);

      // NOTE: Do not invent/fill choices client-side. If the model under-produces,
      // the API route is responsible for retrying/filling.

      logChoicesStage('after-tag-final', choiceItems, { source: 'tag-final', choiceType, needsDialogueAttribution, needsPostAttributionBeat });

      const usedContent = chapterContentForRequest || '';

      if (choiceItems.length > 0) {
        let finalChoiceItems = appendChoices
          ? (Array.isArray(storyChoices) ? [...storyChoices, ...choiceItems] : [...choiceItems])
          : choiceItems;

        // Editor is the final authority: cap visible cards independently from request count.
        const MAX_VISIBLE_CHOICES = 6;
        finalChoiceItems = (Array.isArray(finalChoiceItems) ? finalChoiceItems : []).slice(0, MAX_VISIBLE_CHOICES);

        storyChoicesSourceRef.current = 'fresh';
        logChoicesStage(appendChoices ? 'appendStoryChoices(fresh-final)' : 'setStoryChoices(fresh-final)', finalChoiceItems, { source: 'fresh', appendChoices, desiredCount });
        try { storyChoicesRef.current[selectedChapterIndex] = finalChoiceItems; } catch (e) {}
        setStoryChoices(finalChoiceItems);
        setStoryChoicesForIndex(selectedChapterIndex);
        try { updateEditorStability(); } catch (e) {}
        didSetChoices = true;

        // Persist unresolved choices for this story+chapter (AI choice cache only)
        try {
          const storyId = getCanonicalStoryId();
          if (storyId) {
            const key = makeChoicesKey(storyId, selectedChapterIndex);
            writeCachedChoices(key, finalChoiceItems, {
              cursorFrom: (typeof generationState?.from === 'number' ? generationState.from : null),
              cursorTo: (typeof generationState?.to === 'number' ? generationState.to : null),
            });
          }
        } catch (e) {}
      } else {
        storyChoicesSourceRef.current = null;
        // If generation produced no usable cards, surface it in the UI (do not silently disappear).
        try {
          setGenerationOverlay({
            kind: 'choices-empty',
            ts: Date.now(),
            title: 'Generation failed',
            message: 'Couldn’t generate new choices. Please try again.',
          });
        } catch (e) {}
        if (choicesDiagEnabled()) {
          console.warn('[CHOICES] setStoryChoices(empty) after generation');
          console.trace('[CHOICES] empty-after-generation trace');
        }
        // Unstable/empty generation is not invalid; do NOT clear existing choices here.
      }

      // Save the last-generated snapshot for this chapter so we can detect user edits
      setLastGeneratedContentByChapter((prev) => ({ ...prev, [selectedChapterIndex]: usedContent }));
      setHasUnsyncedEditsByChapter((prev) => ({ ...prev, [selectedChapterIndex]: false }));
      setHasCommittedChapterByIndex((prev) => ({ ...prev, [selectedChapterIndex]: true }));

      setHasStoryChanged(false);
      return;
    } catch (err) {
      console.error(err);
      // Surface errors that would otherwise be silent (e.g., API returned non-200, JSON parse failed, etc).
      try {
        setGenerationOverlay({
          kind: 'choices-error',
          ts: Date.now(),
          title: 'Generation failed',
          message: 'Couldn’t generate choices. Please try again.',
        });
      } catch (e) {}
      // Symmetric rollback:
      // - If we already successfully set choices, do not clear them on a later error.
      // - If we clear choices, also clear storyChoicesForIndex to avoid UI dead-state.
      try {
        if (typeof didSetChoices !== 'undefined' && didSetChoices) {
          return;
        }
      } catch (e) {}
      if (choicesDiagEnabled()) {
        console.warn('[CHOICES] setStoryChoices(empty) due to error');
        console.trace('[CHOICES] error-empty trace');
      }
      // Unstable editor / transient error is not invalid; do NOT clear existing choices here.
    } finally {
      setLoading(false);
      if (!appendChoices) {
        setUpdatingChoices(false);
      }
    }
  };

  return { generateBranchChoices };
}
