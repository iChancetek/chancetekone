'use client';

import React from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';
import { clearDecodedScratchCache } from '@/lib/djchancemix/scratch/scratchAudioEngine';
import { getSharedDJMixerEngine } from '@/lib/djchancemix/dualDeckEngine';

interface State {
  hasError: boolean;
  errorMessage: string;
}

/**
 * Dedicated stability boundary around DJChanceMix so a mobile orientation quirk,
 * browser WebAudio interruption, or DOM exception can NEVER white-screen the app.
 */
export class DJChanceMixErrorBoundary extends React.Component<
  { children: React.ReactNode },
  State
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      errorMessage: error?.message || 'Unexpected playback or display error.',
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error('[DJChanceMix ErrorBoundary] Recovered from runtime error:', error, info);
    try {
      clearDecodedScratchCache();
      getSharedDJMixerEngine().pauseAll();
    } catch {}
  }

  private handleRecover = () => {
    try {
      clearDecodedScratchCache();
    } catch {}
    this.setState({ hasError: false, errorMessage: '' });
  };

  render() {
    if (this.state.hasError) {
      return (
        <div className="my-10 mx-auto max-w-lg rounded-3xl p-8 bg-[#120b22] border border-brand-gold/40 text-center space-y-4 shadow-2xl">
          <div className="w-12 h-12 rounded-2xl bg-brand-gold/15 border border-brand-gold/40 text-brand-gold mx-auto flex items-center justify-center">
            <AlertTriangle className="w-6 h-6" />
          </div>
          <h2 className="text-lg font-black text-white">DJChanceMix Safe Recovery</h2>
          <p className="text-xs text-neutral-300 leading-relaxed">
            Your browser interrupted the audio or screen layout session. Memory has been cleared cleanly so you can jump right back into your mix.
          </p>
          <button
            type="button"
            onClick={this.handleRecover}
            className="inline-flex items-center gap-2 px-6 py-2.5 rounded-full bg-gradient-to-r from-brand-gold to-amber-500 text-black text-xs font-black uppercase tracking-wider shadow-lg hover:scale-105 transition-transform cursor-pointer"
          >
            <RotateCcw className="w-4 h-4" />
            <span>Reload DJChanceMix Studio</span>
          </button>
        </div>
      );
    }

    return this.props.children;
  }
}

