import { Button, Modal, Space, Tag, Typography } from 'antd';
import type { ApprovalRequest } from '../hooks/useLaneSession';

/** 待处理工具授权请求的弹窗；AI SDK 审批是单次布尔，没有「总是允许」。 */
export default function PermissionModal({
  request,
  count,
  onReply,
}: {
  request?: ApprovalRequest;
  count: number;
  onReply: (decision: 'once' | 'reject') => void;
}) {
  const input = request?.input ? JSON.stringify(request.input, null, 2) : '';
  return (
    <Modal
      open={!!request}
      title={
        <Space>
          需要授权
          {count > 1 && <Tag color="blue">{count} 个待处理</Tag>}
        </Space>
      }
      closable={false}
      mask={{ closable: false }}
      keyboard={false}
      footer={[
        <Button key="reject" danger onClick={() => onReply('reject')}>
          拒绝
        </Button>,
        <Button key="once" type="primary" onClick={() => onReply('once')}>
          允许本次
        </Button>,
      ]}
    >
      <Space orientation="vertical" size={12} style={{ width: '100%' }}>
        <Typography.Paragraph type="secondary" style={{ marginBottom: 0 }}>
          工具 {request?.toolName ?? ''} 请求执行
        </Typography.Paragraph>
        {request && <Typography.Text code>{request.toolName}</Typography.Text>}
        {input && (
          <Typography.Paragraph
            className="max-h-[260px] overflow-auto rounded-lg border border-(--line) bg-(--bg) p-2.5 font-mono text-xs! text-(--muted)!"
            ellipsis={{ rows: 12, expandable: true, symbol: '展开' }}
          >
            {input}
          </Typography.Paragraph>
        )}
      </Space>
    </Modal>
  );
}
