import type { z } from 'zod';
import { viewKey } from '@lane/lane-protocol';
import { ApprovalPolicySchema, SkillSourceSchema } from './contracts';
import type { ApprovalPolicy, SkillSource } from './contracts';
import type { StorageProvider } from './storage';
import type { KernelViewDefinition, ModelAdapter, ToolRegistration } from './types';

export type CapabilityTypes = {
  tool: ToolRegistration;
  model: ModelAdapter;
  view: KernelViewDefinition;
  policy: ApprovalPolicy;
  'skill-source': SkillSource;
  storage: StorageProvider;
};

export type CapabilityKey = keyof CapabilityTypes;

export type PluginRegistryKey = 'tools' | 'models' | 'views' | 'policy' | 'skills' | 'storage';

export type CapabilityDefinition<T> = {
  /** 错误和诊断里的中文名。 */
  label: string;
  /** PluginContext 上的注册表键；诊断快照也用它。 */
  contextKey: PluginRegistryKey;
  /** 可选校验；返回要落库的值（例如 zod 解析后的副本）。 */
  validate?: (item: T) => T;
  /** 返回全局唯一键；有值时注册前扫描所有插件。 */
  unique?: (item: T) => string;
  /** 诊断快照里的名称；默认用 labelOf。 */
  nameOf?: (item: T) => string;
};

function validateViewDefinition(view: KernelViewDefinition): Error | undefined {
  if (typeof view.kind !== 'string' || !view.kind) return new Error('视图 kind 不合法');
  if (!Number.isInteger(view.version) || view.version <= 0) {
    return new Error('视图 version 必须为正整数');
  }
  if (view.surface !== 'card' && view.surface !== 'activity') {
    return new Error('视图 surface 不合法');
  }
  if (typeof (view.propsSchema as { safeParse?: unknown } | undefined)?.safeParse !== 'function') {
    return new Error('视图 propsSchema 必须是 zod schema');
  }
  return undefined;
}

export function labelOf(item: unknown, index: number): string {
  if (typeof item === 'string') return item;
  if (item && typeof item === 'object') {
    const record = item as Record<string, unknown>;
    for (const key of ['id', 'name', 'kind']) {
      if (typeof record[key] === 'string') return record[key];
    }
  }
  return String(index);
}

export function emptyRegistrations(): Record<CapabilityKey, unknown[]> {
  return Object.fromEntries(CAPABILITY_KEYS.map((key) => [key, [] as unknown[]])) as Record<
    CapabilityKey,
    unknown[]
  >;
}

function zodCapability<T>(schema: z.ZodType<T>, label: string): (item: T) => T {
  return (item) => {
    const parsed = schema.safeParse(item);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const path = issue?.path.join('.');
      throw new Error(`${label}不合法：${path ? `${path} ` : ''}${issue?.message ?? '形状错误'}`);
    }
    return parsed.data;
  };
}

/** 能力注册规则：差异只在 validate / unique / nameOf，注册路径只有一条。 */
export const CAPABILITIES = {
  tool: {
    label: '工具',
    contextKey: 'tools',
    unique: (item: ToolRegistration) => item.name,
    nameOf: (item: ToolRegistration) => item.name,
  },
  model: { label: '模型适配器', contextKey: 'models' },
  view: {
    label: '视图',
    contextKey: 'views',
    validate: (item: KernelViewDefinition) => {
      const invalid = validateViewDefinition(item);
      if (invalid) throw invalid;
      return item;
    },
    unique: (item: KernelViewDefinition) => viewKey(item.kind, item.version),
  },
  policy: {
    label: '策略',
    contextKey: 'policy',
    validate: zodCapability(ApprovalPolicySchema, '策略'),
  },
  'skill-source': {
    label: '技能来源',
    contextKey: 'skills',
    validate: zodCapability(SkillSourceSchema, '技能来源'),
  },
  storage: { label: '存储提供者', contextKey: 'storage' },
} satisfies { [K in CapabilityKey]: CapabilityDefinition<CapabilityTypes[K]> };

export const CAPABILITY_KEYS = Object.keys(CAPABILITIES) as CapabilityKey[];
