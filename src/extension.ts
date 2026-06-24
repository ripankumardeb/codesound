import * as vscode from 'vscode';
import * as path from 'path';
import { AudioManager } from './audioManager';
import { TypingTracker } from './typingTracker';
import { FileTypeDetector } from './fileTypeDetector';
import { StatsTracker } from './statsTracker';
import { SOUND_PRESETS } from './presets';

interface CustomSound {
  id: string;
  filePath: string;
  label?: string;
}

let statusBarItem: vscode.StatusBarItem;
let idleTimer: NodeJS.Timeout | undefined;
let statsPushInterval: NodeJS.Timeout | undefined;
let focusTimerInterval: NodeJS.Timeout | undefined;
let focusTimerRemaining: number | null = null;
let focusTimerTotal: number | null = null;

export function activate(context: vscode.ExtensionContext) {
  const audio = new AudioManager(context);
  const typing = new TypingTracker();
  const fileTypes = new FileTypeDetector();
  const stats = new StatsTracker(context);

  context.subscriptions.push(typing, { dispose: () => audio.dispose() });

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider('codesound.panelView', audio, {
      webviewOptions: { retainContextWhenHidden: true },
    })
  );

  statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  statusBarItem.command = 'codesound.openPanel';
  context.subscriptions.push(statusBarItem);

  function config() {
    return vscode.workspace.getConfiguration('codesound');
  }

  function alertVolume() {
    return config().get<number>('alertsVolume', 0.6) * config().get<number>('masterVolume', 0.6);
  }

  function refreshStatusBar() {
    const cfg = config();
    const enabled = cfg.get<boolean>('enabled', true);
    statusBarItem.text = enabled ? '$(unmute) CodeSound' : '$(mute) CodeSound';
    statusBarItem.tooltip = 'Click to open the CodeSound control panel';
    statusBarItem.show();
  }

  function resetIdleTimer() {
    const cfg = config();
    const timeoutSec = cfg.get<number>('idleTimeoutSeconds', 120);
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = undefined;
    }
    if (timeoutSec > 0) {
      idleTimer = setTimeout(() => {
        audio.stopAmbient();
      }, timeoutSec * 1000);
    }
  }

  function updateAmbientForActiveEditor() {
    const cfg = config();
    if (!cfg.get<boolean>('enabled', true) || !cfg.get<boolean>('ambientSounds.enabled', true)) {
      return;
    }
    const editor = vscode.window.activeTextEditor;
    const soundId = fileTypes.resolveSoundId(editor?.document);
    const volume = cfg.get<number>('ambientVolume', 0.4) * cfg.get<number>('masterVolume', 0.6);
    audio.playAmbient(soundId, volume);
  }

  // --- Stats: tie playback hooks to the tracker ---
  audio.onClickPlayed = () => stats.recordClickPlayed();
  audio.onAmbientSwitch = () => stats.recordAmbientSwitch();
  stats.onAchievement = (label) => {
    vscode.window.showInformationMessage(`🏆 CodeSound achievement: ${label}`);
    audio.playAlert('achievement_chime', alertVolume());
  };

  // Push a live stats snapshot to the panel every second, but only bother if it's actually open.
  statsPushInterval = setInterval(() => {
    if (audio.isPanelOpen()) {
      const snapshot = stats.snapshot();
      // Live rolling-window WPM (current pace) reads far better than a slow
      // session-average, which spikes wildly in the first seconds of a
      // session and stays muted after any idle gap.
      const liveWpm = Math.round((typing.currentKps() * 60) / 5);
      audio.pushStats({ ...snapshot, estimatedWpm: liveWpm });
    }
  }, 1000);
  context.subscriptions.push({ dispose: () => clearInterval(statsPushInterval) });

  // --- Typing sounds, scaled by speed tier ---
  context.subscriptions.push(
    typing.onKeystroke((kps) => {
      resetIdleTimer();
      stats.recordKeystroke(kps);
      const cfg = config();
      if (!cfg.get<boolean>('enabled', true) || !cfg.get<boolean>('typingSounds.enabled', true)) {
        return;
      }
      const tiers = cfg.get<Record<string, { maxKps: number; soundId: string }>>('typingSpeedTiers', {});
      const sorted = Object.values(tiers).sort((a, b) => a.maxKps - b.maxKps);
      const tier = sorted.find((t) => kps <= t.maxKps) ?? sorted[sorted.length - 1];
      if (!tier) {
        return;
      }
      const baseVolume = cfg.get<number>('typingVolume', 0.5) * cfg.get<number>('masterVolume', 0.6);
      const speedBoost = Math.min(1.3, 0.85 + kps / 10);
      audio.playClick(tier.soundId, Math.min(1, baseVolume * speedBoost));
    })
  );

  // --- React to switching files ---
  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor(() => {
      updateAmbientForActiveEditor();
    })
  );

  // --- Pause on focus loss ---
  context.subscriptions.push(
    vscode.window.onDidChangeWindowState((state) => {
      const cfg = config();
      if (!cfg.get<boolean>('pauseOnFocusLoss', true)) {
        return;
      }
      const overallEnabled = cfg.get<boolean>('enabled', true);
      audio.setMuted(!overallEnabled || !state.focused);
    })
  );

  // --- Productivity alerts: save chime ---
  context.subscriptions.push(
    vscode.workspace.onDidSaveTextDocument(() => {
      const cfg = config();
      if (cfg.get<boolean>('enabled', true) && cfg.get<boolean>('alerts.saveSound.enabled', true)) {
        audio.playAlert('save_chime', alertVolume());
      }
    })
  );

  // --- Productivity alerts: build/test task success or failure ---
  context.subscriptions.push(
    vscode.tasks.onDidEndTaskProcess((e) => {
      const cfg = config();
      if (!cfg.get<boolean>('enabled', true) || !cfg.get<boolean>('alerts.taskSounds.enabled', true)) {
        return;
      }
      if (e.exitCode === 0) {
        audio.playAlert('success_chime', alertVolume());
      } else if (e.exitCode !== undefined) {
        audio.playAlert('error_buzz', alertVolume());
      }
    })
  );

  // --- React to settings changes live ---
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('codesound')) {
        const cfg = config();
        const enabled = cfg.get<boolean>('enabled', true);
        audio.setMuted(!enabled);
        refreshStatusBar();
        if (enabled) {
          updateAmbientForActiveEditor();
        } else {
          audio.stopAmbient();
        }
        audio.syncState();
        syncExtendedKeyCoverageContext();
      }
    })
  );

  // --- Focus timer ---
  function stopFocusTimer(playChime: boolean) {
    if (focusTimerInterval) {
      clearInterval(focusTimerInterval);
      focusTimerInterval = undefined;
    }
    focusTimerRemaining = null;
    focusTimerTotal = null;
    audio.pushTimerState(null, null);
    if (playChime) {
      audio.playAlert('timer_done', alertVolume());
      vscode.window.showInformationMessage('🎧 CodeSound focus timer finished — nice work!');
    }
  }

  function startFocusTimer(minutes: number) {
    if (focusTimerInterval) {
      clearInterval(focusTimerInterval);
    }
    const total = Math.max(1, Math.min(180, Math.round(minutes))) * 60;
    focusTimerTotal = total;
    focusTimerRemaining = total;
    audio.pushTimerState(focusTimerRemaining, focusTimerTotal);
    focusTimerInterval = setInterval(() => {
      if (focusTimerRemaining === null) {
        return;
      }
      focusTimerRemaining -= 1;
      if (focusTimerRemaining <= 0) {
        stopFocusTimer(true);
      } else {
        audio.pushTimerState(focusTimerRemaining, focusTimerTotal);
      }
    }, 1000);
  }
  context.subscriptions.push({
    dispose: () => {
      if (focusTimerInterval) {
        clearInterval(focusTimerInterval);
      }
    },
  });

  // --- Sound theme presets ---
  function deriveClickTiers(clickTier: 'click_soft' | 'click_normal' | 'click_sharp') {
    if (clickTier === 'click_sharp') {
      return { slow: 'click_soft', medium: 'click_normal', fast: 'click_sharp' };
    }
    if (clickTier === 'click_soft') {
      return { slow: 'click_soft', medium: 'click_soft', fast: 'click_normal' };
    }
    return { slow: 'click_soft', medium: 'click_normal', fast: 'click_sharp' };
  }

  // --- Extended key coverage: arrows/Home/End/PageUp/PageDown don't change
  // text, so onDidChangeTextDocument never sees them. VS Code has no API to
  // observe raw keydown events, so the only way to cover these is to bind
  // the actual keys (see package.json contributes.keybindings) to a command
  // that performs the normal cursor action AND registers a "virtual"
  // keystroke for the click-sound/stats pipeline. Deliberately limited to
  // pure navigation keys — Tab/Enter/Escape are too overloaded by other
  // extensions/features to safely take over.
  function syncExtendedKeyCoverageContext() {
    const enabled = config().get<boolean>('extendedKeyCoverage.enabled', true);
    vscode.commands.executeCommand('setContext', 'codesound.extendedKeyCoverage', enabled);
  }
  syncExtendedKeyCoverageContext();

  function registerNavKey(commandId: string, forwardTo: string) {
    context.subscriptions.push(
      vscode.commands.registerCommand(commandId, async () => {
        await vscode.commands.executeCommand(forwardTo);
        // This fires the same onKeystroke event that normal typing fires,
        // so the existing handler above (resetIdleTimer + stats + click
        // sound, scaled by current speed) runs identically — no duplicate
        // logic needed here.
        typing.registerKeystroke();
      })
    );
  }

  registerNavKey('codesound.key.up', 'cursorUp');
  registerNavKey('codesound.key.down', 'cursorDown');
  registerNavKey('codesound.key.left', 'cursorLeft');
  registerNavKey('codesound.key.right', 'cursorRight');
  registerNavKey('codesound.key.home', 'cursorHome');
  registerNavKey('codesound.key.end', 'cursorEnd');
  registerNavKey('codesound.key.pageUp', 'cursorPageUp');
  registerNavKey('codesound.key.pageDown', 'cursorPageDown');

  // --- Commands ---
  context.subscriptions.push(
    vscode.commands.registerCommand('codesound.openPanel', () => {
      audio.openControlPanel();
    }),

    vscode.commands.registerCommand('codesound.requestStatsPush', () => {
      audio.pushStats(stats.snapshot());
    }),

    vscode.commands.registerCommand('codesound.requestTimerPush', () => {
      audio.pushTimerState(focusTimerRemaining, focusTimerTotal);
    }),

    vscode.commands.registerCommand('codesound.startFocusTimer', (minutes?: number) => {
      startFocusTimer(typeof minutes === 'number' ? minutes : 25);
      vscode.window.setStatusBarMessage('🎧 CodeSound focus timer started', 2000);
    }),

    vscode.commands.registerCommand('codesound.stopFocusTimer', () => {
      stopFocusTimer(false);
    }),

    vscode.commands.registerCommand('codesound.applyPreset', async (presetId: string) => {
      try {
        const preset = SOUND_PRESETS.find((p) => p.id === presetId);
        if (!preset) {
          return;
        }
        const cfg = config();
        const tiers = deriveClickTiers(preset.settings.clickTier);
        await cfg.update('fileTypeMap', preset.settings.fileTypeMap, vscode.ConfigurationTarget.Global);
        await cfg.update(
          'typingSpeedTiers',
          {
            slow: { maxKps: 2, soundId: tiers.slow },
            medium: { maxKps: 5, soundId: tiers.medium },
            fast: { maxKps: 999, soundId: tiers.fast },
          },
          vscode.ConfigurationTarget.Global
        );
        await cfg.update('masterVolume', preset.settings.masterVolume, vscode.ConfigurationTarget.Global);
        await cfg.update('typingVolume', preset.settings.typingVolume, vscode.ConfigurationTarget.Global);
        await cfg.update('ambientVolume', preset.settings.ambientVolume, vscode.ConfigurationTarget.Global);

        const volume = preset.settings.ambientVolume * preset.settings.masterVolume;
        audio.playAmbient(preset.previewAmbientId, volume);
        vscode.window.showInformationMessage(`Applied "${preset.label}" theme.`);
      } catch (err) {
        vscode.window.showErrorMessage(`CodeSound: couldn't apply that theme — ${err instanceof Error ? err.message : String(err)}`);
      }
    }),

    vscode.commands.registerCommand('codesound.toggle', async () => {
      const cfg = config();
      const enabled = cfg.get<boolean>('enabled', true);
      await cfg.update('enabled', !enabled, vscode.ConfigurationTarget.Global);
      vscode.window.setStatusBarMessage(!enabled ? 'CodeSound enabled' : 'CodeSound muted', 2000);
    }),

    vscode.commands.registerCommand('codesound.toggleTyping', async () => {
      const cfg = config();
      const v = cfg.get<boolean>('typingSounds.enabled', true);
      await cfg.update('typingSounds.enabled', !v, vscode.ConfigurationTarget.Global);
    }),

    vscode.commands.registerCommand('codesound.toggleAmbient', async () => {
      const cfg = config();
      const v = cfg.get<boolean>('ambientSounds.enabled', true);
      await cfg.update('ambientSounds.enabled', !v, vscode.ConfigurationTarget.Global);
      if (!v) {
        updateAmbientForActiveEditor();
      } else {
        audio.stopAmbient();
      }
    }),

    vscode.commands.registerCommand('codesound.chooseAmbient', async () => {
      const cfg = config();
      const fileTypeMap = cfg.get<Record<string, string>>('fileTypeMap', {});
      const customSounds = cfg.get<CustomSound[]>('customSounds', []);
      const builtinIds = Array.from(new Set(Object.values(fileTypeMap)));
      const customIds = customSounds.map((s) => s.label ?? s.id);

      const pick = await vscode.window.showQuickPick(
        [...builtinIds, ...customIds].map((id) => ({ label: id })),
        { placeHolder: 'Choose an ambient track to play now' }
      );
      if (!pick) {
        return;
      }
      const match = customSounds.find((s) => (s.label ?? s.id) === pick.label);
      const soundId = match ? match.id : pick.label;
      const volume = cfg.get<number>('ambientVolume', 0.4) * cfg.get<number>('masterVolume', 0.6);
      audio.playAmbient(soundId, volume);
    }),

    vscode.commands.registerCommand('codesound.addCustomSound', async () => {
      try {
        const fileUris = await vscode.window.showOpenDialog({
          canSelectMany: false,
          filters: { 'Audio files': ['mp3', 'wav', 'ogg'] },
          openLabel: 'Add as CodeSound sound',
        });
        if (!fileUris || fileUris.length === 0) {
          return;
        }
        const filePath = fileUris[0].fsPath;
        const defaultId = path.basename(filePath, path.extname(filePath));

        const id = await vscode.window.showInputBox({
          prompt: 'Unique id for this sound (used in fileTypeMap / typingSpeedTiers)',
          value: defaultId,
        });
        if (!id) {
          return;
        }
        const label = await vscode.window.showInputBox({
          prompt: 'Display label for this sound',
          value: defaultId,
        });

        const cfg = config();
        // VS Code returns a frozen/read-only array from .get() in recent
        // versions — mutating it directly with .push() throws. Build a new
        // array instead. Also replace (not duplicate) if the id already exists.
        const existing = cfg.get<CustomSound[]>('customSounds', []);
        const withoutDupe = existing.filter((s) => s.id !== id);
        const updated = [...withoutDupe, { id, filePath, label: label ?? id }];
        await cfg.update('customSounds', updated, vscode.ConfigurationTarget.Global);

        vscode.window.showInformationMessage(
          `Added sound "${label ?? id}" (id: "${id}"). It now appears in the CodeSound panel — use it as soundId "${id}" in fileTypeMap or typingSpeedTiers settings if you want it auto-assigned.`
        );
        audio.refreshAfterCustomSoundsChange();
      } catch (err) {
        vscode.window.showErrorMessage(`CodeSound: couldn't add that sound — ${err instanceof Error ? err.message : String(err)}`);
      }
    }),

    vscode.commands.registerCommand('codesound.removeCustomSound', async (id?: string) => {
      try {
        const cfg = config();
        const customSounds = cfg.get<CustomSound[]>('customSounds', []);

        let targetId = id;
        if (!targetId) {
          const pick = await vscode.window.showQuickPick(
            customSounds.map((s) => ({ label: s.label ?? s.id, id: s.id })),
            { placeHolder: 'Choose a custom sound to remove' }
          );
          if (!pick) {
            return;
          }
          targetId = pick.id;
        }

        const updated = customSounds.filter((s) => s.id !== targetId);
        await cfg.update('customSounds', updated, vscode.ConfigurationTarget.Global);
        audio.refreshAfterCustomSoundsChange();
      } catch (err) {
        vscode.window.showErrorMessage(`CodeSound: couldn't remove that sound — ${err instanceof Error ? err.message : String(err)}`);
      }
    }),

    vscode.commands.registerCommand('codesound.setVolume', async () => {
      const cfg = config();
      const current = cfg.get<number>('masterVolume', 0.6);
      const input = await vscode.window.showInputBox({
        prompt: 'Master volume (0.0 - 1.0)',
        value: String(current),
        validateInput: (v) => {
          const n = Number(v);
          return isNaN(n) || n < 0 || n > 1 ? 'Enter a number between 0 and 1' : undefined;
        },
      });
      if (input === undefined) {
        return;
      }
      await cfg.update('masterVolume', Number(input), vscode.ConfigurationTarget.Global);
    }),

    vscode.commands.registerCommand('codesound.openSettings', () => {
      vscode.commands.executeCommand('workbench.action.openSettings', 'codesound');
    })
  );

  refreshStatusBar();
  updateAmbientForActiveEditor();
  resetIdleTimer();
}

export function deactivate() {
  if (idleTimer) {
    clearTimeout(idleTimer);
  }
  if (statsPushInterval) {
    clearInterval(statsPushInterval);
  }
  if (focusTimerInterval) {
    clearInterval(focusTimerInterval);
  }
}
