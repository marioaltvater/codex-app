import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildCodexLinuxRuntime } from './build-codex-linux-runtime.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const desktopRoot = path.resolve(__dirname, '..');
const defaultOutputRoot = path.join(desktopRoot, 'out', 'Codex-linux-x64-codex');

function parseCli(argv) {
  const outputIndex = argv.findIndex((arg) => arg === '--output');
  const replaceOutput = argv.includes('--replace-output');
  if (outputIndex === -1) {
    return {
      outputRoot: defaultOutputRoot,
      replaceOutput,
    };
  }

  const nextValue = argv[outputIndex + 1];
  if (!nextValue) {
    throw new Error('Missing value for --output');
  }

  return {
    outputRoot: path.resolve(process.cwd(), nextValue),
    replaceOutput,
  };
}

function assertReplaceableOutput(outputRoot) {
  const relative = path.relative(path.join(desktopRoot, 'out'), outputRoot);
  const isInsideOut = relative.length > 0 && !relative.startsWith('..') && !path.isAbsolute(relative);
  const basename = path.basename(outputRoot);
  if (!isInsideOut || !basename.startsWith('Codex-linux-')) {
    throw new Error(`Refusing to replace output outside desktop/out/Codex-linux-*: ${outputRoot}`);
  }
}

async function main() {
  const { outputRoot, replaceOutput } = parseCli(process.argv.slice(2));
  const assembledRoot = path.join(
    fs.mkdtempSync(path.join(os.tmpdir(), 'codex-runtime-stage-')),
    'runtime',
  );
  const buildOutputRoot = replaceOutput
    ? path.join(
        fs.mkdtempSync(path.join(desktopRoot, 'out', '.codex-linux-stage-output-')),
        'Codex-linux-x64',
      )
    : outputRoot;
  const summary = await buildCodexLinuxRuntime({
    outputRoot: buildOutputRoot,
    shellRoot: path.join(desktopRoot, 'out', 'Codex-linux-x64'),
    assembledRoot,
    codexShellRoot: path.resolve(desktopRoot, '..', 'codex', 'app'),
  });

  if (replaceOutput) {
    assertReplaceableOutput(outputRoot);
    fs.rmSync(outputRoot, { recursive: true, force: true });
    fs.renameSync(buildOutputRoot, outputRoot);
  }

  process.stdout.write(`${JSON.stringify({ ...summary, outputRoot }, null, 2)}\n`);
}

await main();
