import { Button, Modal, Space, Tag, Typography } from 'antd';
import { chatScopeContainer } from '../lib/chatScope';
import type { ViewComponentProps } from '../lib/views';

/** 审批视图：待处理工具授权的弹窗。单次允许/拒绝，也可切到完全权限让后续调用不再询问。 */
export default function ApprovalView({ approval }: ViewComponentProps) {
  if (!approval) return null;
  const input = approval.input ? JSON.stringify(approval.input, null, 2) : '';

  return (
    <Modal
      open
      getContainer={chatScopeContainer}
      title={
        <Space>
          需要授权
          {approval.count > 1 && <Tag color="blue">{approval.count} 个待处理</Tag>}
        </Space>
      }
      closable={false}
      mask={{ closable: false }}
      keyboard={false}
      footer={[
        <Button key="reject" danger onClick={() => approval.onReply('reject')}>
          拒绝
        </Button>,
        <Button
          key="full"
          onClick={approval.onFullPermission}
          title="批准本次，并让后续工具调用不再询问"
        >
          切换完全权限
        </Button>,
        <Button key="once" type="primary" onClick={() => approval.onReply('once')}>
          允许本次
        </Button>,
      ]}
    >
      <Space orientation="vertical" size={12} style={{ width: '100%' }}>
        <Typography.Paragraph type="secondary" style={{ marginBottom: 0 }}>
          工具 {approval.toolName} 请求执行
        </Typography.Paragraph>
        <Typography.Text code>{approval.toolName}</Typography.Text>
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
