/**
 * ChanceTEK One — AI Voice Copilot Structured OpenAI Tool Definitions
 *
 * Pure schema definitions (server-safe, zero heavy imports).
 * Covers every Music Discovery, Playback Control, Playlist Management,
 * User Library, Personalization, and Platform Navigation action.
 */

import type { ChatCompletionTool } from 'openai/resources/chat/completions';

export const VOICE_COPILOT_TOOLS: ChatCompletionTool[] = [
  // ── MUSIC DISCOVERY TOOLS ──────────────────────────────────────────────────
  {
    type: 'function',
    function: {
      name: 'search_songs',
      description: 'Search the real ChanceTEK One music catalog for songs by title, artist, genre, BPM range, or independent creator filter.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Song title, artist, album, or keyword' },
          artist: { type: 'string', description: 'Optional specific artist name filter' },
          genre: { type: 'string', description: 'Optional genre filter (e.g. R&B, Neo Soul, Hip-Hop, Jazz, Soul, Breakbeat)' },
          minBpm: { type: 'number', description: 'Optional minimum BPM tempo' },
          maxBpm: { type: 'number', description: 'Optional maximum BPM tempo' },
          independentOnly: { type: 'boolean', description: 'Only return songs from independent artists/creators' },
          limit: { type: 'number', description: 'Maximum tracks to return (1-30)' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_artists',
      description: 'Search real artists and independent creators available in the ChanceTEK One catalog.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Artist name, style, or keyword' },
          genre: { type: 'string', description: 'Genre filter (e.g. Alternative R&B, Neo Soul, Hip-Hop)' },
          independentOnly: { type: 'boolean', description: 'Filter strictly to independent/emerging creators' },
          limit: { type: 'number', description: 'Maximum artists to return (1-20)' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_albums',
      description: 'Search real albums in the ChanceTEK One catalog by title, artist, or genre.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Album title or keyword' },
          artist: { type: 'string', description: 'Artist name filter' },
          genre: { type: 'string', description: 'Genre filter' },
          limit: { type: 'number', description: 'Max albums to return (1-15)' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_genres',
      description: 'List real musical genres currently available in the ChanceTEK One catalog with real track counts.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_music_by_mood',
      description: 'Find real ChanceTEK One tracks matching a mood or listening setting (e.g. relaxing, upbeat, romantic, energetic, workout, study, evening, sunday morning, good beat, not sleepy).',
      parameters: {
        type: 'object',
        properties: {
          mood: { type: 'string', description: 'Mood or atmosphere description' },
          genre: { type: 'string', description: 'Optional genre filter' },
          limit: { type: 'number', description: 'Number of tracks (1-25)' },
        },
        required: ['mood'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_music_by_era',
      description: 'Find real ChanceTEK One tracks from a specific decade or era (e.g. 70s, 80s, 90s, 2000s, old-school, modern, 1980s and 1990s).',
      parameters: {
        type: 'object',
        properties: {
          era: { type: 'string', description: 'Decade, year range, or era label' },
          genre: { type: 'string', description: 'Optional genre filter' },
          limit: { type: 'number', description: 'Number of tracks (1-25)' },
        },
        required: ['era'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_music_by_description',
      description: 'Search the catalog using a rich freeform natural-language musical description combining mood, groove, instrumentation, era, and genre.',
      parameters: {
        type: 'object',
        properties: {
          description: { type: 'string', description: 'Natural language musical description' },
          independentOnly: { type: 'boolean', description: 'Restrict to independent creators' },
          limit: { type: 'number', description: 'Number of tracks (1-25)' },
        },
        required: ['description'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'find_similar_songs',
      description: 'Find real catalog tracks sonically similar to a specific song or the currently playing track (matching genre, BPM, era, and vibe).',
      parameters: {
        type: 'object',
        properties: {
          seedTrackId: { type: 'string', description: 'Track ID to match (defaults to currently playing track if omitted)' },
          seedTitle: { type: 'string', description: 'Optional song title to match' },
          seedArtist: { type: 'string', description: 'Optional artist name to match' },
          limit: { type: 'number', description: 'Number of similar tracks (1-20)' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'recommend_music',
      description: 'Recommend real catalog music personalized to the user’s listening history, favorites, followed artists, or unheard discoveries.',
      parameters: {
        type: 'object',
        properties: {
          mood: { type: 'string', description: 'Optional desired mood' },
          genre: { type: 'string', description: 'Optional desired genre' },
          unheardOnly: { type: 'boolean', description: 'Exclude recently played tracks to discover something fresh' },
          independentOnly: { type: 'boolean', description: 'Focus on independent artists and creators' },
          limit: { type: 'number', description: 'Number of recommendations (1-20)' },
        },
      },
    },
  },

  // ── PLAYBACK CONTROL TOOLS ─────────────────────────────────────────────────
  {
    type: 'function',
    function: {
      name: 'play_song',
      description: 'Start playing a specific real track (and optionally queue follow-up tracks) in the ChanceTEK One player. Never call with a fabricated track ID.',
      parameters: {
        type: 'object',
        properties: {
          trackId: { type: 'string', description: 'Real catalog track ID to play' },
          query: { type: 'string', description: 'Optional song/artist lookup if trackId is not yet known' },
          queueTrackIds: {
            type: 'array',
            items: { type: 'string' },
            description: 'Optional list of real catalog track IDs to queue immediately after this track',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'play_album',
      description: 'Play a full album from the real ChanceTEK One catalog.',
      parameters: {
        type: 'object',
        properties: {
          albumId: { type: 'string', description: 'Album ID' },
          albumTitle: { type: 'string', description: 'Album title' },
          artistName: { type: 'string', description: 'Optional artist name to disambiguate' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'play_playlist',
      description: 'Start playing a saved, generated, or public ChanceTEK One playlist.',
      parameters: {
        type: 'object',
        properties: {
          playlistId: { type: 'string', description: 'Playlist ID' },
          playlistName: { type: 'string', description: 'Playlist name lookup if ID not provided' },
          shuffle: { type: 'boolean', description: 'Whether to shuffle playback' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'pause_playback',
      description: 'Pause the currently playing audio track.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'resume_playback',
      description: 'Resume paused audio playback.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'skip_track',
      description: 'Skip ahead to the next track in the queue or catalog.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'previous_track',
      description: 'Return to the previous track or restart the current track.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'add_to_queue',
      description: 'Add one or more real catalog tracks to the upcoming playback queue.',
      parameters: {
        type: 'object',
        properties: {
          trackIds: { type: 'array', items: { type: 'string' }, description: 'Real catalog track IDs to append to the queue' },
          query: { type: 'string', description: 'Optional song/mood search if trackIds not supplied' },
          limit: { type: 'number', description: 'Max tracks to queue when searching (default 3)' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'remove_from_queue',
      description: 'Remove a track from the playback queue (by index, trackId, or removing the last added song).',
      parameters: {
        type: 'object',
        properties: {
          index: { type: 'number', description: 'Zero-based queue index' },
          trackId: { type: 'string', description: 'Track ID in the queue' },
          removeLast: { type: 'boolean', description: 'Set true for "remove that last song"' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'clear_queue',
      description: 'Clear all upcoming songs from the playback queue.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'repeat_track',
      description: 'Enable or disable repeating the current track (repeat one).',
      parameters: {
        type: 'object',
        properties: {
          enabled: { type: 'boolean', description: 'True to repeat current track, false to turn repeat off' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'repeat_playlist',
      description: 'Enable or disable repeating the entire playlist/queue (repeat all).',
      parameters: {
        type: 'object',
        properties: {
          enabled: { type: 'boolean', description: 'True to repeat playlist/queue, false to turn repeat off' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'shuffle_playlist',
      description: 'Enable or toggle shuffle mode for the current playlist or queue.',
      parameters: {
        type: 'object',
        properties: {
          enabled: { type: 'boolean', description: 'True to shuffle, false for sequential order' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'adjust_volume',
      description: 'Adjust the ChanceTEK One player volume (either an absolute percentage 0-100 or a relative step like +15 / -15).',
      parameters: {
        type: 'object',
        properties: {
          levelPercent: { type: 'number', description: 'Target volume percentage (0 to 100)' },
          deltaPercent: { type: 'number', description: 'Relative volume change (e.g. +15 for louder, -15 for quieter)' },
          mute: { type: 'boolean', description: 'Set true to mute volume to 0' },
        },
      },
    },
  },

  // ── PLAYLIST INTELLIGENCE & MANAGEMENT TOOLS ───────────────────────────────
  {
    type: 'function',
    function: {
      name: 'generate_playlist',
      description: 'Intelligently generate, sequence, deduplicate, and save a complete playlist from a conversational request (mood, genres, era, target song count, target duration in minutes, multi-section journey, or independent artists).',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Creative playlist title' },
          description: { type: 'string', description: 'Natural description of the requested vibe/theme' },
          genres: { type: 'array', items: { type: 'string' }, description: 'Requested genres' },
          mood: { type: 'string', description: 'Requested mood/energy (e.g. relaxing, upbeat, relaxing but not sleepy, road trip, summer party)' },
          era: { type: 'string', description: 'Requested decade/era (e.g. 1980s and 1990s, 90s, classic soul)' },
          targetCount: { type: 'number', description: 'Desired number of songs (e.g. 25, 40)' },
          targetDurationMinutes: { type: 'number', description: 'Desired approximate length in minutes (e.g. 120 for two hours)' },
          independentOnly: { type: 'boolean', description: 'Feature only independent artists/creators' },
          excludeRecentlyPlayed: { type: 'boolean', description: 'Avoid tracks the listener already played recently' },
          seedArtists: { type: 'array', items: { type: 'string' }, description: 'Reference artists to inspire selection' },
          sections: {
            type: 'array',
            description: 'Optional ordered narrative sections (e.g. old-school hip-hop -> modern R&B -> smooth jazz)',
            items: {
              type: 'object',
              properties: {
                label: { type: 'string' },
                genres: { type: 'array', items: { type: 'string' } },
                mood: { type: 'string' },
                era: { type: 'string' },
                weight: { type: 'number' },
              },
              required: ['label'],
            },
          },
          visibility: { type: 'string', enum: ['private', 'public', 'unlisted'], description: 'Playlist visibility (defaults to private)' },
          startPlaying: { type: 'boolean', description: 'Immediately start playing the newly generated playlist if requested' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'create_playlist',
      description: 'Create an explicit playlist with a specific name and optional track IDs, saving it to the authenticated user account.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Playlist name' },
          description: { type: 'string', description: 'Playlist description' },
          trackIds: { type: 'array', items: { type: 'string' }, description: 'Optional list of real catalog track IDs to include' },
          fromCurrentQueue: { type: 'boolean', description: 'If true, save the current playing track + queue as this playlist ("Save this as my evening playlist")' },
          visibility: { type: 'string', enum: ['private', 'public', 'unlisted'] },
        },
        required: ['name'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'add_song_to_playlist',
      description: 'Add one or more real catalog tracks to an existing playlist owned by the user.',
      parameters: {
        type: 'object',
        properties: {
          playlistId: { type: 'string', description: 'Target playlist ID' },
          playlistName: { type: 'string', description: 'Target playlist name if ID not known' },
          trackIds: { type: 'array', items: { type: 'string' }, description: 'Real catalog track IDs to add' },
          query: { type: 'string', description: 'Optional track search query if trackIds not provided' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'remove_song_from_playlist',
      description: 'Remove a track (or the last added track) from an existing playlist owned by the user.',
      parameters: {
        type: 'object',
        properties: {
          playlistId: { type: 'string', description: 'Playlist ID' },
          playlistName: { type: 'string', description: 'Playlist name if ID not known' },
          trackId: { type: 'string', description: 'Track ID to remove' },
          trackTitle: { type: 'string', description: 'Song title to remove' },
          removeLast: { type: 'boolean', description: 'True to remove the last song in the playlist' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'reorder_playlist',
      description: 'Reorder tracks in an existing playlist owned by the user (move an index, sort by BPM, or reverse).',
      parameters: {
        type: 'object',
        properties: {
          playlistId: { type: 'string', description: 'Playlist ID' },
          fromIndex: { type: 'number', description: 'Zero-based current index' },
          toIndex: { type: 'number', description: 'Zero-based destination index' },
          sortBy: { type: 'string', enum: ['bpm_asc', 'bpm_desc', 'reverse'], description: 'Optional automated reordering strategy' },
        },
        required: ['playlistId'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'rename_playlist',
      description: 'Rename an existing playlist owned by the user.',
      parameters: {
        type: 'object',
        properties: {
          playlistId: { type: 'string', description: 'Playlist ID' },
          currentName: { type: 'string', description: 'Current playlist name if ID not known' },
          newName: { type: 'string', description: 'New playlist title' },
        },
        required: ['newName'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'save_playlist',
      description: 'Save the current session queue/playing experience or a generated playlist permanently to the user account.',
      parameters: {
        type: 'object',
        properties: {
          playlistId: { type: 'string', description: 'Existing playlist ID to confirm saved' },
          name: { type: 'string', description: 'Name to save the current listening session / queue as' },
          visibility: { type: 'string', enum: ['private', 'public', 'unlisted'] },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'retrieve_playlist',
      description: 'Retrieve full metadata and tracklist for a specific playlist accessible to the user.',
      parameters: {
        type: 'object',
        properties: {
          playlistId: { type: 'string', description: 'Playlist ID' },
          playlistName: { type: 'string', description: 'Playlist name lookup' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'delete_playlist',
      description: 'Delete a saved playlist owned by the user. Consequential action: requires explicit human confirmation before permanently deleting.',
      parameters: {
        type: 'object',
        properties: {
          playlistId: { type: 'string', description: 'Playlist ID to delete' },
          playlistName: { type: 'string', description: 'Playlist name if ID not provided' },
        },
      },
    },
  },

  // ── USER MUSIC LIBRARY & PERSONALIZATION TOOLS ─────────────────────────────
  {
    type: 'function',
    function: {
      name: 'retrieve_favorites',
      description: 'Retrieve the authenticated user’s liked songs, favorite albums, and favorite artists.',
      parameters: {
        type: 'object',
        properties: {
          category: { type: 'string', enum: ['all', 'music', 'artists', 'albums', 'playlists'] },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'retrieve_recently_played',
      description: 'Retrieve the user’s recently played tracks from permitted listening history.',
      parameters: {
        type: 'object',
        properties: {
          limit: { type: 'number', description: 'Max recent tracks to return (1-25)' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'retrieve_saved_playlists',
      description: 'Retrieve all playlists owned by or visible to the user on ChanceTEK One.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Optional filter by playlist name' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'retrieve_followed_artists',
      description: 'Retrieve artists and independent creators followed or favorited by the user.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'retrieve_listening_history',
      description: 'Analyze the user’s permitted listening history to extract top genres, artists, BPM patterns, and recent sessions.',
      parameters: {
        type: 'object',
        properties: {
          timeframe: { type: 'string', description: 'Optional timeframe hint (e.g. yesterday, this week, recent)' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'update_listening_preferences',
      description: 'Update user-permitted long-term musical preferences (favorite genres, artists, vibes, explicit preference note).',
      parameters: {
        type: 'object',
        properties: {
          genres: { type: 'array', items: { type: 'string' } },
          artists: { type: 'array', items: { type: 'string' } },
          vibes: { type: 'array', items: { type: 'string' } },
          note: { type: 'string', description: 'Short preference note to remember if user permits long-term memory' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'navigate_platform',
      description: 'Navigate the user to an existing ChanceTEK One section when explicitly asked (e.g. /music, /playlists, /radio, /artists, /albums, /library, /djchancemix, /videos, /audiobooks).',
      parameters: {
        type: 'object',
        properties: {
          destination: {
            type: 'string',
            enum: [
              '/music',
              '/playlists',
              '/radio',
              '/artists',
              '/albums',
              '/library',
              '/djchancemix',
              '/videos',
              '/audiobooks',
              '/producers',
              '/search',
            ],
            description: 'Safe internal ChanceTEK One route',
          },
          reason: { type: 'string', description: 'Short human-readable explanation' },
        },
        required: ['destination'],
      },
    },
  },
];

