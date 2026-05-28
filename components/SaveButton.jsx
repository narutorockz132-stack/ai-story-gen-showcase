import React, { useState } from 'react';
import { useRouter } from 'next/router';
import { supabase } from '../utils/supabaseClient';
import { useAuth } from '../pages/_app';

export default function SaveButton({ chapters, globalCharacters, onSaveComplete }) {
  const [saving, setSaving] = useState(false);
  const { user } = useAuth();
  const router = useRouter();
  const storyId = router.query.story || router.query.storyId; // existing story ID if editing

  const handleSave = async () => {
    if (!user) {
      alert('You must be logged in to save');
      return;
    }

    setSaving(true);

    try {
      let finalStoryId = storyId;

      // Get story title and description (you might want to pass these as props too)
      const storyTitle = chapters[0]?.title || 'Untitled Story';
      const storyDescription = chapters[0]?.description || '';

      if (!finalStoryId) {
        // Abort: editor must not create/upsert stories. Redirect to Title page.
        alert('No story id found. Please create a story on the Title page first.');
        try {
          router.push('/index');
        } catch (e) {
          console.warn('Redirect to title page failed:', e);
        }
        setSaving(false);
        return;
      } else {
        // Update existing story
        await supabase
          .from('stories')
          .update({
            title: storyTitle,
            description: storyDescription,
            updated_at: new Date().toISOString(),
          })
          .eq('id', finalStoryId);
      }

      // Delete existing chapters and characters for clean save
      await supabase.from('chapters').delete().eq('story_id', finalStoryId);
      await supabase.from('characters').delete().eq('story_id', finalStoryId);

      // Save all chapters
      const chaptersToSave = chapters.map((ch, index) => ({
        story_id: finalStoryId,
        chapter_number: index + 1,
        title: ch.title,
        description: ch.description,
        content: ch.storyText,
        background_info: ch.background,
        location: ch.location,
      }));

      await supabase.from('chapters').insert(chaptersToSave);

      // Save all characters
      const charactersToSave = globalCharacters.map((char) => ({
        story_id: finalStoryId,
        name: char.name,
        description: char.description,
        selected: false, // can enhance this later
      }));

      if (charactersToSave.length > 0) {
        await supabase.from('characters').insert(charactersToSave);
      }

      // Save story settings (tone, writing style, etc.)
      const settings = {
        story_id: finalStoryId,
        tone: chapters[0]?.tone || '',
        writing_style: chapters[0]?.writingStyle || 'Default',
        custom_style_prompt: chapters[0]?.customStyle || '',
      };

      await supabase.from('story_settings').upsert(settings);

      alert('Story saved successfully!');

    } catch (error) {
      console.error('Save error:', error);
      alert('Failed to save story: ' + error.message);
    }

    setSaving(false);
  };

  return (
    <button
      onClick={handleSave}
      disabled={saving}
      className="px-4 py-2 bg-green-600 text-white rounded disabled:opacity-50"
    >
      {saving ? '💾 Saving...' : '💾 Save'}
    </button>
  );
}
