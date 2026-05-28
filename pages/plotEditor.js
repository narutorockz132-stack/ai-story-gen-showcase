import { useEffect, useState, useRef, useMemo } from "react";
import { useRouter } from "next/router";
import { supabase } from "../utils/supabaseClient";
import LoadingOverlay from '../components/LoadingOverlay';
import { getLoadingPreset } from '../lib/loading/presets';

export default function PlotEditorPage() {
  const router = useRouter();
  const [chapters, setChapters] = useState([]); // [{ id, title, summary, location }]
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const textareaRefs = useRef({});
  const hasNavigatedRef = useRef(false);
  const isDev = process.env.NODE_ENV === 'development';
  const outlineOverlayConfig = useMemo(() => getLoadingPreset('loadingOutline'), []);

  useEffect(() => {
    try {
      document?.documentElement?.classList?.remove?.('editor-page');
      document?.body?.classList?.remove?.('editor-page');
    } catch (e) {}
  }, []);

  const normalizeChapterTitle = (rawTitle) => {
    const t = String(rawTitle || '').trim();
    if (!t) return '';
    if (/^chapter\s*\d+\s*$/i.test(t)) return '';
    // Avoid redundant "Chapter X:" in the editable title field, since
    // the UI already shows the chapter number.
    // Examples:
    // - "Chapter 5: The Twist" -> "The Twist"
    // - "Chapter 2 - The Problem" -> "The Problem"
    return t.replace(/^chapter\s*\d+\s*[:\-]\s*/i, '');
  };

  const getCanonicalStoryId = () => {
    try {
      const rawQ = router.query?.story ?? router.query?.storyId;
      const v = Array.isArray(rawQ) ? rawQ[0] : rawQ;
      return v ? String(v) : null;
    } catch (e) {
      return null;
    }
  };

  useEffect(() => {
    if (!router.isReady) return;

    const storyId = getCanonicalStoryId();
    if (!storyId) {
      if (isDev) {
        setError(null);
        setChapters([
          { id: null, title: 'The Hook', summary: 'A quick opening that sets the tone and pulls the reader in.', location: '—' },
          { id: null, title: 'The Problem', summary: 'The main conflict shows itself and the stakes become clear.', location: '—' },
          { id: null, title: 'The Twist', summary: 'A surprise changes what the characters think they know.', location: '—' },
          { id: null, title: 'The Low Point', summary: 'Everything feels lost — the protagonist has to adapt.', location: '—' },
          { id: null, title: 'The Push Forward', summary: 'A plan forms and momentum returns toward the finale.', location: '—' },
        ]);
        setLoading(false);
        return;
      }
      if (!hasNavigatedRef.current) {
        hasNavigatedRef.current = true;
        router.push("/plot");
      }
      return;
    }

    (async () => {
      setLoading(true);
      setError(null);
      try {
        const { data, error } = await supabase
          .from('chapters')
          .select('id, chapter_number, title, description, location')
          .eq('story_id', storyId)
          .order('chapter_number', { ascending: true });

        if (error) throw error;

        const rows = Array.isArray(data) ? data : [];
        if (rows.length > 0) {
          setChapters(
            rows.map((c, i) => ({
              id: c.id,
              title: normalizeChapterTitle(c.title || ''),
              summary: c.description || '',
              location: c.location || '',
            }))
          );
        } else {
          // Fallback: allow users to proceed even if chapters weren't inserted yet.
          setChapters([{ id: null, title: '', summary: '', location: '' }]);
        }
      } catch (e) {
        console.warn('Failed to load chapters from Supabase:', e);
        setError('Failed to load chapter outlines. Please try again.');
        setChapters([{ id: null, title: '', summary: '', location: '' }]);
      } finally {
        setLoading(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router.isReady, router.query.story, router.query.storyId]);

  // Auto-resize textareas after chapters load
  useEffect(() => {
    Object.values(textareaRefs.current).forEach((textarea) => {
      if (textarea) autoResizeTextarea(textarea);
    });
  }, [chapters]);

  // Debug: log when router.asPath changes in PlotEditor
  useEffect(() => {
    try {
      console.log('[ASPATH CHANGE] PlotEditor', router.asPath);
      console.trace();
    } catch (e) {}
  }, [router.asPath]);

  const autoResizeTextarea = (textarea) => {
    try {
      if (!textarea) return;
      // Ensure no internal scrollbar; grow/shrink to fit content.
      textarea.style.overflowY = 'hidden';
      textarea.style.height = 'auto';
      textarea.style.height = `${textarea.scrollHeight}px`;
    } catch (e) {}
  };

  const updateChapter = (index, field, value) => {
    const next = [...chapters];
    next[index] = { ...next[index], [field]: value };
    setChapters(next);
    
    // Auto-resize the textarea after update
    if (field === 'summary') {
      setTimeout(() => {
        const textarea = textareaRefs.current[index];
        if (textarea) autoResizeTextarea(textarea);
      }, 0);
    }
  };

  const addChapter = () => {
    setChapters((prev) => {
      const safePrev = Array.isArray(prev) ? prev : [];
      return [...safePrev, { id: null, title: '', summary: "", location: '' }];
    });
  };

  const removeChapter = (index) => {
    if (chapters.length <= 1) return;
    const next = chapters.filter((_, i) => i !== index);
    setChapters(next);
  };

  const handleNext = async () => {
    if (saving) return;
    setError(null);

    const storyId = getCanonicalStoryId();
    if (!storyId) {
      if (isDev) {
        setError('Dev mode: no story id found. Start from Title/Plot to save this outline.');
        return;
      }
      if (!hasNavigatedRef.current) {
        hasNavigatedRef.current = true;
        router.push('/plot');
      }
      return;
    }

    const safeChapters = (Array.isArray(chapters) && chapters.length > 0)
      ? chapters
      : [{ id: null, title: 'Chapter 1', summary: '', location: '' }];

    setSaving(true);
    try {
      // Load existing chapters (for removal safety checks)
      const { data: existing, error: existingErr } = await supabase
        .from('chapters')
        .select('id, content')
        .eq('story_id', storyId);

      if (existingErr) throw existingErr;
      const existingRows = Array.isArray(existing) ? existing : [];

      const desiredIds = new Set(
        safeChapters
          .map((c) => c?.id)
          .filter(Boolean)
          .map((id) => String(id))
      );

      const removed = existingRows.filter((row) => row?.id && !desiredIds.has(String(row.id)));
      const removedWithContent = removed.filter((row) => String(row?.content || '').trim().length > 0);
      if (removedWithContent.length > 0) {
        setError('Cannot remove chapters that already have written content. Edit chapters in the Editor first.');
        return;
      }

      if (removed.length > 0) {
        const removedIds = removed.map((row) => row.id);
        const { error: delErr } = await supabase
          .from('chapters')
          .delete()
          .in('id', removedIds);
        if (delErr) throw delErr;
      }

      // Move existing rows to a temp numbering range to avoid unique conflicts.
      const tempBase = 100000;
      const existingInState = safeChapters.filter((c) => c?.id);
      await Promise.all(
        existingInState.map((c, i) =>
          supabase
            .from('chapters')
            .update({ chapter_number: tempBase + i + 1 })
            .eq('id', c.id)
        )
      );

      // Insert new chapters.
      const rowsToInsert = safeChapters
        .map((c, idx) => ({ c, idx }))
        .filter(({ c }) => !c?.id)
        .map(({ c, idx }) => ({
          story_id: storyId,
          chapter_number: idx + 1,
          title: (c?.title || `Chapter ${idx + 1}`),
          description: (c?.summary || ''),
          location: (c?.location || ''),
          content: '',
        }));

      if (rowsToInsert.length > 0) {
        const { error: insErr } = await supabase
          .from('chapters')
          .insert(rowsToInsert);
        if (insErr) throw insErr;
      }

      // Apply final numbering + outlines for existing chapters.
      await Promise.all(
        safeChapters
          .map((c, idx) => ({ c, idx }))
          .filter(({ c }) => c?.id)
          .map(({ c, idx }) =>
            supabase
              .from('chapters')
              .update({
                chapter_number: idx + 1,
                title: (c?.title || `Chapter ${idx + 1}`),
                description: (c?.summary || ''),
                location: (c?.location || ''),
              })
              .eq('id', c.id)
          )
      );

      try { hasNavigatedRef.current = true; } catch (e) {}
      router.push(`/editor/${encodeURIComponent(storyId)}`);
    } catch (err) {
      console.warn('Failed to persist chapter outlines:', err);
      setError('Failed to save chapter outlines. Please try again.');
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return <LoadingOverlay visible {...outlineOverlayConfig} />;
  }

  return (
    <div className="h-[100dvh] min-h-screen bg-gradient-to-br from-indigo-900 via-violet-900 to-indigo-900 text-white relative overflow-x-hidden overflow-y-auto overscroll-contain">
      <div className="absolute inset-0 pointer-events-none">
        <div className="absolute inset-0 opacity-70 bg-gradient-to-b from-white/5 via-transparent to-transparent" />
      </div>

      <div className="relative z-10 flex items-center px-6 py-4">
        <button
          type="button"
          onClick={() => router.push('/')}
          className="inline-flex items-center hover:opacity-90 transition"
          aria-label="Home"
        >
          <img src="/logo/storygenlogo.png" alt="DreamPress" className="h-20 sm:h-24 w-auto" />
        </button>
      </div>

      <div className="relative z-10 max-w-3xl mx-auto px-6 py-12 pb-[calc(3rem+env(safe-area-inset-bottom,0px))]">
        <div className="text-center mb-8">
          <div className="text-sm sm:text-base font-semibold tracking-widest text-white/70">OUTLINE</div>
          <div className="mt-3 text-2xl sm:text-3xl font-extrabold tracking-tight text-white/85">Refine your chapter plan before writing</div>
        </div>

        {error && (
          <div className="mb-6 bg-red-500/20 border border-red-500 text-red-200 px-4 py-3 rounded-2xl text-center">
            {error}
          </div>
        )}

        <div className="space-y-6">
          {chapters.map((c, idx) => (
            <div
              key={idx}
              className="relative bg-zinc-950/70 backdrop-blur-sm border border-white/10 rounded-3xl overflow-hidden shadow-2xl"
            >
              <button
                type="button"
                className="absolute top-6 right-6 w-10 h-10 rounded-full bg-black/30 ring-1 ring-white/10 hover:ring-white/20 transition inline-flex items-center justify-center text-xl text-[#e43662] hover:brightness-110 disabled:opacity-30 disabled:cursor-not-allowed"
                onClick={() => removeChapter(idx)}
                disabled={chapters.length <= 1}
                title="Remove chapter"
                aria-label="Remove chapter"
              >
                ×
              </button>

              <div className="p-6">
                <div className="min-w-0 pr-14">
                  <div className="text-sm font-semibold tracking-widest text-white/60">CHAPTER {idx + 1}</div>
                  <input
                    className="mt-2 w-full bg-transparent text-white text-2xl sm:text-3xl font-extrabold tracking-tight placeholder:text-white/40 outline-none"
                    value={c.title}
                    onChange={(e) => updateChapter(idx, "title", e.target.value)}
                    placeholder="Title..."
                  />
                </div>

                <div className="mt-4 h-px bg-white/10" />

                <div className="mt-4 space-y-4">
                  <div>
                    <div className="block text-white/70 font-semibold mb-2 text-base">Location (AI suggestion)</div>
                    <div className="text-base sm:text-lg text-white/80">{c.location || '—'}</div>
                    <div className="text-sm text-white/50 mt-1">Generated by the plot AI. Edit this later in the Editor.</div>
                  </div>

                  <div>
                    <label className="block text-white/70 font-semibold mb-2 text-base">Description</label>
                    <div className="h-px bg-white/10" />
                    <textarea
                      ref={(el) => (textareaRefs.current[idx] = el)}
                      value={c.summary}
                      data-autoresize="true"
                      onInput={(e) => autoResizeTextarea(e.currentTarget)}
                      onChange={(e) => {
                        updateChapter(idx, "summary", e.target.value);
                        autoResizeTextarea(e.currentTarget);
                      }}
                      className="w-full bg-transparent text-white placeholder:text-white/40 outline-none transition text-base sm:text-lg leading-relaxed resize-none overflow-hidden pt-4"
                      rows={8}
                      placeholder="Describe what happens in this chapter..."
                    />
                  </div>
                </div>
              </div>
            </div>
          ))}

          <div className="bg-zinc-950/70 backdrop-blur-sm border border-white/10 rounded-3xl overflow-hidden shadow-2xl">
            <button
              type="button"
              onClick={addChapter}
              className="w-full p-6 text-left hover:bg-white/5 transition"
            >
              <div className="flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <div className="text-2xl sm:text-3xl font-extrabold tracking-tight text-white">Add a chapter</div>
                  <div className="mt-1 text-base sm:text-lg text-white/60">Append a new chapter to your outline</div>
                </div>
                <div className="shrink-0 w-12 h-12 rounded-full bg-white/10 ring-1 ring-white/20 text-white/90 inline-flex items-center justify-center text-2xl">
                  +
                </div>
              </div>
            </button>
          </div>
        </div>

        <div className="mt-8 flex items-center justify-end">
          <button
            type="button"
            className="inline-flex items-center gap-2 px-6 py-3 rounded-2xl bg-[#e43662] text-white font-semibold transition hover:brightness-110 disabled:opacity-50 disabled:cursor-not-allowed"
            style={{ boxShadow: '0 0 14px rgba(228,54,98,0.45)' }}
            onClick={handleNext}
            disabled={saving || (!getCanonicalStoryId() && isDev)}
          >
            <span className="text-base sm:text-lg">{saving ? 'Saving…' : 'Continue to Editor'}</span>
            <span aria-hidden>→</span>
          </button>
        </div>
      </div>
    </div>
  );
}
