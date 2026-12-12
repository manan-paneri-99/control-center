export interface SourceEvent {
  sourceId: string;
  kind: string;
  occurredAt: Date;
  payload: unknown;
  /** Skip the event when the latest stored event whose payload `id` is `entity` has `contentHash` equal to `hash`. */
  dedupeKey?: { entity: string; hash: string };
}

export interface SyncResult {
  events: SourceEvent[];
  nextCursor: string;
}

export interface WatchRenewal {
  expiresAt: Date;
}

export interface Source {
  id: string;
  sync(cursor: string | undefined): Promise<SyncResult>;
  renewWatch?(): Promise<WatchRenewal>;
  describe(payload: unknown): string[];
}
