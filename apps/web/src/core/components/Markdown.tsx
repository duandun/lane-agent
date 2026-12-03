import { memo, type MouseEvent } from 'react';
import { Actions } from '@ant-design/x';
import { XMarkdown, type ComponentProps as MarkdownComponentProps } from '@ant-design/x-markdown';
import SyntaxHighlighter from 'react-syntax-highlighter/dist/esm/prism-light';
import { oneDark } from 'react-syntax-highlighter/dist/esm/styles/prism';
import { appBridge } from '../lib/bridge';
import { codeLanguage } from '../lib/prism';

// 代码块统一用暗色主题，和外壳风格一致。
const codeTheme = {
  ...oneDark,
  'pre[class*="language-"]': {
    ...oneDark['pre[class*="language-"]'],
    background: 'transparent',
    margin: 0,
  },
};

const STREAMING = { hasNextChunk: true, incremental: true } as const;
const DONE = false;

/** 行内代码里常见文件名/路径；只在有工作区目录且像本地文件时才转成链接。 */
const FILE_EXTENSIONS = new Set([
  'md',
  'markdown',
  'txt',
  'ts',
  'tsx',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'json',
  'py',
  'go',
  'rs',
  'java',
  'kt',
  'c',
  'h',
  'cpp',
  'hpp',
  'css',
  'scss',
  'html',
  'vue',
  'svelte',
  'yml',
  'yaml',
  'toml',
  'ini',
  'sh',
  'bash',
  'zsh',
  'lock',
  'pdf',
  'png',
  'jpg',
  'jpeg',
  'gif',
  'svg',
  'webp',
  'csv',
  'xlsx',
  'docx',
  'zip',
]);

function isLocalFilePath(text: string): boolean {
  if (!text || text.length > 300 || /\s/.test(text)) return false;
  if (/^(https?:|mailto:|tel:|#)/i.test(text)) return false;
  if (/^(\.\.?[\\/]|[A-Za-z]:[\\/]|\/(Users|home|Volumes|private|tmp|opt)\b)/.test(text)) {
    return true;
  }
  const ext = /\.([A-Za-z0-9]{1,8})$/.exec(text);
  return !!ext && FILE_EXTENSIONS.has(ext[1].toLowerCase());
}

function Code({
  children,
  lang,
  block,
  directory,
  domNode: _domNode,
  streamStatus: _streamStatus,
  ...rest
}: MarkdownComponentProps & { directory?: string }) {
  if (!block) {
    const text = String(children ?? '').trim();
    if (directory && isLocalFilePath(text)) {
      return (
        <code {...rest}>
          <a
            href={text}
            title={text}
            className="cursor-pointer underline decoration-dotted underline-offset-2 hover:text-(--accent)"
            onClick={(event) => {
              event.preventDefault();
              if (appBridge) {
                void appBridge
                  .openPath(parentDirectory(resolveLocalPath(text, directory)))
                  .catch(() => {});
              }
            }}
          >
            {children}
          </a>
        </code>
      );
    }
    return <code {...rest}>{children}</code>;
  }
  const language = codeLanguage(lang?.split(/\s+/)[0]);
  const text = String(children ?? '').replace(/\n$/, '');
  return (
    <div className="my-2.5 overflow-hidden rounded-lg border border-(--line) bg-(--panel)">
      <div className="flex min-h-[30px] items-center justify-between bg-(--panel-2) pl-3 pr-1 font-mono text-xs text-(--muted)">
        <span>{language}</span>
        <Actions.Copy text={text} />
      </div>
      <div className="overflow-x-auto text-xs [&_pre]:w-max [&_pre]:min-w-full">
        <SyntaxHighlighter
          language={language}
          codeTagProps={{ style: { background: 'transparent' } }}
          style={codeTheme}
          customStyle={{ background: 'transparent', margin: 0, padding: 12 }}
        >
          {text}
        </SyntaxHighlighter>
      </div>
    </div>
  );
}

// 流式输出每个 chunk 都会重渲染整棵 Markdown；代码没变就不必重新高亮。
const MemoCode = memo(
  Code,
  (prev, next) =>
    prev.children === next.children &&
    prev.lang === next.lang &&
    prev.block === next.block &&
    prev.directory === next.directory
);

// 上面的 code 组件已经为 fenced code 渲染了块级容器，
// 这里丢掉 <pre> 包装，避免再套一层 div。
function Pre({ children }: MarkdownComponentProps) {
  return <>{children}</>;
}

/** 相对路径按当前工作区解析；file:// 和绝对路径直接使用。 */
function resolveLocalPath(href: string, directory: string): string {
  if (href.startsWith('file://')) {
    try {
      return decodeURIComponent(new URL(href).pathname);
    } catch {
      return href;
    }
  }
  if (/^[a-zA-Z]:[\\/]/.test(href) || href.startsWith('/') || href.startsWith('\\\\')) return href;
  return `${directory.replace(/[\\/]+$/, '')}/${href.replace(/^\.\//, '')}`;
}

function parentDirectory(path: string): string {
  const normalized = path.replace(/[\\/]+$/, '');
  const index = Math.max(normalized.lastIndexOf('/'), normalized.lastIndexOf('\\'));
  return index > 0 ? normalized.slice(0, index) : normalized;
}

/**
 * 链接行为：外部 URL 由桌面端转给系统浏览器；本地文件则打开所在目录。
 * 浏览器版没有 appBridge，本地链接保持可读但不导航。
 */
function Link({
  children,
  domNode,
  streamStatus: _streamStatus,
  directory,
  className,
  ...rest
}: MarkdownComponentProps & { directory?: string }) {
  const href = (domNode as { attribs?: Record<string, string> }).attribs?.href;
  const external = !!href && /^(https?:|mailto:|tel:)/i.test(href);

  function onClick(event: MouseEvent<HTMLAnchorElement>) {
    if (!href || href.startsWith('#') || external) return;
    event.preventDefault();
    if (!appBridge || !directory) return;
    void appBridge.openPath(parentDirectory(resolveLocalPath(href, directory))).catch(() => {});
  }

  return (
    <a {...rest} className={className} href={href} onClick={onClick} title={href}>
      {children}
    </a>
  );
}

const components = { code: MemoCode, pre: Pre, a: Link };

/** 把助手文本渲染为 Markdown；fenced code 使用暗色 Prism 主题。 */
function Markdown({
  text,
  streaming,
  directory,
}: {
  text: string;
  streaming?: boolean;
  directory?: string;
}) {
  return (
    <XMarkdown
      className="markdown"
      content={text}
      components={components}
      componentsProps={{ a: { directory }, code: { directory } }}
      openLinksInNewTab
      streaming={streaming ? STREAMING : DONE}
    />
  );
}

export default memo(Markdown);
