import React from 'react';
import { EditorContent } from '@tiptap/react';

export default function EditorViewport({
  editorViewportRef,
  startedChapters,
  selectedChapterIndex,
  setStartedChapters,
  editorReady,
  editorRef,
  isTypewriting,
  typewriterText,
  ghostRef,
  mobileEditorScrollbar,
  mobileEditorScrollbarTrackRef,
  onMobileEditorScrollbarPointerDown,
  onMobileEditorScrollbarPointerMove,
  endMobileEditorScrollbarDrag,
}) {
  return (
    <div className="pl-3 pr-0 pt-2 pb-2 max-sm:pt-0 max-sm:pb-0 max-sm:flex-1 max-sm:min-h-0 max-sm:flex">
      <div className="editor-ui h-[55vh] md:h-[70vh] max-sm:h-auto max-sm:flex-1 max-sm:min-h-0 overflow-hidden w-full relative">
        {/* Scrollable text area: Fills fixed editor container */}
        <div
          className="ScrollableTextArea h-full w-full overflow-y-auto pl-2 pr-6 max-sm:w-screen max-sm:-ml-3 max-sm:mr-0 md:w-full md:ml-0 md:mr-0 relative"
          ref={editorViewportRef}
          onKeyDown={() => {
            if (!startedChapters[selectedChapterIndex]) {
              setStartedChapters((s) => ({ ...s, [selectedChapterIndex]: true }));
            }
          }}
        >
          {editorReady && editorRef.current && (
            <div className="tiptap ProseMirror">
              <EditorContent editor={editorRef.current} />
            </div>
          )}

          {/* Ghost paragraph: rendered in document flow */}
          {isTypewriting && typewriterText && (
            <div ref={ghostRef} className="ProseMirror ghost-typewriter">
              <p>
                {typewriterText}
                <span className="animate-pulse">▌</span>
              </p>
            </div>
          )}
        </div>

        {/* Mobile-only: internal editor scrollbar overlay (track + draggable thumb) */}
        <div
          className={
            'sm:hidden absolute right-0 top-2 bottom-4 w-4 flex items-stretch justify-end pr-0 pointer-events-none z-40 transition-opacity duration-150 ' +
            (mobileEditorScrollbar.visible ? 'opacity-100' : 'opacity-0')
          }
          aria-hidden={!mobileEditorScrollbar.visible}
        >
          <div ref={mobileEditorScrollbarTrackRef} className="relative w-1.5 rounded-full bg-neutral-700">
            {mobileEditorScrollbar.visible && (
              <div
                className="absolute left-0 right-0 rounded-full bg-neutral-800 pointer-events-auto touch-none"
                style={{ top: mobileEditorScrollbar.thumbTop, height: mobileEditorScrollbar.thumbHeight }}
                onPointerDown={onMobileEditorScrollbarPointerDown}
                onPointerMove={onMobileEditorScrollbarPointerMove}
                onPointerUp={endMobileEditorScrollbarDrag}
                onPointerCancel={endMobileEditorScrollbarDrag}
              />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
