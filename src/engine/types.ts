export type FlavorId =
  | 'glacier'
  | 'punch'
  | 'lime'
  | 'orange'
  | 'grape'
  | 'berry'
  | 'mango'
  | 'pink'
  | 'mint'
  | 'emerald';

export interface FlavorDef {
  id: FlavorId;
  name: string;
  primary: string;
  deep: string;
  glow: string;
  foam: string;
  cap: string;
}

export const FLAVORS: Record<FlavorId, FlavorDef> = {
  glacier: {
    id: 'glacier',
    name: 'Glacier Freeze',
    primary: '#00d2ff',
    deep: '#0077b6',
    glow: 'rgba(0, 210, 255, 0.45)',
    foam: '#a8f0ff',
    cap: '#0ea5e9',
  },
  punch: {
    id: 'punch',
    name: 'Fruit Punch',
    primary: '#ff2e55',
    deep: '#9f0d2b',
    glow: 'rgba(255, 46, 85, 0.45)',
    foam: '#ff9eb1',
    cap: '#e11d48',
  },
  lime: {
    id: 'lime',
    name: 'Lemon-Lime',
    primary: '#b8f500',
    deep: '#5c8f00',
    glow: 'rgba(184, 245, 0, 0.42)',
    foam: '#e6ff8a',
    cap: '#84cc16',
  },
  orange: {
    id: 'orange',
    name: 'Orange Burst',
    primary: '#ff7b00',
    deep: '#b54500',
    glow: 'rgba(255, 123, 0, 0.45)',
    foam: '#ffc580',
    cap: '#f97316',
  },
  grape: {
    id: 'grape',
    name: 'Fierce Grape',
    primary: '#a855f7',
    deep: '#6b21a8',
    glow: 'rgba(168, 85, 247, 0.45)',
    foam: '#e2c2ff',
    cap: '#9333ea',
  },
  berry: {
    id: 'berry',
    name: 'Arctic Berry',
    primary: '#3b82f6',
    deep: '#1d4ed8',
    glow: 'rgba(59, 130, 246, 0.45)',
    foam: '#a8c8ff',
    cap: '#2563eb',
  },
  mango: {
    id: 'mango',
    name: 'Solar Mango',
    primary: '#facc15',
    deep: '#a16207',
    glow: 'rgba(250, 204, 21, 0.44)',
    foam: '#fef08a',
    cap: '#eab308',
  },
  pink: {
    id: 'pink',
    name: 'Pink Melon',
    primary: '#f472b6',
    deep: '#be185d',
    glow: 'rgba(244, 114, 182, 0.44)',
    foam: '#fbcfe8',
    cap: '#ec4899',
  },
  mint: {
    id: 'mint',
    name: 'Cool Mint',
    primary: '#2dd4bf',
    deep: '#0f766e',
    glow: 'rgba(45, 212, 191, 0.44)',
    foam: '#99f6e4',
    cap: '#14b8a6',
  },
  emerald: {
    id: 'emerald',
    name: 'Emerald Rush',
    primary: '#22c55e',
    deep: '#15803d',
    glow: 'rgba(34, 197, 94, 0.44)',
    foam: '#bbf7d0',
    cap: '#16a34a',
  },
};

export const FLAVOR_LIST: FlavorDef[] = Object.values(FLAVORS);

export type GameMode = 'ai' | 'local' | 'online' | 'race' | 'elimination';
export type BottleVisibility = 'hidden' | 'visible';
export type AIDifficulty = 'rookie' | 'tactician' | 'shark';
export type PlayerSlot = 'p1' | 'p2';

export type RoundOutcome =
  | 'p1'
  | 'p2'
  | 'tie_push'
  | 'zero_standoff';

export type MatchWinner = 'p1' | 'p2' | 'draw' | null;

export interface RoundRecord {
  roundNumber: number;
  p1Pour: number; // tenths of mL
  p2Pour: number; // tenths of mL
  p1RemainingAfter: number;
  p2RemainingAfter: number;
  outcome: RoundOutcome;
  isCloseCall: boolean;
  isSuddenDeath: boolean;
  marginTenths: number;
  scoreAfter: { p1: number; p2: number };
}

export interface MatchState {
  matchId: string;
  mode: GameMode;
  visibility: BottleVisibility;
  aiDifficulty: AIDifficulty;
  p1Name: string;
  p2Name: string;
  p1Flavor: FlavorId;
  p2Flavor: FlavorId;
  roundNumber: number;
  score: { p1: number; p2: number };
  remaining: { p1: number; p2: number }; // tenths of mL (0..5910)
  consecutiveZeroStandoffs: number;
  history: RoundRecord[];
  winner: MatchWinner;
  winnerReason: string | null;
}

export type TransportStatus =
  | 'idle'
  | 'connecting'
  | 'mqtt'
  | 'local-only'
  | 'error';

export interface OnlineRoomSnapshot {
  roomCode: string;
  matchId: string;
  visibility: BottleVisibility;
  p1Flavor: FlavorId;
  p2Flavor: FlavorId;
  p1Name: string;
  p2Name: string;
  guestConnected: boolean;
  started: boolean;
  matchState?: MatchState;
}
