import { spawn } from 'node:child_process';
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import { constants } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

async function findBrowser() {
  const commands = ['google-chrome', 'chromium', 'chromium-browser', 'microsoft-edge'];
  const pathEntries = (process.env.PATH || '').split(process.platform === 'win32' ? ';' : ':');
  const macApps = [
    ['Google Chrome.app', 'Google Chrome'],
    ['Chromium.app', 'Chromium'],
    ['Microsoft Edge.app', 'Microsoft Edge'],
  ];
  const candidates = process.env.BROWSER_PATH
    ? [resolve(process.env.BROWSER_PATH)]
    : [
        ...pathEntries.filter(isAbsolute).flatMap(dir => commands.map(name => join(dir, name))),
        ...macApps.map(([app, name]) => join('/Applications', app, 'Contents', 'MacOS', name)),
      ];

  for (const candidate of candidates) {
    if (await access(candidate, constants.X_OK).then(() => true, () => false)) {
      return candidate;
    }
  }
  throw new Error('Install Chrome, Chromium, or Edge, or set BROWSER_PATH to its executable.');
}

export async function waitFor(check, description, timeout = 5_000) {
  const deadline = Date.now() + timeout;
  do {
    const result = await check();
    if (result) return result;
    await delay(50);
  } while (Date.now() < deadline);
  throw new Error('Timed out waiting for ' + description);
}

async function readIfPresent(path, encoding) {
  try {
    return await readFile(path, encoding);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function connect(url) {
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });

  let lastId = 0;
  const pending = new Map();
  const listeners = new Map();

  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    if (message.id) {
      const request = pending.get(message.id);
      if (!request) return;
      pending.delete(message.id);
      clearTimeout(request.timeout);
      if (message.error) {
        request.reject(new Error(request.method + ': ' + message.error.message));
      } else {
        request.resolve(message.result);
      }
    } else {
      for (const listener of listeners.get(message.method) || []) listener(message.params);
    }
  });
  socket.addEventListener('close', () => {
    for (const request of pending.values()) {
      clearTimeout(request.timeout);
      request.reject(new Error('Browser closed during ' + request.method));
    }
    pending.clear();
  });

  function command(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++lastId;
      const timeout = setTimeout(() => {
        pending.delete(id);
        reject(new Error('Browser did not respond to ' + method));
      }, 5_000);
      pending.set(id, { method, resolve, reject, timeout });
      socket.send(JSON.stringify({ id, method, params }));
    });
  }

  function on(event, listener) {
    const subscribers = listeners.get(event) || new Set();
    subscribers.add(listener);
    listeners.set(event, subscribers);
    return () => subscribers.delete(listener);
  }

  async function evaluate(fn, ...args) {
    const expression = '(' + fn.toString() + ')(...' + JSON.stringify(args) + ')';
    const response = await command('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (response.exceptionDetails) {
      throw new Error(response.exceptionDetails.exception?.description || response.exceptionDetails.text);
    }
    return response.result.value;
  }

  return { command, evaluate, on, close: () => socket.close() };
}

export async function startBrowser(project, test) {
  const binary = await findBrowser();
  const profile = await mkdtemp(join(project, 'tests', 'browser.tmp-'));
  const processHandle = spawn(binary, [
    '--headless=new',
    '--disable-gpu',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-extensions',
    '--disable-sync',
    '--no-default-browser-check',
    '--no-first-run',
    '--remote-debugging-address=127.0.0.1',
    '--remote-debugging-port=0',
    '--user-data-dir=' + profile,
    'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });

  let launchError;
  let browserLog = '';
  let control;
  let page;
  processHandle.on('error', error => { launchError = error; });
  processHandle.stderr.on('data', chunk => { browserLog = (browserLog + chunk).slice(-4_000); });
  const closed = new Promise(resolve => processHandle.once('close', resolve));
  test.after(async () => {
    try {
      if (control) await control.command('Browser.close').catch(() => {});
      processHandle.kill();
      await Promise.race([closed, delay(2_000, undefined, { ref: false })]);
      if (processHandle.exitCode === null && processHandle.signalCode === null) {
        processHandle.kill('SIGKILL');
        await closed;
      }
    } finally {
      page?.close();
      control?.close();
      await rm(profile, { recursive: true, force: true, maxRetries: 3 });
    }
  });

  try {
    const activePort = await waitFor(async () => {
      if (launchError) throw launchError;
      if (processHandle.exitCode !== null || processHandle.signalCode !== null) {
        throw new Error('Browser exited during launch.');
      }
      return readIfPresent(join(profile, 'DevToolsActivePort'), 'utf8');
    }, 'the isolated browser', 15_000);
    const [port, browserPath] = activePort.trim().split('\n');
    const endpoint = '127.0.0.1:' + port;
    control = await connect('ws://' + endpoint + browserPath);
    const response = await fetch('http://' + endpoint + '/json/list');
    if (!response.ok) throw new Error('Could not list the browser targets.');
    const targets = await response.json();
    const target = targets.find(result => result.type === 'page');
    if (!target) throw new Error('The browser did not open a page target.');
    page = await connect(target.webSocketDebuggerUrl);
    return { control, page, profile };
  } catch (error) {
    throw new Error(error.message + (browserLog ? '\n' + browserLog : ''), { cause: error });
  }
}
