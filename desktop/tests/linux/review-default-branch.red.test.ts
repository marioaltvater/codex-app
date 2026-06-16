import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from '@jest/globals';
import { readRecoveredAsset } from './recovered-bundle.helpers';

const desktopRoot = path.resolve(__dirname, '..', '..');
const recoveredWorkerPath = path.join(
  desktopRoot,
  'recovered',
  'app-asar-extracted',
  '.vite',
  'build',
  'worker.js',
);
const recoveredWebAssetRoot = path.join(
  desktopRoot,
  'recovered',
  'app-asar-extracted',
  'webview',
  'assets',
);

function readRecoveredWorkerBundle(): string {
  if (!fs.existsSync(recoveredWorkerPath)) {
    throw new Error(`Missing recovered worker bundle: ${recoveredWorkerPath}`);
  }

  return fs.readFileSync(recoveredWorkerPath, 'utf8');
}

describe('Review base branch regression gate (RED)', () => {
  test('default branch resolution still falls back to main or master in the worker bundle', () => {
    const workerSource = readRecoveredWorkerBundle();

    expect(workerSource).toContain('async handleDefaultBranch');
    expect(workerSource).toMatch(
      /let r=this\.gitManager\.getWorktreeRepositoryForRoot\(e\.root,t\),i=\(await [A-Za-z$_][\w$]*\(r\)\)\?\.branch\?\?null/,
    );
    expect(workerSource).toMatch(
      /return i\|\|=\(await [A-Za-z$_][\w$]*\(r,10,n\)\)\.find\(e=>e===`main`\|\|e===`master`\)\?\?null,[A-Za-z$_][\w$]*\(\{branch:i\}\)/,
    );
  });

  test('renderer branch defaults still fall back to main and seed branch starting state', () => {
    const viewStateSource = readRecoveredAsset('composer-view-state-');
    const branchSwitcherSource = readRecoveredAsset('composer-footer-branch-switcher-');

    expect(viewStateSource).toContain('default_branch??`main`');
    expect(viewStateSource).toContain('asyncThreadStartingState');
    expect(viewStateSource).toContain('`working-tree`');
    expect(branchSwitcherSource).toContain('recent-branches');
  });
});
