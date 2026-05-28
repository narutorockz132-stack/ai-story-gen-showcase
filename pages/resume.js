// /pages/resume.js
// Story Resume Router: Guides users to the correct step based on story state
// Single responsibility: Query story state and redirect to appropriate page

import { useEffect } from 'react';
import { useRouter } from 'next/router';
import { supabase } from '../utils/supabaseClient';

export default function ResumePage() {
  const router = useRouter();

  useEffect(() => {
    // Wait for router to be ready before accessing query params
    if (!router.isReady) return;

    const resumeStory = async () => {
      try {
        const storyId = (() => {
          try {
            const raw = router.query?.story ?? router.query?.storyId;
            const v = Array.isArray(raw) ? raw[0] : raw;
            return v ? String(v) : null;
          } catch (e) {
            return null;
          }
        })();

        // If no storyId, redirect to index (first page in flow)
        if (!storyId) {
          console.log('[RESUME] No storyId provided, redirecting to index');
          await router.replace('/');
          return;
        }

        // Query Supabase to check if chapters exist for this story
        console.log('[RESUME] Checking story state for storyId:', storyId);

        const { data: chaptersData, error: chaptersError } = await supabase
          .from('chapters')
          .select('id')
          .eq('story_id', storyId)
          .limit(1);

        if (chaptersError) {
          console.error('[RESUME] Failed to query chapters:', chaptersError);
          // On error, redirect to editor and let it handle gating
          console.log('[RESUME] Error occurred, redirecting to editor for gating');
          await router.replace(`/editor/${encodeURIComponent(storyId)}`);
          return;
        }

        // Routing decision: chapters exist?
        if (chaptersData && chaptersData.length > 0) {
          // User has at least one chapter → editor is ready
          console.log('[RESUME] Chapters found, routing to editor');
          await router.replace(`/editor/${encodeURIComponent(storyId)}`);
        } else {
          // No chapters exist → user must complete plot selection first
          console.log('[RESUME] No chapters found, routing to plot selection');
          await router.replace(`/plot?story=${encodeURIComponent(storyId)}`);
        }
      } catch (err) {
        console.error('[RESUME] Unexpected error during routing:', err);
        // Fallback: redirect to index on catastrophic error
        try {
          await router.replace('/');
        } catch (e) {
          console.error('[RESUME] Fallback redirect failed:', e);
        }
      }
    };

    resumeStory();
  }, [router.isReady, router.query, router]);

  // Silent loading UI - no messages, just redirects
  return (
    <div className="min-h-screen bg-gradient-to-br from-indigo-900 via-violet-900 to-indigo-900 flex items-center justify-center">
      <div className="text-center">
        <div className="w-16 h-16 border-4 border-white/20 border-t-violet-300 rounded-full animate-spin mx-auto"></div>
      </div>
    </div>
  );
}
