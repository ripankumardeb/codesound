import * as vscode from 'vscode';

/**
 * Resolves which ambient "mood" sound id should play for a given editor,
 * based on the user-configurable codesound.fileTypeMap setting.
 */
export class FileTypeDetector {
  /** Returns the soundId to use for the given document, e.g. "synthwave_intense". */
  public resolveSoundId(document: vscode.TextDocument | undefined): string {
    const config = vscode.workspace.getConfiguration('codesound');
    const map = config.get<Record<string, string>>('fileTypeMap', {});
    const testPattern = config.get<string>('testFilePattern', '');

    if (!document) {
      return map['default'] ?? 'lofi_beats';
    }

    // Test files take priority if a pattern is configured and matches.
    if (testPattern) {
      try {
        const re = new RegExp(testPattern, 'i');
        if (re.test(document.uri.fsPath) && map['test']) {
          return map['test'];
        }
      } catch {
        // Invalid user-supplied regex — ignore and fall through.
      }
    }

    const languageId = document.languageId; // e.g. 'json', 'markdown', 'typescript'
    if (map[languageId]) {
      return map[languageId];
    }

    return map['default'] ?? 'lofi_beats';
  }
}
