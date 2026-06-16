import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from '@jest/globals';

const desktopRoot = path.resolve(__dirname, '..', '..');
const recoveredBuildRoot = path.join(
  desktopRoot,
  'recovered',
  'app-asar-extracted',
  '.vite',
  'build',
);

function readRecoveredMainBundle(): string {
  const mainBundlePath = fs
    .readdirSync(recoveredBuildRoot)
    .find((entry) => /^main-.*\.js$/.test(entry));

  if (!mainBundlePath) {
    throw new Error(`Missing recovered hashed main bundle in ${recoveredBuildRoot}`);
  }

  return fs.readFileSync(path.join(recoveredBuildRoot, mainBundlePath), 'utf8');
}

describe('Automation run archive regression gate (RED)', () => {
  test('worktree automations derive starting state from the active branch and fall back to HEAD', () => {
    const mainSource = readRecoveredMainBundle();

    expect(mainSource).toMatch(
      /async function [A-Za-z_$][\w$]*\(e,t,r\)\{let i=await t\.getWorktreeRepository\(e,r\);return i\?\{type:`branch`,/,
    );
    expect(mainSource).toMatch(/branchName:\(await [A-Za-z_$][\w$]*\.[A-Za-z_$][\w$]*\(i\)\)\?\.branch\?\?`HEAD`/);
    expect(mainSource).toContain('{type:`branch`,branchName:`HEAD`}');
    expect(mainSource).toContain(
      'executionEnvironment===`worktree`',
    );
    expect(mainSource).toMatch(
      /let e=await [A-Za-z_$][\w$]*\([A-Za-z_$][\w$]*,[A-Za-z_$][\w$]*,[A-Za-z_$][\w$]*\),t=await [A-Za-z_$][\w$]*\.[A-Za-z_$][\w$]*\(\{gitManager:[A-Za-z_$][\w$]*,workspaceRoot:[A-Za-z_$][\w$]*,startingState:e,localEnvironmentConfigPath:[A-Za-z_$][\w$]*\.localEnvironmentConfigPath,appServerClient:[A-Za-z_$][\w$]*\}\);/,
    );
  });
});
