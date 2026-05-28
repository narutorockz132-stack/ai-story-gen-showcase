import { useState, useEffect, useMemo, useRef } from 'react';
import { useRouter } from 'next/router';
import { supabase } from '../utils/supabaseClient';
import { useAuth } from './_app';
import LogoutButton from '../components/LogoutButton';
import { getAvatarLetters, getOrCreateProfile, updateProfileUsername } from '../utils/profileClient';
import { BookOpen, Download, Trash2, UsersRound } from 'lucide-react';

export default function Library() {
  const [activeTab, setActiveTab] = useState('stories');
  const [stories, setStories] = useState([]);
  const [characters, setCharacters] = useState([]);
  const [loading, setLoading] = useState(true);
  const [profile, setProfile] = useState(null);
  const [profileLoading, setProfileLoading] = useState(false);
  const [profileError, setProfileError] = useState('');
  const [isEditingProfile, setIsEditingProfile] = useState(false);
  const [usernameDraft, setUsernameDraft] = useState('');
  const [savingUsername, setSavingUsername] = useState(false);
  const [exportingId, setExportingId] = useState(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [sortKey, setSortKey] = useState('created');
  const [resumingStoryId, setResumingStoryId] = useState(null);
  const [resumeProgress, setResumeProgress] = useState(0);
  const [showResumeProgress, setShowResumeProgress] = useState(false);
  const resumeProgressIntervalRef = useRef(null);
  const resumeProgressHideTimeoutRef = useRef(null);
  const { user } = useAuth();
  const router = useRouter();

  // Debug: log when router.asPath changes in Library
  useEffect(() => {
    try {
      console.log('[ASPATH CHANGE] Library', router.asPath);
      console.trace();
    } catch (e) {}
  }, [router.asPath]);

  useEffect(() => {
    if (!user) return;
    loadLibrary();
    loadProfile();
  }, [user?.id]);

  const loadProfile = async () => {
    if (!user) return;
    setProfileLoading(true);
    setProfileError('');
    try {
      const res = await getOrCreateProfile(supabase, user);
      if (res.error) {
        setProfile(null);
        setProfileError(res.error.message || 'Failed to load profile.');
        return;
      }

      setProfile(res.profile || null);
      setUsernameDraft(res.profile?.username || '');
    } catch (err) {
      setProfile(null);
      setProfileError(err?.message || 'Failed to load profile.');
    } finally {
      setProfileLoading(false);
    }
  };

  const avatarText = useMemo(() => {
    return getAvatarLetters({ username: profile?.username, email: user?.email });
  }, [profile?.username, user?.email]);

  const memberSince = useMemo(() => {
    try {
      if (!user?.created_at) return '';
      return new Date(user.created_at).toLocaleDateString();
    } catch (e) {
      return '';
    }
  }, [user?.created_at]);

  const loadLibrary = async () => {
    setLoading(true);

    // Load stories
    const { data: storiesData } = await supabase
      .from('stories')
      .select('*')
      .eq('user_id', user.id)
      .order('updated_at', { ascending: false });
    // Build characters list from stories.characters (single source of truth)
    const flattened = [];
    (storiesData || []).forEach((s) => {
      if (Array.isArray(s.characters)) {
        s.characters.forEach((c) => {
          try {
            flattened.push({ ...(c || {}), story_id: s.id });
          } catch (e) {
            // ignore malformed entries
          }
        });
      }
    });

    setStories(storiesData || []);
    setCharacters(flattened);
    console.log('🔥 Loaded characters from stories.characters:', flattened);
    setLoading(false);
  };

  const handleSaveUsername = async () => {
    if (!user) return;
    if (savingUsername) return;

    setSavingUsername(true);
    setProfileError('');

    try {
      // Ensure a profile row exists (especially for older accounts)
      const ensured = await getOrCreateProfile(supabase, user);
      if (ensured.error) {
        setProfileError(ensured.error.message || 'Failed to load profile.');
        return;
      }

      const res = await updateProfileUsername(supabase, user, usernameDraft);
      if (res.error) {
        setProfileError(res.error.message || 'Failed to update username.');
        if (typeof res.normalized === 'string') {
          setUsernameDraft(res.normalized);
        }
        return;
      }

      setProfile(res.profile || null);
      setUsernameDraft(res.profile?.username || '');
      setIsEditingProfile(false);
    } catch (err) {
      setProfileError(err?.message || 'Failed to update username.');
    } finally {
      setSavingUsername(false);
    }
  };

  // Editor-style determinate fake progress bar while resuming a story.
  // Keeps the user on Library until we know whether to route to Plot or Editor.
  const isResuming = !!resumingStoryId;
  useEffect(() => {
    const clearTimers = () => {
      try {
        if (resumeProgressIntervalRef.current) {
          clearInterval(resumeProgressIntervalRef.current);
          resumeProgressIntervalRef.current = null;
        }
      } catch (e) {}
      try {
        if (resumeProgressHideTimeoutRef.current) {
          clearTimeout(resumeProgressHideTimeoutRef.current);
          resumeProgressHideTimeoutRef.current = null;
        }
      } catch (e) {}
    };

    const shouldShow = isResuming;
    if (shouldShow) {
      clearTimers();
      setShowResumeProgress(true);
      setResumeProgress(0);

      const CAP = 94;
      resumeProgressIntervalRef.current = setInterval(() => {
        setResumeProgress((prev) => {
          const p = Number.isFinite(prev) ? prev : 0;
          if (p >= CAP) return CAP;

          const remaining = CAP - p;
          let inc = remaining / 40;
          inc = Math.max(0.18, Math.min(2.4, inc));
          inc = inc * (0.75 + Math.random() * 0.35);
          const next = p + inc;
          return Math.min(CAP, next);
        });
      }, 360);

      return () => clearTimers();
    }

    clearTimers();
    if (showResumeProgress) {
      setResumeProgress(100);
      resumeProgressHideTimeoutRef.current = setTimeout(() => {
        setShowResumeProgress(false);
        setResumeProgress(0);
      }, 450);
    }

    return () => clearTimers();
  }, [isResuming, showResumeProgress]);

  // Open a story without leaving Library first: show progress bar, check chapter state,
  // then route directly to editor or plot.
  const openStory = async (storyId) => {
    if (!storyId) return;
    if (resumingStoryId) return;

    const sid = String(storyId);
    setResumingStoryId(sid);

    try {
      const { data: chaptersData, error: chaptersError } = await supabase
        .from('chapters')
        .select('id')
        .eq('story_id', sid)
        .limit(1);

      let nextUrl;

      if (chaptersError) {
        console.warn('[LIBRARY] Failed to query chapters, routing to editor for gating:', chaptersError);
        nextUrl = `/editor/${encodeURIComponent(sid)}`;
      } else if (Array.isArray(chaptersData) && chaptersData.length > 0) {
        nextUrl = `/editor/${encodeURIComponent(sid)}`;
      } else {
        nextUrl = `/plot?story=${encodeURIComponent(sid)}`;
      }

      // Finish the bar briefly before navigating.
      setResumingStoryId(null);
      await new Promise((r) => setTimeout(r, 140));
      await router.push(nextUrl);
    } catch (e) {
      console.warn('[LIBRARY] Failed to resume story, routing to editor for gating:', e);
      try {
        setResumingStoryId(null);
        await new Promise((r) => setTimeout(r, 140));
        await router.push(`/editor/${encodeURIComponent(sid)}`);
      } catch (err) {
        // If routing fails, allow user to try again.
        setResumingStoryId(null);
      }
    }
  };

  const deleteStory = async (storyId, e) => {
    e.stopPropagation();
    if (!confirm('Delete this story? This cannot be undone.')) return;

    await supabase.from('stories').delete().eq('id', storyId);
    loadLibrary();
  };

  const deleteCharacter = async (characterId, e) => {
    e.stopPropagation();
    if (!confirm('Delete this character?')) return;

    try {
      // Remove the character from the containing story.characters array
      // Find which story contains this character
      const owner = stories.find((s) => Array.isArray(s.characters) && s.characters.some((c) => (c && (c.id === characterId || c.id === String(characterId) || c.name === characterId))));
      if (!owner) {
        // Fallback: try to find in flattened characters state
        const char = characters.find((c) => c.id === characterId || c.id === String(characterId) || c.name === characterId);
        if (!char) {
          console.warn('Character not found in stories.characters:', characterId);
          return loadLibrary();
        }
        const storyId = char.story_id;
        try { console.log('STORY SELECT', { storyId, typeof: typeof storyId }); } catch (e) {}
        const res = await supabase.from('stories').select('*').eq('id', storyId).limit(1);
        const storyRow = Array.isArray(res.data) ? res.data[0] : res.data;
        const error = res.error;
        if (error || !storyRow) {
          console.warn('Failed to fetch story for character deletion:', error);
          return loadLibrary();
        }
        const remaining = (Array.isArray(storyRow.characters) ? storyRow.characters : []).filter((c) => !(c && (c.id === characterId || c.id === String(characterId) || c.name === characterId)));
        await supabase.from('stories').update({ characters: remaining }).eq('id', storyId);
        return loadLibrary();
      }

      const storyId = owner.id;
      const remaining = (Array.isArray(owner.characters) ? owner.characters : []).filter((c) => !(c && (c.id === characterId || c.id === String(characterId) || c.name === characterId)));
      await supabase.from('stories').update({ characters: remaining }).eq('id', storyId);
      await loadLibrary();
    } catch (err) {
      console.error('Failed to delete character from story.characters:', err);
      await loadLibrary();
    }
  };

  const handleExport = async (storyId, e) => {
    e.stopPropagation();
    if (exportingId) return;
    setExportingId(storyId);
    try {
      const { data: chaptersData, error } = await supabase
        .from('chapters')
        .select('*')
        .eq('story_id', storyId)
        .order('chapter_number', { ascending: true });

      if (error) {
        console.error('Failed to fetch chapters for export:', error);
      }

      const story = stories.find((s) => s.id === storyId) || {};

      const exportHtmlToPlainText = (html) => {
        const raw = String(html || '');
        if (!raw) return '';

        const regexFallback = (input) => String(input || '')
          .replace(/<\s*(script|style)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, '')
          .replace(/<\s*br\s*\/?>/gi, '\n')
          .replace(/<\s*\/\s*(p|div|h\d|blockquote)\s*>/gi, '\n\n')
          .replace(/<\s*\/\s*li\s*>/gi, '\n')
          .replace(/<\s*(p|div|h\d|blockquote|ul|ol)[^>]*>/gi, '')
          .replace(/<\s*li[^>]*>/gi, '- ')
          .replace(/<[^>]+>/g, '')
          .replace(/&nbsp;/gi, ' ')
          .replace(/&amp;/gi, '&')
          .replace(/&lt;/gi, '<')
          .replace(/&gt;/gi, '>')
          .replace(/&quot;/gi, '"')
          .replace(/&#39;/g, "'")
          .replace(/\r\n/g, '\n')
          .replace(/[ \t]+\n/g, '\n')
          .replace(/\n[ \t]+/g, '\n')
          .replace(/\n{3,}/g, '\n\n')
          .trim();

        if (typeof DOMParser === 'undefined') return regexFallback(raw);

        try {
          const parser = new DOMParser();
          const doc = parser.parseFromString(raw, 'text/html');
          const paragraphTags = new Set(['p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote']);
          const listTags = new Set(['li']);
          let out = '';

          const appendText = (text) => {
            const clean = String(text || '').replace(/\u00a0/g, ' ');
            if (!clean) return;
            out += clean;
          };

          const appendBreak = (count) => {
            if (!out) return;
            const wanted = '\n'.repeat(Math.max(1, count));
            out = out.replace(/[ \t]+$/g, '');
            if (wanted === '\n') {
              if (!out.endsWith('\n')) out += '\n';
              return;
            }
            out = out.replace(/\n+$/g, '');
            out += '\n\n';
          };

          const walk = (node) => {
            if (!node) return;
            if (node.nodeType === Node.TEXT_NODE) {
              appendText(node.nodeValue || '');
              return;
            }
            if (node.nodeType !== Node.ELEMENT_NODE) return;

            const tag = String(node.nodeName || '').toLowerCase();
            if (tag === 'script' || tag === 'style') return;
            if (tag === 'br') {
              appendBreak(1);
              return;
            }
            if (listTags.has(tag)) appendText('- ');
            for (const child of Array.from(node.childNodes || [])) walk(child);
            if (paragraphTags.has(tag)) appendBreak(2);
            else if (listTags.has(tag)) appendBreak(1);
          };

          for (const child of Array.from(doc.body?.childNodes || [])) walk(child);

          return out
            .replace(/\r\n/g, '\n')
            .replace(/[ \t]+\n/g, '\n')
            .replace(/\n[ \t]+/g, '\n')
            .replace(/\n{3,}/g, '\n\n')
            .trim();
        } catch {
          return regexFallback(raw);
        }
      };

      const parts = [];
      parts.push(story.title || 'Untitled');
      parts.push('');
      if (story.description) {
        parts.push(story.description);
        parts.push('');
      }

      if (Array.isArray(chaptersData) && chaptersData.length > 0) {
        chaptersData.forEach((ch, idx) => {
          const chapNum = ch.chapter_number || idx + 1;
          parts.push(`Chapter ${chapNum}: ${ch.title || `Chapter ${chapNum}`}`);
          parts.push('');
          parts.push(exportHtmlToPlainText(ch.content || ''));
          parts.push('');
        });
      }

      const txt = parts.join('\n');
      const blob = new Blob([txt], { type: 'text/plain;charset=utf-8' });

      const slug = (story.title || 'story')
        .toString()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/(^-|-$)/g, '');
      const filename = `${slug || 'story'}.txt`;

      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      console.error('Export failed:', err);
    } finally {
      setExportingId(null);
    }
  };

  const visibleStories = useMemo(() => {
    const q = (searchQuery || '').trim().toLowerCase();
    let list = Array.isArray(stories) ? [...stories] : [];

    if (q) {
      list = list.filter((s) => (s?.title || '').toString().toLowerCase().includes(q));
    }

    const byDateDesc = (field) => (a, b) => {
      const ad = a?.[field] ? new Date(a[field]).getTime() : 0;
      const bd = b?.[field] ? new Date(b[field]).getTime() : 0;
      return bd - ad;
    };

    if (sortKey === 'updated') {
      list.sort(byDateDesc('updated_at'));
    } else if (sortKey === 'title') {
      list.sort((a, b) => (a?.title || '').localeCompare(b?.title || '', undefined, { sensitivity: 'base' }));
    } else {
      list.sort(byDateDesc('created_at'));
    }

    return list;
  }, [stories, searchQuery, sortKey]);

  return (
    <div className="min-h-screen library-stratos bg-gradient-to-br from-indigo-900 via-violet-900 to-indigo-900 text-white relative overflow-hidden">
      {showResumeProgress && (
        <div className="fixed top-0 left-0 w-full h-1 bg-transparent z-[100] overflow-hidden">
          <div
            className="h-full bg-[#e43662] transition-[width] duration-300 ease-out"
            style={{ width: `${Math.max(0, Math.min(100, resumeProgress))}%` }}
          />
        </div>
      )}
      {/* Calm fog gradient + subtle top divider */}
      <div className="absolute inset-0 pointer-events-none">
        <div className="absolute -top-40 -right-40 h-[520px] w-[520px] bg-gradient-to-br from-indigo-500/25 via-violet-500/15 to-transparent blur-3xl" />
        <div className="absolute -bottom-48 -left-40 h-[560px] w-[560px] bg-gradient-to-tr from-violet-500/15 via-indigo-500/10 to-transparent blur-3xl" />
        <div className="absolute inset-0 opacity-70 bg-gradient-to-b from-white/5 via-transparent to-transparent" />
      </div>

      <div className="relative z-10 max-w-6xl mx-auto px-6 py-12">
        {/* Header */}
        <div className="flex items-center justify-between mb-8">
          <button
            type="button"
            onClick={() => router.push('/')}
            className="inline-flex items-center hover:opacity-90 transition"
            aria-label="Home"
          >
            <img src="/logo/storygenlogo.png" alt="DreamPress" className="h-20 sm:h-24 w-auto" />
          </button>

          <LogoutButton className="!bg-white/10 hover:!bg-white/20 !text-white ring-1 ring-white/20 rounded-full px-5 py-2 shadow-sm transition disabled:opacity-50" />
        </div>

        {/* Profile (always visible — no popup/toggle) */}
        <div className="mb-10 text-center">
          <div className="mx-auto w-24 h-24 rounded-full bg-black/40 ring-1 ring-white/20 flex items-center justify-center font-extrabold text-4xl tracking-widest text-pink-400">
            {avatarText}
          </div>

          <div className="mt-6 text-3xl sm:text-5xl font-extrabold tracking-tight text-white">
            {profile?.username ? `@${profile.username}` : '@…'}
          </div>

          <div className="mt-2 text-white/80 text-sm sm:text-base">{user?.email || ''}</div>
          {memberSince && <div className="mt-1 text-white/60 text-xs sm:text-sm">Member since {memberSince}</div>}

          {profileLoading && <div className="mt-4 text-white/70 text-sm">Loading profile…</div>}
          {profileError && (
            <div className="mt-4 max-w-md mx-auto bg-rose-500/10 border border-rose-400/30 text-rose-200 px-4 py-3 rounded-xl text-sm text-left">
              {profileError}
            </div>
          )}

          {!isEditingProfile && (
            <div className="mt-7 flex items-center justify-center">
              <button
                type="button"
                disabled={profileLoading}
                onClick={() => {
                  setIsEditingProfile(true);
                  setProfileError('');
                  setUsernameDraft(profile?.username || '');
                }}
                className="bg-white/10 hover:bg-white/20 text-white px-6 py-2 rounded-full transition font-semibold ring-1 ring-white/20 disabled:opacity-50"
              >
                Edit profile
              </button>
            </div>
          )}

          {isEditingProfile && (
            <div className="mt-8 max-w-md mx-auto text-left">
              <label className="block text-white/80 text-sm font-semibold mb-2">Username</label>
              <div className="flex items-center gap-2 rounded-2xl bg-black/30 ring-1 ring-white/20 px-4 py-3">
                <span className="text-white/60 select-none">@</span>
                <input
                  value={usernameDraft}
                  onChange={(e) => setUsernameDraft(e.target.value)}
                  className="w-full bg-transparent text-white placeholder:text-white/40 outline-none"
                  placeholder="your_username"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                />
              </div>

              <div className="mt-5 flex items-center justify-center gap-3">
                <button
                  type="button"
                  disabled={savingUsername}
                  onClick={() => {
                    setIsEditingProfile(false);
                    setProfileError('');
                    setUsernameDraft(profile?.username || '');
                  }}
                  className="bg-white/0 hover:bg-white/10 text-white px-6 py-2 rounded-full transition font-semibold ring-1 ring-white/20 disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={savingUsername}
                  onClick={handleSaveUsername}
                  className="bg-white/10 hover:bg-white/20 text-white px-7 py-2 rounded-full transition font-semibold ring-1 ring-white/20 disabled:opacity-50"
                >
                  {savingUsername ? 'Saving…' : 'Save'}
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Tabs */}
        <div className="max-w-6xl mx-auto px-6 mb-6">
          <div className="flex justify-center">
            <div className="flex items-center gap-10 text-xl font-semibold text-white/80">
              <button
                onClick={() => setActiveTab('stories')}
                className={`relative py-2 hover:text-white transition ${activeTab === 'stories' ? 'text-white' : ''}`}
              >
                <span className="flex items-center gap-2">
                  <BookOpen size={24} strokeWidth={2.2} aria-hidden className="shrink-0" />
                  <span>Stories</span>
                </span>
                {activeTab === 'stories' && <span className="absolute left-0 right-0 -bottom-1 h-[2px] bg-white/90 rounded-full" />}
              </button>
              <button
                onClick={() => setActiveTab('characters')}
                className={`relative py-2 hover:text-white transition ${activeTab === 'characters' ? 'text-white' : ''}`}
              >
                <span className="flex items-center gap-2">
                  <UsersRound size={24} strokeWidth={2.2} aria-hidden className="shrink-0" />
                  <span>Characters</span>
                </span>
                {activeTab === 'characters' && <span className="absolute left-0 right-0 -bottom-1 h-[2px] bg-white/90 rounded-full" />}
              </button>
            </div>
          </div>
        </div>

        {/* Search + Sort (Stories only) */}
        {activeTab === 'stories' && (
          <div className="max-w-6xl mx-auto px-6 mb-8">
            <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
              <div className="relative w-full md:max-w-sm">
                <span className="absolute left-4 top-1/2 -translate-y-1/2 text-white/70" aria-hidden>
                  🔍
                </span>
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search stories by title"
                  className="w-full rounded-full bg-black/30 ring-1 ring-white/20 px-11 py-3 text-sm text-white placeholder:text-white/50 outline-none focus:ring-white/30"
                />
              </div>

              <div className="w-full md:w-auto">
                <label className="sr-only" htmlFor="library-sort">Sort</label>
                <div className="inline-flex items-center rounded-xl bg-white/10 ring-1 ring-white/20 px-4 py-2">
                  <span className="text-sm text-white/80 mr-2">Sort by:</span>
                  <select
                    id="library-sort"
                    value={sortKey}
                    onChange={(e) => setSortKey(e.target.value)}
                    className="bg-transparent text-sm text-white outline-none"
                  >
                    <option value="created">Creation Date</option>
                    <option value="updated">Modified Date</option>
                    <option value="title">Title</option>
                  </select>
                </div>
              </div>
            </div>
          </div>
        )}

        <div className="bg-transparent backdrop-blur-none border-transparent rounded-none p-0">

        {/* Stories Tab */}
        {activeTab === 'stories' && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
            {loading ? (
              <div className="col-span-full bg-gray-800/40 backdrop-blur-sm border border-gray-700/40 rounded-2xl p-12 text-center flex flex-col items-center justify-center min-h-[240px]">
                <div className="text-white text-xl animate-pulse">Loading your library...</div>
              </div>
            ) : visibleStories.length === 0 ? (
              <div className="col-span-full bg-gray-800/40 backdrop-blur-sm border border-gray-700/40 rounded-2xl p-12 text-center flex flex-col items-center justify-center min-h-[240px]">
                <div className="text-6xl mb-4">✨</div>
                <h3 className="text-2xl font-semibold text-white mb-2">No stories yet</h3>
                <p className="text-gray-300 mb-6">Start your creative journey today — your worlds await.</p>
                <button
                  onClick={() => router.push('/')}
                  className="bg-white/10 hover:bg-white/20 text-white px-6 py-3 rounded-xl transition font-semibold ring-1 ring-white/20"
                >
                  Create Your First Story
                </button>
              </div>
            ) : (
              visibleStories.map((story) => (
                <div
                  key={story.id}
                  onClick={() => openStory(story.id)}
                  className="group relative h-[320px] sm:h-[340px] cursor-pointer hover:scale-[1.012] transition duration-300 overflow-hidden rounded-3xl border border-white/10 bg-[linear-gradient(45deg,#222,#000000b3,#111)] shadow-[0_4px_32px_2px_rgba(255,255,255,0.12)] backdrop-blur-sm"
                >
                  {/* Overlay content */}
                  <div className="relative z-10 h-full p-6 flex flex-col justify-between">
                    <div>
                      <h3 className="text-lg sm:text-xl font-extrabold tracking-tight text-white mb-2 line-clamp-2 uppercase">{story.title}</h3>
                      <p className="text-white/90 text-base font-medium leading-relaxed line-clamp-4 mb-4">
                        {story.description || 'No description yet'}
                      </p>
                    </div>

                    <div>
                      <div className="text-xs text-white/60 mb-4">
                        <div>Created: {new Date(story.created_at).toLocaleDateString()}</div>
                        <div>Modified: {new Date(story.updated_at).toLocaleDateString()}</div>
                      </div>

                      <div className="rounded-2xl overflow-hidden border-t border-white/10 bg-black/20">
                        <div className="grid grid-cols-2 divide-x divide-white/10">
                          <button
                            onClick={(e) => handleExport(story.id, e)}
                            disabled={exportingId === story.id}
                            className="py-4 text-sm font-semibold text-white/90 hover:text-white hover:bg-white/5 transition disabled:opacity-60"
                          >
                            <span className="inline-flex items-center gap-2">
                              <Download size={16} strokeWidth={2.2} aria-hidden className="shrink-0" />
                              <span>{exportingId === story.id ? 'Exporting...' : 'Export'}</span>
                            </span>
                          </button>
                          <button
                            onClick={(e) => deleteStory(story.id, e)}
                            className="py-4 text-sm font-semibold text-rose-300 hover:text-rose-200 hover:bg-white/5 transition"
                          >
                            <span className="inline-flex items-center gap-2">
                              <Trash2 size={16} strokeWidth={2.2} aria-hidden className="shrink-0" />
                              <span>Delete</span>
                            </span>
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {/* Characters Tab */}
        {activeTab === 'characters' && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {loading ? (
              <div className="col-span-full bg-gray-800/50 backdrop-blur-sm border border-gray-700/50 rounded-2xl p-12 text-center">
                <div className="text-white text-xl animate-pulse">Loading your library...</div>
              </div>
            ) : characters.length === 0 ? (
              <div className="col-span-full bg-gray-800/50 backdrop-blur-sm border border-gray-700/50 rounded-2xl p-12 text-center">
                <div className="text-6xl mb-4">👤</div>
                <h3 className="text-xl font-semibold text-gray-300 mb-2">No characters yet</h3>
                <p className="text-gray-400">Create a story to start building your cast!</p>
              </div>
            ) : (
              characters.map((character) => (
                <div
                  key={character.id}
                  className="relative p-6 rounded-3xl border border-white/10 bg-[linear-gradient(45deg,#222,#000000b3,#111)] shadow-[0_4px_32px_2px_rgba(255,255,255,0.12)] backdrop-blur-sm overflow-hidden"
                >
                  <button
                    type="button"
                    onClick={(e) => deleteCharacter(character.id, e)}
                    className="absolute top-5 right-5 w-10 h-10 rounded-full bg-black/20 ring-1 ring-white/10 hover:ring-white/20 transition inline-flex items-center justify-center text-white/60 hover:text-rose-200"
                    aria-label="Delete character"
                    title="Delete"
                  >
                    <Trash2 size={18} strokeWidth={2.2} aria-hidden />
                  </button>

                  <div className="pr-12">
                    <h3 className="text-2xl font-extrabold tracking-tight text-white">
                      {character.name || 'Unnamed'}
                    </h3>

                    {(() => {
                      try {
                        const story = stories?.find((s) => s.id === character.story_id);
                        const d = story?.updated_at || story?.created_at;
                        if (!d) return null;
                        const label = new Date(d).toLocaleDateString(undefined, {
                          year: 'numeric',
                          month: 'long',
                          day: 'numeric',
                        });
                        return <div className="mt-1 text-white/60 text-sm">{label}</div>;
                      } catch (e) {
                        return null;
                      }
                    })()}
                  </div>

                  <div className="mt-4 text-white/90 text-sm leading-relaxed max-h-28 overflow-y-auto pr-2">
                    {character.description || 'No description'}
                  </div>

                  <div className="mt-6 text-xs font-semibold tracking-widest text-white/60">FEATURED IN</div>
                  <div className="mt-2 rounded-2xl border border-white/20 bg-black/15 px-4 py-3 flex items-center gap-3">
                    <BookOpen size={18} strokeWidth={2.2} aria-hidden className="text-white/75 shrink-0" />
                    <div className="min-w-0">
                      <div className="text-white font-semibold truncate">
                        {stories?.find((s) => s.id === character.story_id)?.title || 'Unknown story'}
                      </div>
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        )}
        </div>
      </div>
    </div>
  );
}