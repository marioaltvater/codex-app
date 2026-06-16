import childProcess from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import asar from '@electron/asar';

import {
  assertLinuxNativeModule,
  normalizeNativeModules,
  normalizeRuntimeDependencies,
  patchExtractedCodexApp,
  resolveElectronAbi,
} from './assemble-codex-runtime.mjs';
import { buildCodexLinuxRuntime } from './build-codex-linux-runtime.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const desktopRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(desktopRoot, '..');

function parseArgValue(argv, name) {
  const index = argv.indexOf(name);
  if (index === -1) {
    return null;
  }
  const value = argv[index + 1];
  if (!value) {
    throw new Error(`Missing value for ${name}`);
  }
  return value;
}

function parseCli(argv) {
  return {
    outputRoot: parseArgValue(argv, '--output-root')
      ? path.resolve(process.cwd(), parseArgValue(argv, '--output-root'))
      : null,
    dmgPath: path.resolve(
      process.cwd(),
      parseArgValue(argv, '--dmg') ?? path.join(desktopRoot, 'tmp', 'upstream-26.602', 'Codex.dmg'),
    ),
    workRoot: path.resolve(
      process.cwd(),
      parseArgValue(argv, '--work-root') ?? path.join(desktopRoot, 'tmp', 'smoke-codex-linux-runtime'),
    ),
    timeoutMs: Number.parseInt(parseArgValue(argv, '--timeout-ms') ?? '60000', 10),
    shellRoot: path.resolve(
      process.cwd(),
      parseArgValue(argv, '--shell-root') ?? path.join(desktopRoot, 'out', 'Codex-linux-x64'),
    ),
    nativeModulesRoot: parseArgValue(argv, '--native-modules-root')
      ? path.resolve(process.cwd(), parseArgValue(argv, '--native-modules-root'))
      : null,
    keep: argv.includes('--keep'),
    noPatch: argv.includes('--no-patch'),
    debugBootstrap: argv.includes('--debug-bootstrap'),
    overlayCodexShellAssets: argv.includes('--overlay-codex-shell-assets'),
    useUpstreamNativeModules: argv.includes('--use-upstream-native-modules'),
    fallbackFixture: argv.includes('--fallback-fixture'),
  };
}

function assertExists(targetPath, label) {
  if (!fs.existsSync(targetPath)) {
    throw new Error(`${label} is missing: ${targetPath}`);
  }
}

function sha256(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function extractDmg(dmgPath, outputRoot) {
  childProcess.execFileSync('7z', ['x', '-y', dmgPath, `-o${outputRoot}`], {
    cwd: repoRoot,
    stdio: 'pipe',
  });
}

function findAppResourcesRoot(root) {
  const matches = [];
  const pending = [root];

  while (pending.length > 0) {
    const current = pending.pop();
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const entryPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        pending.push(entryPath);
      } else if (
        entry.name === 'app.asar' &&
        current.endsWith(path.join('Codex.app', 'Contents', 'Resources'))
      ) {
        matches.push(current);
      }
    }
  }

  if (matches.length === 0) {
    throw new Error(`Could not locate Codex.app/Contents/Resources/app.asar under ${root}`);
  }

  return matches.sort((left, right) => left.localeCompare(right))[0];
}

function normalizeOutputPermissions(outputRoot) {
  const pending = [outputRoot];
  while (pending.length > 0) {
    const current = pending.pop();
    fs.chmodSync(current, 0o755);
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const entryPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        pending.push(entryPath);
        continue;
      }

      const executable =
        entry.name === 'Codex' ||
        entry.name === 'chrome-sandbox' ||
        entry.name === 'chrome_crashpad_handler' ||
        entry.name === 'codex' ||
        entry.name === 'git' ||
        entry.name === 'rg';
      fs.chmodSync(entryPath, executable ? 0o755 : 0o644);
    }
  }
}

function getShellElectronAbi(shellRoot) {
  const versionPath = path.join(shellRoot, 'version');
  assertExists(versionPath, 'Electron shell version');
  const version = fs.readFileSync(versionPath, 'utf8').trim();
  return {
    expectedElectronAbi: resolveElectronAbi(version),
    shellElectronVersion: version,
  };
}

function assertExtractedLinuxNativeModules(extractedAppRoot, expectedElectronAbi) {
  return [
    path.join('node_modules', 'better-sqlite3', 'build', 'Release', 'better_sqlite3.node'),
    path.join('node_modules', 'node-pty', 'build', 'Release', 'pty.node'),
  ].map((relativePath) =>
    assertLinuxNativeModule(
      path.join(extractedAppRoot, relativePath),
      `Extracted Linux native module "${relativePath.split(path.sep).join('/')}"`,
      { expectedElectronAbi },
    ),
  );
}

function instrumentBootstrapForSmoke(extractedAppRoot) {
  const bootstrapPath = path.join(extractedAppRoot, '.vite', 'build', 'bootstrap.js');
  assertExists(bootstrapPath, 'Bootstrap bundle');

  const source = fs.readFileSync(bootstrapPath, 'utf8');
  const marker = '[SMOKE_BOOTSTRAP_INSTRUMENTED]';
  if (source.includes(marker)) {
    return { instrumented: false, reason: 'already instrumented', bootstrapPath };
  }

  const prelude = `(()=>{try{if(process.env.CODEX_LINUX_SMOKE_DEBUG!==\`1\`)return;const e=\`${marker}\`,t=(...t)=>{try{console.error(e,...t)}catch{}};globalThis.__codexSmokeLog=t;t(\`bootstrap:start\`,{pid:process.pid,platform:process.platform,resourcesPath:process.resourcesPath,home:process.env.HOME,codexHome:process.env.CODEX_HOME});process.on(\`uncaughtException\`,e=>t(\`uncaughtException\`,e?.stack??e));process.on(\`unhandledRejection\`,e=>t(\`unhandledRejection\`,e?.stack??e));try{let e=require(\`electron\`);t(\`app:isReady:initial\`,e.app.isReady()),e.app.on(\`ready\`,()=>t(\`app:event:ready\`)),e.app.on(\`will-finish-launching\`,()=>t(\`app:event:will-finish-launching\`)),e.app.whenReady().then(()=>t(\`app:whenReady:resolved\`),e=>t(\`app:whenReady:rejected\`,e?.stack??e))}catch(e){t(\`app-ready-instrumentation-error\`,e?.stack??e)}let n=require(\`module\`),r=n._load;n._load=function(...e){let n=r.apply(this,e),o=e[0];try{if(typeof o===\`string\`&&o.includes(\`src-VjjkG3q_\`)&&n&&!n.__codexSmokeWrappedShared){for(let e of[\`v\`,\`n\`,\`C\`,\`D\`,\`O\`,\`T\`,\`k\`,\`g\`]){if(typeof n[e]!==\`function\`)continue;let r=n[e];n[e]=function(...n){t(\`shared-call:start\`,e);try{let o=r.apply(this,n);return o&&typeof o.then===\`function\`?o.then(n=>(t(\`shared-call:resolved\`,e,n),n),n=>{throw t(\`shared-call:rejected\`,e,n?.stack??n),n}):(t(\`shared-call:return\`,e,o),o)}catch(n){throw t(\`shared-call:throw\`,e,n?.stack??n),n}}}Object.defineProperty(n,\`__codexSmokeWrappedShared\`,{value:!0})}if(typeof o===\`string\`&&o.includes(\`main-\`)&&n&&typeof n.runMainAppStartup===\`function\`&&!n.__codexSmokeWrapped){let e=n.runMainAppStartup;n.runMainAppStartup=async function(...n){t(\`runMainAppStartup:start\`);try{let r=await e.apply(this,n);return t(\`runMainAppStartup:resolved\`),r}catch(e){throw t(\`runMainAppStartup:threw\`,e?.stack??e),e}},Object.defineProperty(n,\`__codexSmokeWrapped\`,{value:!0})}}catch(e){t(\`module-wrap-error\`,e?.stack??e)}return n};let o=setInterval(()=>{try{let e=require(\`electron\`),n=e.BrowserWindow.getAllWindows().map(e=>({id:e.id,destroyed:e.isDestroyed(),visible:e.isVisible(),title:e.getTitle(),url:e.webContents?.getURL?.()}));t(\`windows\`,JSON.stringify({appReady:e.app.isReady(),windows:n}))}catch(e){t(\`windows:error\`,e?.message??e)}},2e3);o.unref?.()}catch(e){try{console.error(\`${marker}\`,\`instrumentation-failed\`,e?.stack??e)}catch{}}})();\n`;
  const gatePattern = 'if(!await E()&&await r.g()){';
  const gateReplacement =
    'if(await (async()=>{let e=await E(),n=require(`node:os`).homedir(),o=require(`node:path`).join(n,`.cache`,`codex-runtimes`,`codex-primary-runtime`),s=null;try{s=require(`node:fs`).statSync(o).isDirectory()}catch(e){s=e?.message??String(e)}let t=await r.g();globalThis.__codexSmokeLog?.(`bootstrap:gates`,JSON.stringify({installGate:e,runtimeGate:t,homedir:n,candidate:o,candidateStat:s,gString:String(r.g).slice(0,160)}));return!e&&!!t})()){';
  let patchedSource = source.includes(gatePattern)
    ? source.replace(gatePattern, gateReplacement)
    : source;
  patchedSource = patchedSource
    .replace(
      'Q=r.N.resolve();r.v(),r.n(Z),i.app.setName(t.ft(Q)),i.app.setPath(`userData`,x({appDataPath:i.app.getPath(`appData`),buildFlavor:Q,env:process.env})),r.C(),process.platform===`win32`&&i.app.setAppUserModelId(r.O(Q));',
      () =>
        'Q=r.N.resolve();globalThis.__codexSmokeLog?.(`bootstrap:top`, `before r.v`),r.v(),globalThis.__codexSmokeLog?.(`bootstrap:top`, `before r.n`),r.n(Z),globalThis.__codexSmokeLog?.(`bootstrap:top`, `before setName`),i.app.setName(t.ft(Q)),globalThis.__codexSmokeLog?.(`bootstrap:top`, `before setPath`, JSON.stringify({appDataPath:i.app.getPath(`appData`),userDataPath:process.env.CODEX_ELECTRON_USER_DATA_PATH??null})),i.app.setPath(`userData`,x({appDataPath:i.app.getPath(`appData`),buildFlavor:Q,env:process.env})),globalThis.__codexSmokeLog?.(`bootstrap:top`, `after setPath`, i.app.getPath(`userData`)),globalThis.__codexSmokeLog?.(`bootstrap:top`, `before r.C`),r.C(),globalThis.__codexSmokeLog?.(`bootstrap:top`, `after r.C`),process.platform===`win32`&&i.app.setAppUserModelId(r.O(Q));',
    )
    .replace(
      'var $=r.D({isMacOS:Z,isPackaged:i.app.isPackaged});if(!(!$||i.app.requestSingleInstanceLock()))',
      () =>
        'var $=r.D({isMacOS:Z,isPackaged:i.app.isPackaged});globalThis.__codexSmokeLog?.(`bootstrap:single-instance`, JSON.stringify({enabled:$,userData:i.app.getPath(`userData`)}));if(!(!$||i.app.requestSingleInstanceLock()))',
    )
    .replace(
      'else{let e=r.k(Q);$&&i.app.on(`second-instance`,(t,n)=>{e.queueSecondInstanceArgs(n)}),i.app.whenReady().then(async()=>{',
      () =>
        'else{globalThis.__codexSmokeLog?.(`bootstrap:register-main-ready`);let e=r.k(Q);$&&i.app.on(`second-instance`,(t,n)=>{e.queueSecondInstanceArgs(n)}),i.app.whenReady().then(async()=>{globalThis.__codexSmokeLog?.(`bootstrap:main-ready-callback`);',
    );

  fs.writeFileSync(bootstrapPath, prelude + patchedSource, 'utf8');
  return {
    instrumented: true,
    bootstrapPath,
    gateConditionInstrumented: source.includes(gatePattern),
    topLevelInstrumented: patchedSource.includes('bootstrap:top'),
  };
}

async function createAssembledRuntime({
  dmgPath,
  workRoot,
  noPatch,
  debugBootstrap,
  shellRoot,
  nativeModulesRoot,
  overlayCodexShellAssets,
  useUpstreamNativeModules,
}) {
  const dmgExtractRoot = path.join(workRoot, 'dmg-extracted');
  const extractedAppRoot = path.join(workRoot, 'app-asar-extracted');
  const assembledRoot = path.join(workRoot, 'assembled-runtime');
  const assembledResourcesRoot = path.join(assembledRoot, 'resources');
  const outputRoot = path.join(workRoot, 'Codex-linux-x64');

  extractDmg(dmgPath, dmgExtractRoot);
  const appResourcesRoot = findAppResourcesRoot(dmgExtractRoot);
  const appAsarPath = path.join(appResourcesRoot, 'app.asar');
  asar.extractAll(appAsarPath, extractedAppRoot);

  const upstreamPackage = JSON.parse(
    fs.readFileSync(path.join(extractedAppRoot, 'package.json'), 'utf8'),
  );
  const shellAbiSummary = getShellElectronAbi(shellRoot);
  const patchSummary = noPatch ? null : patchExtractedCodexApp(extractedAppRoot);
  const bootstrapInstrumentationSummary = debugBootstrap
    ? instrumentBootstrapForSmoke(extractedAppRoot)
    : { instrumented: false, reason: 'disabled' };
  const runtimeDependencySummary = useUpstreamNativeModules
    ? { skipped: true, reason: 'using upstream app.asar runtime dependencies' }
    : normalizeRuntimeDependencies(extractedAppRoot);
  const nativeModuleSummary = useUpstreamNativeModules
    ? { skipped: true, reason: 'using upstream app.asar native modules' }
    : normalizeNativeModules(extractedAppRoot, {
        preferredSourceRoots: nativeModulesRoot ? [nativeModulesRoot] : [],
        expectedElectronAbi: shellAbiSummary.expectedElectronAbi,
      });
  const nativeModuleValidationSummary = assertExtractedLinuxNativeModules(
    extractedAppRoot,
    shellAbiSummary.expectedElectronAbi,
  );

  fs.mkdirSync(assembledResourcesRoot, { recursive: true });
  await asar.createPackageWithOptions(extractedAppRoot, path.join(assembledResourcesRoot, 'app.asar'), {
    unpack: '*.node',
  });

  for (const resourceName of ['codex', 'git', 'rg']) {
    const sourcePath = path.join(desktopRoot, 'resources', 'bin', 'linux-x64', resourceName);
    const destinationPath = path.join(assembledResourcesRoot, resourceName);
    assertExists(sourcePath, `Linux helper resource ${resourceName}`);
    fs.copyFileSync(sourcePath, destinationPath);
    fs.chmodSync(destinationPath, fs.statSync(sourcePath).mode);
  }

  const packageSummary = await buildCodexLinuxRuntime({
    shellRoot,
    assembledRoot,
    outputRoot,
    codexShellRoot: path.join(repoRoot, 'codex', 'app'),
    overlayCodexShellAssets,
  });
  normalizeOutputPermissions(outputRoot);

  return {
    version: upstreamPackage.version,
    buildNumber: upstreamPackage.buildNumber ?? upstreamPackage.codexBuildNumber ?? null,
    appAsarPath,
    appAsarSha256: sha256(appAsarPath),
    extractedAppRoot,
    assembledRoot,
    outputRoot,
    shellRoot,
    shellAbiSummary,
    patchSummary,
    bootstrapInstrumentationSummary,
    nativeModuleSummary,
    nativeModuleValidationSummary,
    runtimeDependencySummary,
    packageSummary,
  };
}

function readPackagedRuntimeVersion(outputRoot) {
  const appAsarPath = path.join(outputRoot, 'resources', 'app.asar');
  assertExists(appAsarPath, 'Packaged app.asar');
  const packageJson = JSON.parse(asar.extractFile(appAsarPath, 'package.json').toString('utf8'));
  return {
    version: packageJson.version,
    buildNumber: packageJson.buildNumber ?? packageJson.codexBuildNumber ?? null,
    appAsarPath,
    appAsarSha256: sha256(appAsarPath),
    outputRoot,
  };
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = address && typeof address === 'object' ? address.port : null;
      server.close(() => {
        if (port == null) {
          reject(new Error('Could not allocate a localhost port'));
        } else {
          resolve(port);
        }
      });
    });
    server.on('error', reject);
  });
}

function httpGetJson(url) {
  return new Promise((resolve, reject) => {
    const request = http.get(url, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => {
        body += chunk;
      });
      response.on('end', () => {
        if (response.statusCode !== 200) {
          reject(new Error(`HTTP ${response.statusCode} from ${url}: ${body.slice(0, 200)}`));
          return;
        }
        try {
          resolve(JSON.parse(body));
        } catch (error) {
          reject(error);
        }
      });
    });
    request.on('error', reject);
    request.setTimeout(1000, () => {
      request.destroy(new Error(`Timed out fetching ${url}`));
    });
  });
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function waitForChildExit(child, timeoutMs) {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve({ exited: true });
  }

  return new Promise((resolve) => {
    const timeout = setTimeout(() => {
      cleanup();
      resolve({ exited: false });
    }, timeoutMs);

    function cleanup() {
      clearTimeout(timeout);
      child.off('exit', onExit);
    }

    function onExit(code, signal) {
      cleanup();
      resolve({ exited: true, code, signal });
    }

    child.once('exit', onExit);
  });
}

async function terminateProcessTree(child) {
  if (!child.pid) {
    return;
  }

  const target = process.platform === 'win32' ? child.pid : -child.pid;
  for (const signal of ['SIGTERM', 'SIGKILL']) {
    try {
      process.kill(target, signal);
    } catch (error) {
      if (error?.code !== 'ESRCH') {
        throw error;
      }
    }

    const result = await waitForChildExit(child, signal === 'SIGTERM' ? 3000 : 1000);
    if (result.exited) {
      return;
    }
  }
}

function readTail(filePath, maxBytes = 12000) {
  if (!fs.existsSync(filePath)) {
    return '';
  }

  const size = fs.statSync(filePath).size;
  const start = Math.max(0, size - maxBytes);
  const buffer = Buffer.alloc(size - start);
  const fd = fs.openSync(filePath, 'r');
  try {
    fs.readSync(fd, buffer, 0, buffer.length, start);
  } finally {
    fs.closeSync(fd);
  }
  return buffer.toString('utf8');
}

function connectWebSocket(url) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    socket.addEventListener('open', () => resolve(socket), { once: true });
    socket.addEventListener('error', () => reject(new Error(`WebSocket failed: ${url}`)), {
      once: true,
    });
  });
}

async function cdpCall(socket, method, params = {}) {
  cdpCall.nextId = (cdpCall.nextId ?? 0) + 1;
  const id = cdpCall.nextId;
  const payload = JSON.stringify({ id, method, params });

  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      cleanup();
      reject(new Error(`Timed out waiting for CDP method ${method}`));
    }, 5000);

    function cleanup() {
      clearTimeout(timeout);
      socket.removeEventListener('message', onMessage);
    }

    function onMessage(event) {
      const message = JSON.parse(event.data);
      if (message.id !== id) {
        return;
      }
      cleanup();
      if (message.error) {
        reject(new Error(`${method} failed: ${JSON.stringify(message.error)}`));
      } else {
        resolve(message.result);
      }
    }

    socket.addEventListener('message', onMessage);
    socket.send(payload);
  });
}

async function evaluateTarget(target, { fallbackFixture = false } = {}) {
  const socket = await connectWebSocket(target.webSocketDebuggerUrl);
  try {
    await cdpCall(socket, 'Runtime.enable');
    if (fallbackFixture) {
      await cdpCall(socket, 'Runtime.evaluate', {
        expression:
          'document.body.innerHTML = "<main>Oops, an error has occurred <button>Update Codex</button> <button>Try again</button></main>"; undefined',
        awaitPromise: true,
      });
    }
    const result = await cdpCall(socket, 'Runtime.evaluate', {
      expression:
        '({ title: document.title, url: location.href, readyState: document.readyState, text: document.body?.innerText?.slice(0, 2000) ?? "", hasRoot: !!document.querySelector("#root"), bodyChildCount: document.body?.childElementCount ?? 0 })',
      returnByValue: true,
      awaitPromise: true,
    });
    return result.result?.value ?? null;
  } finally {
    socket.close();
  }
}

async function waitForInspectablePage({ port, timeoutMs, processExited, fallbackFixture = false }) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  let lastVersion = null;
  let lastTargets = null;
  let lastPage = null;
  let firstLoadedAt = null;

  while (Date.now() < deadline) {
    if (processExited()) {
      break;
    }

    try {
      lastVersion = await httpGetJson(`http://127.0.0.1:${port}/json/version`);
      const targets = await httpGetJson(`http://127.0.0.1:${port}/json/list`);
      lastTargets = targets;
      const pages = targets.filter(
        (target) => target.type === 'page' && target.webSocketDebuggerUrl,
      );
      for (const page of pages) {
        const evaluation = await evaluateTarget(page, { fallbackFixture });
        lastPage = { page, evaluation };
        if (evaluation) {
          const text = evaluation.text ?? '';
          const isFallback =
            text.includes('Oops, an error has occurred') ||
            (text.includes('Update Codex') && text.includes('Try again'));
          if (isFallback) {
            return { page, evaluation, fallback: true };
          }

          if (
            evaluation.readyState === 'complete' &&
            evaluation.url === 'app://-/index.html' &&
            evaluation.hasRoot &&
            evaluation.bodyChildCount > 0
          ) {
            firstLoadedAt ??= Date.now();
            if (Date.now() - firstLoadedAt >= 3000) {
              return { page, evaluation, fallback: false };
            }
          } else {
            firstLoadedAt = null;
          }
        }
      }
    } catch (error) {
      lastError = error;
    }

    await delay(750);
  }

  throw new Error(
    `No inspectable renderer page became available on port ${port}` +
      (lastVersion ? `; browser: ${lastVersion.Browser ?? 'unknown'}` : '') +
      (lastTargets ? `; target_count: ${lastTargets.length}` : '') +
      (lastPage ? `; last_page: ${JSON.stringify(lastPage).slice(0, 600)}` : '') +
      (lastError ? `; last error: ${lastError.message}` : ''),
  );
}

async function launchAndSmoke({ outputRoot, workRoot, timeoutMs, debugBootstrap, fallbackFixture }) {
  const port = await getFreePort();
  const logPath = path.join(workRoot, 'codex-smoke.log');
  const logStream = fs.createWriteStream(logPath, { flags: 'a' });
  const userDataDir = path.join(workRoot, 'user-data');
  const xdgConfigHome = path.join(workRoot, 'xdg-config');
  const codexHome = path.join(workRoot, 'codex-home');
  const binaryPath = path.join(outputRoot, 'Codex');
  const env = {
    ...process.env,
    CODEX_HOME: codexHome,
    CODEX_ELECTRON_USER_DATA_PATH: userDataDir,
    CODEX_LINUX_SMOKE_DEBUG: debugBootstrap ? '1' : '0',
    DESKTOP_SESSION: process.env.DESKTOP_SESSION ?? 'gnome',
    ELECTRON_ENABLE_LOGGING: '1',
    ELECTRON_ENABLE_STACK_DUMPING: '1',
    XDG_CONFIG_HOME: xdgConfigHome,
    XDG_CURRENT_DESKTOP: process.env.XDG_CURRENT_DESKTOP ?? 'GNOME',
    XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR ?? `/run/user/${process.getuid()}`,
  };

  fs.mkdirSync(userDataDir, { recursive: true });
  fs.mkdirSync(xdgConfigHome, { recursive: true });
  fs.mkdirSync(codexHome, { recursive: true });

  const child = childProcess.spawn(
    binaryPath,
    [
      '--ozone-platform=wayland',
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${userDataDir}`,
    ],
    {
      cwd: workRoot,
      env,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );

  let exited = false;
  let exitSummary = null;
  child.stdout.pipe(logStream);
  child.stderr.pipe(logStream);
  child.on('exit', (code, signal) => {
    exited = true;
    exitSummary = { code, signal };
  });

  try {
    try {
      const inspected = await waitForInspectablePage({
        port,
        timeoutMs,
        processExited: () => exited,
        fallbackFixture,
      });
      const text = inspected.evaluation.text ?? '';
      const fallbackFromText =
        text.includes('Oops, an error has occurred') ||
        (text.includes('Update Codex') && text.includes('Try again'));
      const isFallback = inspected.fallback ?? fallbackFromText;

      return {
        ok: !isFallback,
        fallback: isFallback,
        noPage: false,
        port,
        pid: child.pid,
        logPath,
        page: inspected.page,
        evaluation: inspected.evaluation,
        exitSummary,
        logTail: readTail(logPath),
      };
    } catch (error) {
      let devtoolsVersion = null;
      let devtoolsTargets = null;
      try {
        devtoolsVersion = await httpGetJson(`http://127.0.0.1:${port}/json/version`);
      } catch {}
      try {
        devtoolsTargets = await httpGetJson(`http://127.0.0.1:${port}/json/list`);
      } catch {}

      return {
        ok: false,
        fallback: null,
        noPage: true,
        error: error.message,
        port,
        pid: child.pid,
        logPath,
        devtoolsVersion,
        devtoolsTargets,
        exitSummary,
        logTail: readTail(logPath),
      };
    }
  } finally {
    await terminateProcessTree(child);
    logStream.end();
  }
}

async function main() {
  const options = parseCli(process.argv.slice(2));
  if (options.outputRoot) {
    assertExists(path.join(options.outputRoot, 'Codex'), 'Packaged Codex binary');
    assertExists(path.join(options.outputRoot, 'resources', 'app.asar'), 'Packaged app.asar');
  } else {
    assertExists(options.dmgPath, 'Codex DMG');
  }

  if (fs.existsSync(options.workRoot) && !options.keep) {
    fs.rmSync(options.workRoot, { recursive: true, force: true });
  }
  fs.mkdirSync(options.workRoot, { recursive: true });

  const buildSummary = options.outputRoot
    ? readPackagedRuntimeVersion(options.outputRoot)
    : await createAssembledRuntime(options);
  const smokeSummary = await launchAndSmoke({
    outputRoot: buildSummary.outputRoot,
    workRoot: options.workRoot,
    timeoutMs: options.timeoutMs,
    debugBootstrap: options.debugBootstrap,
    fallbackFixture: options.fallbackFixture,
  });
  const summary = {
    ok: smokeSummary.ok,
    fallback: smokeSummary.fallback,
    noPage: smokeSummary.noPage,
    noPatch: options.noPatch,
    debugBootstrap: options.debugBootstrap,
    fallbackFixture: options.fallbackFixture,
    dmgPath: options.dmgPath,
    workRoot: options.workRoot,
    build: buildSummary,
    smoke: smokeSummary,
  };

  fs.writeFileSync(
    path.join(options.workRoot, 'summary.json'),
    `${JSON.stringify(summary, null, 2)}\n`,
    'utf8',
  );
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);

  if (!summary.ok) {
    process.exitCode = 1;
  }
}

await main();
