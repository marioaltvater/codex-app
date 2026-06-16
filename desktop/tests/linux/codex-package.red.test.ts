import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from '@jest/globals';

import { desktopRoot, readDesktopFile } from './recovered-bundle.helpers';

type PackageJson = {
  scripts?: Record<string, string>;
};

function getScriptFilePathsFromCommand(command: string): string[] {
  const scriptPaths = new Set<string>();
  const regex = /node\s+\.\/scripts\/([^\s"']+)/g;
  let match: RegExpExecArray | null = regex.exec(command);

  while (match?.[1]) {
    scriptPaths.add(`scripts/${match[1]}`);
    match = regex.exec(command);
  }

  return Array.from(scriptPaths);
}

describe('Codex package staging RED contract', () => {
  test('desktop package scripts expose canonical codex-package staging commands', () => {
    const packageJson = JSON.parse(readDesktopFile('package.json')) as PackageJson;
    const scripts = packageJson.scripts ?? {};
    const requiredScripts = [
      'assemble:codex-runtime',
      'build:codex:linux',
      'stage:codex-package',
      'make:linux:arm64:deb',
    ];
    const scriptPaths = new Set<string>();

    for (const scriptName of requiredScripts) {
      expect(scripts[scriptName]).toBeDefined();
      const command = scripts[scriptName] as string;
      for (const relativeScriptPath of getScriptFilePathsFromCommand(command)) {
        scriptPaths.add(relativeScriptPath);
      }
    }

    const obsoleteScriptEntries = Object.entries(scripts).filter(
      ([name, command]) => /legacy/i.test(name) || /3-12/.test(name) || /legacy/i.test(command) || /3-12/.test(command),
    );
    expect(obsoleteScriptEntries).toHaveLength(0);

    expect(scriptPaths.size).toBeGreaterThan(0);

    for (const relativeScriptPath of scriptPaths) {
      expect(fs.existsSync(path.join(desktopRoot, relativeScriptPath))).toBe(true);
    }
  });

  test('codex staging scripts target the codex payload and avoid recovered-runtime coupling', () => {
    const packageJson = JSON.parse(readDesktopFile('package.json')) as PackageJson;
    const scripts = packageJson.scripts ?? {};
    const codexScriptCommands = [
      scripts['assemble:codex-runtime'],
      scripts['build:codex:linux'],
      scripts['stage:codex-package'],
    ].filter((command): command is string => typeof command === 'string');
    const scriptRelativePaths = new Set<string>();

    for (const command of codexScriptCommands) {
      for (const scriptPath of getScriptFilePathsFromCommand(command)) {
        scriptRelativePaths.add(scriptPath);
      }
    }

    expect(scriptRelativePaths.size).toBeGreaterThan(0);
    const joinedScriptSources = Array.from(scriptRelativePaths)
      .map((relativePath) => readDesktopFile(relativePath))
      .join('\n');
    expect(joinedScriptSources).toContain("path.join(repoRoot, 'codex', 'app', 'resources')");
    expect(joinedScriptSources).toContain("app.asar");
    expect(joinedScriptSources).toContain("resources");
    expect(joinedScriptSources).not.toContain("recovered/app-asar-extracted");

    for (const relativePath of scriptRelativePaths) {
      const source = readDesktopFile(relativePath);

      expect(source).not.toMatch(/codex-\d-\d+/);
      expect(source).not.toContain("app.asar.bak.");
      expect(source).not.toContain("rm -rf");
    }

    const assembleSource = readDesktopFile('scripts/assemble-codex-runtime.mjs');
    expect(assembleSource).toContain('function applyStringPatch(');
    expect(assembleSource).toContain('patch target not found');
  });

  test('codex staging scripts intentionally handle shell payload files that drift from current Linux shell', () => {
    const packageJson = JSON.parse(readDesktopFile('package.json')) as PackageJson;
    const scripts = packageJson.scripts ?? {};
    const codexScriptCommands = [
      scripts['assemble:codex-runtime'],
      scripts['build:codex:linux'],
      scripts['stage:codex-package'],
    ].filter((command): command is string => typeof command === 'string');
    const scriptRelativePaths = new Set<string>();

    for (const command of codexScriptCommands) {
      for (const scriptPath of getScriptFilePathsFromCommand(command)) {
        scriptRelativePaths.add(scriptPath);
      }
    }

    expect(scriptRelativePaths.size).toBeGreaterThan(0);

    const joinedScriptSources = Array.from(scriptRelativePaths)
      .map((relativePath) => readDesktopFile(relativePath))
      .join('\n');

    expect(joinedScriptSources).toContain('resources.pak');
    expect(joinedScriptSources).toContain('chrome_100_percent.pak');
    expect(joinedScriptSources).toContain('v8_context_snapshot.bin');
    expect(joinedScriptSources).toContain('icudtl.dat');
  });

  test('codex staging scripts preserve Linux native modules via app.asar.unpacked from the shell', () => {
    const packageJson = JSON.parse(readDesktopFile('package.json')) as PackageJson;
    const scripts = packageJson.scripts ?? {};
    const codexScriptCommands = [
      scripts['assemble:codex-runtime'],
      scripts['build:codex:linux'],
      scripts['stage:codex-package'],
    ].filter((command): command is string => typeof command === 'string');
    const scriptRelativePaths = new Set<string>();

    for (const command of codexScriptCommands) {
      for (const scriptPath of getScriptFilePathsFromCommand(command)) {
        scriptRelativePaths.add(scriptPath);
      }
    }

    expect(scriptRelativePaths.size).toBeGreaterThan(0);

    const joinedScriptSources = Array.from(scriptRelativePaths)
      .map((relativePath) => readDesktopFile(relativePath))
      .join('\n');

    expect(joinedScriptSources).toContain('app.asar.unpacked');
    expect(joinedScriptSources).toContain('Linux shell app.asar.unpacked');
  });

  test('codex payload prerequisites are present in repo for deterministic staging', () => {
    expect(fs.existsSync(path.join(desktopRoot, '..', 'codex', 'app', 'resources', 'app.asar'))).toBe(true);
    expect(fs.existsSync(path.join(desktopRoot, '..', 'codex', 'app', 'resources', 'codex'))).toBe(true);
    expect(fs.existsSync(path.join(desktopRoot, '..', 'codex', 'app', 'resources', 'rg'))).toBe(true);
  });

  test('bundled linux x64 rg helper is a native executable, not a dotslash launcher', () => {
    const rgPath = path.join(desktopRoot, 'resources', 'bin', 'linux-x64', 'rg');
    const rgBytes = fs.readFileSync(rgPath);
    const executableBits = fs.statSync(rgPath).mode & 0o111;

    expect(executableBits).not.toBe(0);
    expect(rgBytes.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46]))).toBe(true);
    expect(rgBytes.subarray(0, 256).toString('utf8')).not.toContain('dotslash');
  });

  test('linux release workflow hydrates helpers and writes concrete release note filenames', () => {
    const workflowSource = readDesktopFile('../.github/workflows/linux-release.yml');
    const helperUpdateSource = readDesktopFile('../scripts/codex-linux-helper-update.sh');

    expect(workflowSource).not.toContain('lfs: true');
    expect(workflowSource).toContain('Hydrate Linux codex helpers');
    expect(workflowSource).toContain('@openai/codex@0.139.0');
    expect(workflowSource).toContain('codex-path/rg');
    expect(workflowSource).not.toContain("-path '*/bin/rg'");
    expect(workflowSource).toContain("grep -aq 'dotslash'");
    expect(workflowSource).toContain('Verify Linux codex helpers');
    expect(workflowSource).toContain('desktop/resources/bin/linux-x64/codex');
    expect(workflowSource).toContain('desktop/resources/bin/linux-x64/rg');
    expect(workflowSource).toContain('file desktop/resources/bin/linux-x64/rg | grep -q ELF');
    expect(workflowSource).toContain('desktop/resources/bin/linux-x64/codex --version');
    expect(workflowSource).toContain('desktop/resources/bin/linux-x64/rg --version');
    expect(workflowSource).toContain('umask 022');
    expect(workflowSource).toContain('find out/Codex-linux-x64 -type d -exec chmod 0755 {} +');
    expect(workflowSource).toContain('build-linux-arm64-deb');
    expect(workflowSource).toContain('runs-on: ubuntu-22.04-arm');
    expect(workflowSource).toContain('--os=linux --cpu=arm64 @openai/codex@0.139.0');
    expect(workflowSource).toContain('desktop/resources/bin/linux-arm64/codex');
    expect(workflowSource).toContain('desktop/resources/bin/linux-arm64/rg');
    expect(workflowSource).toContain('desktop/resources/bin/linux-arm64/git');
    expect(workflowSource).toContain('CODEX_LINUX_HELPER_ARCH: linux-arm64');
    expect(workflowSource).toContain('Test Linux arm64 contracts');
    expect(workflowSource).toContain('Rebuild Linux arm64 native modules');
    expect(workflowSource).toContain('Package Linux arm64 app');
    expect(workflowSource).toContain('Make Linux arm64 deb');
    expect(workflowSource).toContain('electron-forge package --platform linux --arch arm64');
    expect(workflowSource).toContain('electron-forge make --platform linux --arch arm64 --targets deb --skip-package');
    expect(workflowSource).toContain('codex-app-linux-arm64-v${CURRENT_VERSION}.deb');
    expect(workflowSource).not.toContain('RELEASE_APPIMAGE_URL=');
    expect(workflowSource).not.toContain('--appimage-extract');
    expect(workflowSource).toContain('CURRENT_APPIMAGE_NAME=');
    expect(workflowSource).toContain('CURRENT_DEB_NAME=');
    expect(workflowSource).toContain('CURRENT_RPM_NAME=');
    expect(workflowSource).toContain('codex-app-linux-x64-v${CURRENT_VERSION}.AppImage');
    expect(workflowSource).toContain('codex-app-linux-x64-v${CURRENT_VERSION}.deb');
    expect(workflowSource).toContain('codex-app-linux-x64-v${CURRENT_VERSION}.rpm');
    expect(workflowSource).toContain('Linux x64 installers in this release:');
    expect(workflowSource).toContain('codex-app-linux-x64-installers');
    expect(workflowSource).toContain("find desktop/out/make -type f -name '*.rpm'");
    expect(workflowSource).toContain('- ${CURRENT_APPIMAGE_NAME}');
    expect(workflowSource).toContain('- ${CURRENT_DEB_NAME}');
    expect(workflowSource).toContain('- ${CURRENT_RPM_NAME}');
    expect(workflowSource).not.toContain('<current-version>');
    expect(helperUpdateSource).toContain('codex-path/rg');
    expect(helperUpdateSource).not.toContain("-path '*/bin/rg'");
    expect(helperUpdateSource).toContain('reject_dotslash_launcher');
    expect(helperUpdateSource).toContain('umask 022');
    expect(helperUpdateSource).toContain('normalize_packaged_app_permissions');
    expect(helperUpdateSource).toContain('dnf_action="reinstall"');
    expect(helperUpdateSource).toContain('codex-sudo dnf5 "$dnf_action" -y "$rpm_path"');
  });

  test('aur package repackages the canonical GitHub deb release without committed binaries', () => {
    const pkgbuildSource = readDesktopFile('../packaging/aur/openai-codex-desktop-bin/PKGBUILD');
    const srcInfoSource = readDesktopFile('../packaging/aur/openai-codex-desktop-bin/.SRCINFO');

    expect(pkgbuildSource).toContain('pkgname=openai-codex-desktop-bin');
    expect(pkgbuildSource).toContain('codex-app-linux-v${pkgver}.deb');
    expect(pkgbuildSource).toContain('/releases/download/v${pkgver}/codex-app-linux-v${pkgver}.deb');
    expect(pkgbuildSource).toContain('sha256sums=');
    expect(pkgbuildSource).toContain('bsdtar --no-same-owner -xf "${data_tar}"');
    expect(pkgbuildSource).toContain("provides=('codex-desktop')");
    expect(pkgbuildSource).toContain("conflicts=('codex-desktop')");

    expect(srcInfoSource).toContain('pkgbase = openai-codex-desktop-bin');
    expect(srcInfoSource).toContain('source = codex-app-linux-v26.422.21641.deb::https://github.com/am-will/codex-app/releases/download/v26.422.21641/codex-app-linux-v26.422.21641.deb');
    expect(srcInfoSource).toContain('sha256sums = 2fd92b58ee2a14df229bf75d8f4247115a55596cd6fbd222b74c981fa15d19ea');

    const aurDir = path.join(desktopRoot, '..', 'packaging', 'aur', 'openai-codex-desktop-bin');
    const aurFiles = fs.readdirSync(aurDir);
    expect(aurFiles).not.toEqual(expect.arrayContaining([
      expect.stringMatching(/\.(deb|rpm|AppImage|pkg\.tar\.zst)$/),
    ]));
  });
});
