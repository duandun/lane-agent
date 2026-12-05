import type { ApprovalPolicy } from '@lane/lane-plugin';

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
