import { useEffect, useState } from 'react';
import { LoaderCircle } from 'lucide-react';

const DEFAULT_MESSAGES = [
  'Warming up the next scene',
  'Tuning the cadence',
  'Pulling threads into place',
];

function clampMessages(messages) {
  const list = Array.isArray(messages) ? messages : [];
  const out = list.map((item) => String(item || '').trim()).filter(Boolean);
  return out.length > 0 ? out : DEFAULT_MESSAGES;
}

export default function LoadingOverlay({
  visible,
  eyebrow = '',
  title = 'Working the next beat',
  caption = 'This fills the dead time while the model catches up.',
  messages = DEFAULT_MESSAGES,
}) {
  const lines = clampMessages(messages);
  const [lineIndex, setLineIndex] = useState(0);
  const [typedText, setTypedText] = useState('');
  const [isDeleting, setIsDeleting] = useState(false);

  useEffect(() => {
    if (!visible) {
      setLineIndex(0);
      setTypedText('');
      setIsDeleting(false);
      return;
    }

    const current = lines[lineIndex % lines.length] || '';
    const doneTyping = typedText === current;
    const doneDeleting = typedText.length === 0;
    let timeoutMs = isDeleting ? 28 : 54;

    if (!isDeleting && doneTyping) {
      timeoutMs = 1200;
    } else if (isDeleting && doneDeleting) {
      timeoutMs = 180;
    }

    const timer = setTimeout(() => {
      if (!visible) return;

      if (!isDeleting && doneTyping) {
        setIsDeleting(true);
        return;
      }

      if (isDeleting && doneDeleting) {
        setIsDeleting(false);
        setLineIndex((prev) => (prev + 1) % lines.length);
        return;
      }

      if (isDeleting) {
        setTypedText(current.slice(0, Math.max(0, typedText.length - 1)));
        return;
      }

      setTypedText(current.slice(0, typedText.length + 1));
    }, timeoutMs);

    return () => clearTimeout(timer);
  }, [isDeleting, lineIndex, lines, typedText, visible]);

  useEffect(() => {
    if (!visible || typeof document === 'undefined') return undefined;

    const { body, documentElement } = document;
    const prevBodyOverflow = body.style.overflow;
    const prevHtmlOverflow = documentElement.style.overflow;
    body.style.overflow = 'hidden';
    documentElement.style.overflow = 'hidden';

    return () => {
      body.style.overflow = prevBodyOverflow;
      documentElement.style.overflow = prevHtmlOverflow;
    };
  }, [visible]);

  if (!visible) return null;

  return (
    <div className="fixed inset-0 z-[220] flex items-center justify-center overflow-hidden bg-[#07050d] px-6 py-10">
      <div className="pointer-events-none absolute inset-0">
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_top_left,rgba(96,52,196,0.16),transparent_32%),radial-gradient(circle_at_50%_18%,rgba(228,54,98,0.18),transparent_24%),radial-gradient(circle_at_bottom_center,rgba(17,24,39,0.92),rgba(5,4,10,1))]" />
        <div className="absolute inset-x-0 bottom-0 h-40 bg-[linear-gradient(180deg,transparent,rgba(0,0,0,0.52))]" />
      </div>

      <div className="relative w-full max-w-md text-center">
        <div className="mx-auto flex h-28 w-28 items-center justify-center rounded-full border border-white/10 bg-white/[0.04] shadow-[0_0_80px_rgba(228,54,98,0.15)] backdrop-blur-xl">
          <div className="flex h-20 w-20 items-center justify-center rounded-full border border-[#e43662]/25 bg-[#120b1d]">
            <LoaderCircle size={52} strokeWidth={2.2} className="animate-spin text-[#e43662]" />
          </div>
        </div>

        {eyebrow ? (
          <div className="mt-10 text-[11px] font-semibold uppercase tracking-[0.42em] text-white/45">
            {eyebrow}
          </div>
        ) : null}

        <h2 className={`${eyebrow ? 'mt-4' : 'mt-10'} font-['Pangram'] text-4xl font-extrabold leading-[0.92] text-white sm:text-5xl`}>
          {title}
        </h2>

        <div className="mt-6 min-h-[3.4rem] px-3 font-['Pangram'] text-2xl font-bold leading-tight text-white/96 sm:text-[2rem]">
          {typedText}
          <span className="ml-1 inline-block h-[1.05em] w-[2px] animate-pulse bg-white/55 align-[-0.12em]" aria-hidden="true" />
        </div>

        <p className="mx-auto mt-5 max-w-sm font-['Stratos'] text-sm leading-6 text-white/52 sm:text-[15px]">
          {caption}
        </p>
      </div>
    </div>
  );
}