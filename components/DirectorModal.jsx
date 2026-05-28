// components/DirectorModal.jsx
import React, { useState } from 'react';

const DirectorModal = ({ isOpen, onClose, onSelectOption }) => {
  const [userInput, setUserInput] = useState('');
  const [options, setOptions] = useState([]);
  const [loading, setLoading] = useState(false);

  const handleSubmit = async () => {
    if (!userInput.trim()) return;
    
    setLoading(true);
    try {
      const res = await fetch('/api/director', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: userInput }),
      });

      const data = await res.json();
      
      if (data.options && Array.isArray(data.options)) {
        setOptions(data.options);
      } else {
        setOptions([]);
      }
    } catch (err) {
      console.error('Director mode error:', err);
      setOptions([]);
    }
    setLoading(false);
  };

  const handleOptionClick = (option) => {
    onSelectOption(option);
    setUserInput('');
    setOptions([]);
    onClose();
  };

  const handleKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSubmit();
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-lg max-w-2xl w-full max-h-[80vh] overflow-y-auto p-6">
        <div className="flex justify-between items-center mb-4">
          <h2 className="text-xl font-bold">🎬 Director Mode</h2>
          <button
            className="text-gray-500 hover:text-gray-700 text-2xl leading-none"
            onClick={onClose}
          >
            ×
          </button>
        </div>

        <p className="text-sm text-gray-600 mb-4">
          Tell the AI exactly what you want to happen next, and it will write that scene for you in 2 different ways.
        </p>

        <div className="mb-4">
          <label className="block text-sm font-medium mb-2">
            What should happen next?
          </label>
          <textarea
            className="w-full border border-gray-300 p-3 rounded focus:outline-none focus:ring-2 focus:ring-pink-500"
            rows={4}
            value={userInput}
            onChange={(e) => setUserInput(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Example: The characters have a heated argument about their past... or A mysterious stranger arrives with urgent news..."
          />
          <p className="text-xs text-gray-500 mt-1">
            Press Enter to generate, Shift+Enter for new line
          </p>
        </div>

        <div className="flex gap-2 mb-4">
          <button
            className="bg-pink-600 text-white px-4 py-2 rounded flex-1 disabled:bg-gray-400 disabled:cursor-not-allowed hover:bg-pink-700 transition"
            onClick={handleSubmit}
            disabled={loading || !userInput.trim()}
          >
            {loading ? '🎬 Directing...' : '✨ Generate Options'}
          </button>
          {userInput && (
            <button
              className="bg-gray-200 text-gray-700 px-4 py-2 rounded hover:bg-gray-300"
              onClick={() => {
                setUserInput('');
                setOptions([]);
              }}
            >
              Clear
            </button>
          )}
        </div>

        {loading && (
          <div className="text-center text-gray-600 italic py-8">
            <div className="animate-pulse">Creating your scene variations...</div>
          </div>
        )}

        {!loading && options.length > 0 && (
          <div className="space-y-3 mt-6">
            <p className="text-sm font-semibold text-gray-700">
              Choose how to write this scene:
            </p>
            {options.slice(0, 2).map((option, index) => (
              <div
                key={index}
                className="p-3 bg-gray-100 border rounded cursor-pointer hover:bg-blue-100 transition"
                onClick={() => handleOptionClick(option)}
              >
                <div
                  style={{
                    display: '-webkit-box',
                    WebkitLineClamp: 3,
                    WebkitBoxOrient: 'vertical',
                    overflow: 'hidden',
                  }}
                >
                  {option}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

export default DirectorModal;
