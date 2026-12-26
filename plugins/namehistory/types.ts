/** One past (or current) name, oldest first as the API returns them. */
export interface NameHistoryEntry {
  name: string;
  /** When the account changed *to* this name. Null for the original name. */
  changedToAt: string | null;
}

export type NameHistoryErrorKind = 'network' | 'rate-limited' | 'unavailable';

export interface NameHistoryConfig {
  /** How many names one lookup prints, counting the original. */
  historyAmount: number;
  cacheTtlMs: number;
}
