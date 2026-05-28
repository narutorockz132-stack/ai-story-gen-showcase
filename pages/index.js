// pages/index.js
import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/router";
import { supabase } from "../utils/supabaseClient";
import { useAuth } from "./_app";
import { getAvatarLetters, getOrCreateProfile } from "../utils/profileClient";
import { useLoadingOverlay } from "./_app";
import { getLoadingPreset } from "../lib/loading/presets";

export default function LandingPage() {
  const [idea, setIdea] = useState("");
  const MIN_IDEA_LENGTH = 150; // minimum characters before enabling Generate Title
  const router = useRouter();
  const { user } = useAuth();
  const { showLoadingOverlay } = useLoadingOverlay();
  const [profile, setProfile] = useState(null);
  const trimmedLen = idea.trim().length;
  const isReadyIdea = trimmedLen >= MIN_IDEA_LENGTH;

  useEffect(() => {
    let cancelled = false;

    async function loadProfile() {
      if (!user) return;
      const res = await getOrCreateProfile(supabase, user);
      if (cancelled) return;

      if (res.error) {
        try {
          console.warn('Failed to load/create profile:', res.error);
        } catch (e) {}
        setProfile(null);
        return;
      }

      setProfile(res.profile || null);
    }

    loadProfile();
    return () => {
      cancelled = true;
    };
  }, [user?.id]);

  const avatarText = useMemo(() => {
    return getAvatarLetters({ username: profile?.username, email: user?.email });
  }, [profile?.username, user?.email]);

  const handleSubmit = (e) => {
    e.preventDefault();
    const trimmed = idea.trim();
    if (!trimmed) return;
    if (trimmed.length < MIN_IDEA_LENGTH) {
      alert(`Please write at least ${MIN_IDEA_LENGTH} characters to generate a better title.`);
      return;
    }
    showLoadingOverlay({ ...getLoadingPreset('routeToTitle'), routeTransition: true, minVisibleMs: 400 });
    router.push({ pathname: "/title", query: { idea: trimmed } });
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-indigo-900 via-violet-900 to-indigo-900 text-white relative overflow-hidden">
      {/* Calm fog overlay */}
      <div className="absolute inset-0 pointer-events-none">
        <div className="absolute inset-0 opacity-70 bg-gradient-to-b from-white/5 via-transparent to-transparent" />
      </div>

      {/* Content */}
      <div className="relative z-10 max-w-2xl mx-auto px-6 py-12">
        {/* Header */}
        <div className="flex items-center justify-between mb-12">
          <button
            type="button"
            onClick={() => router.push('/')}
            className="inline-flex items-center hover:opacity-90 transition"
            aria-label="Home"
          >
            <img src="/logo/storygenlogo.png" alt="DreamPress" className="h-20 sm:h-24 w-auto" />
          </button>

          {user && (
            <button
              type="button"
              onClick={() => router.push('/library')}
              className="w-11 h-11 rounded-full bg-white/10 hover:bg-white/20 ring-1 ring-white/20 flex items-center justify-center text-white font-bold text-sm tracking-wide transition"
              aria-label="Account and library"
              title={profile?.username ? `@${profile.username}` : 'Account'}
            >
              {avatarText}
            </button>
          )}
        </div>

        {/* Idea box */}
        <form onSubmit={handleSubmit} className="relative rounded-3xl overflow-hidden ring-1 ring-white/10 shadow-2xl">
          <div className="absolute inset-0 bg-gradient-to-br from-zinc-950 via-indigo-950 to-slate-950" />
          <div className="absolute inset-0 opacity-60 bg-gradient-to-tr from-white/0 via-white/0 to-white/10" />

          <div className="relative p-6 sm:p-8">
            <textarea
              placeholder="Write your story idea…"
              className="w-full bg-transparent text-white placeholder:text-white/40 resize-none outline-none leading-relaxed text-sm sm:text-base"
              rows={8}
              value={idea}
              onChange={(e) => setIdea(e.target.value)}
            />

            <div className="mt-5 flex items-center justify-end">
              <button
                type="submit"
                disabled={!isReadyIdea}
                className="inline-flex items-center gap-2 px-6 py-3 rounded-full bg-[#e43662] text-white font-semibold transition disabled:opacity-50 disabled:cursor-not-allowed hover:brightness-110 shadow-lg"
                style={{ boxShadow: '0 0 14px rgba(228,54,98,0.45)' }}
              >
                <span>Generate a plot</span>
                <span aria-hidden>→</span>
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
