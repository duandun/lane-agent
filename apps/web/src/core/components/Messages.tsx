import { useEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import { Avatar, App as AntdApp, Button } from 'antd';
import {
  Actions,
  Bubble,
  Prompts,
  Welcome,
  type BubbleItemType,
  type PromptsItemType,
} from '@ant-design/x';
import {
  AppstoreOutlined,
  BulbOutlined,
  CopyOutlined,
  ExperimentOutlined,
  FileSearchOutlined,
  RedoOutlined,
  ThunderboltFilled,
  UserOutlined,
} from '@ant-design/icons';
import FileTypeIcon from './FileTypeIcon';
import Markdown from './Markdown';
import ThinkingText from './ThinkingText';
import Activity, { type ActivityBlock } from './Activity';
import ViewRenderer, { viewRegistry } from './ViewRenderer';
import type { Block, SkillTag } from '../lib/blocks';
import { cardViewsOf } from '../lib/views';
import type { ViewDescriptor } from '@lane/lane-protocol';
import laneIcon from '@assets/favicon.svg';
import laneIconMark from '@assets/lane-agent-mark.svg';

type ToolBlock = Extract<Block, { kind: 'tool' }>;

type ViewItem =
  | {
      key: string;
      role: 'user';
      text: string;
      skills?: SkillTag[];
      files?: string[];
      steered?: boolean;
      at?: number;
    }
  | { key: string; role: 'ai'; text: string; at?: number }
  | { key: string; role: 'activity'; blocks: ActivityBlock[] }
  | { key: string; role: 'change'; block: ToolBlock; views: ViewDescriptor[] }
  | { key: string; role: 'system'; text: string };

/** 气泡下方的时间：今天只显示时分，更早的补上月日。 */
function formatTime(at: number): string {
  const date = new Date(at);
  const sameDay = date.toDateString() === new Date().toDateString();
  return new Intl.DateTimeFormat('zh-CN', {
    ...(sameDay ? {} : { month: 'numeric', day: 'numeric' }),
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(date);
}

const ROLES = {
  user: {
    placement: 'end' as const,
    variant: 'filled' as const,
    avatar: <Avatar size="small" icon={<UserOutlined />} />,
    styles: { content: { background: 'var(--user-bubble)' } },
  },
  ai: {
    placement: 'start' as const,
    variant: 'outlined' as const,
    avatar: (
      <Avatar
        size="small"
        icon={
          <img
            src={laneIconMark}
            alt="lane"
            width={32}
            height={32}
            className="brightness-0 invert"
          />
        }
        style={{ background: 'var(--ai-avatar)', color: 'var(--ai-avatar-fg)' }}
      />
    ),
  },
  activity: {
    placement: 'start' as const,
    variant: 'borderless' as const,
    avatar: (
      <Avatar
        size="small"
        icon={<ThunderboltFilled />}
        style={{ background: 'var(--activity-avatar)', color: 'var(--activity-avatar-fg)' }}
      />
    ),
  },
  change: {
    placement: 'start' as const,
    variant: 'borderless' as const,
    avatar: (
      <Avatar
        size="small"
        icon={
          <img
            src={laneIconMark}
            alt="lane"
            width={32}
            height={32}
            className="brightness-0 invert"
          />
        }
        style={{ background: 'var(--ai-avatar)', color: 'var(--ai-avatar-fg)' }}
      />
    ),
  },
  system: { placement: 'start' as const, variant: 'outlined' as const },
  thinking: { placement: 'start' as const, variant: 'borderless' as const },
};

const SUGGESTIONS: PromptsItemType[] = [
  {
    key: 'explain',
    icon: <FileSearchOutlined />,
    label: '了解项目',
    description: '介绍一下这个项目的结构、入口和关键模块',
  },
  {
    key: 'improve',
    icon: <BulbOutlined />,
    label: '找点活干',
    description: '看看这个项目还有哪些可以改进的地方',
  },
  {
    key: 'test',
    icon: <ExperimentOutlined />,
    label: '跑测试',
    description: '运行测试，并修复失败的用例',
  },
];

/**
 * 把连续的 reasoning / tool block 合并成一个 activity 组，
 * 让每次运行只渲染一张活动卡片，而不是一叠单项卡片。
 */
function toViewItems(blocks: Block[]): ViewItem[] {
  const items: ViewItem[] = [];
  for (const block of blocks) {
    // 文件 diff 等卡片类视图单独展示；终端/搜索/Web 仍归入活动组。
    if (block.kind === 'tool') {
      const views = cardViewsOf(block, viewRegistry);
      if (views.length) {
        items.push({ key: block.id, role: 'change', block, views });
        continue;
      }
    }
    if (block.kind === 'reasoning' || block.kind === 'tool') {
      const last = items[items.length - 1];
      if (last?.role === 'activity') {
        last.blocks.push(block);
      } else {
        items.push({ key: `activity:${block.id}`, role: 'activity', blocks: [block] });
      }
      continue;
    }
    if (block.kind === 'notice') {
      items.push({ key: block.id, role: 'system', text: block.text });
      continue;
    }
    if (block.kind === 'user') {
      items.push({
        key: block.id,
        role: 'user',
        text: block.text,
        skills: block.skills,
        files: block.files,
        steered: block.steered,
        at: block.meta?.at,
      });
      continue;
    }
    items.push({ key: block.id, role: 'ai', text: block.text, at: block.meta?.at });
  }
  return items;
}

/**
 * 对话视图：把思考和工具调用折叠成活动气泡，并为回答提供复制和重新生成。
 */
export default function Messages({
  blocks,
  busy,
  directory,
  hasOlder,
  loadingOlder,
  onLoadOlder,
  onSuggestion,
  onRegenerate,
}: {
  blocks: Block[];
  busy: boolean;
  directory: string;
  hasOlder: boolean;
  loadingOlder: boolean;
  onLoadOlder: () => void;
  onSuggestion: (text: string) => void;
  onRegenerate: (messageID: string, text: string, userBlockID: string) => void;
}) {
  const { message } = AntdApp.useApp();
  const listRef = useRef<ComponentRef<typeof Bubble.List>>(null);
  const [atBottom, setAtBottom] = useState(true);

  // 监听 Bubble.List 的滚动容器，离开底部时显示「回到最新」。
  // Bubble.List 内部的滚动节点在首次 commit 后才就绪，延后一拍再挂监听。
  useEffect(() => {
    let el: HTMLDivElement | undefined;
    let onScroll: (() => void) | undefined;
    const timer = window.setTimeout(() => {
      el = listRef.current?.scrollBoxNativeElement;
      if (!el) return;
      onScroll = () => {
        // autoScroll 模式下滚动条是 column-reverse：scrollTop 0 就是底部，向上滚为负值。
        setAtBottom(Math.abs(el!.scrollTop) < 80);
      };
      el.addEventListener('scroll', onScroll, { passive: true });
      onScroll();
    }, 0);
    return () => {
      window.clearTimeout(timer);
      if (el && onScroll) el.removeEventListener('scroll', onScroll);
    };
  }, []);

  const bubbleItems = useMemo<BubbleItemType[]>(() => {
    const copy = async (text: string) => {
      try {
        await navigator.clipboard.writeText(text);
        message.success('已复制');
      } catch {
        message.error('复制失败');
      }
    };

    const lastTextID = [...blocks].reverse().find((block) => block.kind === 'text')?.id;
    const views = toViewItems(blocks);
    const lastView = views[views.length - 1];
    const activityRunning = busy && lastView?.role === 'activity';
    // 已经在这条回答里输出正文时，不再显示思考提示。
    const textStreaming = busy && lastView?.role === 'ai' && lastView.key === lastTextID;
    const lastAIIndex = views.reduce(
      (last, view, index) => (view.role === 'ai' ? index : last),
      -1
    );

    const items: BubbleItemType[] = views.map((item, index) => {
      if (item.role === 'activity') {
        return {
          key: item.key,
          role: 'activity',
          content: (
            <Activity blocks={item.blocks} active={activityRunning && item.key === lastView.key} />
          ),
        };
      }
      if (item.role === 'change') {
        return {
          key: item.key,
          role: 'change',
          content: <ViewRenderer descriptor={item.views[0]} status={item.block.status} />,
        };
      }
      if (item.role === 'system') {
        return { key: item.key, role: 'system', content: item.text };
      }
      if (item.role === 'user') {
        const hasMeta = item.skills?.length || item.files?.length;
        return {
          key: item.key,
          role: 'user',
          className: 'group',
          styles: { footer: { marginBlockStart: 2 } },
          content: hasMeta ? (
            <div className="flex flex-col items-end gap-2">
              <div className="flex flex-wrap justify-end gap-1">
                {item.skills?.map((skill) => (
                  <span
                    key={skill.id}
                    className="inline-flex items-center gap-1.5 rounded-full border border-(--accent)/25 bg-(--accent)/10 px-2 py-1 text-[12px] font-medium leading-none text-(--accent)"
                  >
                    <AppstoreOutlined className="text-[10px]" />
                    {skill.name}
                  </span>
                ))}
                {item.files?.map((name, index) => (
                  <span
                    key={`file:${index}`}
                    title={name}
                    className="inline-flex max-w-[240px] items-center gap-1.5 rounded-full border border-(--line) bg-(--panel-2) px-2 py-1 text-[12px] leading-none text-(--muted)"
                  >
                    <FileTypeIcon name={name} className="shrink-0 text-[12px]" />
                    <span className="truncate">{name}</span>
                  </span>
                ))}
              </div>
              {item.text && <span>{item.text}</span>}
            </div>
          ) : item.steered ? (
            <div className="flex flex-col items-end gap-1">
              <span className="inline-flex items-center rounded-full border border-(--accent)/25 bg-(--accent)/10 px-2 py-0.5 text-[11px] leading-none text-(--accent)">
                追问
              </span>
              <span>{item.text}</span>
            </div>
          ) : (
            item.text
          ),
          footer: (
            <div className="pointer-events-none flex items-center gap-2 opacity-0 transition-opacity duration-200 group-hover:pointer-events-auto group-hover:opacity-100">
              {item.at ? (
                <span className="text-[11px] leading-none text-(--muted)">
                  {formatTime(item.at)}
                </span>
              ) : null}
              <Actions
                items={[
                  {
                    key: 'copy',
                    label: '复制',
                    icon: <CopyOutlined />,
                    onItemClick: () => void copy(item.text),
                  },
                ]}
              />
            </div>
          ),
        };
      }

      // 重新生成会丢弃该 prompt 之后的所有内容，所以只给最后一条回答展示，
      // 且要求该 prompt 已持久化到服务端。
      const prompt =
        index === lastAIIndex
          ? [...views.slice(0, index)].reverse().find((view) => view.role === 'user')
          : undefined;
      const actions = [
        ...(!busy && prompt?.key.startsWith('msg:')
          ? [
              {
                key: 'regenerate',
                label: '重新生成',
                icon: <RedoOutlined />,
                onItemClick: () => onRegenerate(prompt.key.slice(4), prompt.text, prompt.key),
              },
            ]
          : []),
        {
          key: 'copy',
          label: '复制',
          icon: <CopyOutlined />,
          onItemClick: () => void copy(item.text),
        },
      ];

      return {
        key: item.key,
        role: 'ai',
        className: 'group',
        styles: { footer: { marginBlockStart: 2 } },
        content: (
          <Markdown
            text={item.text}
            streaming={busy && item.key === lastTextID}
            directory={directory}
          />
        ),
        footer: (
          <div className="pointer-events-none flex items-center gap-2 opacity-0 transition-opacity duration-200 group-hover:pointer-events-auto group-hover:opacity-100">
            <Actions items={actions} />
            {item.at ? (
              <span className="text-[11px] leading-none text-(--muted)">{formatTime(item.at)}</span>
            ) : null}
          </div>
        ),
      };
    });

    // 顶部提供加载更早消息；分页到底后自动消失。
    if (hasOlder) {
      items.unshift({
        key: 'load-older',
        role: 'system',
        content: (
          <div className="flex w-full justify-center">
            <Button size="small" type="link" loading={loadingOlder} onClick={onLoadOlder}>
              加载更早消息
            </Button>
          </div>
        ),
      });
    }

    if (busy && !textStreaming) {
      items.push({ key: 'working', role: 'thinking', content: <ThinkingText /> });
    }

    return items;
  }, [blocks, busy, message, onRegenerate, hasOlder, loadingOlder, onLoadOlder]);

  if (blocks.length === 0 && !busy) {
    return (
      <div className="empty flex min-h-0 w-full min-w-0 flex-1 flex-col items-center justify-center gap-2.5 overflow-y-auto px-0 pb-6 pt-2">
        <Welcome
          variant="borderless"
          icon={<img src={laneIcon} alt="Lane" width={52} height={52} />}
          title="交给 Lane 吧"
          description={`已连接 ${directory}，在下面描述你想做的事。`}
        />
        <Prompts
          title="或者试试这些"
          items={SUGGESTIONS}
          vertical
          onItemClick={({ data }) => onSuggestion(String(data.description ?? data.label ?? ''))}
        />
      </div>
    );
  }

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <Bubble.List
        ref={listRef}
        className="bubbles h-full min-h-0 flex-1"
        items={bubbleItems}
        role={ROLES}
        autoScroll
      />
      {!atBottom && (
        <div className="pointer-events-none absolute inset-x-0 bottom-2 flex justify-center">
          <Button
            size="small"
            className="pointer-events-auto shadow"
            onClick={(evt) => {
              evt.stopPropagation();
              setAtBottom(true);
              listRef.current?.scrollTo({ top: 'bottom', behavior: 'smooth' });
            }}
          >
            回到最新
          </Button>
        </div>
      )}
    </div>
  );
}
