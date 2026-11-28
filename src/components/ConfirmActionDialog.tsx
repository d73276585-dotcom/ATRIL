import { AlertTriangle, CheckCircle2 } from 'lucide-react';
import type { ConfirmDialogState } from '../types/repertoire';

interface ConfirmActionDialogProps {
  dialog: ConfirmDialogState;
  isBusy: boolean;
  onClose: () => void;
}

export function ConfirmActionDialog({
  dialog,
  isBusy,
  onClose,
}: ConfirmActionDialogProps) {
  if (!dialog.isOpen) return null;

  const isDanger = dialog.tone === 'danger';

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/60 backdrop-blur-xs p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-dialog-title"
    >
      <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 shadow-2xl">
        <div className="flex items-start gap-3">
          <div
            className={`mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
              isDanger
                ? 'bg-rose-50 text-rose-600 dark:bg-rose-950/60 dark:text-rose-400'
                : 'bg-blue-50 text-blue-600 dark:bg-blue-950/60 dark:text-blue-400'
            }`}
          >
            {isDanger ? <AlertTriangle className="h-5 w-5" /> : <CheckCircle2 className="h-5 w-5" />}
          </div>
          <div className="min-w-0 flex-1">
            <h2
              id="confirm-dialog-title"
              className="text-base font-bold text-slate-900 dark:text-slate-100"
            >
              {dialog.title}
            </h2>
            <p className="mt-1.5 text-sm leading-relaxed text-slate-600 dark:text-slate-400">
              {dialog.message}
            </p>
          </div>
        </div>

        <div className="mt-6 flex items-center justify-end gap-3">
          <button
            type="button"
            disabled={isBusy}
            onClick={onClose}
            className="min-h-[40px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-4 py-2 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
          >
            Cancelar
          </button>
          <button
            type="button"
            disabled={isBusy}
            onClick={async () => {
              await dialog.onConfirm();
            }}
            className={`min-h-[40px] rounded-xl px-4 py-2 text-xs font-bold text-white transition-colors whitespace-nowrap shrink-0 disabled:opacity-50 shadow ${
              isDanger
                ? 'bg-rose-600 hover:bg-rose-500'
                : 'bg-blue-600 hover:bg-blue-500'
            }`}
          >
            {isBusy ? 'Procesando...' : dialog.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
