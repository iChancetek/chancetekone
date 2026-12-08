'use client';

/**
 * ChanceTEK One — Global Slide-Over AI Voice Copilot Drawer
 * Accessible from any page on desktop and mobile without interrupting music playback.
 */

import React from 'react';
import { useVoiceCopilot } from '@/lib/voiceCopilot/VoiceCopilotContext';
import { VoiceCopilotConsole } from '@/components/voice-copilot/VoiceCopilotConsole';

export const VoiceCopilotDrawer: React.FC = () => {
  const { isDrawerOpen, closeDrawer } = useVoiceCopilot();

  if (!isDrawerOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/70 backdrop-blur-sm animate-in fade-in duration-150"
      onClick={(e) => {
        if (e.target === e.currentTarget) closeDrawer();
      }}
    >
      <aside
        role="dialog"
        aria-label="ChanceTEK One AI Voice Copilot"
        className="w-full sm:w-[460px] md:w-[500px] h-full border-l border-white/[0.12] shadow-[-20px_0_80px_rgba(0,0,0,0.85)] overflow-hidden"
      >
        <VoiceCopilotConsole mode="drawer" onCloseDrawer={closeDrawer} />
      </aside>
    </div>
  );
};

