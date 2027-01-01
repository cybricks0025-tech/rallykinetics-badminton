import { COURT, type ShotType } from '../config/constants.ts';
import type { ContactZone } from '../physics/RacketContact.ts';

export type Side = 'player' | 'opponent';

export type MatchPhase =
  | 'player_serve'
  | 'opponent_serve'
  | 'rally'
  | 'point_pause'
  | 'game_over'
  | 'match_over';

export type ServeBox = 'right' | 'left';

export type MatchCallout = 'GAME POINT' | 'MATCH POINT' | 'DEUCE' | 'INTERVAL' | 'CHANGE ENDS' | null;

export interface ShotWinnerCounts {
  smash: number;
  drive: number;
  clear: number;
  drop: number;
  net: number;
  lift: number;
  ace: number;
  opponentError: number;
}

export interface ContactZoneCounts {
  superSweet: number;
  sweet: number;
  offCenter: number;
  frame: number;
}

export interface GameScoreRecord {
  player: number;
  opponent: number;
}

export interface ServeBounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export interface ServicePositions {
  playerPos: { x: number; z: number };
  opponentPos: { x: number; z: number };
  box: ServeBox;
  playerServeBounds: ServeBounds | null;
}

export interface PointResult {
  winner: Side;
  reason: string;
  isAce: boolean;
  isServiceFault: boolean;
  gameEnded: boolean;
  matchEnded: boolean;
  isInterval: boolean;
  sideSwitched: boolean;
  callout: MatchCallout;
}

export interface MatchStats {
  totalRallies: number;
  longestRally: number;
  peakSmashKmh: number;
  playerAces: number;
  playerPointsWon: number;
  opponentPointsWon: number;
  playerShotWinners: ShotWinnerCounts;
  playerContactZones: ContactZoneCounts;
  opponentContactZones: ContactZoneCounts;
  superSmashes: number;
  currentPlayerStreak: number;
  maxPlayerStreak: number;
  currentOpponentStreak: number;
  maxOpponentStreak: number;
  sideSwitchCount: number;
}

export interface BwfScoreSnapshot {
  gameNumber: number;
  playerPoints: number;
  opponentPoints: number;
  playerGames: number;
  opponentGames: number;
  completedGames: GameScoreRecord[];
  server: Side;
  serveBox: ServeBox;
  endsSwapped: boolean;
  phase: MatchPhase;
  callout: MatchCallout;
  rallyCount: number;
  stats: MatchStats;
  winner: Side | null;
}

function createEmptyStats(): MatchStats {
  return {
    totalRallies: 0,
    longestRally: 0,
    peakSmashKmh: 0,
    playerAces: 0,
    playerPointsWon: 0,
    opponentPointsWon: 0,
    playerShotWinners: {
      smash: 0,
      drive: 0,
      clear: 0,
      drop: 0,
      net: 0,
      lift: 0,
      ace: 0,
      opponentError: 0,
    },
    playerContactZones: {
      superSweet: 0,
      sweet: 0,
      offCenter: 0,
      frame: 0,
    },
    opponentContactZones: {
      superSweet: 0,
      sweet: 0,
      offCenter: 0,
      frame: 0,
    },
    superSmashes: 0,
    currentPlayerStreak: 0,
    maxPlayerStreak: 0,
    currentOpponentStreak: 0,
    maxOpponentStreak: 0,
    sideSwitchCount: 0,
  };
}

/**
 * Pure official BWF singles rules engine:
 * - Rally-point scoring, first to 21 points (win by 2), capped at 30 points (29-29 -> 30 wins).
 * - Best of 3 games (first to 2 games wins the match).
 * - Service court determined by server's score: even -> right court, odd -> left court.
 * - Diagonal service box landing validation with 0.04m line-width grace.
 */
export class BwfMatchRules {
  public readonly pointsToWin = 21;
  public readonly maxCap = 30;
  public readonly gamesToWin = 2;

  public gameNumber = 1;
  public playerPoints = 0;
  public opponentPoints = 0;
  public playerGames = 0;
  public opponentGames = 0;
  public completedGames: GameScoreRecord[] = [];
  public server: Side = 'player';
  public phase: MatchPhase = 'player_serve';
  public winner: Side | null = null;
  public rallyCount = 0;
  public endsSwapped = false;
  public sideSwitchCount = 0;
  public stats: MatchStats = createEmptyStats();

  private intervalShownThisGame = false;
  private lastCallout: MatchCallout = null;

  public resetMatch(firstServer: Side = 'player'): void {
    this.gameNumber = 1;
    this.playerPoints = 0;
    this.opponentPoints = 0;
    this.playerGames = 0;
    this.opponentGames = 0;
    this.completedGames = [];
    this.server = firstServer;
    this.phase = firstServer === 'player' ? 'player_serve' : 'opponent_serve';
    this.winner = null;
    this.rallyCount = 0;
    this.endsSwapped = false;
    this.sideSwitchCount = 0;
    this.intervalShownThisGame = false;
    this.lastCallout = null;
    this.stats = createEmptyStats();
  }

  public startNextGame(): void {
    this.playerPoints = 0;
    this.opponentPoints = 0;
    this.gameNumber += 1;
    this.rallyCount = 0;
    this.endsSwapped = !this.endsSwapped;
    this.sideSwitchCount += 1;
    this.stats.sideSwitchCount = this.sideSwitchCount;
    this.intervalShownThisGame = false;
    this.lastCallout = null;
    // Official BWF rule: winner of the previous game serves first in the next game
    this.phase = this.server === 'player' ? 'player_serve' : 'opponent_serve';
  }

  public getServeBox(server: Side = this.server): ServeBox {
    const pts = server === 'player' ? this.playerPoints : this.opponentPoints;
    return pts % 2 === 0 ? 'right' : 'left';
  }

  public getServicePositions(server: Side = this.server): ServicePositions {
    const box = this.getServeBox(server);
    if (server === 'player') {
      // Player (+Z side, facing -Z): right = +X, left = -X
      if (box === 'right') {
        return {
          playerPos: { x: 1.05, z: 2.65 },
          opponentPos: { x: -1.15, z: -3.55 },
          box,
          playerServeBounds: {
            minX: 0.22,
            maxX: COURT.HALF_SINGLES_WIDTH - 0.16,
            minZ: COURT.SHORT_SERVICE_LINE + 0.14,
            maxZ: 5.95,
          },
        };
      }
      return {
        playerPos: { x: -1.05, z: 2.65 },
        opponentPos: { x: 1.15, z: -3.55 },
        box,
        playerServeBounds: {
          minX: -(COURT.HALF_SINGLES_WIDTH - 0.16),
          maxX: -0.22,
          minZ: COURT.SHORT_SERVICE_LINE + 0.14,
          maxZ: 5.95,
        },
      };
    }

    // Opponent (-Z side, facing +Z): right = -X, left = +X
    if (box === 'right') {
      return {
        playerPos: { x: 1.15, z: 3.55 },
        opponentPos: { x: -1.05, z: -2.65 },
        box,
        playerServeBounds: null,
      };
    }
    return {
      playerPos: { x: -1.15, z: 3.55 },
      opponentPos: { x: 1.05, z: -2.65 },
      box,
      playerServeBounds: null,
    };
  }

  /**
   * Checks whether a serve lands legally inside the receiver's diagonal singles service box.
   * Uses 0.04m line-width grace matching BWF lines-are-in rules.
   */
  public isLegalServeLanding(x: number, z: number, server: Side, box: ServeBox): boolean {
    const lineGrace = 0.04;
    if (server === 'player') {
      if (z > -(COURT.SHORT_SERVICE_LINE - lineGrace) || z < -(COURT.HALF_LENGTH + lineGrace)) {
        return false;
      }
      if (box === 'right') {
        return x >= -(COURT.HALF_SINGLES_WIDTH + lineGrace) && x <= lineGrace;
      }
      return x >= -lineGrace && x <= COURT.HALF_SINGLES_WIDTH + lineGrace;
    }

    // Opponent serving toward +Z player court
    if (z < COURT.SHORT_SERVICE_LINE - lineGrace || z > COURT.HALF_LENGTH + lineGrace) {
      return false;
    }
    if (box === 'right') {
      return x >= -lineGrace && x <= COURT.HALF_SINGLES_WIDTH + lineGrace;
    }
    return x >= -(COURT.HALF_SINGLES_WIDTH + lineGrace) && x <= lineGrace;
  }

  public recordShot(speedKmh?: number): void {
    if (speedKmh && speedKmh > this.stats.peakSmashKmh) {
      this.stats.peakSmashKmh = speedKmh;
    }
  }

  public recordContact(side: Side, zone: ContactZone, isSuperSmash = false): void {
    const bucket = side === 'player' ? this.stats.playerContactZones : this.stats.opponentContactZones;
    if (side === 'player' && isSuperSmash) {
      bucket.superSweet += 1;
      this.stats.superSmashes += 1;
      return;
    }
    if (zone === 'sweet') bucket.sweet += 1;
    else if (zone === 'off_center') bucket.offCenter += 1;
    else bucket.frame += 1;
  }

  private isWinningScore(a: number, b: number): boolean {
    return (a >= this.pointsToWin && a - b >= 2) || a >= this.maxCap;
  }

  private computeCallout(isIntervalNow: boolean, sideSwitchedNow = false): MatchCallout {
    if (this.phase === 'game_over' || this.phase === 'match_over') {
      return null;
    }
    const p = this.playerPoints;
    const o = this.opponentPoints;

    const pCanWinGame = this.isWinningScore(p + 1, o);
    const oCanWinGame = this.isWinningScore(o + 1, p);
    const pCanWinMatch = pCanWinGame && this.playerGames + 1 >= this.gamesToWin;
    const oCanWinMatch = oCanWinGame && this.opponentGames + 1 >= this.gamesToWin;

    if (pCanWinMatch || oCanWinMatch) return 'MATCH POINT';
    if (pCanWinGame || oCanWinGame) return 'GAME POINT';
    if (p >= 20 && o >= 20 && p === o) return 'DEUCE';
    if (sideSwitchedNow) return 'CHANGE ENDS';
    if (isIntervalNow) return 'INTERVAL';
    return null;
  }

  public awardPoint(
    winner: Side,
    reason: string,
    opts?: {
      isAce?: boolean;
      isServiceFault?: boolean;
      rallyShots?: number;
      winningShotType?: ShotType | null;
      isOpponentError?: boolean;
    }
  ): PointResult {
    const isAce = Boolean(opts?.isAce);
    const isServiceFault = Boolean(opts?.isServiceFault);
    const shots = opts?.rallyShots ?? this.rallyCount;

    if (winner === 'player') {
      this.playerPoints += 1;
      this.stats.playerPointsWon += 1;
      this.stats.currentPlayerStreak += 1;
      this.stats.currentOpponentStreak = 0;
      if (this.stats.currentPlayerStreak > this.stats.maxPlayerStreak) {
        this.stats.maxPlayerStreak = this.stats.currentPlayerStreak;
      }
      if (isAce) {
        this.stats.playerAces += 1;
        this.stats.playerShotWinners.ace += 1;
      } else if (opts?.isOpponentError) {
        this.stats.playerShotWinners.opponentError += 1;
      } else if (opts?.winningShotType && opts.winningShotType in this.stats.playerShotWinners) {
        this.stats.playerShotWinners[opts.winningShotType] += 1;
      } else {
        this.stats.playerShotWinners.opponentError += 1;
      }
    } else {
      this.opponentPoints += 1;
      this.stats.opponentPointsWon += 1;
      this.stats.currentOpponentStreak += 1;
      this.stats.currentPlayerStreak = 0;
      if (this.stats.currentOpponentStreak > this.stats.maxOpponentStreak) {
        this.stats.maxOpponentStreak = this.stats.currentOpponentStreak;
      }
    }

    // Rally-point scoring: point winner serves next
    this.server = winner;
    this.stats.totalRallies += 1;
    if (shots > this.stats.longestRally) {
      this.stats.longestRally = shots;
    }
    this.rallyCount = 0;

    let isInterval = false;
    const leading = Math.max(this.playerPoints, this.opponentPoints);
    if (!this.intervalShownThisGame && leading === 11) {
      this.intervalShownThisGame = true;
      isInterval = true;
    }

    let gameEnded = false;
    let matchEnded = false;

    if (
      this.isWinningScore(this.playerPoints, this.opponentPoints) ||
      this.isWinningScore(this.opponentPoints, this.playerPoints)
    ) {
      gameEnded = true;
      this.completedGames.push({ player: this.playerPoints, opponent: this.opponentPoints });
      if (winner === 'player') {
        this.playerGames += 1;
      } else {
        this.opponentGames += 1;
      }

      if (this.playerGames >= this.gamesToWin || this.opponentGames >= this.gamesToWin) {
        matchEnded = true;
        this.winner = winner;
        this.phase = 'match_over';
      } else {
        this.phase = 'game_over';
      }
    } else {
      this.phase = 'point_pause';
    }

    // Official BWF Law 8: deciding game (Game 3) changes ends when leading score hits 11
    let sideSwitched = false;
    if (isInterval && this.gameNumber === 3 && !gameEnded) {
      this.endsSwapped = !this.endsSwapped;
      this.sideSwitchCount += 1;
      this.stats.sideSwitchCount = this.sideSwitchCount;
      sideSwitched = true;
    }

    const callout = this.computeCallout(isInterval, sideSwitched);
    this.lastCallout = callout;

    return {
      winner,
      reason,
      isAce,
      isServiceFault,
      gameEnded,
      matchEnded,
      isInterval,
      sideSwitched,
      callout,
    };
  }

  public getSnapshot(): BwfScoreSnapshot {
    return {
      gameNumber: this.gameNumber,
      playerPoints: this.playerPoints,
      opponentPoints: this.opponentPoints,
      playerGames: this.playerGames,
      opponentGames: this.opponentGames,
      completedGames: this.completedGames.map((g) => ({ ...g })),
      server: this.server,
      serveBox: this.getServeBox(this.server),
      endsSwapped: this.endsSwapped,
      phase: this.phase,
      callout: this.lastCallout,
      rallyCount: this.rallyCount,
      stats: {
        ...this.stats,
        playerShotWinners: { ...this.stats.playerShotWinners },
        playerContactZones: { ...this.stats.playerContactZones },
        opponentContactZones: { ...this.stats.opponentContactZones },
      },
      winner: this.winner,
    };
  }
}
