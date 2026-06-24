import * as vscode from 'vscode';

interface LifetimeStats {
  totalKeystrokes: number;
  totalClicksPlayed: number;
  totalAmbientSwitches: number;
  totalSessions: number;
  unlockedAchievements: string[];
}

const LIFETIME_KEY = 'codesound.lifetimeStats';

const KEYSTROKE_MILESTONES: { count: number; id: string; label: string }[] = [
  { count: 1000, id: 'keystrokes_1k', label: '1,000 keystrokes typed with CodeSound 🎹' },
  { count: 10000, id: 'keystrokes_10k', label: '10,000 keystrokes — certified keyboard warrior ⌨️' },
  { count: 50000, id: 'keystrokes_50k', label: '50,000 keystrokes — your keyboard knows you well 🔥' },
  { count: 100000, id: 'keystrokes_100k', label: '100,000 keystrokes — absolute typing legend 🏆' },
];

const SESSION_MILESTONES: { count: number; id: string; label: string }[] = [
  { count: 1, id: 'first_session', label: 'First session with CodeSound — welcome! 🎧' },
  { count: 10, id: 'sessions_10', label: '10 sessions in — you\'ve made this a habit 🌱' },
  { count: 50, id: 'sessions_50', label: '50 sessions — CodeSound is part of your setup now 💪' },
];

/**
 * Tracks both per-session stats (reset every VS Code restart) and lifetime
 * stats (persisted in globalState across restarts). Also detects simple
 * milestone "achievements" the first time a threshold is crossed.
 */
export class StatsTracker {
  private sessionStart = Date.now();
  private sessionKeystrokes = 0;
  private sessionClicksPlayed = 0;
  private sessionAmbientSwitches = 0;
  private sessionPeakKps = 0;

  private lifetime: LifetimeStats;

  /** Fired with a human-readable label whenever a new milestone unlocks. */
  public onAchievement: ((label: string) => void) | undefined;

  constructor(private readonly context: vscode.ExtensionContext) {
    this.lifetime = context.globalState.get<LifetimeStats>(LIFETIME_KEY) ?? {
      totalKeystrokes: 0,
      totalClicksPlayed: 0,
      totalAmbientSwitches: 0,
      totalSessions: 0,
      unlockedAchievements: [],
    };
    this.lifetime.totalSessions += 1;
    this.persist();
    this.checkMilestones(SESSION_MILESTONES, this.lifetime.totalSessions);
  }

  private persist() {
    this.context.globalState.update(LIFETIME_KEY, this.lifetime);
  }

  private checkMilestones(table: { count: number; id: string; label: string }[], value: number) {
    for (const m of table) {
      if (value >= m.count && !this.lifetime.unlockedAchievements.includes(m.id)) {
        this.lifetime.unlockedAchievements.push(m.id);
        this.onAchievement?.(m.label);
      }
    }
  }

  public recordKeystroke(kps: number) {
    this.sessionKeystrokes++;
    this.lifetime.totalKeystrokes++;
    if (kps > this.sessionPeakKps) {
      this.sessionPeakKps = kps;
    }
    this.checkMilestones(KEYSTROKE_MILESTONES, this.lifetime.totalKeystrokes);
    // Persist occasionally rather than every keystroke to avoid excessive disk I/O.
    if (this.sessionKeystrokes % 25 === 0) {
      this.persist();
    }
  }

  public recordClickPlayed() {
    this.sessionClicksPlayed++;
    this.lifetime.totalClicksPlayed++;
  }

  public recordAmbientSwitch() {
    this.sessionAmbientSwitches++;
    this.lifetime.totalAmbientSwitches++;
    this.persist();
  }

  public flush() {
    this.persist();
  }

  public snapshot() {
    const sessionMs = Date.now() - this.sessionStart;
    return {
      sessionMinutes: Math.floor(sessionMs / 60000),
      sessionSeconds: Math.floor((sessionMs % 60000) / 1000),
      sessionKeystrokes: this.sessionKeystrokes,
      sessionClicksPlayed: this.sessionClicksPlayed,
      sessionAmbientSwitches: this.sessionAmbientSwitches,
      sessionPeakKps: Math.round(this.sessionPeakKps * 10) / 10,
      // estimatedWpm is intentionally left out here — the caller overrides it
      // with a live rolling-window value (see extension.ts) since a full
      // session average converges too slowly and spikes wildly in the first
      // few seconds of any session.
      estimatedWpm: 0,
      lifetimeKeystrokes: this.lifetime.totalKeystrokes,
      lifetimeClicksPlayed: this.lifetime.totalClicksPlayed,
      lifetimeSessions: this.lifetime.totalSessions,
      achievements: this.lifetime.unlockedAchievements,
    };
  }
}
