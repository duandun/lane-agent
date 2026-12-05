import { useEffect, useRef, useState } from 'react';
import { App as AntdApp, Button, Input, Tooltip } from 'antd';
import {
  ArrowLeftOutlined,
  ArrowRightOutlined,
  CloseOutlined,
  ExportOutlined,
  ReloadOutlined,
} from '@ant-design/icons';
import { appBridge, type BrowserState } from '../lib/bridge';
import { normalizeBrowserURL } from '../lib/browserUrl';

const EMPTY: BrowserState = {
  url: '',
  title: '',
  canGoBack: false,
  canGoForward: false,
  loading: false,
};

/** 右侧浏览器面板：React 工具栏 + 一块由主进程覆盖 WebContentsView 的占位区。 */
export default function BrowserPanel({
  onClose,
  resizing = false,
}: {
  onClose: () => void;
  resizing?: boolean;
}) {
  const { message } = AntdApp.useApp();
  const host = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<BrowserState>(EMPTY);
  const [draft, setDraft] = useState('');
  // 用户正在输入地址时，页面跳转事件不要把输入框覆盖掉。
  const editing = useRef(false);

  useEffect(() => {
    const bridge = appBridge?.browser;
    if (!bridge) return;
    bridge.onState((next) => {
      setState(next);
      if (!editing.current) setDraft(next.url === 'about:blank' ? '' : next.url);
    });
    return () => {
      bridge.offState();
      void bridge.close();
    };
  }, []);

  useEffect(() => {
    const element = host.current;
    const bridge = appBridge?.browser;
    if (!element || !bridge) return;
    const send = () => {
      const rect = element.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) return;
      void bridge.setBounds({
        x: Math.round(rect.x),
        y: Math.round(rect.y),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      });
    };
    // 面板定宽贴右，窗口横向缩放时占位块尺寸不变、x 会变；
    // ResizeObserver 只看尺寸，必须再监听窗口 resize。
    const observer = new ResizeObserver(send);
    observer.observe(element);
    window.addEventListener('resize', send);
    send();
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', send);
    };
  }, []);

  const navigate = () => {
    const bridge = appBridge?.browser;
    const url = normalizeBrowserURL(draft);
    if (!bridge || !url) {
      message.error('请输入 http(s) 网址');
      return;
    }
    // 回车后让页面跳转把最终地址（含重定向）回填到地址栏。
    editing.current = false;
    setDraft(url);
    void bridge.navigate(url).catch((error: unknown) => {
      message.error(error instanceof Error ? error.message : '打开失败');
    });
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-1 border-b border-(--line) px-2 py-1.5">
        <Tooltip title="后退">
          <Button
            size="small"
            type="text"
            icon={<ArrowLeftOutlined />}
            disabled={!state.canGoBack}
            onClick={() => void appBridge?.browser.back()}
          />
        </Tooltip>
        <Tooltip title="前进">
          <Button
            size="small"
            type="text"
            icon={<ArrowRightOutlined />}
            disabled={!state.canGoForward}
            onClick={() => void appBridge?.browser.forward()}
          />
        </Tooltip>
        <Input
          size="small"
          value={draft}
          placeholder="输入网址，例如 localhost:3000"
          onChange={(event) => setDraft(event.target.value)}
          onFocus={() => {
            editing.current = true;
          }}
          onBlur={() => {
            editing.current = false;
          }}
          onPressEnter={navigate}
          allowClear
        />
        <Tooltip title="刷新">
          <Button
            size="small"
            type="text"
            icon={<ReloadOutlined />}
            loading={state.loading}
            onClick={() => void appBridge?.browser.reload()}
          />
        </Tooltip>
        <Tooltip title="在系统浏览器中打开">
          <Button
            size="small"
            type="text"
            icon={<ExportOutlined />}
            disabled={!/^https?:\/\//i.test(state.url)}
            onClick={() => window.open(state.url, '_blank', 'noreferrer')}
          />
        </Tooltip>
        <Tooltip title="关闭">
          <Button size="small" type="text" icon={<CloseOutlined />} onClick={onClose} />
        </Tooltip>
      </div>
      <div ref={host} className="relative min-h-0 flex-1 bg-white">
        {resizing && (
          <div className="absolute inset-0 flex items-center justify-center text-xs text-(--muted)">
            调整面板宽度…
          </div>
        )}
      </div>
    </div>
  );
}
