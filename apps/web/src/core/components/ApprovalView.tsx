import PermissionModal from './PermissionModal';
import type { ViewComponentProps } from '../lib/views';

/** 审批视图：复用现有 PermissionModal，允许/拒绝/切换完全权限的语义不变。 */
export default function ApprovalView({ descriptor, approval }: ViewComponentProps) {
  if (!approval) return null;
  return (
    <PermissionModal
      request={{
        id: approval.id,
        sessionID: approval.sessionID,
        toolName: approval.toolName,
        input: approval.input,
        view: descriptor,
      }}
      count={approval.count}
      onReply={approval.onReply}
      onFullPermission={approval.onFullPermission}
    />
  );
}
