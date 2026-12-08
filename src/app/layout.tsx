import type { Metadata, Viewport } from 'next';
import './globals.css';
import { AuthProvider } from '@/lib/auth/AuthContext';
import { PlayerProvider } from '@/lib/player/PlayerContext';
import { CartProvider } from '@/lib/commerce/CartContext';
import { AIProvider } from '@/lib/ai/AIContext';
import { VoiceCopilotProvider } from '@/lib/voiceCopilot/VoiceCopilotContext';
import { PWAProvider } from '@/lib/pwa/PWAContext';
import { ThemeProvider } from '@/lib/theme/ThemeContext';
import { AppShellClient } from './AppShellClient';
import { CatalogSyncBootstrap } from '@/components/catalog/CatalogSyncBootstrap';

export const viewport: Viewport = {
  themeColor: [
    { media: '(prefers-color-scheme: dark)', color: '#050509' },
    { media: '(prefers-color-scheme: light)', color: '#f2f2f7' },
  ],
  width: 'device-width',
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  viewportFit: 'cover',
  interactiveWidget: 'resizes-content',
};

export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_APP_URL || 'https://chancetekone.us'),
  applicationName: 'ChanceTEK One',
  title: {
    default: 'ChanceTEK One — The Algorithm of Timeless Music',
    template: '%s · ChanceTEK One',
  },
  description:
    'The Algorithm of Timeless Music. Experience next-generation music, 4K videos, audiobooks, podcasts, exclusive vinyl merch, and ChanceTEK One curation.',
  keywords: [
    'ChanceTEK One',
    'The Algorithm of Timeless Music',
    'Music Streaming',
    '4K Videos',
    'Audiobooks',
    'Podcasts',
    'AI Radio',
    'Independent Artists',
  ],
  icons: {
    icon: '/images/chancetekone_icon.png?v=2',
    shortcut: '/images/chancetekone_icon.png?v=2',
    apple: '/images/chancetekone_icon.png?v=2',
  },
  openGraph: {
    title: 'ChanceTEK One — The Algorithm of Timeless Music',
    description:
      'The Algorithm of Timeless Music. Experience next-generation music, 4K videos, audiobooks, podcasts, exclusive vinyl merch, and ChanceTEK One curation.',
    siteName: 'ChanceTEK One',
    url: 'https://chancetekone.us',
    type: 'website',
    images: [
      {
        url: '/images/chancetekone_logo.jpg?v=2',
        width: 1200,
        height: 675,
        alt: 'ChanceTEK One — The Algorithm of Timeless Music',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'ChanceTEK One — The Algorithm of Timeless Music',
    description:
      'The Algorithm of Timeless Music. Experience next-generation music, 4K videos, audiobooks, podcasts, exclusive vinyl merch, and ChanceTEK One curation.',
    images: ['/images/chancetekone_logo.jpg?v=2'],
  },
  manifest: '/manifest.webmanifest',
  appleWebApp: {
    capable: true,
    statusBarStyle: 'black-translucent',
    title: 'ChanceTEK One',
  },
  formatDetection: {
    telephone: false,
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark" suppressHydrationWarning>
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500;600;700&family=Outfit:wght@500;600;700;800;900&family=Plus+Jakarta+Sans:wght@400;500;600;700;800&display=swap"
          rel="stylesheet"
        />
      </head>
      <body
        suppressHydrationWarning
        className="bg-[#050509] text-neutral-100 min-h-screen antialiased selection:bg-brand-purple/80 selection:text-white"
      >
        <ThemeProvider>
          <PWAProvider>
            <AuthProvider>
              <CatalogSyncBootstrap />
              <PlayerProvider>
                <CartProvider>
                  <AIProvider>
                    <VoiceCopilotProvider>
                      <AppShellClient>{children}</AppShellClient>
                    </VoiceCopilotProvider>
                  </AIProvider>
                </CartProvider>
              </PlayerProvider>
            </AuthProvider>
          </PWAProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
