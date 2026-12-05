import type { z } from 'zod';
import {
  ApprovalViewPropsSchema,
  FileDiffViewPropsSchema,
  QuestionViewPropsSchema,
  SearchViewPropsSchema,
  TerminalViewPropsSchema,
  WebViewPropsSchema,
  type LaneFormField,
  type SearchMatch,
  type TerminalViewProps,
  type ViewDescriptor,
  type WebSearchSource,
  type WebViewProps,
} from '@lane/lane-protocol';

/**
 * write/edit 的纯 presenter：只从工具输入提取路径和前后文本，不读文件、不访问会话。
 * 没有任何改动（例如写空文件）时返回 null，与现有卡片的行为一致。
 */
export function fileDiffView(name: string, input: unknown): ViewDescriptor | null {
  if (!input || typeof input !== 'object') return null;
  const value = input as Record<string, unknown>;
  const path = typeof value.path === 'string' ? value.path : '';
  if (!path) return null;

  if (name === 'write') {
    const content = typeof value.content === 'string' ? value.content : '';
    if (!content) return null;
    return { kind: 'file-diff', version: 1, props: { path, oldText: '', newText: content } };
  }

  if (name === 'edit') {
    const oldText = typeof value.oldString === 'string' ? value.oldString : '';
    const newText = typeof value.newString === 'string' ? value.newString : '';
    if (!oldText || oldText === newText) return null;
    return { kind: 'file-diff', version: 1, props: { path, oldText, newText } };
  }

  return null;
}

/**
 * bash 的纯 presenter：命令来自输入，stdout/stderr/退出码来自已落库的输出。
 * 运行中没有输出时也生成描述符，只带命令。
 */
export function terminalView(name: string, input: unknown, output: unknown): ViewDescriptor | null {
  if (name !== 'bash' || !input || typeof input !== 'object') return null;
  const command = (input as { command?: unknown }).command;
  if (typeof command !== 'string' || !command) return null;

  const props: TerminalViewProps = { command };
  if (output && typeof output === 'object') {
    const value = output as Record<string, unknown>;
    if (typeof value.stdout === 'string') props.stdout = value.stdout;
    if (typeof value.stderr === 'string') props.stderr = value.stderr;
    if (typeof value.code === 'number') props.code = value.code;
  }
  return { kind: 'terminal', version: 1, props };
}

/**
 * grep/glob 的纯 presenter：结果来自已落库的工具输出，只做结构校验和总计。
 * 运行中还没有输出时不生成视图，继续走普通活动行。
 */
export function searchView(name: string, input: unknown, output: unknown): ViewDescriptor | null {
  if (!output || typeof output !== 'object') return null;
  const rawPattern =
    input && typeof input === 'object' ? (input as { pattern?: unknown }).pattern : undefined;
  if (typeof rawPattern !== 'string' || !rawPattern) return null;
  const pattern = rawPattern;

  if (name === 'grep') {
    const raw = (output as { matches?: unknown }).matches;
    if (!Array.isArray(raw)) return null;
    const matches: SearchMatch[] = [];
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      const value = item as Record<string, unknown>;
      if (typeof value.path !== 'string' || typeof value.line !== 'number') continue;
      matches.push({ path: value.path, line: value.line, text: String(value.text ?? '') });
    }
    return {
      kind: 'search',
      version: 1,
      props: { mode: 'grep', pattern, matches, total: matches.length },
    };
  }

  if (name === 'glob') {
    const raw = (output as { files?: unknown }).files;
    if (!Array.isArray(raw)) return null;
    const files = raw.filter((item): item is string => typeof item === 'string');
    return {
      kind: 'search',
      version: 1,
      props: { mode: 'glob', pattern, files, total: files.length },
    };
  }

  return null;
}

/**
 * web_search 的纯 presenter：把已落库的结构化来源转成 Web 视图。
 * 空结果是合法结果，仍生成描述符让界面显示「没有找到结果」。
 */
export function webSearchView(
  name: string,
  input: unknown,
  output: unknown
): ViewDescriptor | null {
  if (name !== 'web_search' || !output || typeof output !== 'object') return null;
  const query =
    input && typeof input === 'object' ? (input as { query?: unknown }).query : undefined;
  if (typeof query !== 'string' || !query) return null;

  const value = output as Record<string, unknown>;
  const sources: WebSearchSource[] = [];
  if (Array.isArray(value.results)) {
    for (const item of value.results) {
      if (!item || typeof item !== 'object') continue;
      const source = item as Record<string, unknown>;
      sources.push({
        title: typeof source.title === 'string' ? source.title : '(无标题)',
        url: typeof source.url === 'string' ? source.url : '',
        snippet: typeof source.snippet === 'string' ? source.snippet : '',
      });
    }
  }

  const props: WebViewProps = { query, sources };
  if (typeof value.text === 'string' && value.text) props.text = value.text;
  return { kind: 'web', version: 1, props };
}

/**
 * question 的纯 presenter：把模型给出的问题映射成表单字段。
 * 只依赖工具输入，所以挂起期间也能从消息重放。
 */
export function questionView(name: string, input: unknown): ViewDescriptor | null {
  if (name !== 'question' || !input || typeof input !== 'object') return null;
  const questions = (input as { questions?: unknown }).questions;
  if (!Array.isArray(questions) || questions.length === 0) return null;

  const fields: LaneFormField[] = [];
  questions.forEach((item, index) => {
    if (!item || typeof item !== 'object') return;
    const question = item as Record<string, unknown>;
    if (typeof question.question !== 'string') return;
    const options = Array.isArray(question.options)
      ? question.options.flatMap((option) => {
          if (!option || typeof option !== 'object') return [];
          const value = option as Record<string, unknown>;
          if (typeof value.label !== 'string') return [];
          return [
            {
              value: value.label,
              label: value.label,
              ...(typeof value.description === 'string' ? { description: value.description } : {}),
            },
          ];
        })
      : [];
    fields.push({
      key: `q${index}`,
      ...(typeof question.header === 'string' ? { title: question.header } : {}),
      description: question.question,
      type: question.multiple === true ? 'multiselect' : 'string',
      options,
      custom: true,
    });
  });

  if (fields.length === 0) return null;
  return { kind: 'question', version: 1, props: { title: '问题', fields } };
}

/** approval-requested 的纯 presenter：审批视图只依赖工具名和已持久化参数。 */
export function approvalView(toolName: string, input: unknown): ViewDescriptor | null {
  if (!toolName) return null;
  return { kind: 'approval', version: 1, props: { toolName, input: input ?? {} } };
}

/** 内置视图 kind 的元数据、props schema 和 presenter；内核与渲染端共用。 */
export type ViewKindDefinition = {
  kind: string;
  version: number;
  surface: 'card' | 'activity';
  propsSchema: z.ZodType;
  /** 从工具名/输入/输出生成描述符；不匹配时返回 null。 */
  presenter?: (name: string, input: unknown, output?: unknown) => ViewDescriptor | null;
  /** 是否参与实时流；默认 true。question/approval 只在挂起或事件时生成。 */
  live?: boolean;
};

export const VIEW_KINDS = {
  'file-diff': {
    kind: 'file-diff',
    version: 1,
    surface: 'card',
    propsSchema: FileDiffViewPropsSchema,
    presenter: fileDiffView,
  },
  terminal: {
    kind: 'terminal',
    version: 1,
    surface: 'activity',
    propsSchema: TerminalViewPropsSchema,
    presenter: terminalView,
  },
  search: {
    kind: 'search',
    version: 1,
    surface: 'activity',
    propsSchema: SearchViewPropsSchema,
    presenter: searchView,
  },
  web: {
    kind: 'web',
    version: 1,
    surface: 'activity',
    propsSchema: WebViewPropsSchema,
    presenter: webSearchView,
  },
  question: {
    kind: 'question',
    version: 1,
    surface: 'card',
    propsSchema: QuestionViewPropsSchema,
    presenter: questionView,
    live: false,
  },
  approval: {
    kind: 'approval',
    version: 1,
    surface: 'card',
    propsSchema: ApprovalViewPropsSchema,
    live: false,
  },
} as const satisfies Record<string, ViewKindDefinition>;

export type BuiltinViewKind = keyof typeof VIEW_KINDS;

/** 注册用的元数据；不带 presenter/live。 */
export function viewDefinition(kind: BuiltinViewKind): {
  kind: string;
  version: number;
  surface: 'card' | 'activity';
  propsSchema: z.ZodType;
} {
  const { kind: id, version, surface, propsSchema } = VIEW_KINDS[kind];
  return { kind: id, version, surface, propsSchema };
}

/** 跑内置 presenter；按表顺序返回第一个非空描述符。liveOnly 跳过 question/approval。 */
export function viewsOfTool(
  name: string,
  input: unknown,
  output?: unknown,
  options: { liveOnly?: boolean } = {}
): ViewDescriptor[] {
  for (const definition of Object.values(VIEW_KINDS) as ViewKindDefinition[]) {
    if (!definition.presenter) continue;
    if (options.liveOnly && definition.live === false) continue;
    const view = definition.presenter(name, input, output);
    if (view) return [view];
  }
  return [];
}
