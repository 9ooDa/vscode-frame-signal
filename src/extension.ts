import * as fs from 'fs';
import * as vscode from 'vscode';
import { AudioServer } from './audioServer';
import { VideoEditorProvider } from './videoEditorProvider';

export function activate(context: vscode.ExtensionContext): void {
  const server = new AudioServer();
  const provider = new VideoEditorProvider(context, server);

  context.subscriptions.push(
    server,

    vscode.window.registerCustomEditorProvider(VideoEditorProvider.viewType, provider, {
      webviewOptions: { retainContextWhenHidden: true },
      supportsMultipleEditorsPerDocument: true,
    }),

    vscode.commands.registerCommand('videoPlayer.clearCache', async () => {
      for (const dir of provider.allCacheDirs) {
        await fs.promises.rm(dir, { recursive: true, force: true });
      }
      void vscode.window.showInformationMessage('Frame & Signal: converted audio cache cleared.');
    }),
  );
}

export function deactivate(): void {}
