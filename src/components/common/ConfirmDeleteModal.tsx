'use client';

import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, RotateCcw, Trash2, X } from 'lucide-react';

interface ConfirmDeleteModalProps {
  isOpen: boolean;
  title: string;
  itemName?: string;
  description?: string;
  /** True when the item is archived into the user's 30-day Account Recovery Vault (default: true). */
  recoverableFor30Days?: boolean;
  confirmLabel?: string;
  onConfirm: () => void;
  onCancel: () => void;
}

export const ConfirmDeleteModal: React.FC<ConfirmDeleteModalProps> = ({
  isOpen,
  title,
  itemName,
  description,
  recoverableFor30Days = true,
  confirmLabel,
  onConfirm,
  onCancel,
}) => {
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onCancel]);

  if (!isOpen || !mounted) return null;

  return createPortal(
    <div
      onClick={(e) => {
        e.stopPropagation();
        if (e.target === e.currentTarget) onCancel();
      }}
      className="fixed inset-0 z-[10050] flex items-center justify-center p-4 bg-black/80 backdrop-blur-md animate-in fade-in duration-150"
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-delete-title"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-3xl p-6 bg-[#100b1d] border border-red-500/40 shadow-[0_24px_80px_rgba(0,0,0,0.85)] space-y-4"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-2xl bg-red-500/15 border border-red-500/40 flex items-center justify-center text-red-400 shrink-0">
              <AlertTriangle className="w-5 h-5" />
            </div>
            <div>
              <h3 id="confirm-delete-title" className="text-base font-black text-white">
                {title}
              </h3>
              {itemName && (
                <p className="text-xs font-bold text-brand-gold truncate max-w-[260px] mt-0.5">
                  &ldquo;{itemName}&rdquo;
                </p>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={onCancel}
            className="p-1.5 rounded-full bg-white/5 hover:bg-white/15 text-neutral-400 hover:text-white cursor-pointer"
            aria-label="Cancel deletion"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <p className="text-xs text-neutral-300 leading-relaxed">
          {description ||
            `Are you sure you want to delete ${itemName ? `"${itemName}"` : 'this item'}?`}
        </p>

        {recoverableFor30Days ? (
          <div className="p-3 rounded-2xl bg-emerald-500/10 border border-emerald-400/30 flex items-start gap-2.5 text-[11px] text-emerald-200">
            <RotateCcw className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
            <span>
              <strong>30-Day Account Recovery Protected:</strong> You can restore this deleted item anytime within 30 days from{' '}
              <span className="underline">Library → Recently Deleted</span>.
            </span>
          </div>
        ) : (
          <div className="p-3 rounded-2xl bg-red-500/10 border border-red-500/30 text-[11px] text-red-200">
            This will permanently erase the item from your Recovery Vault and cannot be undone.
          </div>
        )}

        <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-white/10">
          <button
            type="button"
            onClick={onCancel}
            className="px-4 py-2.5 rounded-xl bg-white/5 hover:bg-white/15 border border-white/10 text-xs font-bold text-neutral-200 cursor-pointer transition-colors"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className="px-5 py-2.5 rounded-xl bg-red-600 hover:bg-red-500 text-white text-xs font-black uppercase tracking-wider shadow-lg flex items-center gap-1.5 cursor-pointer transition-all hover:scale-[1.02]"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>{confirmLabel || (recoverableFor30Days ? 'Confirm Delete' : 'Delete Forever')}</span>
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
};

