export interface PartyCounterConfig {
  enabled: boolean;
  announceJoins: boolean;
  announceLeaves: boolean;
  /** How long joins/leaves are collected before one line is printed. */
  delayMs: number;
}

export interface PartyConfig {
  enabled: boolean;
  /** Announces when a group of players enters or leaves the game together. */
  counter: PartyCounterConfig;
  /** Looks the inviter up and prints their BedWars stats on a party invite. */
  inviteStats: boolean;
  /** Lets /accept take the last party invite without typing the name. */
  acceptCommand: boolean;
}
