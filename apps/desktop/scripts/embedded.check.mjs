import { mkdirSync, readFileSync } from 'node:fs';
import { app } from 'electron';
import { stopEmbeddedService } from '../dist-electron/embedded.js';
import { ensureLocalService } from '../dist-electron/service.js';

// preload 只暴露桌面例外通道，文件/配置/技能已迁到内核 HTTP 接口。
function checkPreloadSurface() {
  const preload = readFileSync(new URL('../src/preload.cts', import.meta.url), 'utf8');
  const removed = [
    'app:ping',
    'app:info',
    'app:serverHealth',
    'fs:',
    'exec:',
    'skills:',
    'config:',
  ];
  const leaked = removed.filter((channel) => preload.includes(`'${channel}`));
  if (leaked.length) throw new Error(`preload 仍暴露已删除通道: ${leaked.join(', ')}`);
}

const dataDir = '/tmp/lane-embedded-poc';
const userData = '/tmp/lane-embedded-check';
mkdirSync(userData, { recursive: true });
mkdirSync(dataDir, { recursive: true });
app.setPath('userData', userData);
const timeout = setTimeout(() => {
  console.error('embedded check timeout');
  app.exit(1);
}, 60_000);

app
  .whenReady()
  .then(async () => {
    checkPreloadSurface();
    const info = await ensureLocalService();
    if (!info) throw new Error('本地服务启动失败');
    console.log('url', info.url);
    const headers = { Authorization: `Bearer ${info.token}`, 'content-type': 'application/json' };

    const health = await fetch(`${info.url}/v1/health`, { headers });
    if (health.status !== 200) throw new Error(`health ${health.status}`);

    const session = await (
      await fetch(`${info.url}/v1/sessions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ location: dataDir }),
      })
    ).json();
    console.log('client session', session.id);
    const messages = await (
      await fetch(`${info.url}/v1/sessions/${session.id}/messages?limit=10`, { headers })
    ).json();
    console.log('client messages', messages.data.length);
    const skills = await (
      await fetch(`${info.url}/v1/skills?location=${encodeURIComponent(dataDir)}`, { headers })
    ).json();
    console.log('client skills', skills.data.length);

    // 健康进程要复用，不能每次 IPC 都起新进程。
    const reused = await ensureLocalService();
    if (reused?.url !== info.url) throw new Error('健康服务不应重启');

    // 进程退出后必须能重新拉起，否则崩溃后 service:local 会一直返回死地址。
    await stopEmbeddedService();
    const restarted = await ensureLocalService();
    if (!restarted || !restarted.token) throw new Error('进程退出后无法重启');
    console.log('restart url', restarted.url);

    await stopEmbeddedService();
    clearTimeout(timeout);
    console.log('embedded check: ok');
    app.exit(0);
  })
  .catch((error) => {
    console.error(error);
    clearTimeout(timeout);
    app.exit(1);
  });
