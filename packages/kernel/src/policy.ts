import type { KernelTool } from './tools';

/** 权限模式：只读 / 工作区内修改 / 完全权限。 */
export type PermissionMode = 'read-only' | 'workspace' | 'full';

/** 工具审批策略；返回 true 表示该工具本次需要用户审批。 */
export type ApprovalPolicy = {
  /** 策略 id，例如 permission-mode。 */
  id: string;
  requiresApproval(tool: KernelTool, context: { permissionMode: PermissionMode }): boolean;
};

/**
 * 默认策略：
 * read-only：write/edit/bash 审批；workspace：write/edit 免审批，bash 仍审批；
 * full：全部免审批。read/grep/glob 本身 requiresPermission=false。
 */
export const permissionModePolicy: ApprovalPolicy = {
  id: 'permission-mode',
  requiresApproval(tool, { permissionMode }) {
    if (!tool.requiresPermission || permissionMode === 'full') return false;
    return !(permissionMode === 'workspace' && (tool.name === 'write' || tool.name === 'edit'));
  },
};
