import { getSupabaseClientForApiRoute } from '../../lib/supabaseServer';

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const { supabase, authMode } = getSupabaseClientForApiRoute(req);
  if (!supabase) {
    return res.status(500).json({
      error: 'Supabase server client not configured',
      hint: 'Set SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY (and optionally SUPABASE_SERVICE_ROLE_KEY).',
    });
  }

  if (authMode === 'anon') {
    return res.status(401).json({
      error: 'Missing auth token',
      hint: 'With RLS enabled, call this endpoint with Authorization: Bearer <supabase access_token> (or configure SUPABASE_SERVICE_ROLE_KEY on the server).',
    });
  }

  try {
    const { storyId, chapters } = req.body || {};
    if (!storyId) return res.status(400).json({ error: 'storyId required' });
    if (!Array.isArray(chapters)) return res.status(400).json({ error: 'chapters array required' });

    // Check existing chapters for this story
    const { data: existing, error: selectErr } = await supabase
      .from('chapters')
      .select('id')
      .eq('story_id', storyId)
      .limit(1);

    if (selectErr) {
      console.warn('[API insertChapters] select error:', selectErr);
      // Continue and attempt idempotent upsert below — but don't fail the request solely on select error
    }

    if (Array.isArray(existing) && existing.length > 0) {
      return res.status(200).json({ inserted: 0, message: 'Chapters already exist' });
    }

    // Prepare rows to insert/upsert
    const rows = chapters.map((ch, idx) => ({
      story_id: storyId,
      chapter_number: idx + 1,
      title: ch.title || `Chapter ${idx + 1}`,
      description: ch.summary || ch.description || '',
      content: ch.content || ch.storyText || '',
      background_info: ch.background || '',
      location: ch.location || ch.setting || '',
    }));

    // Upsert to be idempotent and resilient to duplicate/parallel requests.
    // Requires a unique constraint on (story_id, chapter_number).
    const { data: inserted, error: insertErr } = await supabase
      .from('chapters')
      .upsert(rows, { onConflict: 'story_id,chapter_number' });

    if (insertErr) {
      console.error('[API insertChapters] insert failed:', insertErr);
      return res.status(500).json({ error: 'Insert failed', details: insertErr });
    }

    return res.status(200).json({ inserted: inserted?.length || 0, rows: inserted });
  } catch (e) {
    console.error('[API insertChapters] exception:', e);
    return res.status(500).json({ error: 'Server error' });
  }
}
