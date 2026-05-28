import { supabase } from "./supabaseClient";

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).end();

  const { story_id, chapter_number, title } = req.body || {};
  if (!story_id || typeof chapter_number === 'undefined') {
    return res.status(400).json({ error: 'Missing story_id or chapter_number' });
  }

  // Validate the story exists and has an owner (user_id)
  try {
    const { data: story, error: storyErr } = await supabase
      .from('stories')
      .select('id,user_id')
      .eq('id', story_id)
      .single();

    if (storyErr) {
      console.error('Failed to fetch story for createChapter:', storyErr);
      return res.status(500).json({ error: 'Failed to validate story' });
    }

    if (!story || !story.user_id) {
      console.warn('Attempt to create chapter for invalid or unowned story:', { story_id, story });
      return res.status(400).json({ error: 'Invalid story or missing story owner' });
    }
  } catch (err) {
    console.error('Error validating story in createChapter:', err);
    return res.status(500).json({ error: 'Server error validating story' });
  }

  const { data, error } = await supabase
    .from("chapters")
    .insert([{ story_id, chapter_number, title, content: "" }])
    .select()
    .single();
  if (error) return res.status(500).json({ error: error.message || error });
  res.status(200).json(data);
}
