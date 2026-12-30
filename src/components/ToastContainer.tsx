import React from 'react';
import { Info, CheckCircle2, AlertTriangle, XCircle, X } from 'lucide-react';
import { useAudioStore } from '../store/useAudioStore';
import type { ToastMessage } from '../types/audio';

const TOAST_STYLES: Record<
  ToastMessage['type'],
  { container: string; iconClass: string; Icon: React.ComponentType<{ className?: string }> }
> = {
  info: {
    container: 'bg-white border-blue-200 text-blue-900',
    iconClass: 'text-blue-500',
    Icon: Info,
  },
  success: {
    container: 'bg-white border-emerald-200 text-emerald-900',
    iconClass: 'text-emerald-500',
    Icon: CheckCircle2,
  },
  warning: {
    container: 'bg-white border-amber-200 text-amber-900',
    iconClass: 'text-amber-500',
    Icon: AlertTriangle,
  },
  error: {
    container: 'bg-white border-red-200 text-red-900',
    iconClass: 'text-red-500',
    Icon: XCircle,
  },
};

export const ToastContainer: React.FC = () => {
  const toasts = useAudioStore((state) => state.toasts);
  const removeToast = useAudioStore((state) => state.removeToast);

  if (toasts.length === 0) return null;

  return (
    <div
      aria-live="polite"
      aria-atomic="false"
      className="fixed top-3 right-3 left-3 sm:left-auto sm:w-96 z-[1200] flex flex-col gap-2 pointer-events-none safe-top"
    >
      {toasts.map((toast) => {
        const { container, iconClass, Icon } = TOAST_STYLES[toast.type];
        return (
          <div
            key={toast.id}
            role={toast.type === 'error' ? 'alert' : 'status'}
            className={`pointer-events-auto flex items-start gap-3 px-4 py-3 rounded-xl border shadow-lg backdrop-blur-sm animate-toast-in ${container}`}
          >
            <Icon className={`w-5 h-5 shrink-0 mt-0.5 ${iconClass}`} />
            <p className="flex-1 text-sm font-medium leading-snug break-words">{toast.message}</p>
            <button
              type="button"
              onClick={() => removeToast(toast.id)}
              aria-label="關閉通知"
              className="shrink-0 p-1 -m-1 rounded-md text-gray-400 hover:text-gray-700 hover:bg-gray-100 transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        );
      })}
    </div>
  );
};
