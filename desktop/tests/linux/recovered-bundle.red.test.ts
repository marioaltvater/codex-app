import fs from 'node:fs';
import childProcess from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, test } from '@jest/globals';

import {
  RECOVERED_CODEX_CLI_PATH,
  RECOVERED_GIT_EXECUTABLE_PATH,
  RECOVERED_RG_EXECUTABLE_PATH,
  RECOVERED_WEBVIEW_DEV_SERVER_PORT,
  RECOVERED_WEBVIEW_DEV_SERVER_URL,
  RECOVERED_WEBVIEW_ROOT,
} from '../../dev/recovered-webview-dev-server';
import {
  desktopRoot,
  readDesktopFile,
  readRecoveredAsset,
  readRecoveredBuildFile,
  readRecoveredMainBuildFile,
  readRecoveredRendererEntry,
  readRecoveredWebviewIndex,
  recoveredBuildRoot,
  recoveredRoot,
  getRecoveredRendererEntryFileName,
  findRecoveredAsset,
} from './recovered-bundle.helpers';

describe('Recovered Codex bundle RED contract', () => {
  const readRecoveredPackageJson = () =>
    JSON.parse(readDesktopFile('recovered/app-asar-extracted/package.json')) as {
      version?: string;
      buildNumber?: string;
      codexBuildNumber?: string;
    };
  const readRefreshManifest = () =>
    JSON.parse(readDesktopFile('recovered/refresh-manifest.json')) as {
      sourceType?: 'dmg' | 'app-asar' | null;
      dmgPath?: string | null;
      dmgSha256?: string | null;
      appAsarPath?: string | null;
      appAsarSha256?: string | null;
      version?: string | null;
      buildNumber?: string | null;
      electronVersion?: string | null;
      patchSummary?: {
        authWebview?: {
          pluginsPage?: { results: Array<{ label: string }> };
          pluginsCards?: { results: Array<{ label: string }> };
        };
      };
    };
  const localAppAsarPath = path.resolve(
    desktopRoot,
    '..',
    'codex-dmg',
    'Codex.app',
    'Contents',
    'Resources',
    'app.asar',
  );
  const newDmgPath = path.resolve(desktopRoot, '..', 'Codex.dmg');
  const localRefreshArgs = fs.existsSync(newDmgPath)
    ? ['--dmg', newDmgPath]
    : fs.existsSync(localAppAsarPath)
      ? ['--app-asar', localAppAsarPath]
      : null;
  const testWithLocalSource = localRefreshArgs ? test : test.skip;
  const readRecoveredWebviewAssetSources = () => {
    const assetsRoot = path.join(recoveredRoot, 'webview', 'assets');

    return fs
      .readdirSync(assetsRoot)
      .filter((entry) => entry.endsWith('.js'))
      .map((entry) => fs.readFileSync(path.join(assetsRoot, entry), 'utf8'));
  };

  testWithLocalSource(
    'canonical refresh script patches the new local source bundle into a temp recovered bundle',
    () => {
      const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-refresh-test-'));
      const outputRoot = path.join(tempRoot, 'app-asar-extracted');

      const result = childProcess.spawnSync(
        process.execPath,
        [
          'scripts/refresh-recovered-from-dmg.mjs',
          ...localRefreshArgs!,
          '--output',
          outputRoot,
        ],
        {
          cwd: desktopRoot,
          encoding: 'utf8',
          maxBuffer: 20 * 1024 * 1024,
          timeout: 180_000,
        },
      );

      expect(result.status).toBe(0);
      expect(result.stderr).toBe('');

      const summary = JSON.parse(result.stdout) as {
        outputRoot: string;
        sourceType: 'dmg' | 'app-asar';
        version: string;
        buildNumber: string | null;
        electronVersion: string | null;
        dmgSha256: string | null;
        appAsarSha256: string | null;
        patchSummary: Record<string, { results: Array<{ label: string; patched: boolean; skipped: boolean }> }>;
      };
      const mainBundle = fs.readFileSync(
        path.join(
          outputRoot,
          '.vite',
          'build',
          fs.readdirSync(path.join(outputRoot, '.vite', 'build')).find((entry) =>
            /^main-.+\.js$/.test(entry),
          ) ?? '',
        ),
        'utf8',
      );
      const outputAssetsRoot = path.join(outputRoot, 'webview', 'assets');
      const rendererEntry = fs.readFileSync(
        path.join(
          outputAssetsRoot,
          fs
            .readdirSync(outputAssetsRoot)
            .find((entry) => entry.startsWith('index-') && entry.endsWith('.js')) ?? '',
        ),
        'utf8',
      );
      const readOutputAsset = (prefix: string) =>
        fs.readFileSync(
          path.join(
            outputAssetsRoot,
            fs.readdirSync(outputAssetsRoot).find((entry) =>
              entry.startsWith(prefix) && entry.endsWith('.js'),
            ) ?? '',
          ),
          'utf8',
        );
      const loginRouteBundle = readOutputAsset('login-route-');
      const composerBundle = readOutputAsset('composer-');
      const pluginInstallFlowBundle = readOutputAsset('use-plugin-install-flow-');
      const appShellBundle = readOutputAsset('app-shell-');
      const appMainBundle = readOutputAsset('app-main-');
      const modelSettingsBundle = fs.readFileSync(
        path.join(
          outputRoot,
          'webview',
          'assets',
          fs.readdirSync(outputAssetsRoot).find((entry) =>
            entry.startsWith('use-model-settings-') && entry.endsWith('.js'),
          ) ?? '',
        ),
        'utf8',
      );
      const pluginsPageBundle = fs.readFileSync(
        path.join(
          outputAssetsRoot,
          fs.readdirSync(outputAssetsRoot).find((entry) =>
            entry.startsWith('plugins-page-') && entry.endsWith('.js'),
          ) ?? '',
        ),
        'utf8',
      );
      const pluginsCardsBundle = fs.readFileSync(
        path.join(
          outputAssetsRoot,
          fs.readdirSync(outputAssetsRoot).find((entry) =>
            entry.startsWith('plugins-cards-grid-') && entry.endsWith('.js'),
          ) ?? '',
        ),
        'utf8',
      );

      const recoveredPackageJson = JSON.parse(
        fs.readFileSync(path.join(outputRoot, 'package.json'), 'utf8'),
      ) as {
        version?: string;
        buildNumber?: string;
        codexBuildNumber?: string;
      };

      expect(summary.outputRoot).toBe(outputRoot);
      expect(summary.version).toBe(recoveredPackageJson.version);
      expect(summary.buildNumber).toBe(recoveredPackageJson.buildNumber ?? recoveredPackageJson.codexBuildNumber);
      expect(summary.electronVersion).toMatch(/^\d+\.\d+\.\d+$/);
      expect(summary.appAsarSha256).toMatch(/^[a-f0-9]{64}$/);
      if (summary.sourceType === 'dmg') {
        expect(summary.dmgSha256).toMatch(/^[a-f0-9]{64}$/);
      } else {
        expect(summary.dmgSha256).toBeNull();
      }
      expect(mainBundle).toContain('openUrlWithLinuxBrowserSession');
      expect(mainBundle).toContain('require(`../../scripts/linux-browser-launch.js`)');
      expect(mainBundle).not.toContain('require(`../../../../scripts/linux-browser-launch.js`)');
      expect(mainBundle).toMatch(
        /\(n===`win32`\|\|n===`linux`\)\?\{titleBarStyle:`hidden`,titleBarOverlay:[A-Za-z_$][\w$]*\(\)\}/,
      );
      expect(mainBundle).toContain(
        'process.platform===`linux`?{color:`#2b2f36`,symbolColor:`#ffffff`',
      );
      expect(mainBundle).toContain(
        'if(process.platform!==`win32`&&process.platform!==`linux`||t!==`primary`)return;',
      );
      expect(mainBundle).toContain(
        '(process.platform===`win32`||process.platform===`linux`)?{autoHideMenuBar:!0}:{}',
      );
      expect(mainBundle).toContain(
        '(process.platform===`win32`||process.platform===`linux`)&&j.removeMenu()',
      );
      expect(mainBundle).toContain('function linuxResolveEditorTarget(');
      expect(mainBundle).toMatch(
        /\.filter\(t=>\{try\{return!!t&&[a-z]\.existsSync\(t\)\}catch\{return!1\}\}\)/,
      );
      expect(loginRouteBundle).toContain('useExternalBrowser:!0');
      expect(composerBundle).toContain(
        'C=[];if((e.patchBatches==null||e.patchBatches.length===1)&&e.unifiedDiff.length>0',
      );
      expect(summary.patchSummary.modelSettings.results).toEqual([]);
      expect(pluginInstallFlowBundle).toContain(
        'if(!u&&s){A.dispatchMessage(`open-in-browser`,{url:s,useExternalBrowser:!0});return}',
      );
      expect(pluginInstallFlowBundle).toContain(
        'openInBrowser:e=>{A.dispatchMessage(`open-in-browser`,{url:e,useExternalBrowser:!0})}',
      );
      expect(pluginInstallFlowBundle).toContain(
        'A.dispatchMessage(`open-in-browser`,{url:a,useExternalBrowser:!0})',
      );
      expect(pluginInstallFlowBundle).toContain(
        'case`browser-fallback`:D({appId:e.appId,status:`pending`}),s&&A.dispatchMessage(`open-in-browser`,{url:s,useExternalBrowser:!0});return;',
      );
      expect(appShellBundle).toContain(
        'return(e===`windows`||e===`linux`)&&window.electronBridge?.showApplicationMenu!=null',
      );
      expect(appMainBundle).toContain('sanitizeCodexStatsigBootstrapUser');
      expect(appMainBundle).toContain('isCodexStatsigSafeValue');
      expect(summary.patchSummary.authWebview.login.results).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            label: 'post-login statsig bootstrap drops unsupported custom values',
          }),
        ]),
      );
      expect(pluginsCardsBundle).toContain('plugins.card.install');
      expect(summary.patchSummary.authWebview.pluginsPage.results).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            label: 'apps page app connect requests native external browser',
          }),
          expect.objectContaining({
            label: 'apps page openInBrowser callback requests native external browser',
          }),
          expect.objectContaining({
            label: 'apps page install url requests native external browser',
          }),
          expect.objectContaining({
            label: 'apps page resolved url requests native external browser',
          }),
          expect.objectContaining({
            label: 'apps page browser fallback opens install url',
          }),
        ]),
      );
      expect(summary.patchSummary.authWebview.pluginsCards.results).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            label: 'plugin install app connect requests native external browser',
          }),
          expect.objectContaining({
            label: 'plugin install direct install url requests native external browser',
          }),
          expect.objectContaining({
            label: 'plugin install browser fallback opens install url',
          }),
        ]),
      );
      expect(summary.patchSummary.mainProcess.results).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ label: 'git origins existing-path filter' }),
          expect.objectContaining({ label: 'linux auth browser session handoff' }),
          expect.objectContaining({ label: 'linux opaque primary window background' }),
          expect.objectContaining({
            label: 'linux title bar overlay uses high contrast controls',
          }),
          expect.objectContaining({
            label: 'linux title bar overlay refreshes on theme changes',
          }),
          expect.objectContaining({ label: 'linux primary window uses custom title bar' }),
          expect.objectContaining({ label: 'linux open-in target registry' }),
        ]),
      );
    },
    180_000,
  );

  test('desktop vendors the extracted compiled Codex bundle', () => {
    expect(fs.existsSync(path.join(recoveredBuildRoot, 'bootstrap.js'))).toBe(true);
    expect(fs.existsSync(path.join(recoveredBuildRoot, 'worker.js'))).toBe(true);
    expect(
      fs.readdirSync(recoveredBuildRoot).some((entry) => /^main-.+\.js$/.test(entry)),
    ).toBe(true);
    expect(fs.existsSync(path.join(recoveredBuildRoot, 'preload.js'))).toBe(true);
    expect(fs.existsSync(path.join(recoveredRoot, 'webview', 'index.html'))).toBe(true);
    expect(fs.existsSync(path.join(recoveredRoot, 'skills'))).toBe(true);
  });

  test('recovered webview sanitizes unsupported Statsig bootstrap custom fields', () => {
    const appMainBundle = readRecoveredAsset('app-main-');

    expect(appMainBundle).toContain('sanitizeCodexStatsigBootstrapUser');
    expect(appMainBundle).toContain('isCodexStatsigSafeValue');
    expect(appMainBundle).toContain(
      'isCodexStatsigSafeValue(e){return e===void 0||typeof e==`string`',
    );
    expect(appMainBundle).not.toContain('JA.parse(JSON.parse(l))');
    expect(appMainBundle).not.toContain(
      'isCodexStatsigSafeValue(e){return e==null||typeof e==`string`',
    );
  });

  test('recovered webview bridge keeps renderer logging non-recursive on Linux', () => {
    const preloadSource = readRecoveredBuildFile('preload.js');
    const vscodeApiBundle = readRecoveredAsset('vscode-api-');

    expect(preloadSource).toContain('Codex preload failed to forward message from view');
    expect(preloadSource).not.toContain('return}throw n}}');
    expect(vscodeApiBundle).toContain(
      'if(e?.type===`log-message`)return;let t=!1',
    );
    expect(vscodeApiBundle).toContain(
      'typeof n?.sendMessageFromView==`function`',
    );
    expect(vscodeApiBundle).toContain(
      'Promise.resolve(n.sendMessageFromView(r)).catch(()=>{})',
    );
    expect(vscodeApiBundle).toContain(
      'let r=new CustomEvent(`codex-message-from-view`,{detail:e});t&&(r.__codexForwardedViaBridge=!0);try{window.dispatchEvent(r)}catch{}',
    );
    expect(vscodeApiBundle).not.toContain('n.sendMessageFromView(r).catch');
    expect(vscodeApiBundle).not.toContain('let i=n.sendMessageFromView(r);i?.catch?.');
    expect(vscodeApiBundle).not.toContain('setTimeout(()=>{try{let i=n.sendMessageFromView(r)');
    expect(vscodeApiBundle).not.toContain('Failed to dispatch message from view');
    expect(vscodeApiBundle).not.toContain('hr.warning(`Failed to send message from view`');
  });

  test('recovered review source tab tolerates restored missing hook deps', () => {
    const reviewFileSourceTabBundle = readRecoveredAsset('review-file-source-tab-');

    expect(reviewFileSourceTabBundle).toContain(
      'function xo(e,t){if(t==null||e==null)return!1;',
    );
    expect(reviewFileSourceTabBundle).not.toContain(
      'function xo(e,t){if(t===null)return!1;for(var n=0;n<t.length&&n<e.length',
    );
  });

  test('recovered bootstrap only requires sibling build chunks that are vendored in git', () => {
    const bootstrapSource = readRecoveredBuildFile('bootstrap.js');
    const requiredSiblings = [
      ...bootstrapSource.matchAll(/require\((?:'|")\.\/([^'"]+)(?:'|")\)/g),
      ...bootstrapSource.matchAll(/require\(`\.\/([^`]+)`\)/g),
    ]
      .map((match) => match[1])
      .filter((entry) => entry.endsWith('.js'));

    expect(requiredSiblings.length).toBeGreaterThan(0);

    for (const sibling of new Set(requiredSiblings)) {
      expect(fs.existsSync(path.join(recoveredBuildRoot, sibling))).toBe(true);
    }
  });

  test('assembly script normalizes Linux native modules into the packaged runtime', () => {
    const assembleScript = readDesktopFile('scripts/assemble-codex-runtime.mjs');

    expect(assembleScript).toContain('resolveLinuxNativeModuleSourceRoot');
    expect(assembleScript).toContain('assertLinuxNativeModule');
    expect(assembleScript).toContain(
      "path.join(extractedAppRoot, 'node_modules', relativePath)",
    );
    expect(assembleScript).toContain('expectedElectronAbi');
    expect(assembleScript).toContain("'better-sqlite3'");
    expect(assembleScript).toContain("'better_sqlite3.node'");
    expect(assembleScript).toContain("'node-pty'");
    expect(assembleScript).toContain("'pty.node'");
    expect(assembleScript).toContain("'node-pty.node'");
    expect(assembleScript).toContain('normalizeRuntimeDependencies(extractedAppRoot)');
    expect(assembleScript).toContain('normalizeNativeModules(extractedAppRoot)');
    expect(assembleScript.indexOf('normalizeRuntimeDependencies(extractedAppRoot)')).toBeLessThan(
      assembleScript.indexOf('normalizeNativeModules(extractedAppRoot)'),
    );
    expect(assembleScript).toContain('collectRuntimeDependencyPackages');
    expect(assembleScript).toContain("'tslib'");
    expect(assembleScript).toContain("'better-sqlite3'");
    expect(assembleScript).toContain("'node-pty'");
    expect(assembleScript).toContain(
      'Could not locate rebuilt Linux native modules under any candidate root',
    );
  });

  test('desktop package.json boots the recovered bundle with the expected Electron runtime deps', () => {
    const packageJson = JSON.parse(readDesktopFile('package.json')) as {
      main?: string;
      version?: string;
      codexBuildNumber?: string;
      devDependencies?: Record<string, string>;
      dependencies?: Record<string, string>;
      scripts?: Record<string, string>;
    };
    const recoveredPackageJson = readRecoveredPackageJson();
    const recoveredRuntimePackageJson = JSON.parse(
      readDesktopFile('recovered/app-asar-extracted/package.json'),
    ) as {
      dependencies?: Record<string, string>;
    };
    const manifest = readRefreshManifest();
    const bootstrapSource = readDesktopFile('recovered/app-asar-extracted/.vite/build/bootstrap.js');
    const preloadSource = readDesktopFile('recovered/app-asar-extracted/.vite/build/preload.js');

    expect(packageJson.main).toBe('recovered/app-asar-extracted/.vite/build/bootstrap.js');
    expect(packageJson.version).toBe(recoveredPackageJson.version);
    expect(packageJson.codexBuildNumber).toBe(
      recoveredPackageJson.buildNumber ?? recoveredPackageJson.codexBuildNumber,
    );
    expect(manifest.electronVersion).toMatch(/^\d+\.\d+\.\d+$/);
    expect(packageJson.devDependencies?.electron).toBe(manifest.electronVersion);
    expect(packageJson.dependencies?.['better-sqlite3']).toBe(
      recoveredRuntimePackageJson.dependencies?.['better-sqlite3']?.replace(/^\^/, ''),
    );
    expect(packageJson.devDependencies?.['@electron/rebuild']).toBeDefined();
    expect(packageJson.dependencies?.['better-sqlite3']).toBeDefined();
    expect(packageJson.dependencies?.['node-pty']).toBeDefined();
    expect(packageJson.dependencies?.tslib).toBeDefined();
    expect(packageJson.scripts?.['rebuild:natives']).toBe(
      'node ./scripts/rebuild-native-modules.mjs',
    );
    const rebuildNativesSource = readDesktopFile('scripts/rebuild-native-modules.mjs');
    expect(rebuildNativesSource).toContain('electron-rebuild');
    expect(rebuildNativesSource).toContain('mkdir -p $(dir $(depfile))');
    expect(packageJson.scripts?.start).toContain('npm run rebuild:natives');
    expect(packageJson.scripts?.package).toContain('npm run rebuild:natives');
    expect(packageJson.scripts?.make).toContain('npm run rebuild:natives');
    expect(packageJson.scripts?.['make:linux']).toContain('electron-forge make --platform linux');
    expect(bootstrapSource).toContain('Desktop bootstrap failed to start the main app');
    expect(bootstrapSource).toContain('runMainAppStartup');
    expect(bootstrapSource).toContain(
      'process.platform===`linux`&&typeof process.resourcesPath==`string`',
    );
    expect(bootstrapSource).toContain(
      '(()=>{try{process.stderr?.writable&&console.error(',
    );
    expect(preloadSource).toContain(';try{await e.ipcRenderer.invoke(');
    expect(preloadSource).not.toContain(',try{await e.ipcRenderer.invoke(');
  });

  test('tracked refresh manifest records the source metadata for the current recovered bundle', () => {
    const manifest = readRefreshManifest();
    const recoveredPackageJson = readRecoveredPackageJson();

    expect(manifest.sourceType).toBe('dmg');
    expect(manifest.appAsarPath).toContain('/Codex.app/Contents/Resources/app.asar');
    expect(manifest.appAsarSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(manifest.dmgPath).toMatch(/\/Codex\.dmg$/);
    expect(manifest.dmgSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(manifest.version).toBe(recoveredPackageJson.version);
    expect(manifest.buildNumber).toBe(recoveredPackageJson.buildNumber ?? recoveredPackageJson.codexBuildNumber);
    expect(manifest.electronVersion).toMatch(/^\d+\.\d+\.\d+$/);
    expect(manifest.patchSummary?.authWebview?.pluginsPage?.results).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          label: 'apps page app connect requests native external browser',
        }),
        expect.objectContaining({
          label: 'apps page openInBrowser callback requests native external browser',
        }),
        expect.objectContaining({
          label: 'apps page install url requests native external browser',
        }),
        expect.objectContaining({
          label: 'apps page resolved url requests native external browser',
        }),
        expect.objectContaining({
          label: 'apps page browser fallback opens install url',
        }),
      ]),
    );
    expect(manifest.patchSummary?.authWebview?.pluginsCards?.results).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          label: 'plugin install app connect requests native external browser',
        }),
        expect.objectContaining({
          label: 'plugin install direct install url requests native external browser',
        }),
        expect.objectContaining({
          label: 'plugin install browser fallback opens install url',
        }),
      ]),
    );
  });

  test('webview index resolves the active renderer entry instead of pinning a full-app bundle name', () => {
    const webviewIndex = readRecoveredWebviewIndex();
    const rendererEntryFileName = getRecoveredRendererEntryFileName();
    const rendererEntry = readRecoveredRendererEntry();

    expect(rendererEntryFileName).toMatch(/^index-.+\.js$/);
    expect(webviewIndex).toContain(
      `<script type="module" crossorigin src="./assets/${rendererEntryFileName}">`,
    );
    expect(rendererEntry).toContain('app-main-');
    expect(rendererEntry).toContain('preload-helper-');
  });

  test('renderer entry keeps ChatGPT auth handoff and branch defaults wired through the active bundle', () => {
    const assetSources = readRecoveredWebviewAssetSources();
    const loginRoute = readRecoveredAsset('login-route-');

    expect(assetSources.some((source) => source.includes('loginWithChatGpt'))).toBe(true);
    expect(assetSources.some((source) => source.includes('open-in-browser'))).toBe(true);
    expect(loginRoute).toContain('useExternalBrowser:!0');
  });

  test('renderer entry keeps the browser pane enabled for Linux desktop flows', () => {
    const assetsRoot = path.join(recoveredRoot, 'webview', 'assets');
    const composerBundles = fs
      .readdirSync(assetsRoot)
      .filter((entry) => entry.startsWith('composer-') && entry.endsWith('.js'))
      .map((entry) => fs.readFileSync(path.join(assetsRoot, entry), 'utf8'));
    const assetSources = readRecoveredWebviewAssetSources();

    expect(assetSources.some((source) => source.includes('toggleBrowserPanel'))).toBe(true);
    expect(assetSources.some((source) => source.includes('electron-desktop-features-changed'))).toBe(
      true,
    );
    expect(composerBundles.some((source) => source.includes('set-thread-goal'))).toBe(true);
    expect(composerBundles.some((source) => source.includes('set-thread-goal-status'))).toBe(
      true,
    );
    expect(composerBundles.some((source) => source.includes('clear-thread-goal'))).toBe(true);
    expect(
      assetSources.some((source) =>
        /if\(\([a-z]\.patchBatches==null\|\|[a-z]\.patchBatches\.length===1\)&&[a-z]\.unifiedDiff\.length>0/.test(
          source,
        ),
      ),
    ).toBe(true);
  });

  test('plugins page enables the custom title menu on Linux', () => {
    const appShell = readRecoveredAsset('app-shell-');

    expect(appShell).toContain(
      'return(e===`windows`||e===`linux`)&&window.electronBridge?.showApplicationMenu!=null',
    );
    expect(appShell).toContain('window.electronBridge?.showApplicationMenu');
    expect(appShell).toContain('windowsMenuBar.file');
  });

  test('model settings patch hooks remain available even when the latest upstream bundle skips them', () => {
    const modelSettingsSource = readRecoveredAsset('use-model-settings-');
    const assetSources = readRecoveredWebviewAssetSources();
    const assembleScript = readDesktopFile('scripts/assemble-codex-runtime.mjs');
    const manifest = JSON.parse(
      fs.readFileSync(path.join(desktopRoot, 'recovered', 'refresh-manifest.json'), 'utf8'),
    ) as {
      patchSummary: {
        modelSettings: {
          results: unknown[];
        };
      };
    };

    expect(modelSettingsSource).toContain('model_reasoning_effort');
    expect(modelSettingsSource).toContain('modelProvider:');
    expect(modelSettingsSource).toContain('modelProviders:');
    expect(modelSettingsSource).toContain('profiles:');
    expect(assetSources.some((source) => source.includes('set-default-model-config-for-host'))).toBe(
      true,
    );
    expect(assembleScript).toContain('model settings saved-config cwd fallback');
    expect(assembleScript).toContain('model settings direct user config write');
    expect(assembleScript).toContain('model settings config path hook position');
    expect(manifest.patchSummary.modelSettings.results).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          label: 'model settings expose provider metadata',
        }),
        expect.objectContaining({
          label: 'model settings accepts provider argument',
        }),
        expect.objectContaining({
          label: 'model settings preserves provider metadata in conversations',
        }),
      ]),
    );
  });

  test('forge packaging includes the recovered bundle path', () => {
    const forgeConfig = readDesktopFile('forge.config.ts');

    expect(forgeConfig).toContain('/recovered');
    expect(forgeConfig).toContain('/recovered/app-asar-extracted/node_modules');
    expect(forgeConfig).toContain('/node_modules/node-pty/prebuilds');
    expect(forgeConfig).toContain("icon: linuxPackagerIcon");
    expect(forgeConfig).toContain("icon: linuxAppImageIconSet");
    expect(forgeConfig).toContain("CODEX_LINUX_HELPER_ARCH ?? 'linux-x64'");
    expect(forgeConfig).toContain("'linux-arm64'");
    expect(forgeConfig).toContain("path.join(linuxHelperResourceRoot, 'codex')");
    expect(forgeConfig).toContain("path.join(linuxHelperResourceRoot, 'rg')");
    expect(forgeConfig).toContain('new AutoUnpackNativesPlugin');
    expect(forgeConfig).toContain('new MakerDeb');
    expect(forgeConfig).toContain('new MakerRpm');
    expect(forgeConfig).toContain("name: '@reforged/maker-appimage'");
  });

  test('linux branding assets are vendored for package metadata and recovered UI chrome', () => {
    expect(fs.existsSync(path.join(desktopRoot, 'assets', 'icons', 'codex-logo-32.png'))).toBe(true);
    expect(fs.existsSync(path.join(desktopRoot, 'assets', 'icons', 'codex-logo-64.png'))).toBe(true);
    expect(fs.existsSync(path.join(desktopRoot, 'assets', 'icons', 'codex-logo-128.png'))).toBe(true);
    expect(fs.existsSync(path.join(desktopRoot, 'assets', 'icons', 'codex-logo-256.png'))).toBe(true);
    expect(fs.existsSync(path.join(desktopRoot, 'assets', 'icons', 'codex-logo-512.png'))).toBe(true);
    expect(
      fs.existsSync(
        path.join(recoveredRoot, 'webview', 'assets', findRecoveredAsset('app-', '.png')),
      ),
    ).toBe(true);
  });

  test('dev startup wires a local recovered webview server on the renderer port', () => {
    const forgeConfig = readDesktopFile('forge.config.ts');

    expect(RECOVERED_WEBVIEW_DEV_SERVER_PORT).toBe(5175);
    expect(RECOVERED_WEBVIEW_DEV_SERVER_URL).toBe('http://127.0.0.1:5175/');
    expect(RECOVERED_CODEX_CLI_PATH).toBe(
      path.join(desktopRoot, 'resources', 'bin', 'linux-x64', 'codex'),
    );
    expect(RECOVERED_GIT_EXECUTABLE_PATH).toBe(
      path.join(desktopRoot, 'resources', 'bin', 'linux-x64', 'git'),
    );
    expect(RECOVERED_RG_EXECUTABLE_PATH).toBe(
      path.join(desktopRoot, 'resources', 'bin', 'linux-x64', 'rg'),
    );
    expect(RECOVERED_WEBVIEW_ROOT).toBe(
      path.join(desktopRoot, 'recovered', 'app-asar-extracted', 'webview'),
    );
    expect(fs.existsSync(path.join(RECOVERED_WEBVIEW_ROOT, 'index.html'))).toBe(true);
    expect(fs.existsSync(RECOVERED_CODEX_CLI_PATH)).toBe(true);
    expect(fs.existsSync(RECOVERED_GIT_EXECUTABLE_PATH)).toBe(true);
    expect(fs.existsSync(RECOVERED_RG_EXECUTABLE_PATH)).toBe(true);
    expect(forgeConfig).toContain('preStart');
    expect(forgeConfig).toContain('applyRecoveredLinuxHelperEnv');
    expect(forgeConfig).toContain('ensureRecoveredWebviewDevServer');
    expect(forgeConfig).toContain('closeRecoveredWebviewDevServer');
  });

  test('main bundle keeps Linux browser-session auth handoff and skips nonexistent git origin paths', () => {
    const mainSource = readRecoveredMainBuildFile();
    const linuxTargetMatches = mainSource.match(/linux:\{/g) ?? [];

    expect(mainSource).toContain('useExternalBrowser===!0');
    expect(mainSource).toContain('openUrlWithLinuxBrowserSession');
    expect(mainSource).toContain('function linuxResolveEditorTarget(');
    expect(mainSource).toContain('id:`cursor`');
    expect(mainSource).toContain('linuxCursor');
    expect(mainSource).toContain('id:`fileManager`');
    expect(mainSource).toContain('linuxFileManager');
    expect(mainSource).toMatch(
      /linuxFileManagerDetect\(\)\{return [A-Za-z$_]+\(`xdg-open`\)\?\?linuxResolveAbsoluteCommand\(`\/usr\/bin\/xdg-open`\)\}/,
    );
    expect(linuxTargetMatches.length).toBeGreaterThan(5);
    expect(mainSource).toMatch(
      /\)\.filter\([a-z]=>\{try\{return!![a-z]&&[a-z]\.existsSync\([a-z]\)\}catch\{return!1\}\}\),[a-z]=[a-z]\.[A-Za-z$_]+\(\),\{origins:/,
    );
    expect(mainSource).toContain('hostConfig:e.hostConfig');
  });

  test('git worker exposes the refreshed repo-watch and host-path contract', () => {
    const workerSource = readRecoveredBuildFile('worker.js');

    expect(workerSource).toContain('`stable-metadata`');
    expect(workerSource).toContain('watchForGitInit');
    expect(workerSource).toContain('`codex-home`');
    expect(workerSource).toContain('`platform-family`');
    expect(workerSource).toContain('`fs-watch`');
    expect(workerSource).toContain('`worker-exit`');

    const assembleScript = readDesktopFile('scripts/assemble-codex-runtime.mjs');
    expect(assembleScript).toContain('git worker normalize absolute patch headers');
    expect(assembleScript).toContain('git worker normalize diff before apply');
    expect(assembleScript).toContain('git worker normalize diff for temp index');
    expect(assembleScript).toContain('git worker force-add ignored diff paths in temp index');
    expect(assembleScript).toContain('git worker force-add ignored snapshot paths');
    expect(assembleScript).toContain('git worker force-add ignored existing apply-patch paths');
  });

  test('desktop exposes a dedicated codex staging script that reuses the Linux shell', () => {
    const packageJson = JSON.parse(readDesktopFile('package.json')) as {
      scripts?: Record<string, string>;
    };
    const stagingScript = readDesktopFile('scripts/stage-codex-package.mjs');

    expect(packageJson.scripts?.['stage:codex-package']).toBe(
      'node ./scripts/stage-codex-package.mjs',
    );
    expect(packageJson.scripts?.['build:codex:linux']).toBe(
      'node ./scripts/build-codex-linux-runtime.mjs',
    );
    expect(packageJson.scripts?.['make:linux:arm64:deb']).toBe(
      'npm run rebuild:natives && CODEX_LINUX_HELPER_ARCH=linux-arm64 electron-forge make --platform linux --arch arm64 --targets deb',
    );
    expect(stagingScript).toContain(
      "import { buildCodexLinuxRuntime } from './build-codex-linux-runtime.mjs';",
    );
    expect(stagingScript).toContain(
      "shellRoot: path.join(desktopRoot, 'out', 'Codex-linux-x64'),",
    );
    expect(stagingScript).toContain(
      "codexShellRoot: path.resolve(desktopRoot, '..', 'codex', 'app'),",
    );
    expect(stagingScript).toContain('buildCodexLinuxRuntime({');
    expect(stagingScript).toContain('--replace-output');

    const forgeConfig = readDesktopFile('forge.config.ts');
    expect(forgeConfig).toContain("license: 'LicenseRef-Proprietary'");
    expect(forgeConfig).toContain("name: 'codex-desktop'");
  });
});
