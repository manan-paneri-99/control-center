export interface SourceEvent {
  sourceId: string;
  kind: string;
  occurredAt: Date;
  payload: unknown;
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
