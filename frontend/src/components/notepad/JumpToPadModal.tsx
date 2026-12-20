import React, { useState, useEffect, useRef } from 'react';
import { ArrowRight, Hash, Shuffle, X, Clock } from 'lucide-react';

interface JumpToPadModalProps {
  isOpen: boolean;
  currentCode: string;
  onClose: () => void;
  onJump: (code: string) => void;
}

const RECENT_KEY = 'padly_recent_codes_v1';

export const getRecentPadCodes = (): string[] => {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

export const recordRecentPadCode = (code: string) => {
  const clean = code.trim().toLowerCase().replace(/^#+/, '').replace(/^\/+|\/+$/g, '');
  if (!clean) return;
  try {
    const prev = getRecentPadCodes().filter(c => c !== clean);
    localStorage.setItem(RECENT_KEY, JSON.stringify([clean, ...prev].slice(0, 6)));
  } catch {}
};

export const JumpToPadModal: React.FC<JumpToPadModalProps> = ({
  isOpen,
  currentCode,
  onClose,
  onJump,
}) => {
  const [targetCode, setTargetCode] = useState('');
  const [recentCodes, setRecentCodes] = useState<string[]>([]);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (isOpen) {
      setTargetCode('');
      setRecentCodes(getRecentPadCodes().filter(c => c !== currentCode));
      setTimeout(() => inputRef.current?.focus(), 40);
    }
  }, [isOpen, currentCode]);

  useEffect(() => {
    if (!isOpen) return;
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleEsc);
    return () => window.removeEventListener('keydown', handleEsc);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const sanitize = (raw: string) =>
    raw.trim().toLowerCase().replace(/^#+/, '').replace(/^\/+|\/+$/g, '').replace(/\s+/g, '-');

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = sanitize(targetCode);
    if (!clean) return;
    onClose();
    onJump(clean);
  };

  const handleRandomPad = () => {
    const randomCode = Math.floor(1000 + Math.random() * 9000).toString();
    onClose();
    onJump(randomCode);
  };

  return (
    <div
      className="fixed inset-0 z-[90] flex items-center justify-center p-4 bg-black/75 backdrop-blur-md"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md bg-[#141220] border border-purple-500/35 rounded-3xl p-6 shadow-[0_0_50px_rgba(118,33,176,0.3)] relative"
      >
        <button
          onClick={onClose}
          className="absolute top-4 right-4 p-1.5 rounded-xl text-white/50 hover:text-white hover:bg-white/10 transition cursor-pointer"
          aria-label="Close Jump to Pad"
        >
          <X className="w-4 h-4" />
        </button>

        <div className="flex items-center gap-3 mb-5">
          <div className="w-10 h-10 rounded-2xl bg-purple-600/25 border border-purple-500/30 flex items-center justify-center text-purple-300">
            <Hash className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-base font-bold text-white uppercase tracking-wider">
              Jump to Pad
            </h3>
            <p className="text-xs text-[#8a919e]">
              Currently on <span className="text-purple-300 font-mono">#{currentCode}</span>
            </p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3">
          <div className="flex items-center gap-2 bg-[#0c0b12] border border-purple-500/30 focus-within:border-purple-400 rounded-2xl px-3.5 py-2.5 transition">
            <span className="text-purple-400 font-mono text-sm font-bold">#</span>
            <input
              ref={inputRef}
              type="text"
              value={targetCode}
              onChange={(e) => setTargetCode(e.target.value)}
              placeholder="Enter pad code (e.g. 1212, notes, work/todo)"
              className="w-full bg-transparent border-none outline-none text-sm text-white placeholder-white/30 font-mono"
            />
          </div>

          <div className="flex items-center gap-2">
            <button
              type="submit"
              disabled={!sanitize(targetCode)}
              className="flex-1 glow-btn py-2.5 rounded-xl text-white text-xs font-bold uppercase tracking-wider flex items-center justify-center gap-1.5 disabled:opacity-40 cursor-pointer transition"
            >
              <span>Go to Pad</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              onClick={handleRandomPad}
              className="px-3.5 py-2.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-[#D7E2EA] hover:text-white text-xs font-medium flex items-center gap-1.5 transition cursor-pointer"
              title="Open a random new 4-digit pad"
            >
              <Shuffle className="w-3.5 h-3.5 text-purple-400" />
              <span>Random</span>
            </button>
          </div>
        </form>

        {recentCodes.length > 0 && (
          <div className="mt-5 pt-4 border-t border-white/10">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-[#646973] mb-2 flex items-center gap-1.5">
              <Clock className="w-3 h-3" /> Recent Pads
            </p>
            <div className="flex flex-wrap gap-1.5">
              {recentCodes.map((rc) => (
                <button
                  key={rc}
                  type="button"
                  onClick={() => {
                    onClose();
                    onJump(rc);
                  }}
                  className="px-2.5 py-1 rounded-xl bg-purple-950/50 hover:bg-purple-800/60 border border-purple-500/25 text-purple-200 font-mono text-xs transition cursor-pointer"
                >
                  #{rc}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
