import childProcess from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const desktopRoot = path.resolve(__dirname, '..');

function run(command, args, options = {}) {
  childProcess.execFileSync(command, args, {
    cwd: desktopRoot,
    stdio: 'inherit',
    ...options,
  });
}

function runRebuildOnly(modules) {
  const rebuildBin = path.join(desktopRoot, 'node_modules', '.bin', 'electron-rebuild');
  run(rebuildBin, ['-f', '--only', modules]);
}

function patchBetterSqliteMakefile() {
  const buildRoot = path.join(desktopRoot, 'node_modules', 'better-sqlite3', 'build');
  const makefilePath = path.join(
    buildRoot,
    'Makefile',
  );
  if (!fs.existsSync(makefilePath)) {
    throw new Error(`better-sqlite3 Makefile was not generated: ${makefilePath}`);
  }

  const source = fs.readFileSync(makefilePath, 'utf8');
  const patched = source
    .replace(
      'cmd_cc = $(CC.$(TOOLSET)) -o $@ $< $(GYP_CFLAGS) $(DEPFLAGS) $(CFLAGS.$(TOOLSET)) -c',
      () =>
        'cmd_cc = mkdir -p $(dir $(depfile)) && $(CC.$(TOOLSET)) -o $@ $< $(GYP_CFLAGS) $(DEPFLAGS) $(CFLAGS.$(TOOLSET)) -c',
    )
    .replace(
      'cmd_cxx = $(CXX.$(TOOLSET)) -o $@ $< $(GYP_CXXFLAGS) $(DEPFLAGS) $(CXXFLAGS.$(TOOLSET)) -c',
      () =>
        'cmd_cxx = mkdir -p $(dir $(depfile)) && $(CXX.$(TOOLSET)) -o $@ $< $(GYP_CXXFLAGS) $(DEPFLAGS) $(CXXFLAGS.$(TOOLSET)) -c',
    );

  if (patched === source) {
    throw new Error(`Could not patch dependency directory creation in ${makefilePath}`);
  }
  fs.writeFileSync(makefilePath, patched, 'utf8');

  for (const relativePath of [
    'better_sqlite3.target.mk',
    path.join('deps', 'sqlite3.target.mk'),
    'test_extension.target.mk',
  ]) {
    const targetPath = path.join(buildRoot, relativePath);
    if (!fs.existsSync(targetPath)) {
      continue;
    }
    fs.writeFileSync(
      targetPath,
      fs.readFileSync(targetPath, 'utf8').replaceAll(' -O3', ' -O2'),
      'utf8',
    );
  }
}

function buildBetterSqliteFromGeneratedMakefile() {
  const buildRoot = path.join(desktopRoot, 'node_modules', 'better-sqlite3', 'build');
  patchBetterSqliteMakefile();
  run('make', ['BUILDTYPE=Release'], { cwd: buildRoot });
}

function rebuildNativeModules() {
  try {
    runRebuildOnly('better-sqlite3');
  } catch (error) {
    process.stderr.write(
      '\nrebuild:natives: electron-rebuild failed for better-sqlite3; retrying with generated Makefile dependency directory guard.\n',
    );
    buildBetterSqliteFromGeneratedMakefile();
  }

  runRebuildOnly('node-pty');
}

rebuildNativeModules();
