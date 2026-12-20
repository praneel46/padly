import React, { useState, useEffect } from 'react';
import { CheckCircle2, AlertCircle, Info, X } from 'lucide-react';

export interface ToastItem {
  id: string;
  type: 'success' | 'error' | 'info';
  message: string;
  durationMs: number;
}

type ToastListener = (toast: ToastItem) => void;
const listeners = new Set<ToastListener>();

export const showToast = (type: 'success' | 'error' | 'info', message: string, durationMs: number = 3000) => {
  const item: ToastItem = {
    id: `${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
    type,
    message,
    durationMs,
  };
  listeners.forEach(fn => fn(item));

  if (durationMs > 0) {
    setTimeout(() => {
      dismissToast(item.id);
    }, durationMs);
  }
};

type DismissListener = (id: string) => void;
const dismissListeners = new Set<DismissListener>();

export const dismissToast = (id: string) => {
  dismissListeners.forEach(fn => fn(id));
};

export const ToastContainer: React.FC = () => {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  useEffect(() => {
    const handleAdd = (toast: ToastItem) => {
      setToasts(prev => [...prev.slice(-3), toast]);
    };
    const handleDismiss = (id: string) => {
      setToasts(prev => prev.filter(t => t.id !== id));
    };

    listeners.add(handleAdd);
    dismissListeners.add(handleDismiss);

    return () => {
      listeners.delete(handleAdd);
      dismissListeners.delete(handleDismiss);
    };
  }, []);

  if (toasts.length === 0) return null;

  return (
    <div
      aria-live="polite"
      aria-atomic="true"
      className="fixed bottom-20 sm:bottom-5 left-3 right-20 sm:right-auto sm:left-5 z-[100] flex flex-col gap-2.5 max-w-xs sm:max-w-sm w-auto pointer-events-none"
    >
      {toasts.map(toast => {
        const isSuccess = toast.type === 'success';
        const isError = toast.type === 'error';

        return (
          <div
            key={toast.id}
            className={`toast-enter pointer-events-auto relative overflow-hidden flex items-center justify-between gap-3 px-4 py-3 rounded-2xl shadow-2xl backdrop-blur-xl border ${
              isSuccess
                ? 'bg-[#0e1b14]/95 border-emerald-500/50 text-emerald-100 shadow-[0_8px_30px_rgba(16,185,129,0.22)]'
                : isError
                ? 'bg-[#241013]/95 border-rose-500/50 text-rose-100 shadow-[0_8px_30px_rgba(244,63,94,0.22)]'
                : 'bg-[#171226]/95 border-purple-500/50 text-purple-100 shadow-[0_8px_30px_rgba(168,85,247,0.22)]'
            }`}
          >
            <div className="flex items-center gap-2.5 text-xs font-semibold tracking-wide">
              <span className="toast-icon-pop flex items-center justify-center shrink-0">
                {isSuccess && <CheckCircle2 className="w-4 h-4 text-emerald-400" />}
                {isError && <AlertCircle className="w-4 h-4 text-rose-400" />}
                {!isSuccess && !isError && <Info className="w-4 h-4 text-purple-400" />}
              </span>
              <span>{toast.message}</span>
            </div>
            <button
              onClick={() => dismissToast(toast.id)}
              className="p-1 rounded-lg hover:bg-white/10 text-white/50 hover:text-white transition cursor-pointer shrink-0"
              aria-label="Dismiss notification"
            >
              <X className="w-3.5 h-3.5" />
            </button>

            {/* Animated auto-dismiss progress bar */}
            {toast.durationMs > 0 && (
              <div
                className={`toast-progress-bar absolute bottom-0 left-0 right-0 h-[2px] ${
                  isSuccess
                    ? 'bg-gradient-to-r from-emerald-400 to-teal-300'
                    : isError
                    ? 'bg-gradient-to-r from-rose-500 to-orange-400'
                    : 'bg-gradient-to-r from-purple-500 to-pink-400'
                }`}
                style={{ animationDuration: `${toast.durationMs}ms` }}
              />
            )}
          </div>
        );
      })}
    </div>
  );
};
