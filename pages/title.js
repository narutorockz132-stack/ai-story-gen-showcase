// pages/title.js
import { useState, useEffect, useMemo, useRef } from "react";
import { useRouter } from "next/router";
import { supabase } from '../utils/supabaseClient';
import { useAuth, useLoadingOverlay } from './_app';
import { RefreshCw } from 'lucide-react';
import LoadingOverlay from '../components/LoadingOverlay';
import { getLoadingPreset } from '../lib/loading/presets';

export default function TitlePage() {
  const router = useRouter();
  const { idea: queryIdea } = router.query;
  const { user } = useAuth();
  const { showLoadingOverlay } = useLoadingOverlay();

  // Always preserve the original idea in state, even if router.query.idea is lost
  const [originalIdea, setOriginalIdea] = useState("");
  const [title, setTitle] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [storyId, setStoryId] = useState(null);
  const autoTitleAttemptedRef = useRef(false);
  const titleOverlayConfig = useMemo(() => getLoadingPreset('generatingTitle'), []);
  const pendingAutoTitle = router.isReady && !loading && !title && !!queryIdea && !storyId && !autoTitleAttemptedRef.current;

  useEffect(() => {
    if (!router.isReady) return;

    // Support `?story=...` (preferred) and legacy `?storyId=...`.
    const storyFromQuery = (() => {
      try {
        const raw = router.query?.story ?? router.query?.storyId;
        const v = Array.isArray(raw) ? raw[0] : raw;
        return v ? String(v) : null;
      } catch (e) {
        return null;
      }
    })();
    if (storyFromQuery && !storyId) {
      setStoryId(storyFromQuery);
    }

    const decodedIdea =
      typeof queryIdea === "string" ? decodeURIComponent(queryIdea) : queryIdea;

    if (decodedIdea && !originalIdea) {
      setOriginalIdea(decodedIdea);
    }

    console.log(
      "TitlePage mounted, router.isReady:",
      router.isReady,
      "idea:",
      decodedIdea
    );

    // When editing an existing story via `?story=...`, do not auto-regenerate.
    if (decodedIdea && !title && !storyFromQuery && !autoTitleAttemptedRef.current) {
      autoTitleAttemptedRef.current = true;
      generateTitle(decodedIdea);
    }

    // If arriving with a story id, hydrate from Supabase.
    (async () => {
      try {
        if (!storyFromQuery) return;
        const { data, error } = await supabase
          .from('stories')
          .select('title, description')
          .eq('id', storyFromQuery)
          .maybeSingle();
        if (error) {
          console.warn('[TITLE] Failed to fetch story for hydration:', error);
          return;
        }
        if (!data) return;
        if (typeof data.title === 'string' && data.title && !title) {
          setTitle(data.title);
        }
        if (typeof data.description === 'string' && data.description && !originalIdea) {
          setOriginalIdea(data.description);
        }
      } catch (e) {
        console.warn('[TITLE] Failed to hydrate from Supabase:', e);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router.isReady, queryIdea, router.query.story, router.query.storyId]);

  // Save or update the story title in Supabase and return the storyId
  const saveTitleToSupabase = async (newTitle, ideaToSave) => {
    if (!user || !user.id) {
      setError("User not loaded. Please log in again.");
      return null;
    }

    setSaving(true);

    try {
      // If story already exists → UPDATE
      if (storyId) {
        const { error } = await supabase
          .from("stories")
          .update({
            title: newTitle,
            description: ideaToSave || "",
          })
          .eq("id", storyId);

        if (error) throw error;
        return storyId;
      }
      // Validated creation model: do NOT insert a story on the Title page.
      // Stories are created after characters are confirmed.
      return null;
    } catch (err) {
      console.error("Failed to save title to Supabase:", err);
      const msg = err?.message || (err && JSON.stringify(err)) || "Failed to save title. See console.";
      setError(msg);
      return null;
    } finally {
      setSaving(false);
    }
  };

  const generateTitle = async (providedIdea) => {
    const useIdea =
      providedIdea ||
      originalIdea ||
      (typeof queryIdea === "string"
        ? decodeURIComponent(queryIdea)
        : queryIdea);

    if (!useIdea) {
      console.log("No idea found to generate title.");
      return;
    }

    setLoading(true);
    console.log("Calling /api/generateTitle with idea:", useIdea);

    try {
      const res = await fetch("/api/generateTitle", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ idea: useIdea }),
      });

      if (!res.ok) {
        console.error("Title API returned non-OK:", res.status);
        throw new Error(`API error ${res.status}`);
      }

      const data = await res.json();
      console.log("Title API response:", data);

      const newTitle = data.title?.trim() || "Untitled Story";
      setTitle(newTitle);
    } catch (err) {
      console.error("Error generating title:", err);
      setTitle("Untitled Story");
    } finally {
      setLoading(false);
    }
  };

  const handleNext = async () => {
    if (!title.trim() || !user || !user.id) return;

    const ideaToSend =
      originalIdea ||
      (typeof queryIdea === "string"
        ? decodeURIComponent(queryIdea)
        : queryIdea);

    // If editing an existing story (rare), update it.
    let id = storyId;
    if (storyId) {
      const updatedId = await saveTitleToSupabase(title, ideaToSend);
      if (!updatedId) return;
      id = updatedId;
    }

    // Navigate to characters page WITHOUT creating a story for new flows.
    const encodedTitle = encodeURIComponent(title || '');
    const encodedIdea = encodeURIComponent(ideaToSend || '');
    showLoadingOverlay({ ...getLoadingPreset('routeToCharacters'), routeTransition: true, minVisibleMs: 400 });
    router.push(id
      ? `/characters?story=${encodeURIComponent(id)}&title=${encodedTitle}&idea=${encodedIdea}`
      : `/characters?title=${encodedTitle}&idea=${encodedIdea}`
    );
  };

  if (loading || pendingAutoTitle) {
    return <LoadingOverlay visible {...titleOverlayConfig} />;
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-indigo-900 via-violet-900 to-indigo-900 text-white relative overflow-hidden">
      <div className="absolute inset-0 pointer-events-none">
        <div className="absolute inset-0 opacity-70 bg-gradient-to-b from-white/5 via-transparent to-transparent" />
      </div>

      {/* Top Header */}
      <div className="relative z-10 flex items-center px-6 py-4">
        <button
          type="button"
          onClick={() => router.push("/")}
          className="inline-flex items-center hover:opacity-90 transition"
          aria-label="Home"
        >
          <img src="/logo/storygenlogo.png" alt="DreamPress" className="h-20 sm:h-24 w-auto" />
        </button>
      </div>

      {/* Main Content */}
      <div className="max-w-4xl mx-auto px-6 py-12 relative z-10">
        <div className="text-center mb-8">
          <div className="text-xs font-semibold tracking-widest text-white/70">STORY TITLE</div>
          <div className="mt-2 text-sm text-white/55">Give your story an awesome title</div>
        </div>

        <div className="space-y-6">
            {error && (
              <div className="mb-4 bg-red-500/20 border border-red-500 text-red-200 px-4 py-3 rounded-lg text-center">
                {error}
              </div>
            )}

            {/* Main Title Card */}
            <div className="mx-auto max-w-3xl rounded-3xl overflow-hidden ring-1 ring-white/20 shadow-2xl">
              <div className="relative">
                <div className="absolute inset-0 bg-gradient-to-br from-zinc-950 via-indigo-950 to-slate-950" />
                <div className="absolute inset-0 opacity-60 bg-gradient-to-tr from-white/0 via-white/0 to-white/10" />
                <div className="relative p-8 sm:p-10">
                  <input
                    type="text"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    className="w-full bg-transparent text-white text-left text-5xl sm:text-6xl font-extrabold tracking-tight placeholder:text-white/35 outline-none"
                    placeholder="Untitled Story"
                  />

                  <div className="mt-6 h-px bg-white/10" />

                  <div className="mt-6 flex items-center justify-end gap-3">
                    <button
                      onClick={() => generateTitle()}
                      disabled={loading}
                      className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-white/10 hover:bg-white/20 text-white/90 hover:text-white transition disabled:opacity-50"
                    >
                      <RefreshCw size={16} className={loading ? 'animate-spin' : ''} />
                      <span className="text-sm font-semibold">Regenerate</span>
                    </button>

                    <button
                      onClick={handleNext}
                      disabled={!title.trim() || !user || !user.id}
                      className="inline-flex items-center gap-2 px-5 py-2 rounded-full bg-[#e43662] text-white font-semibold transition disabled:opacity-50 disabled:cursor-not-allowed hover:brightness-110"
                      style={{ boxShadow: '0 0 14px rgba(228,54,98,0.45)' }}
                    >
                      <span className="text-sm">Continue</span>
                      <span aria-hidden>→</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
      </div>
    </div>
  );
}
