// pages/plot.js
import { useRouter } from "next/router";
import { useEffect, useRef, useState, useMemo } from "react";
import { supabase } from '../utils/supabaseClient';
import { useLoadingOverlay } from './_app';
import LoadingOverlay from '../components/LoadingOverlay';
import { getLoadingPreset } from '../lib/loading/presets';

const STORY_TYPES = [
  {
    genre: "Romance",
    emoji: "💕",
    summary: "A heartfelt story where love blossoms in unexpected places, bringing two people closer despite the odds.",
    gradient: "from-pink-500 to-rose-500"
  },
  {
    genre: "Mystery",
    emoji: "🔍",
    summary: "A suspenseful tale where secrets unfold, clues emerge, and danger lurks in the shadows.",
    gradient: "from-indigo-500 to-purple-500"
  },
  {
    genre: "Hero",
    emoji: "⚔️",
    summary: "A journey of courage and transformation, as an unlikely hero rises to face powerful challenges.",
    gradient: "from-amber-500 to-orange-500"
  },
  {
    genre: "Custom",
    emoji: "✨",
    summary: "Create your own unique story idea from scratch — no boundaries, just imagination.",
    gradient: "from-purple-500 to-pink-500"
  }
];

export default function PlotPage() {
  const router = useRouter();
  const { title, idea } = router.query;
  const { showLoadingOverlay } = useLoadingOverlay();

  useEffect(() => {
    try {
      document?.documentElement?.classList?.remove?.('editor-page');
      document?.body?.classList?.remove?.('editor-page');
    } catch (e) {}
  }, []);

  // Cache Supabase access token for API-route auth (RLS-safe).
  const accessTokenRef = useRef(null);
  useEffect(() => {
    let mounted = true;
    supabase.auth.getSession()
      .then(({ data }) => {
        if (!mounted) return;
        accessTokenRef.current = data?.session?.access_token || null;
      })
      .catch(() => {});

    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      accessTokenRef.current = session?.access_token || null;
    });

    return () => {
      mounted = false;
      try { subscription?.unsubscribe?.(); } catch (e) {}
    };
  }, []);

  const getAuthHeaders = () => {
    const token = accessTokenRef.current;
    return token ? { Authorization: `Bearer ${token}` } : {};
  };

  const getCanonicalStoryId = () => {
    try {
      const raw = router.query?.story ?? router.query?.storyId;
      const v = Array.isArray(raw) ? raw[0] : raw;
      return v ? String(v) : null;
    } catch (e) {
      return null;
    }
  };

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [selectedGenre, setSelectedGenre] = useState(null);
  const plotOverlayConfig = useMemo(() => getLoadingPreset('generatingPlot'), []);

  const selectPlot = async (genre) => {
    const storyId = getCanonicalStoryId();
    if (!storyId) {
      setError('Missing story id. Please start on the Title page.');
      return;
    }

    // Hydrate missing title/idea/characters from Supabase.
    let storyTitle = title || '';
    let storyIdea = typeof idea === "string" ? decodeURIComponent(idea) : idea || "";
    let characters = [];
    try {
      const { data, error } = await supabase
        .from('stories')
        .select('title,description,characters')
        .eq('id', storyId)
        .maybeSingle();

      if (error) throw error;
      if (!storyTitle && typeof data?.title === 'string') storyTitle = data.title;
      if (!storyIdea && typeof data?.description === 'string') storyIdea = data.description;
      if (Array.isArray(data?.characters)) characters = data.characters;
    } catch (err) {
      console.warn('Failed to hydrate story from Supabase:', err);
    }

    // If chapters already exist, don't clobber — just route to plot editor.
    try {
      const { data: existing } = await supabase
        .from('chapters')
        .select('id')
        .eq('story_id', storyId)
        .limit(1);
      if (Array.isArray(existing) && existing.length > 0) {
        showLoadingOverlay({ ...getLoadingPreset('routeToPlotEditor'), routeTransition: true, minVisibleMs: 350 });
        router.push(`/plotEditor?story=${encodeURIComponent(storyId)}`);
        return;
      }
    } catch (e) {
      // Non-fatal: continue and attempt to generate/insert below.
    }

    if (genre === "Custom") {
      try {
        const response = await fetch('/api/insertChapters', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
          body: JSON.stringify({
            storyId,
            chapters: [{ title: 'Chapter 1', summary: '', location: '' }],
          }),
        });

        if (!response.ok) {
          console.warn('Failed to insert default chapter for custom plot:', await response.text());
        }
      } catch (e) {
        console.warn('Error inserting default chapter for custom plot:', e);
      }

      showLoadingOverlay({ ...getLoadingPreset('routeToPlotEditor'), routeTransition: true, minVisibleMs: 350 });
      router.push(`/plotEditor?story=${encodeURIComponent(storyId)}`);
      return;
    }

    setSelectedGenre(genre);
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/generatePlots", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: storyTitle || genre,
          idea: storyIdea || `${genre} story`,
          genre: genre,
          characters // include characters so the generator can use them
        })
      });
      const data = await res.json();
      if (!data || !data.fullOutline) throw new Error("No outline returned");

      const fullOutline = data.fullOutline;

      // Persist generated chapter outlines to Supabase before routing.
      try {
        const chaptersToInsert = Array.isArray(fullOutline?.chapters) ? fullOutline.chapters : [];
        const response = await fetch('/api/insertChapters', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
          body: JSON.stringify({ storyId, chapters: chaptersToInsert }),
        });
        if (!response.ok) {
          console.warn('Failed to insert chapters for generated plot:', await response.text());
        }
      } catch (e) {
        console.warn('Error inserting chapters for generated plot:', e);
      }

      showLoadingOverlay({ ...getLoadingPreset('routeToPlotEditor'), routeTransition: true, minVisibleMs: 350 });
      router.push(`/plotEditor?story=${encodeURIComponent(storyId)}`);
    } catch (err) {
      console.error("Failed to load outline:", err);
      setError("Something went wrong while generating the outline.");
    } finally {
      setLoading(false);
      setSelectedGenre(null);
    }
  };

  if (loading) {
    return <LoadingOverlay visible {...plotOverlayConfig} />;
  }

  return (
    <div className="h-[100dvh] min-h-screen bg-gradient-to-br from-indigo-900 via-violet-900 to-indigo-900 text-white relative overflow-x-hidden overflow-y-auto overscroll-contain">
      <div className="absolute inset-0 pointer-events-none">
        <div className="absolute inset-0 opacity-70 bg-gradient-to-b from-white/5 via-transparent to-transparent" />
      </div>

      {/* Top Header */}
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

      {/* Main Content */}
      <div className="relative z-10 max-w-3xl mx-auto px-6 py-12 pb-[calc(3rem+env(safe-area-inset-bottom,0px))]">
        <div className="text-center mb-8">
          <div className="text-sm sm:text-base font-semibold tracking-widest text-white/70">PLOT</div>
          <div className="mt-3 text-2xl sm:text-3xl font-extrabold tracking-tight text-white/85">Choose a direction for your story</div>
        </div>

        {error && (
          <div className="mb-6 bg-red-500/20 border border-red-500 text-red-200 px-4 py-3 rounded-lg text-center">
            {error}
          </div>
        )}

        <div className="no-scrollbar flex flex-nowrap sm:grid sm:grid-cols-2 gap-6 overflow-x-auto sm:overflow-visible snap-x snap-mandatory sm:snap-none scroll-smooth -mx-6 px-6 sm:mx-0 sm:px-0 pb-4">
            {STORY_TYPES.map((plot, i) => (
              <div
                key={i}
                className={
                  'snap-start flex-none w-[85%] sm:w-auto bg-zinc-950/70 backdrop-blur-sm border border-white/10 rounded-3xl overflow-hidden shadow-2xl transition ' +
                  (selectedGenre === plot.genre ? 'ring-1 ring-white/30' : 'hover:ring-1 hover:ring-white/20')
                }
              >
                <div className="p-6">
                  <div className="flex items-start gap-3">
                    <div className="text-5xl leading-none">{plot.emoji}</div>
                    <div className="min-w-0">
                      <div className="text-2xl sm:text-3xl font-extrabold tracking-tight text-white">
                        {plot.genre}
                      </div>
                      <div className="mt-3 inline-flex px-3 py-1 rounded-full text-sm font-semibold bg-white/10 text-white/80">
                        Outline
                      </div>
                    </div>
                  </div>

                  <div className="mt-4 h-px bg-white/10" />

                  <p className="mt-4 text-base sm:text-lg text-white/75 leading-relaxed">
                    {plot.summary}
                  </p>

                  <div className="mt-6">
                    <button
                      type="button"
                      onClick={() => selectPlot(plot.genre)}
                      className="w-full px-6 py-4 rounded-2xl bg-[#e43662] text-white text-base sm:text-lg font-semibold transition hover:brightness-110 disabled:opacity-60 disabled:cursor-not-allowed"
                      style={{ boxShadow: '0 0 14px rgba(228,54,98,0.45)' }}
                      disabled={loading}
                    >
                      Choose {plot.genre}
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
      </div>
    </div>
  );
}
