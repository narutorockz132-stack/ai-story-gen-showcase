// ChapterEditor.jsx
import React, { useState } from 'react';
import { generateText } from '@/utils/api/generateText';

  // sampleChapters removed: use presentCharacterIds and globalCharacters only

export default function ChapterEditor() {
  const [chapterIndex, setChapterIndex] = useState(0);
  const [chapters, setChapters] = useState([]);

  const chapter = chapters[chapterIndex];

  const updateChapter = (field, value) => {
    const updated = [...chapters];
    updated[chapterIndex][field] = value;
    setChapters(updated);
  };


  // All character editing logic removed. Use presentCharacterIds and globalCharacters only.

  const nextChapter = () => {
    if (chapterIndex < chapters.length - 1) setChapterIndex(chapterIndex + 1);
  };

  const prevChapter = () => {
    if (chapterIndex > 0) setChapterIndex(chapterIndex - 1);
  };

  return (
    <div className="p-4 max-w-3xl mx-auto space-y-4">
      <div className="flex justify-between items-center">
        <h2 className="text-xl font-bold">
          Chapter {chapterIndex + 1} of {chapters.length}
        </h2>
        <span className="text-sm text-gray-500">Word count: {chapter.wordCount}</span>
      </div>

      <input
        className="w-full border rounded p-2"
        value={chapter.title}
        onChange={(e) => updateChapter('title', e.target.value)}
        placeholder="Chapter Title"
      />

      <textarea
        className="w-full border rounded p-2 min-h-[80px]"
        value={chapter.description}
        onChange={(e) => updateChapter('description', e.target.value)}
        placeholder="Chapter Description"
      />

      {/* Character editing UI removed. Use presentCharacterIds and globalCharacters only. */}


      <textarea
        className="w-full border rounded p-2 min-h-[40px] max-h-60 overflow-auto whitespace-pre-line"
        value={chapter.location}
        onChange={e => {
          updateChapter('location', e.target.value);
          // Auto-expand textarea
          if (e.target) {
            e.target.style.height = 'auto';
            e.target.style.height = e.target.scrollHeight + 'px';
          }
        }}
        placeholder="Chapter Location"
        rows={2}
        wrap="soft"
        style={{overflow: 'hidden', whiteSpace: 'pre-line'}}
      />

      <textarea
        className="w-full border rounded p-2 min-h-[60px]"
        value={chapter.background}
        onChange={(e) => updateChapter('background', e.target.value)}
        placeholder="Background Info (optional)"
      />

      <div className="space-y-2">
        <label className="font-semibold">Writing Style:</label>
        <div className="flex gap-4">
          {['Default', 'Explicit', 'Custom'].map((style) => (
            <button
              key={style}
              onClick={() => updateChapter('writingStyle', style)}
              className={`px-3 py-1 rounded border ${
                chapter.writingStyle === style ? 'bg-black text-white' : 'bg-gray-100'
              }`}
            >
              {style}
            </button>
          ))}
        </div>
        {chapter.writingStyle === 'Custom' && (
          <input
            className="w-full border rounded p-2"
            value={chapter.customStyle}
            onChange={(e) => updateChapter('customStyle', e.target.value)}
            placeholder="Describe custom writing style..."
          />
        )}
      </div>

      <div className="flex justify-between mt-6">
        <button onClick={prevChapter} disabled={chapterIndex === 0} className="text-blue-500">
          ← Previous
        </button>
        <button onClick={nextChapter} disabled={chapterIndex === chapters.length - 1} className="text-blue-500">
          Next →
        </button>
      </div>
    </div>
  );
}
