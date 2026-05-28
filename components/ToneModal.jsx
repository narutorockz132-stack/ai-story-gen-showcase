// components/ToneModal.jsx
import React from 'react';

export default function ToneModal({ isOpen, onClose, tone, setTone }) {
  if (!isOpen) return null;

  const presetTones = ['Gritty', 'Romantic', 'Funny', 'Suspenseful', 'Melancholy', 'Witty'];

  return (
    <div className="fixed inset-0 bg-black bg-opacity-40 z-50 flex items-center justify-center">
      <div className="bg-white rounded-lg p-6 max-w-md w-full shadow-lg space-y-4">
        <h2 className="text-xl font-semibold">🎭 Select or Enter Tone</h2>

        <div className="flex flex-wrap gap-2">
          {presetTones.map((preset) => (
            <button
              key={preset}
              className={`px-3 py-1 rounded border ${
                tone === preset ? 'bg-blue-600 text-white' : 'bg-gray-100'
              }`}
              onClick={() => setTone(preset)}
            >
              {preset}
            </button>
          ))}
        </div>

        <textarea
          className="w-full border p-2 rounded text-sm"
          placeholder="Or type a custom tone (e.g. gritty noir, lighthearted banter...)"
          value={tone}
          onChange={(e) => setTone(e.target.value)}
        />

        <div className="flex justify-end gap-2">
          <button className="px-4 py-1 bg-gray-300 rounded" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}

