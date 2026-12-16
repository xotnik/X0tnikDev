import net from 'node:net';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const frontendDir = path.dirname(fileURLToPath(import.meta.url));
const projectDir = path.resolve(frontendDir, '..');
const backendDir = path.join(projectDir, 'backend');
const pythonWindows = path.join(backendDir, '.venv', 'Scripts', 'python.exe');
const pythonUnix = path.join(backendDir, '.venv', 'bin', 'python');
const python = process.platform === 'win32' ? pythonWindows : pythonUnix;

async function isPortFree(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });
}

async function findPort(start, end) {
  for (let port = start; port <= end; port += 1) {
    if (await isPortFree(port)) return port;
  }
  throw new Error(`Не найден свободный порт в диапазоне ${start}-${end}.`);
}

function waitUntilReady(port, child, label) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const probe = () => {
      if (child.exitCode !== null) return reject(new Error(`${label} завершился до запуска.`));
      const socket = net.createConnection({ host: '127.0.0.1', port });
      socket.once('connect', () => { socket.destroy(); resolve(); });
      socket.once('error', () => {
        socket.destroy();
        if (Date.now() - started > 45000) reject(new Error(`${label} не запустился за 45 секунд.`));
        else setTimeout(probe, 350);
      });
    };
    probe();
  });
}

function openBrowser(url) {
  if (process.platform === 'win32') {
    spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }).unref();
  } else if (process.platform === 'darwin') {
    spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
  } else {
    spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
  }
}

if (!existsSync(python)) {
  console.error('Python venv не найден. Сначала запустите START.bat из корня проекта.');
  process.exit(1);
}

const apiPort = await findPort(8000, 8099);
const webPort = await findPort(5174, 5250);
const webUrl = `http://127.0.0.1:${webPort}`;
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';

const apiChild = spawn(python, ['-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', String(apiPort)], {
  cwd: backendDir,
  stdio: 'inherit',
  windowsHide: true,
});
const webChild = spawn(npm, ['run', 'dev', '--', '--host', '127.0.0.1', '--port', String(webPort), '--strictPort'], {
  cwd: frontendDir,
  env: { ...process.env, GAMEHOST_PORT: String(webPort), GAMEHOST_API_PORT: String(apiPort) },
  stdio: 'inherit',
  shell: process.platform === 'win32',
});

let shuttingDown = false;
function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  apiChild.kill();
  webChild.kill();
  process.exitCode = code;
}
process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
apiChild.on('exit', (code) => { if (!shuttingDown) shutdown(code ?? 1); });
webChild.on('exit', (code) => { if (!shuttingDown) shutdown(code ?? 1); });
apiChild.on('error', (error) => { console.error('Не удалось запустить backend:', error.message); shutdown(1); });
webChild.on('error', (error) => { console.error('Не удалось запустить Vite:', error.message); shutdown(1); });

try {
  await waitUntilReady(apiPort, apiChild, 'GameHost API');
  await waitUntilReady(webPort, webChild, 'GameHost Web');
  console.log(`\nGameHost API: http://127.0.0.1:${apiPort}/api/health`);
  console.log(`GameHost Web: ${webUrl}\n`);
  openBrowser(webUrl);
} catch (error) {
  console.error(error.message);
  shutdown(1);
}
