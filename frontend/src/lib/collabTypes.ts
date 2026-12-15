import type { AuthorStamp, ValidationResult } from './types';

export interface EditableScope {
  id: string;
  policy: 'lianju_turn' | string;
  startIndex: number;
  endIndex: number;
  ownerId: string | null;
  lockedAt: number;
  expiresAt: number | null;
}

export interface PresenceUser extends AuthorStamp {
  isHost: boolean;
}

export interface RoomDocSnapshot {
  roomId: string;
  status: 'active' | 'archived';
  hostParticipantId: string;
  createdDate: string;
  title: string;
  ruleName: '五排' | '七排';
  rhymeBookName: string;
  charCount: number;
  poemChars: string[];
  charAuthors: (string | null)[];
  authorProfiles: Record<string, AuthorStamp>;
  candidatesMap: Record<string, string[]>;
  punctOverrides: Record<string, string>;
  auxMarks: Record<string, string[]>;
  metadata: {
    date: string;
    dateFormat: 'Gregorian' | 'Lunar';
    preface?: string;
    footnote?: string;
    author?: string;
  };
  validation: ValidationResult | null;
}

export type CollabOpPayload =
  | { kind: 'set_char'; index: number; char: string }
  | { kind: 'paste_chars'; startIndex: number; text: string; autoExpand?: boolean; skipPunct?: boolean }
  | { kind: 'add_couplet' }
  | { kind: 'remove_couplet' }
  | { kind: 'add_candidate'; index: number; char: string }
  | { kind: 'remove_candidate'; index: number; char: string }
  | { kind: 'replace_candidate'; index: number; char: string }
  | { kind: 'set_punct'; index: number; punct: string | null }
  | { kind: 'toggle_aux'; index: number; mark: string }
  | { kind: 'update_meta'; field: 'preface' | 'footnote'; value: string }
  | { kind: 'set_rhyme_book'; book: string }
  | { kind: 'archive' };

export type SyncStatus = 'idle' | 'connecting' | 'synced' | 'syncing' | 'reconnecting' | 'disconnected';

export interface ArchivedRoomRecord {
  room_id: string;
  title: string;
  rule_name: '五排' | '七排';
  created_date: string;
  archived_at: number | null;
  snapshot: RoomDocSnapshot;
}

export interface HostedRoomBrief {
  room_id: string;
  title: string;
  rule_name: '五排' | '七排';
  created_date: string;
  created_at: number;
  updated_at: number;
  online_count: number;
}

export interface JoinedRoomMeta {
  roomId: string;
  title: string;
  joinedAt: number;
  claimed?: boolean;
}
