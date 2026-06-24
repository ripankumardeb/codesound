import * as vscode from 'vscode';

/**
 * Tracks keystroke timestamps in a rolling window and exposes
 * the current typing speed in keystrokes-per-second (kps).
 */
export class TypingTracker {
  private timestamps: number[] = [];
  private readonly windowMs = 1500; // rolling window used to estimate speed
  private readonly onKeystrokeEmitter = new vscode.EventEmitter<number>(); // emits current kps
  public readonly onKeystroke = this.onKeystrokeEmitter.event;

  private disposables: vscode.Disposable[] = [];

  constructor() {
    this.disposables.push(
      vscode.workspace.onDidChangeTextDocument((e) => this.handleChange(e))
    );
  }

  private handleChange(e: vscode.TextDocumentChangeEvent) {
    // Ignore changes with no actual content edits (e.g. some formatter no-ops)
    if (e.contentChanges.length === 0) {
      return;
    }
    // Ignore huge multi-line pastes/refactors so they don't register as "fast typing"
    const totalChars = e.contentChanges.reduce(
      (sum, c) => sum + Math.max(c.text.length, c.rangeLength),
      0
    );
    if (totalChars > 50) {
      return;
    }
    this.registerKeystroke();
  }

  /**
   * Records one keystroke "tick" and fires onKeystroke with the updated kps.
   * Called internally for text-changing keys, and externally (see
   * extension.ts's navigation-key passthrough commands) for keys that move
   * the cursor without changing text — VS Code has no API for raw keydown
   * events, so non-text-changing keys can only be covered by explicitly
   * binding them, which is what those passthrough commands do.
   */
  public registerKeystroke() {
    const now = Date.now();
    this.timestamps.push(now);
    this.prune(now);
    this.onKeystrokeEmitter.fire(this.currentKps());
  }

  private prune(now: number) {
    const cutoff = now - this.windowMs;
    while (this.timestamps.length > 0 && this.timestamps[0] < cutoff) {
      this.timestamps.shift();
    }
  }

  /** Current estimated keystrokes-per-second, based on the rolling window. */
  public currentKps(): number {
    this.prune(Date.now());
    if (this.timestamps.length < 2) {
      return this.timestamps.length === 1 ? 1 : 0;
    }
    const spanSeconds = (this.timestamps[this.timestamps.length - 1] - this.timestamps[0]) / 1000;
    if (spanSeconds <= 0) {
      return this.timestamps.length; // burst within same ms
    }
    return this.timestamps.length / spanSeconds;
  }

  /** Timestamp (ms) of the most recent keystroke, or 0 if none yet. */
  public lastKeystrokeAt(): number {
    return this.timestamps.length ? this.timestamps[this.timestamps.length - 1] : 0;
  }

  dispose() {
    this.disposables.forEach((d) => d.dispose());
    this.onKeystrokeEmitter.dispose();
  }
}
