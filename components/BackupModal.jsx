import React from 'react';

const BackupModal = ({ backups, isOpen, onClose, onRestore }) => {
  if (!isOpen) return null;

  const getTimeAgo = (timestamp) => {
    const now = Date.now();
    const diff = now - timestamp;

    const minutes = Math.floor(diff / (1000 * 60));
    const hours = Math.floor(diff / (1000 * 60 * 60));
    const days = Math.floor(diff / (1000 * 60 * 60 * 24));

    if (minutes < 1) return 'Just now';
    if (minutes < 60) return `${minutes} min ago`;
    if (hours < 24) return `${hours} hour${hours !== 1 ? 's' : ''} ago`;
    return `${days} day${days !== 1 ? 's' : ''} ago`;
  };

  return (
    <div className="fixed inset-0 bg-black bg-opacity-40 z-50 flex justify-center items-center">
      <div className="bg-white p-6 rounded-md w-full max-w-lg space-y-4">
        <h2 className="text-xl font-bold">🕘 Backups</h2>
        {backups.length === 0 && <p className="text-sm text-gray-500">No backups yet.</p>}

        {backups.map((b, index) => (
          <div key={index} className="border rounded p-3 bg-gray-50 space-y-2">
            <div className="text-sm text-gray-600">
              {getTimeAgo(b.timestamp)}
            </div>
            <pre className="text-xs bg-white p-2 rounded max-h-32 overflow-y-auto whitespace-pre-wrap border">
              {b.text.slice(0, 400)}{b.text.length > 400 && '...'}
            </pre>
            <button
              className="text-sm text-blue-600 underline"
              onClick={() => onRestore(b.text)}
            >
              Restore this version
            </button>
          </div>
        ))}

        <button
          className="text-sm text-gray-600 underline mt-4"
          onClick={onClose}
        >
          Close
        </button>
      </div>
    </div>
  );
};

export default BackupModal;

