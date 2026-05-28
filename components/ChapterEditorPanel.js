export default function ChapterEditorPanel({ onClose }) {
  return (
    <div style={{ border: '1px solid #ccc', padding: '1rem', backgroundColor: '#f9f9f9' }}>
      <h2>Editor Settings</h2>
      <p>Here you can edit chapter titles, background info, etc.</p>
      <button onClick={onClose}>Close</button>
    </div>
  );
}
console.log("✅ ChapterEditorPanel loaded");
