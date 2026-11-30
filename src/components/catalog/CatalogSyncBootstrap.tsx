'use client';

import { useEffect } from 'react';
import { useAuth } from '@/lib/auth/AuthContext';
import { CloudCatalogClient } from '@/lib/catalog/CloudCatalogClient';
import { PlaylistService } from '@/lib/playlist/PlaylistService';
import { ReactionService } from '@/lib/social/ReactionService';
import { SocialCommentService } from '@/lib/social/SocialCommentService';

/**
 * CatalogSyncBootstrap connects the active authentication identity
 * to CloudCatalogClient, PlaylistService, ReactionService, and SocialCommentService.
 *
 * It initiates the background real-time sync loops (Firestore meta-doc onSnapshot +
 * revision polling) for BOTH signed-in users AND unauthenticated shared-link visitors
 * so every emoji reaction, comment, playlist, and catalog item is live across devices.
 */
export function CatalogSyncBootstrap() {
  const { profile, user, isAdmin } = useAuth();
  const email = profile?.email || user?.email || null;
  const userId = profile?.id || user?.uid || undefined;

  useEffect(() => {
    CloudCatalogClient.start();
    PlaylistService.startCloudSync();
    ReactionService.startCloudSync();
    SocialCommentService.startCloudSync();
  }, []);

  useEffect(() => {
    CloudCatalogClient.setIdentity(email);
    const identity = {
      userId,
      email: email || undefined,
      isAdmin,
    };
    PlaylistService.setSyncIdentity(identity);
    ReactionService.setSyncIdentity(identity);
    SocialCommentService.setSyncIdentity(identity);
  }, [email, userId, isAdmin]);

  return null;
}
