import React, { useState } from 'react';
import { useOnlineStatus, usePWAInstall } from '../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  variant?: 'header' | 'card';
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({ variant = 'header' }) => {
  const { isInstallable, isInstalled, isIOS, isInIframe, isMedian, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled || isInIframe || isMedian) {
    return null;
  }

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => void install()}
        aria-label="Pasang Aplikasi ke HP"
        className={
          variant === 'card'
            ? 'w-full min-h-[42px] px-gutter-md rounded bg-primary text-on-primary font-label text-label-md inline-flex items-center justify-center gap-1.5 hover:opacity-95 active:scale-[0.98] transition-all'
            : 'inline-flex items-center justify-center gap-1 min-h-[36px] sm:min-h-[40px] px-2.5 sm:px-gutter-md rounded bg-tertiary text-on-tertiary font-label text-label-md hover:opacity-95 active:scale-[0.98] transition-all duration-state-change'
        }
      >
        <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
          install_mobile
        </span>
        <span className={variant === 'card' ? 'inline' : 'hidden sm:inline'}>Pasang Aplikasi</span>
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          aria-label="Pasang di iPhone"
          className={
            variant === 'card'
              ? 'w-full min-h-[42px] px-gutter-md rounded bg-primary text-on-primary font-label text-label-md inline-flex items-center justify-center gap-1.5 hover:opacity-95 active:scale-[0.98] transition-all'
              : 'inline-flex items-center justify-center gap-1 min-h-[36px] sm:min-h-[40px] px-2.5 sm:px-gutter-md rounded bg-tertiary text-on-tertiary font-label text-label-md hover:opacity-95 active:scale-[0.98] transition-all duration-state-change'
          }
        >
          <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
            ios_share
          </span>
          <span className={variant === 'card' ? 'inline' : 'hidden sm:inline'}>Pasang di iPhone</span>
        </button>

        {showIOSGuide && (
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="ios-install-title"
            onClick={() => setShowIOSGuide(false)}
            className="fixed inset-0 z-[80] bg-on-surface/60 flex items-center justify-center p-4"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-sm rounded-lg bg-surface-container-lowest border border-outline-variant p-gutter-lg shadow-2xl flex flex-col gap-gutter-md"
            >
              <div className="flex items-start justify-between gap-2">
                <h3 id="ios-install-title" className="font-headline text-headline-sm text-on-surface">
                  Pasang di iPhone / iPad untuk Notifikasi
                </h3>
                <button
                  type="button"
                  onClick={() => setShowIOSGuide(false)}
                  aria-label="Tutup panduan iPhone"
                  className="w-8 h-8 rounded flex items-center justify-center text-on-surface-variant hover:bg-surface-container"
                >
                  <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                    close
                  </span>
                </button>
              </div>
              <ol className="text-body-sm text-on-surface-variant list-decimal list-inside flex flex-col gap-2 leading-relaxed">
                <li>
                  Ketuk tombol <strong className="text-on-surface">Share (Kotak dengan panah atas)</strong> di bar bawah Safari.
                </li>
                <li>
                  Pilih <strong className="text-on-surface">Tambah ke Layar Utama (Add to Home Screen)</strong> lalu ketuk Tambah.
                </li>
                <li>
                  Buka ikon <strong className="text-on-surface">Eval BRI</strong> dari Layar Utama iPhone, lalu aktifkan pengingat di Settings agar notifikasi masuk seperti WhatsApp.
                </li>
              </ol>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="w-full min-h-[42px] rounded bg-primary text-on-primary font-label text-label-md hover:opacity-95"
              >
                Mengerti
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  if (variant === 'card') {
    return (
      <div className="bg-surface-container border border-outline-variant rounded p-gutter-sm text-body-sm text-on-surface-variant flex items-start gap-2">
        <span className="material-symbols-outlined text-[18px] text-primary shrink-0 mt-0.5" aria-hidden="true">
          more_vert
        </span>
        <span>
          Di Chrome Android: ketuk ikon <strong className="text-on-surface">⋮</strong> di pojok kanan atas browser → pilih{' '}
          <strong className="text-on-surface">Tambahkan ke layar utama / Install aplikasi</strong>.
        </span>
      </div>
    );
  }

  return null;
};

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();
  if (isOnline) return null;

  return (
    <div
      role="status"
      className="fixed bottom-20 left-4 z-50 flex items-center gap-2 rounded-md bg-warning-container border border-warning/40 px-3 py-2 text-body-sm font-medium text-on-warning-container shadow-lg"
    >
      <span className="h-2 w-2 rounded-full bg-warning animate-pulse" aria-hidden="true" />
      <span>Mode Offline — Data panduan &amp; riwayat lokal tetap tersedia.</span>
    </div>
  );
};
