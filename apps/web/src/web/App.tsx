import { lazy, useEffect, useMemo, useState } from 'react';
import { App as AntdApp, Spin } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import xZhCN from '@ant-design/x/locale/zh_CN';
import { XProvider } from '@ant-design/x';
import { Helmet, HelmetProvider } from 'react-helmet-async';
import favicon from '@assets/favicon.svg';
import Companion from '@core/components/companion';
import { viewRegistry } from '@core/components/ViewRenderer';
import { useThemeMode } from '@core/hooks/useThemeMode';
import { appBridge } from '@core/lib/bridge';
import { chatScopeContainer } from '@core/lib/chatScope';
import { DEFAULT_CONN, makeClient } from '@core/lib/client';
import { useAppStore } from '@core/lib/store';
import { darkTheme, lightTheme } from '@core/lib/theme';
import { loadHostViewPlugins } from '@core/lib/viewPlugins';

// antd 和 antdX 各自维护 locale 字典，合并后 antd 组件和 antdX 内部
// （例如 Sender 的停止按钮）都使用中文。
const locale = { ...zhCN, ...xZhCN };

const LazyChat = lazy(() => import('./Chat'));
const LazyConnect = lazy(() => import('./Connect'));

/** 根组件：连接状态来自 store，切换 Connect 与 Chat。 */
export default function App() {
  const conn = useAppStore((state) => state.conn);
  const connect = useAppStore((state) => state.connect);
  const disconnect = useAppStore((state) => state.disconnect);
  const companion = useAppStore((state) => state.companion);
  const directory = useAppStore((state) => state.directory);
  const { resolved } = useThemeMode();

  // 桌面端凭据不落盘：启动时向主进程要内嵌服务的最新地址和密码，只从本地存储恢复目录。
  // 没有保存过目录时，用内核启动时的工作目录作为默认值。
  const [ready, setReady] = useState(!appBridge);
  const [pluginsReady, setPluginsReady] = useState(false);
  const [cwd, setCwd] = useState('');
  useEffect(() => {
    if (!appBridge) return;
    let alive = true;
    appBridge
      .localService()
      .catch(() => null)
      .then(async (service) => {
        const info = service
          ? await makeClient({ baseUrl: service.url, token: service.token, directory: '' })
              .info()
              .catch(() => null)
          : null;
        if (!alive) return;
        setCwd(info?.cwd ?? '');
        const saved = useAppStore.getState().directory;
        if (service && saved) {
          connect({ baseUrl: service.url, token: service.token, directory: saved });
        } else {
          disconnect();
        }
        setReady(true);
      });
    return () => {
      alive = false;
    };
  }, []);

  // 视图插件挂在同一个内核端点上。切工作区只换目录，端点不变时不重载插件，
  // 否则会短暂卸载 Chat，丢失侧栏展开状态和草稿。
  const baseUrl = conn?.baseUrl;
  const token = conn?.token;
  const pluginHost = useMemo(
    () => (baseUrl && token ? { baseUrl, token } : null),
    [baseUrl, token]
  );

  // 连接后先加载内核发现的视图插件，再渲染 Chat，保证历史消息一出现就能解析。
  useEffect(() => {
    if (!pluginHost) {
      setPluginsReady(false);
      return;
    }
    let alive = true;
    let dispose: (() => void) | undefined;
    const controller = new AbortController();
    setPluginsReady(false);
    void loadHostViewPlugins(pluginHost, {
      registry: viewRegistry,
      signal: controller.signal,
    })
      .then((loaded) => {
        if (!alive) {
          loaded.dispose();
          return;
        }
        dispose = loaded.dispose;
        for (const result of loaded.results) {
          if (result.status === 'failed') {
            console.warn(`[view-plugin] ${result.module} 加载失败：${result.error}`);
          }
        }
      })
      .catch((error) => console.warn('[view-plugin] 加载失败', error))
      .finally(() => {
        if (alive) setPluginsReady(true);
      });
    return () => {
      alive = false;
      controller.abort();
      dispose?.();
    };
  }, [pluginHost]);

  return (
    <HelmetProvider>
      <Helmet>
        <link rel="icon" type="image/svg+xml" href={favicon} />
      </Helmet>
      <XProvider theme={resolved === 'dark' ? darkTheme : lightTheme} locale={locale}>
        <AntdApp component={false} message={{ getContainer: chatScopeContainer }}>
          {!ready ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 text-sm text-(--muted)">
              <Spin size="large" />
              <span>正在启动…</span>
            </div>
          ) : conn ? (
            pluginsReady ? (
              <LazyChat
                key={`${conn.baseUrl}|${conn.token}`}
                conn={conn}
                onDisconnect={disconnect}
              />
            ) : (
              <div className="flex h-full flex-col items-center justify-center gap-3 text-sm text-(--muted)">
                <Spin size="large" />
                <span>正在加载插件…</span>
              </div>
            )
          ) : (
            <>
              <LazyConnect
                initial={{ ...DEFAULT_CONN, directory: directory || cwd }}
                onConnect={connect}
              />
              <Companion kind={companion} />
            </>
          )}
        </AntdApp>
      </XProvider>
    </HelmetProvider>
  );
}
