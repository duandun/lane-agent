import { z } from 'zod';

export const PLUGIN_API_VERSION = '1';

/** 插件可以声明的能力权限；目前只做校验和展示，尚未在调用时强制。 */
export const PermissionSchema = z.enum([
  'fs.read',
  'fs.write',
  'shell',
  'net',
  'credentials',
  'payment',
]);
export type Permission = z.infer<typeof PermissionSchema>;

/**
 * 插件类型，决定它能注册哪种能力。
 * - tool：工具，可实现 present() 产出视图描述符
 * - model：模型适配器
 * - view：视图注册（注册表已预留，宿主尚未消费）
 * - policy：权限策略
 * - skill-source：技能来源
 * - storage：存储 provider
 * - domain：领域能力（预留）
 */
export const PluginKindSchema = z.enum([
  'tool',
  'model',
  'view',
  'policy',
  'skill-source',
  'storage',
  'domain',
]);
export type PluginKind = z.infer<typeof PluginKindSchema>;

const ID_PATTERN = /^[a-z0-9][a-z0-9._-]*$/;
const VERSION_PATTERN = /^\d+\.\d+\.\d+$/;
const RANGE_PATTERN = /^(\*|(\^|~|=)?\d+\.\d+\.\d+)$/;

/** 插件 manifest 的运行时校验；类型由 schema 推导。 */
export const PluginManifestSchema = z.object({
  /** 全局唯一 id，只允许小写字母、数字、点、下划线、短横线。 */
  id: z.string().regex(ID_PATTERN, '插件 id 不合法'),
  /** 插件自身版本，x.y.z，用于依赖范围判断。 */
  version: z.string().regex(VERSION_PATTERN, '插件版本不是 x.y.z'),
  /** 宿主插件 API 主版本；不匹配时拒绝加载。 */
  apiVersion: z.string(),
  /** 插件声明的一个或多个能力，至少一个。 */
  kinds: z.array(PluginKindSchema).min(1),
  /** 渲染端 ESM 入口；本地模块的相对路径按模块文件目录解析，包名来源按加载基准目录。 */
  renderer: z.string().optional(),
  /** 插件声明的能力权限。 */
  permissions: z.array(PermissionSchema).optional(),
  /** 插件配置的 zod schema；加载时用它校验 config。 */
  configSchema: z
    .custom<z.ZodType>(
      (value) => typeof (value as { safeParse?: unknown } | null)?.safeParse === 'function',
      'configSchema 必须是 zod schema'
    )
    .optional(),
  /** 依赖的插件 id 和 semver 范围（支持 * / 精确 / ^ / ~）。 */
  dependencies: z.record(z.string(), z.string()).optional(),
});
export type PluginManifest = z.infer<typeof PluginManifestSchema>;

/** domain 插件允许组合的能力；它本身不是注册表。 */
const DOMAIN_CAPABILITIES: PluginKind[] = ['tool', 'view', 'policy', 'skill-source'];

/** 判断插件是否允许使用某项能力。 */
export function allowsCapability(kinds: PluginKind[], capability: PluginKind): boolean {
  return (
    kinds.includes(capability) ||
    (kinds.includes('domain') && DOMAIN_CAPABILITIES.includes(capability))
  );
}

function parseVersion(version: string): [number, number, number] | undefined {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!match) return undefined;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function compareVersion(a: [number, number, number], b: [number, number, number]): number {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

/** 最小 semver 范围：精确版本、^、~、*；不引入额外依赖。 */
export function satisfies(version: string, range: string): boolean {
  if (range === '*' || range === '') return true;
  const actual = parseVersion(version);
  if (!actual) return false;
  const trimmed = range.trim();
  const operator = trimmed.startsWith('^') ? '^' : trimmed.startsWith('~') ? '~' : '=';
  const wanted = parseVersion(operator === '=' ? trimmed : trimmed.slice(1));
  if (!wanted) return false;
  const cmp = compareVersion(actual, wanted);
  if (operator === '=') return cmp === 0;
  if (cmp < 0) return false;
  if (operator === '~') return actual[0] === wanted[0] && actual[1] === wanted[1];
  // ^：主版本一致；0.x 时要求次版本一致。
  if (wanted[0] > 0) return actual[0] === wanted[0];
  return actual[0] === 0 && actual[1] === wanted[1];
}

export function validateManifest(manifest: PluginManifest): Error | undefined {
  const parsed = PluginManifestSchema.safeParse(manifest);
  if (!parsed.success) {
    return new Error(parsed.error.issues[0]?.message ?? '插件 manifest 不合法');
  }
  if (manifest.apiVersion !== PLUGIN_API_VERSION) {
    return new Error(`插件 API 版本不兼容：需要 ${PLUGIN_API_VERSION}`);
  }
  for (const range of Object.values(manifest.dependencies ?? {})) {
    // 当前只支持 *、精确版本、^ 和 ~；其他语法在加载时明确拒绝。
    if (!RANGE_PATTERN.test(range)) {
      return new Error(`不支持的依赖版本范围：${range}`);
    }
  }
  return undefined;
}
