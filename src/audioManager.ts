import * as vscode from 'vscode';
import * as path from 'path';
import { SOUND_PRESETS } from './presets';

export interface CustomSound {
  id: string;
  filePath: string;
  label?: string;
}

/** Built-in ambient loops shipped with the extension (procedurally generated, royalty-free). */
const BUILTIN_AMBIENT: Record<string, string> = {
  lofi_beats: 'lofi_beats.mp3',
  rain_calm: 'rain_calm.mp3',
  synthwave_intense: 'synthwave_intense.mp3',
  coffee_shop_energetic: 'coffee_shop.mp3',
};

/** Each click tier/profile has multiple variants so rapid typing doesn't sound robotic — one is picked at random per keystroke. */
const BUILTIN_CLICK_VARIANTS: Record<string, string[]> = {
  click_soft: ['click_soft_1.wav', 'click_soft_2.wav', 'click_soft_3.wav'],
  click_normal: ['click_normal_1.wav', 'click_normal_2.wav', 'click_normal_3.wav'],
  click_sharp: ['click_sharp_1.wav', 'click_sharp_2.wav', 'click_sharp_3.wav'],
  click_typewriter: ['click_typewriter_1.wav', 'click_typewriter_2.wav', 'click_typewriter_3.wav'],
  click_bubble: ['click_bubble_1.wav', 'click_bubble_2.wav', 'click_bubble_3.wav'],
  click_thock: ['click_thock_1.wav', 'click_thock_2.wav', 'click_thock_3.wav'],
};

/** One-shot notification/alert sounds (not loops, not speed-tiered). */
const BUILTIN_ALERTS: Record<string, string> = {
  save_chime: 'save_chime.wav',
  success_chime: 'success_chime.wav',
  error_buzz: 'error_buzz.wav',
  achievement_chime: 'achievement_chime.wav',
  timer_done: 'timer_done.wav',
};

const AMBIENT_LABELS: Record<string, string> = {
  lofi_beats: 'Lo-fi Beats',
  rain_calm: 'Calm Rain',
  synthwave_intense: 'Synth-wave (Intense)',
  coffee_shop_energetic: 'Coffee Shop',
};

const CLICK_LABELS: Record<string, string> = {
  click_soft: 'Soft Click',
  click_normal: 'Normal Click',
  click_sharp: 'Sharp Click',
  click_typewriter: 'Typewriter Clack',
  click_bubble: 'Membrane Bubble',
  click_thock: 'Deep Thock',
};

/**
 * Owns the CodeSound control view: a WebviewView docked in the Panel area
 * (next to Terminal/Output/Debug Console) that both plays audio (via HTML
 * <audio> elements — the Node extension host has no audio API of its own)
 * AND renders every control: toggles, sliders, sound lists, themes, stats,
 * and a mini focus timer.
 *
 * Why WebviewView instead of WebviewPanel: a WebviewPanel is a normal editor
 * tab — closing that tab calls dispose() and audio stops dead. A WebviewView
 * lives in a view container; switching away from it (or closing the bottom
 * panel with Ctrl+`) only *hides* it. With retainContextWhenHidden set, VS
 * Code keeps it running in the background, so audio survives — only torn
 * down on window reload or extension deactivation.
 *
 * IMPORTANT: this view is never force-opened. Typing or switching files only
 * posts messages to it *if it has already been resolved at least once*.
 */
export class AudioManager implements vscode.WebviewViewProvider {
  private view: vscode.WebviewView | undefined;
  private currentAmbientId: string | undefined;
  private muted = false;
  private webviewReady = false;

  /** Hooks the extension wires up for stats tracking — fired only on a genuine, successful play. */
  public onAmbientSwitch: (() => void) | undefined;
  public onClickPlayed: (() => void) | undefined;

  constructor(private readonly context: vscode.ExtensionContext) {}

  // ---------- WebviewViewProvider ----------

  public resolveWebviewView(webviewView: vscode.WebviewView): void {
    this.view = webviewView;
    this.webviewReady = false;

    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: this.computeResourceRoots(),
    };
    webviewView.webview.html = this.buildHtml();
    webviewView.webview.onDidReceiveMessage((msg) => this.handleUiMessage(msg));

    webviewView.onDidDispose(() => {
      this.view = undefined;
      this.webviewReady = false;
    });
  }

  private getExistingView(): vscode.WebviewView | undefined {
    return this.view;
  }

  /** Brings the CodeSound view into focus. Call only from explicit user actions. */
  public openControlPanel() {
    vscode.commands.executeCommand('codesound.panelView.focus');
    setTimeout(() => this.syncState(), 150);
  }

  private computeResourceRoots(): vscode.Uri[] {
    return [
      vscode.Uri.file(path.join(this.context.extensionPath, 'assets', 'sounds')),
      ...this.collectCustomSoundDirs(),
    ];
  }

  public refreshAfterCustomSoundsChange() {
    this.refreshResourceRoots();
    this.syncState();
  }

  private refreshResourceRoots() {
    if (!this.view) {
      return;
    }
    this.view.webview.options = {
      enableScripts: true,
      localResourceRoots: this.computeResourceRoots(),
    };
  }

  private collectCustomSoundDirs(): vscode.Uri[] {
    const customSounds = this.getCustomSounds();
    const dirs = new Set<string>();
    for (const s of customSounds) {
      if (s.filePath) {
        dirs.add(path.dirname(s.filePath));
      }
    }
    return Array.from(dirs).map((d) => vscode.Uri.file(d));
  }

  private getCustomSounds(): CustomSound[] {
    return vscode.workspace.getConfiguration('codesound').get<CustomSound[]>('customSounds', []);
  }

  private pickRandom<T>(arr: T[]): T {
    return arr[Math.floor(Math.random() * arr.length)];
  }

  private resolveUri(assetType: 'ambient' | 'click' | 'alert', soundId: string): vscode.Uri | undefined {
    const custom = this.getCustomSounds().find((s) => s.id === soundId);
    if (custom) {
      return vscode.Uri.file(custom.filePath);
    }
    if (assetType === 'click') {
      const variants = BUILTIN_CLICK_VARIANTS[soundId];
      if (!variants) {
        return undefined;
      }
      return vscode.Uri.file(path.join(this.context.extensionPath, 'assets', 'sounds', this.pickRandom(variants)));
    }
    const table = assetType === 'ambient' ? BUILTIN_AMBIENT : BUILTIN_ALERTS;
    const filename = table[soundId];
    if (!filename) {
      return undefined;
    }
    return vscode.Uri.file(path.join(this.context.extensionPath, 'assets', 'sounds', filename));
  }

  private post(message: unknown) {
    const view = this.getExistingView();
    if (!view) {
      return;
    }
    view.webview.postMessage(message);
  }

  // ---------- Playback API ----------
  // These NEVER force the view open — if it hasn't been opened this session,
  // sound simply won't play. Once opened, hiding/closing the panel does NOT
  // stop playback (see class doc comment).

  public setMuted(muted: boolean) {
    this.muted = muted;
    this.post(muted ? { type: 'pauseAll' } : { type: 'resumeAll' });
  }

  public playAmbient(soundId: string, volume: number) {
    if (this.muted || !this.getExistingView()) {
      return;
    }
    if (this.currentAmbientId === soundId) {
      this.post({ type: 'setAmbientVolume', volume });
      return;
    }
    if (this.getCustomSounds().some((s) => s.id === soundId)) {
      this.refreshResourceRoots();
    }
    const uri = this.resolveUri('ambient', soundId);
    if (!uri) {
      return;
    }
    const view = this.getExistingView()!;
    const webviewUri = view.webview.asWebviewUri(uri).toString();
    this.currentAmbientId = soundId;
    this.post({ type: 'playAmbient', src: webviewUri, volume, id: soundId });
    this.syncState();
    this.onAmbientSwitch?.();
  }

  public stopAmbient() {
    this.currentAmbientId = undefined;
    this.post({ type: 'stopAmbient' });
  }

  public setAmbientVolume(volume: number) {
    this.post({ type: 'setAmbientVolume', volume });
  }

  /** Fire-and-forget a short click sound. Returns true if it was actually sent (view open + asset found). */
  public playClick(soundId: string, volume: number): boolean {
    if (this.muted || !this.getExistingView()) {
      return false;
    }
    if (this.getCustomSounds().some((s) => s.id === soundId)) {
      this.refreshResourceRoots();
    }
    const uri = this.resolveUri('click', soundId);
    if (!uri) {
      return false;
    }
    const view = this.getExistingView()!;
    const webviewUri = view.webview.asWebviewUri(uri).toString();
    this.post({ type: 'playClick', src: webviewUri, volume });
    this.onClickPlayed?.();
    return true;
  }

  /** One-shot alert/notification sound (save, build success/fail, achievement, timer done). */
  public playAlert(soundId: string, volume: number) {
    if (this.muted || !this.getExistingView()) {
      return;
    }
    const uri = this.resolveUri('alert', soundId);
    if (!uri) {
      return;
    }
    const view = this.getExistingView()!;
    const webviewUri = view.webview.asWebviewUri(uri).toString();
    this.post({ type: 'playAlert', src: webviewUri, volume });
  }

  /** Pushes a live stats snapshot (session time, WPM, counters, achievements) to the panel. */
  public pushStats(snapshot: unknown) {
    this.post({ type: 'statsUpdate', data: snapshot });
  }

  /** Pushes focus-timer countdown state to the panel. remainingSeconds null means no timer running. */
  public pushTimerState(remainingSeconds: number | null, totalSeconds: number | null) {
    this.post({ type: 'timerUpdate', remainingSeconds, totalSeconds });
  }

  public isPanelOpen(): boolean {
    return !!this.view;
  }

  public dispose() {
    this.view = undefined;
  }

  // ---------- UI <-> extension message bridge ----------

  private handleUiMessage(msg: any) {
    const cfg = () => vscode.workspace.getConfiguration('codesound');
    const update = (key: string, value: unknown) =>
      cfg().update(key, value, vscode.ConfigurationTarget.Global);

    switch (msg?.type) {
      case 'ready':
        this.webviewReady = true;
        this.syncState();
        vscode.commands.executeCommand('codesound.requestStatsPush');
        vscode.commands.executeCommand('codesound.requestTimerPush');
        break;

      case 'ui:chooseAmbient': {
        const volume = cfg().get<number>('ambientVolume', 0.4) * cfg().get<number>('masterVolume', 0.6);
        this.playAmbient(msg.soundId, volume);
        break;
      }

      case 'ui:previewClick': {
        const volume = cfg().get<number>('typingVolume', 0.5) * cfg().get<number>('masterVolume', 0.6);
        this.playClick(msg.soundId, volume);
        break;
      }

      case 'ui:previewAlert': {
        const volume = cfg().get<number>('alertsVolume', 0.6) * cfg().get<number>('masterVolume', 0.6);
        this.playAlert(msg.soundId, volume);
        break;
      }

      case 'ui:addSound':
        vscode.commands.executeCommand('codesound.addCustomSound').then(
          () => {
            this.refreshResourceRoots();
            this.syncState();
          },
          (err) => vscode.window.showErrorMessage(`CodeSound: ${err instanceof Error ? err.message : String(err)}`)
        );
        break;

      case 'ui:removeSound':
        vscode.commands.executeCommand('codesound.removeCustomSound', msg.id).then(
          () => {
            this.refreshResourceRoots();
            this.syncState();
          },
          (err) => vscode.window.showErrorMessage(`CodeSound: ${err instanceof Error ? err.message : String(err)}`)
        );
        break;

      case 'ui:applyPreset':
        vscode.commands.executeCommand('codesound.applyPreset', msg.presetId).then(
          () => this.syncState(),
          (err) => vscode.window.showErrorMessage(`CodeSound: ${err instanceof Error ? err.message : String(err)}`)
        );
        break;

      case 'ui:startTimer':
        vscode.commands.executeCommand('codesound.startFocusTimer', msg.minutes);
        break;
      case 'ui:stopTimer':
        vscode.commands.executeCommand('codesound.stopFocusTimer');
        break;

      case 'ui:saveSettings': {
        const d = msg.data ?? {};
        Promise.all([
          update('enabled', d.enabled),
          update('typingSounds.enabled', d.typingEnabled),
          update('ambientSounds.enabled', d.ambientEnabled),
          update('alerts.saveSound.enabled', d.saveAlertEnabled),
          update('alerts.taskSounds.enabled', d.taskAlertsEnabled),
          update('masterVolume', d.masterVolume),
          update('typingVolume', d.typingVolume),
          update('ambientVolume', d.ambientVolume),
          (async () => {
            const existingTiers = cfg().get<Record<string, { maxKps: number; soundId: string }>>(
              'typingSpeedTiers',
              {}
            );
            const newTiers = {
              slow: { maxKps: existingTiers.slow?.maxKps ?? 2, soundId: d.clickSlow ?? existingTiers.slow?.soundId },
              medium: {
                maxKps: existingTiers.medium?.maxKps ?? 5,
                soundId: d.clickMedium ?? existingTiers.medium?.soundId,
              },
              fast: {
                maxKps: existingTiers.fast?.maxKps ?? 999,
                soundId: d.clickFast ?? existingTiers.fast?.soundId,
              },
            };
            await update('typingSpeedTiers', newTiers);
          })(),
        ])
          .then(() => {
            this.syncState();
          })
          .catch((err) =>
            vscode.window.showErrorMessage(
              `CodeSound: couldn't save settings — ${err instanceof Error ? err.message : String(err)}`
            )
          );
        break;
      }

      case 'ui:openSettings':
        vscode.commands.executeCommand('codesound.openSettings');
        break;

      case 'mediaError': {
        if (msg.kind === 'ambient' || msg.kind === 'ambient-play') {
          this.currentAmbientId = undefined;
        }
        console.warn('[CodeSound] media failed to play:', msg.kind, msg.src);
        vscode.window.showWarningMessage(
          `CodeSound: a sound failed to play (${msg.kind}). If it's a custom sound, check the file still exists at its original path and is a valid mp3/wav/ogg.`
        );
        this.syncState();
        break;
      }
    }
  }

  /** Pushes toggles, volumes, sound lists, and now-playing state to the webview. */
  public syncState() {
    if (!this.view || !this.webviewReady) {
      return;
    }
    const cfg = vscode.workspace.getConfiguration('codesound');
    const customSounds = this.getCustomSounds();
    const tiersCfg = cfg.get<Record<string, { maxKps: number; soundId: string }>>('typingSpeedTiers', {});
    const tierSoundIds = {
      slow: tiersCfg.slow?.soundId ?? 'click_soft',
      medium: tiersCfg.medium?.soundId ?? 'click_normal',
      fast: tiersCfg.fast?.soundId ?? 'click_sharp',
    };

    const ambientOptions = [
      ...Object.keys(BUILTIN_AMBIENT).map((id) => ({ id, label: AMBIENT_LABELS[id] ?? id, builtin: true })),
      ...customSounds.map((s) => ({ id: s.id, label: s.label ?? s.id, builtin: false })),
    ];
    const clickOptions = [
      ...Object.keys(BUILTIN_CLICK_VARIANTS).map((id) => ({ id, label: CLICK_LABELS[id] ?? id, builtin: true })),
      ...customSounds.map((s) => ({ id: s.id, label: s.label ?? s.id, builtin: false })),
    ];

    this.post({
      type: 'syncState',
      data: {
        enabled: cfg.get<boolean>('enabled', true),
        typingEnabled: cfg.get<boolean>('typingSounds.enabled', true),
        ambientEnabled: cfg.get<boolean>('ambientSounds.enabled', true),
        masterVolume: cfg.get<number>('masterVolume', 0.6),
        typingVolume: cfg.get<number>('typingVolume', 0.5),
        ambientVolume: cfg.get<number>('ambientVolume', 0.4),
        saveAlertEnabled: cfg.get<boolean>('alerts.saveSound.enabled', true),
        taskAlertsEnabled: cfg.get<boolean>('alerts.taskSounds.enabled', true),
        nowPlaying: this.currentAmbientId
          ? AMBIENT_LABELS[this.currentAmbientId] ??
            customSounds.find((s) => s.id === this.currentAmbientId)?.label ??
            this.currentAmbientId
          : null,
        nowPlayingId: this.currentAmbientId ?? null,
        tierSoundIds,
        ambientOptions,
        clickOptions,
        customSounds,
        presets: SOUND_PRESETS.map((p) => ({ id: p.id, label: p.label, description: p.description })),
      },
    });
  }

  // ---------- Webview HTML ----------

  private buildHtml(): string {
    return /* html */ `
<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body {
    background: var(--vscode-editor-background, #1e1e1e);
    color: var(--vscode-foreground, #ccc);
    font-family: var(--vscode-font-family, sans-serif);
    margin: 0;
    padding: 20px 24px 40px;
    max-width: 640px;
  }
  h1 { font-size: 1.3em; display: flex; align-items: center; gap: 8px; margin-bottom: 4px; }
  .subtitle { opacity: 0.65; margin-bottom: 18px; font-size: 0.9em; }
  .section {
    border: 1px solid var(--vscode-widget-border, #3c3c3c);
    border-radius: 6px;
    padding: 14px 16px;
    margin-bottom: 16px;
  }
  .section h2 { font-size: 0.95em; margin: 0 0 12px; opacity: 0.85; text-transform: uppercase; letter-spacing: 0.04em; }
  .row { display: flex; align-items: center; justify-content: space-between; margin-bottom: 10px; gap: 12px; }
  .row:last-child { margin-bottom: 0; }
  .row label { font-size: 0.92em; }
  .switch { position: relative; width: 38px; height: 20px; flex-shrink: 0; }
  .switch input { opacity: 0; width: 0; height: 0; }
  .slider-track {
    position: absolute; cursor: pointer; inset: 0;
    background: var(--vscode-input-background, #444); border-radius: 20px; transition: 0.15s;
  }
  .slider-track:before {
    content: ""; position: absolute; height: 14px; width: 14px; left: 3px; bottom: 3px;
    background: #ccc; border-radius: 50%; transition: 0.15s;
  }
  input:checked + .slider-track { background: var(--vscode-button-background, #0e639c); }
  input:checked + .slider-track:before { transform: translateX(18px); background: white; }
  input[type="range"] { flex: 1; accent-color: var(--vscode-button-background, #0e639c); }
  input[type="number"] {
    width: 56px; background: var(--vscode-input-background, #3c3c3c); color: var(--vscode-input-foreground, #ccc);
    border: 1px solid var(--vscode-input-border, transparent); border-radius: 4px; padding: 3px 6px;
  }
  select {
    background: var(--vscode-input-background, #3c3c3c); color: var(--vscode-input-foreground, #ccc);
    border: 1px solid var(--vscode-input-border, transparent); border-radius: 4px; padding: 4px 8px;
    flex: 1; font-size: 0.88em;
  }
  .save-bar {
    position: sticky; top: 0; z-index: 10;
    display: flex; align-items: center; justify-content: space-between;
    background: var(--vscode-editor-background, #1e1e1e);
    padding: 8px 0 10px; margin-bottom: 14px;
    border-bottom: 1px solid var(--vscode-widget-border, #3c3c3c);
  }
  .dirty-text { font-size: 0.82em; opacity: 0.6; }
  .dirty-text.dirty { opacity: 1; color: var(--vscode-button-background, #0e639c); font-weight: 600; }
  .dirty-text.saved { color: #4caf50; opacity: 1; }
  #saveBtn:disabled { opacity: 0.4; cursor: default; }
  .volume-row { display: flex; align-items: center; gap: 10px; }
  .volume-row span { width: 34px; text-align: right; font-size: 0.85em; opacity: 0.7; }
  button {
    background: var(--vscode-button-background, #0e639c);
    color: var(--vscode-button-foreground, white);
    border: none; border-radius: 4px; padding: 6px 12px; cursor: pointer; font-size: 0.88em;
  }
  button:hover { background: var(--vscode-button-hoverBackground, #1177bb); }
  button.secondary {
    background: var(--vscode-button-secondaryBackground, #3a3d41);
    color: var(--vscode-button-secondaryForeground, #ccc);
  }
  button.secondary:hover { background: var(--vscode-button-secondaryHoverBackground, #45494e); }
  button.icon { padding: 4px 8px; font-size: 0.8em; }
  button:disabled { opacity: 0.5; cursor: default; }
  .track-list { display: flex; flex-direction: column; gap: 6px; }
  .track-item {
    display: flex; align-items: center; justify-content: space-between;
    padding: 6px 10px; border-radius: 4px; background: var(--vscode-list-hoverBackground, transparent);
    border: 1px solid transparent;
  }
  .track-item.playing { border-color: var(--vscode-button-background, #0e639c); }
  .track-item .name { font-size: 0.9em; display: flex; align-items: center; gap: 6px; }
  .badge { font-size: 0.7em; opacity: 0.6; border: 1px solid currentColor; border-radius: 3px; padding: 0 4px; }
  .track-actions { display: flex; gap: 6px; }
  .now-playing { font-size: 0.85em; opacity: 0.75; margin-bottom: 6px; }
  .eq-canvas { width: 100%; height: 36px; display: block; margin-bottom: 18px; border-radius: 4px; background: rgba(255,255,255,0.03); }
  .empty { opacity: 0.5; font-size: 0.85em; padding: 4px 0; }
  .add-row { margin-top: 10px; display: flex; justify-content: flex-end; }
  .footer { margin-top: 6px; opacity: 0.55; font-size: 0.8em; }
  .preset-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
  .preset-card {
    border: 1px solid var(--vscode-widget-border, #3c3c3c); border-radius: 6px; padding: 10px 12px; cursor: pointer;
    transition: 0.1s;
  }
  .preset-card:hover { border-color: var(--vscode-button-background, #0e639c); background: var(--vscode-list-hoverBackground, rgba(255,255,255,0.03)); }
  .preset-card .title { font-size: 0.95em; margin-bottom: 4px; }
  .preset-card .desc { font-size: 0.78em; opacity: 0.65; line-height: 1.3; }
  .stat-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
  .stat-box { background: var(--vscode-input-background, rgba(255,255,255,0.03)); border-radius: 4px; padding: 8px 10px; }
  .stat-box .label { font-size: 0.72em; opacity: 0.6; text-transform: uppercase; letter-spacing: 0.03em; }
  .stat-box .value { font-size: 1.15em; margin-top: 2px; }
  .achievements { margin-top: 10px; font-size: 0.82em; opacity: 0.8; display: flex; flex-direction: column; gap: 4px; }
  .timer-row { display: flex; align-items: center; gap: 10px; }
  .timer-display { font-size: 1.4em; font-weight: 600; min-width: 70px; text-align: center; }
</style>
</head>
<body>
  <h1>🎧 CodeSound</h1>
  <div class="subtitle">Adaptive typing clicks &amp; ambient sound — control everything here.</div>
  <div class="save-bar" id="saveBar">
    <span id="dirtyIndicator" class="dirty-text">All changes saved</span>
    <button id="saveBtn" disabled>💾 Save</button>
  </div>

  <div class="now-playing" id="nowPlaying">Now playing: —</div>
  <canvas class="eq-canvas" id="eqCanvas"></canvas>

  <div class="section">
    <h2>Power</h2>
    <div class="row">
      <label>CodeSound enabled</label>
      <label class="switch"><input type="checkbox" id="toggleEnabled" /><span class="slider-track"></span></label>
    </div>
    <div class="row">
      <label>Typing click sounds</label>
      <label class="switch"><input type="checkbox" id="toggleTyping" /><span class="slider-track"></span></label>
    </div>
    <div class="row">
      <label>Ambient background sound</label>
      <label class="switch"><input type="checkbox" id="toggleAmbient" /><span class="slider-track"></span></label>
    </div>
  </div>

  <div class="section">
    <h2>Volume</h2>
    <div class="row volume-row">
      <label style="width:110px;">Master</label>
      <input type="range" id="volMaster" min="0" max="1" step="0.01" />
      <span id="volMasterVal">60%</span>
    </div>
    <div class="row volume-row">
      <label style="width:110px;">Typing clicks</label>
      <input type="range" id="volTyping" min="0" max="1" step="0.01" />
      <span id="volTypingVal">50%</span>
    </div>
    <div class="row volume-row">
      <label style="width:110px;">Ambient</label>
      <input type="range" id="volAmbient" min="0" max="1" step="0.01" />
      <span id="volAmbientVal">40%</span>
    </div>
  </div>

  <div class="section">
    <h2>Keyboard sound (by typing speed)</h2>
    <div class="row">
      <label style="width:100px;">Slow typing</label>
      <select id="tierSlow"></select>
    </div>
    <div class="row">
      <label style="width:100px;">Medium typing</label>
      <select id="tierMedium"></select>
    </div>
    <div class="row">
      <label style="width:100px;">Fast typing</label>
      <select id="tierFast"></select>
    </div>
    <div class="footer" style="margin-top:8px;">Changing a dropdown previews that sound immediately — it's saved along with everything else when you hit Save.</div>
  </div>

  <div class="section">
    <h2>Themes</h2>
    <div class="preset-grid" id="presetGrid"></div>
  </div>

  <div class="section">
    <h2>Productivity alerts</h2>
    <div class="row">
      <label>Chime on file save</label>
      <label class="switch"><input type="checkbox" id="toggleSaveAlert" /><span class="slider-track"></span></label>
    </div>
    <div class="row">
      <label>Sound on build/test pass or fail</label>
      <label class="switch"><input type="checkbox" id="toggleTaskAlerts" /><span class="slider-track"></span></label>
    </div>
    <div class="row" style="margin-top: 10px;">
      <button class="secondary icon" id="previewSave">▶ save</button>
      <button class="secondary icon" id="previewSuccess">▶ success</button>
      <button class="secondary icon" id="previewError">▶ error</button>
    </div>
    <div class="footer" style="margin-top:8px;">Quick mute shortcut: <b>Ctrl+Alt+M</b> (Cmd+Alt+M on Mac).</div>
  </div>

  <div class="section">
    <h2>Focus timer</h2>
    <div class="timer-row">
      <input type="number" id="timerMinutes" min="1" max="180" value="25" />
      <span style="font-size:0.85em; opacity:0.7;">minutes</span>
      <button id="timerStartBtn">Start</button>
      <button class="secondary" id="timerStopBtn" disabled>Stop</button>
      <span class="timer-display" id="timerDisplay">--:--</span>
    </div>
  </div>

  <div class="section">
    <h2>Stats</h2>
    <div class="stat-grid" id="statGrid"></div>
    <div class="achievements" id="achievementsList"></div>
  </div>

  <div class="section">
    <h2>Ambient tracks</h2>
    <div class="track-list" id="ambientList"></div>
  </div>

  <div class="section">
    <h2>Click sounds</h2>
    <div class="track-list" id="clickList"></div>
  </div>

  <div class="section">
    <h2>Your sounds</h2>
    <div class="track-list" id="customList"><div class="empty">No custom sounds added yet.</div></div>
    <div class="add-row">
      <button id="addSoundBtn">+ Add Song / Sound</button>
    </div>
  </div>

  <button class="secondary" id="openSettingsBtn">Open full settings (file-type mapping, etc.)</button>
  <div class="footer">This panel keeps running even if you hide it or switch to Terminal — sound only stops on window reload.</div>

  <audio id="ambientA" loop></audio>
  <audio id="ambientB" loop></audio>

  <script>
    const vscodeApi = acquireVsCodeApi();
    const el = (id) => document.getElementById(id);
    const pct = (v) => Math.round(v * 100) + '%';

    // ---- Playback engine ----
    const ambientA = el('ambientA');
    const ambientB = el('ambientB');
    let activeAmbient = ambientA;
    let idleAmbient = ambientB;

    function reportError(kind, src) {
      vscodeApi.postMessage({ type: 'mediaError', kind, src: src || '(unknown)' });
    }
    ambientA.addEventListener('error', () => reportError('ambient', ambientA.currentSrc));
    ambientB.addEventListener('error', () => reportError('ambient', ambientB.currentSrc));

    // ---- Live equalizer (Web Audio API tap on both ambient elements) ----
    let eqReady = false;
    let analyser, dataArray;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      const audioCtx = new AudioCtx();
      analyser = audioCtx.createAnalyser();
      analyser.fftSize = 64;
      analyser.smoothingTimeConstant = 0.82;
      const sourceA = audioCtx.createMediaElementSource(ambientA);
      const sourceB = audioCtx.createMediaElementSource(ambientB);
      sourceA.connect(analyser);
      sourceB.connect(analyser);
      analyser.connect(audioCtx.destination);
      dataArray = new Uint8Array(analyser.frequencyBinCount);
      eqReady = true;
      const resumeCtx = () => { if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {}); };
      document.addEventListener('click', resumeCtx);
      document.addEventListener('change', resumeCtx);
    } catch (e) {
      eqReady = false;
    }

    const canvas = el('eqCanvas');
    const ctx2d = canvas.getContext('2d');
    function resizeCanvas() {
      canvas.width = canvas.clientWidth * devicePixelRatio;
      canvas.height = canvas.clientHeight * devicePixelRatio;
    }
    window.addEventListener('resize', resizeCanvas);
    setTimeout(resizeCanvas, 50);

    function drawEq() {
      requestAnimationFrame(drawEq);
      if (!ctx2d) return;
      const w = canvas.width, h = canvas.height;
      ctx2d.clearRect(0, 0, w, h);
      if (!eqReady) return;
      analyser.getByteFrequencyData(dataArray);
      const barCount = 24;
      const step = Math.floor(dataArray.length / barCount) || 1;
      const barWidth = w / barCount;
      const accent = getComputedStyle(document.body).getPropertyValue('--vscode-button-background') || '#0e639c';
      ctx2d.fillStyle = accent.trim() || '#0e639c';
      for (let i = 0; i < barCount; i++) {
        const v = dataArray[i * step] / 255;
        const barH = Math.max(2, v * h);
        ctx2d.globalAlpha = 0.35 + v * 0.65;
        ctx2d.fillRect(i * barWidth + 1, h - barH, barWidth - 2, barH);
      }
      ctx2d.globalAlpha = 1;
    }
    requestAnimationFrame(drawEq);

    const CLICK_POOL_SIZE = 6;
    const clickPool = [];
    for (let i = 0; i < CLICK_POOL_SIZE; i++) {
      const a = new Audio();
      a.addEventListener('error', () => reportError('click', a.currentSrc));
      clickPool.push({ el: a, busy: false });
    }
    function playClickAudio(src, volume) {
      let slot = clickPool.find((s) => !s.busy) || clickPool[0];
      slot.busy = true;
      if (slot.el.src !== src) slot.el.src = src;
      slot.el.volume = Math.max(0, Math.min(1, volume));
      slot.el.currentTime = 0;
      slot.el.play().catch(() => reportError('click-play', src));
      slot.el.onended = () => { slot.busy = false; };
    }

    const alertEl = new Audio();
    alertEl.addEventListener('error', () => reportError('alert', alertEl.currentSrc));
    function playAlertAudio(src, volume) {
      alertEl.src = src;
      alertEl.volume = Math.max(0, Math.min(1, volume));
      alertEl.currentTime = 0;
      alertEl.play().catch(() => reportError('alert-play', src));
    }

    function fadeTo(audioEl, targetVol, ms) {
      const start = audioEl.volume;
      const startTime = performance.now();
      function step(now) {
        const t = Math.min(1, (now - startTime) / ms);
        audioEl.volume = start + (targetVol - start) * t;
        if (t < 1) requestAnimationFrame(step);
      }
      requestAnimationFrame(step);
    }

    function playAmbientAudio(src, volume) {
      idleAmbient.pause();
      idleAmbient.src = src;
      idleAmbient.volume = 0;
      idleAmbient.play().catch(() => reportError('ambient-play', src));
      fadeTo(idleAmbient, volume, 800);
      fadeTo(activeAmbient, 0, 800);
      setTimeout(() => {
        activeAmbient.pause();
        const tmp = activeAmbient; activeAmbient = idleAmbient; idleAmbient = tmp;
      }, 850);
    }
    function stopAmbientAudio() {
      fadeTo(activeAmbient, 0, 500);
      setTimeout(() => activeAmbient.pause(), 550);
    }
    function setAmbientVolumeAudio(volume) { fadeTo(activeAmbient, volume, 300); }
    function pauseAll() { activeAmbient.pause(); idleAmbient.pause(); }
    function resumeAll() { activeAmbient.play().catch(() => {}); }

    // ---- Staged settings: changes are held locally until "Save" is clicked ----
    let pending = {};
    let dirty = false;
    let justSaved = false;

    function markDirty() {
      dirty = true;
      el('saveBtn').disabled = false;
      const ind = el('dirtyIndicator');
      ind.textContent = '● Unsaved changes';
      ind.className = 'dirty-text dirty';
    }
    function markClean(savedJustNow) {
      dirty = false;
      el('saveBtn').disabled = true;
      el('saveBtn').textContent = '💾 Save';
      const ind = el('dirtyIndicator');
      if (savedJustNow) {
        ind.textContent = '✅ Saved';
        ind.className = 'dirty-text saved';
        setTimeout(() => {
          if (!dirty) {
            ind.textContent = 'All changes saved';
            ind.className = 'dirty-text';
          }
        }, 2000);
      } else {
        ind.textContent = 'All changes saved';
        ind.className = 'dirty-text';
      }
    }

    // Live-preview the *effective* ambient volume (master x ambient) on the
    // currently playing track without touching settings until Save.
    function previewEffectiveAmbientVolume() {
      const v = (pending.masterVolume ?? 0.6) * (pending.ambientVolume ?? 0.4);
      fadeTo(activeAmbient, v, 150);
    }

    // ---- UI wiring: power / volume (all staged, not sent until Save) ----
    el('toggleEnabled').addEventListener('change', (e) => { pending.enabled = e.target.checked; markDirty(); });
    el('toggleTyping').addEventListener('change', (e) => { pending.typingEnabled = e.target.checked; markDirty(); });
    el('toggleAmbient').addEventListener('change', (e) => { pending.ambientEnabled = e.target.checked; markDirty(); });
    el('toggleSaveAlert').addEventListener('change', (e) => { pending.saveAlertEnabled = e.target.checked; markDirty(); });
    el('toggleTaskAlerts').addEventListener('change', (e) => { pending.taskAlertsEnabled = e.target.checked; markDirty(); });

    el('volMaster').addEventListener('input', (e) => {
      pending.masterVolume = parseFloat(e.target.value);
      el('volMasterVal').textContent = pct(pending.masterVolume);
      previewEffectiveAmbientVolume();
      markDirty();
    });
    el('volTyping').addEventListener('input', (e) => {
      pending.typingVolume = parseFloat(e.target.value);
      el('volTypingVal').textContent = pct(pending.typingVolume);
      markDirty();
    });
    el('volAmbient').addEventListener('input', (e) => {
      pending.ambientVolume = parseFloat(e.target.value);
      el('volAmbientVal').textContent = pct(pending.ambientVolume);
      previewEffectiveAmbientVolume();
      markDirty();
    });

    // Keyboard-sound-per-tier dropdowns: changing one previews instantly
    // (just a one-shot sound, harmless) but the assignment itself is staged.
    function wireTierSelect(selectId, pendingKey) {
      el(selectId).addEventListener('change', (e) => {
        pending[pendingKey] = e.target.value;
        vscodeApi.postMessage({ type: 'ui:previewClick', soundId: e.target.value });
        markDirty();
      });
    }
    wireTierSelect('tierSlow', 'clickSlow');
    wireTierSelect('tierMedium', 'clickMedium');
    wireTierSelect('tierFast', 'clickFast');

    el('saveBtn').addEventListener('click', () => {
      el('saveBtn').textContent = 'Saving…';
      el('saveBtn').disabled = true;
      justSaved = true;
      vscodeApi.postMessage({ type: 'ui:saveSettings', data: pending });
    });

    el('addSoundBtn').addEventListener('click', () => vscodeApi.postMessage({ type: 'ui:addSound' }));
    el('openSettingsBtn').addEventListener('click', () => vscodeApi.postMessage({ type: 'ui:openSettings' }));
    el('previewSave').addEventListener('click', () => vscodeApi.postMessage({ type: 'ui:previewAlert', soundId: 'save_chime' }));
    el('previewSuccess').addEventListener('click', () => vscodeApi.postMessage({ type: 'ui:previewAlert', soundId: 'success_chime' }));
    el('previewError').addEventListener('click', () => vscodeApi.postMessage({ type: 'ui:previewAlert', soundId: 'error_buzz' }));

    el('timerStartBtn').addEventListener('click', () => {
      const minutes = Math.max(1, Math.min(180, parseInt(el('timerMinutes').value, 10) || 25));
      vscodeApi.postMessage({ type: 'ui:startTimer', minutes });
    });
    el('timerStopBtn').addEventListener('click', () => vscodeApi.postMessage({ type: 'ui:stopTimer' }));

    // ---- Render helpers ----
    function renderTrackList(containerId, options, opts) {
      const container = el(containerId);
      container.innerHTML = '';
      if (options.length === 0) {
        container.innerHTML = '<div class="empty">Nothing here yet.</div>';
        return;
      }
      for (const opt of options) {
        const row = document.createElement('div');
        row.className = 'track-item' + (opts.isPlaying && opts.isPlaying(opt.id) ? ' playing' : '');
        const name = document.createElement('div');
        name.className = 'name';
        name.innerHTML = opt.label + (opt.builtin ? '' : ' <span class="badge">custom</span>');
        row.appendChild(name);

        const actions = document.createElement('div');
        actions.className = 'track-actions';
        const playBtn = document.createElement('button');
        playBtn.className = 'icon secondary';
        playBtn.textContent = opts.playLabel || '▶';
        playBtn.addEventListener('click', () => opts.onPlay(opt.id));
        actions.appendChild(playBtn);

        if (!opt.builtin && opts.onRemove) {
          const rmBtn = document.createElement('button');
          rmBtn.className = 'icon secondary';
          rmBtn.textContent = '✕';
          rmBtn.title = 'Remove';
          rmBtn.addEventListener('click', () => opts.onRemove(opt.id));
          actions.appendChild(rmBtn);
        }
        row.appendChild(actions);
        container.appendChild(row);
      }
    }

    function renderPresets(presets) {
      const grid = el('presetGrid');
      grid.innerHTML = '';
      for (const p of presets) {
        const card = document.createElement('div');
        card.className = 'preset-card';
        card.innerHTML = '<div class="title">' + p.label + '</div><div class="desc">' + p.description + '</div>';
        card.addEventListener('click', () => vscodeApi.postMessage({ type: 'ui:applyPreset', presetId: p.id }));
        grid.appendChild(card);
      }
    }

    function renderStats(data) {
      if (!data) return;
      const grid = el('statGrid');
      const boxes = [
        ['Session time', data.sessionMinutes + 'm ' + data.sessionSeconds + 's'],
        ['Typing speed (WPM)', data.estimatedWpm],
        ['Keystrokes (session)', data.sessionKeystrokes],
        ['Clicks played', data.sessionClicksPlayed],
        ['Lifetime keystrokes', data.lifetimeKeystrokes],
        ['Sessions opened', data.lifetimeSessions],
      ];
      grid.innerHTML = boxes.map(([label, value]) =>
        '<div class="stat-box"><div class="label">' + label + '</div><div class="value">' + value + '</div></div>'
      ).join('');

      const achEl = el('achievementsList');
      if (data.achievements && data.achievements.length > 0) {
        achEl.innerHTML = '🏆 ' + data.achievements.length + ' achievement(s) unlocked';
      } else {
        achEl.innerHTML = '';
      }
    }

    function renderTimer(remainingSeconds, totalSeconds) {
      const display = el('timerDisplay');
      const startBtn = el('timerStartBtn');
      const stopBtn = el('timerStopBtn');
      if (remainingSeconds == null) {
        display.textContent = '--:--';
        startBtn.disabled = false;
        stopBtn.disabled = true;
      } else {
        const m = Math.floor(remainingSeconds / 60).toString().padStart(2, '0');
        const s = Math.floor(remainingSeconds % 60).toString().padStart(2, '0');
        display.textContent = m + ':' + s;
        startBtn.disabled = true;
        stopBtn.disabled = false;
      }
    }

    function populateTierSelect(selectId, options, selectedId) {
      const sel = el(selectId);
      const prevValue = sel.value;
      sel.innerHTML = '';
      for (const opt of options) {
        const optionEl = document.createElement('option');
        optionEl.value = opt.id;
        optionEl.textContent = opt.label + (opt.builtin ? '' : ' (custom)');
        sel.appendChild(optionEl);
      }
      // Keep the user's in-progress selection if they have one pending; otherwise use server state.
      sel.value = (prevValue && options.some((o) => o.id === prevValue)) ? prevValue : selectedId;
    }

    function applyState(data) {
      el('toggleEnabled').checked = data.enabled;
      el('toggleTyping').checked = data.typingEnabled;
      el('toggleAmbient').checked = data.ambientEnabled;
      el('toggleSaveAlert').checked = data.saveAlertEnabled;
      el('toggleTaskAlerts').checked = data.taskAlertsEnabled;

      el('volMaster').value = data.masterVolume;
      el('volMasterVal').textContent = pct(data.masterVolume);
      el('volTyping').value = data.typingVolume;
      el('volTypingVal').textContent = pct(data.typingVolume);
      el('volAmbient').value = data.ambientVolume;
      el('volAmbientVal').textContent = pct(data.ambientVolume);

      const tierSoundIds = data.tierSoundIds || { slow: 'click_soft', medium: 'click_normal', fast: 'click_sharp' };
      populateTierSelect('tierSlow', data.clickOptions, tierSoundIds.slow);
      populateTierSelect('tierMedium', data.clickOptions, tierSoundIds.medium);
      populateTierSelect('tierFast', data.clickOptions, tierSoundIds.fast);

      // Re-baseline the staged-changes object to the authoritative server
      // state and clear the dirty flag — this runs on first load and after
      // every successful save, so a fresh edit always starts from reality.
      pending = {
        enabled: data.enabled,
        typingEnabled: data.typingEnabled,
        ambientEnabled: data.ambientEnabled,
        saveAlertEnabled: data.saveAlertEnabled,
        taskAlertsEnabled: data.taskAlertsEnabled,
        masterVolume: data.masterVolume,
        typingVolume: data.typingVolume,
        ambientVolume: data.ambientVolume,
        clickSlow: tierSoundIds.slow,
        clickMedium: tierSoundIds.medium,
        clickFast: tierSoundIds.fast,
      };
      markClean(justSaved);
      justSaved = false;

      el('nowPlaying').textContent = 'Now playing: ' + (data.nowPlaying || '—');

      renderPresets(data.presets || []);

      renderTrackList('ambientList', data.ambientOptions, {
        isPlaying: (id) => id === (data.nowPlayingId || null),
        onPlay: (id) => vscodeApi.postMessage({ type: 'ui:chooseAmbient', soundId: id }),
      });
      renderTrackList('clickList', data.clickOptions.filter((o) => o.builtin), {
        playLabel: '▶ test',
        onPlay: (id) => vscodeApi.postMessage({ type: 'ui:previewClick', soundId: id }),
      });

      const customContainer = el('customList');
      if (!data.customSounds || data.customSounds.length === 0) {
        customContainer.innerHTML = '<div class="empty">No custom sounds added yet.</div>';
      } else {
        renderTrackList('customList', data.customSounds.map((s) => ({ id: s.id, label: s.label || s.id, builtin: false })), {
          playLabel: '▶',
          onPlay: (id) => vscodeApi.postMessage({ type: 'ui:chooseAmbient', soundId: id }),
          onRemove: (id) => vscodeApi.postMessage({ type: 'ui:removeSound', id }),
        });
      }
    }

    window.addEventListener('message', (event) => {
      const msg = event.data;
      switch (msg.type) {
        case 'playAmbient': playAmbientAudio(msg.src, msg.volume); break;
        case 'stopAmbient': stopAmbientAudio(); break;
        case 'setAmbientVolume': setAmbientVolumeAudio(msg.volume); break;
        case 'playClick': playClickAudio(msg.src, msg.volume); break;
        case 'playAlert': playAlertAudio(msg.src, msg.volume); break;
        case 'pauseAll': pauseAll(); break;
        case 'resumeAll': resumeAll(); break;
        case 'syncState': applyState(msg.data); break;
        case 'statsUpdate': renderStats(msg.data); break;
        case 'timerUpdate': renderTimer(msg.remainingSeconds, msg.totalSeconds); break;
      }
    });

    vscodeApi.postMessage({ type: 'ready' });
  </script>
</body>
</html>`;
  }
}
