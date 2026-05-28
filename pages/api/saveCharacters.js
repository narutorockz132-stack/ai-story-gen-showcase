import { getSupabaseClientForApiRoute } from '../../lib/supabaseServer';
import { safeTrimToWords } from "../../utils/wordUtils";

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).end();

  const { storyId, characters } = req.body || {};
  if (!storyId || !Array.isArray(characters)) {
    return res.status(400).json({ error: 'Missing storyId or characters array' });
  }

  const { supabase, authMode } = getSupabaseClientForApiRoute(req);
  if (!supabase) {
    return res.status(500).json({
      error: 'Supabase server client not configured',
      hint: 'Set SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY (and optionally SUPABASE_SERVICE_ROLE_KEY).',
    });
  }

  try {
    // Validate story exists and has an owner
    const { data: story, error: storyErr } = await supabase
      .from('stories')
      .select('id,user_id')
      .eq('id', storyId)
      .maybeSingle();

    if (storyErr) {
      console.error('Failed to fetch story in saveCharacters:', storyErr);
      return res.status(500).json({ error: 'Failed to validate story' });
    }

    if (!story) {
      const hint = authMode === 'anon'
        ? 'No story row visible. If you enabled RLS, call this endpoint with Authorization: Bearer <supabase access_token> or set SUPABASE_SERVICE_ROLE_KEY on the server.'
        : 'Story not found or access denied.';
      return res.status(authMode === 'anon' ? 401 : 404).json({ error: 'Story not found', hint });
    }

    if (!story || !story.user_id) {
      console.warn('Attempt to save characters for invalid or unowned story:', { storyId, story });
      return res.status(400).json({ error: 'Invalid story or missing story owner' });
    }

    // Persist characters array on the story row (story-level source of truth)
    const normalized = characters
      .filter(c => c && c.name && c.name.trim())
      .map((c, i) => ({
        id: c.id || (c.name ? (c.name.toLowerCase().replace(/\s+/g, '-') + '-' + i) : String(i)),
        name: c.name,
        description: safeTrimToWords(c.description || '', 150),
        present: c.present !== false,
      }));

    const { data: updated, error: updateErr } = await supabase
      .from('stories')
      .update({ characters: normalized })
      .eq('id', storyId)
      .select('id')
      .maybeSingle();
    if (updateErr) {
      console.error('Failed to update story.characters in saveCharacters:', updateErr);
      return res.status(500).json({ error: updateErr.message || updateErr });
    }
    if (!updated) {
      // Under RLS, an update with no matching rows returns 0 rows without error.
      return res.status(403).json({
        error: 'Not allowed to update story characters',
        hint: 'If you enabled RLS, ensure you have an UPDATE policy on stories for the story owner.',
      });
    }

    return res.status(200).json({ success: true });
  } catch (err) {
    console.error('saveCharacters error:', err);
    return res.status(500).json({ error: 'Server error saving characters' });
  }
}
