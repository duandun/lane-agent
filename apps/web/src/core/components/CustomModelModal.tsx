import { useEffect, useState } from 'react';
import { App as AntdApp, Flex, Input, Modal, Switch, Typography } from 'antd';
import type { Client } from '../lib/client';
import { chatScopeContainer } from '../lib/chatScope';
import { useAppStore, type CustomModel } from '../lib/store';
import { errorText } from '../lib/error';
import Field from './Field';

const PACKAGE = 'openai-compatible';

/**
 * 自定义 OpenAI 兼容供应商的编辑弹窗：合并写入全局模型配置、
 * 保存 Key。editing 会回填表单并锁定 Provider ID。
 */
export default function CustomModelModal({
  open,
  client,
  current,
  editing,
  onClose,
  onSaved,
}: {
  open: boolean;
  client: Client;
  current: { providerID: string; id: string } | null;
  editing: CustomModel | null;
  onClose: () => void;
  onSaved: (model: CustomModel) => Promise<void>;
}) {
  const { message } = AntdApp.useApp();
  const saveCustomModel = useAppStore((state) => state.saveCustomModel);
  const [providerID, setProviderID] = useState('');
  const [modelID, setModelID] = useState('');
  const [name, setName] = useState('');
  const [baseURL, setBaseURL] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [vision, setVision] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setProviderID(editing?.providerID ?? '');
    setModelID(editing?.modelID ?? '');
    setName(editing?.name ?? '');
    setBaseURL(editing?.baseURL ?? '');
    setApiKey(editing?.apiKey ?? '');
    setVision(editing?.vision ?? false);
  }, [open, editing]);

  async function save() {
    const pid = providerID.trim();
    const mid = modelID.trim();
    const url = baseURL.trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(pid)) {
      message.error('Provider ID 只能包含字母、数字、. _ -');
      return;
    }
    if (!mid) {
      message.error('请填写模型 ID');
      return;
    }
    if (!/^https?:\/\//.test(url)) {
      message.error('接口地址必须以 http:// 或 https:// 开头');
      return;
    }

    setSaving(true);
    try {
      // 留空时省略 apiKey，内核深合并会沿用之前保存的 Key。
      const key = apiKey.trim() || '';
      // 编辑时改了模型 ID，就用 previousModelID 把旧模型挪走，避免留下失效条目。
      await client.config.putModel({
        providerID: pid,
        modelID: mid,
        previousModelID: editing && editing.modelID !== mid ? editing.modelID : undefined,
        provider: {
          name: name.trim() || pid,
          env: [`${pid.replace(/[^A-Za-z0-9]+/g, '_').toUpperCase()}_API_KEY`],
          package: PACKAGE,
          settings: { baseURL: url, ...(key ? { apiKey: key } : {}) },
        },
        // 兼容不支持 developer role 的 OpenAI 兼容接口，统一按模型参数关掉。
        // 截图会以 base64 内联重发，文本模型声明支持图片会撑爆请求体，所以默认只给文本。
        model: {
          name: mid,
          settings: { supportsDeveloperRole: false },
          capabilities: { input: vision ? ['text', 'image'] : ['text'] },
        },
      });

      const saved: CustomModel = {
        providerID: pid,
        modelID: mid,
        name: name.trim() || pid,
        baseURL: url,
        apiKey: key,
        vision,
      };
      saveCustomModel(saved, editing ?? undefined);
      setApiKey('');
      onClose();
      await onSaved(saved);
    } catch (cause) {
      message.error(errorText(cause));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      title={editing ? '编辑自定义模型' : '自定义模型'}
      open={open}
      getContainer={chatScopeContainer}
      okText="保存"
      cancelText="取消"
      confirmLoading={saving}
      okButtonProps={{ disabled: !providerID.trim() || !modelID.trim() || !baseURL.trim() }}
      onCancel={onClose}
      onOk={() => void save()}
      width={460}
      mask={{ closable: false }}
    >
      <Flex vertical gap={12}>
        <Typography.Text type="secondary" className="text-xs!">
          当前模型：{current ? `${current.providerID}/${current.id}` : '未选择'}
        </Typography.Text>
        <Field label="Provider ID">
          <Input
            value={providerID}
            onChange={(event) => setProviderID(event.target.value)}
            placeholder="custom-deepseek"
            disabled={!!editing}
          />
        </Field>
        <Field label="模型 ID">
          <Input
            value={modelID}
            onChange={(event) => setModelID(event.target.value)}
            placeholder="deepseek-chat"
          />
        </Field>
        <Field label="显示名称">
          <Input
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="可选，默认使用 Provider ID"
          />
        </Field>
        <Field label="接口地址">
          <Input
            value={baseURL}
            onChange={(event) => setBaseURL(event.target.value)}
            placeholder="https://api.deepseek.com/v1"
          />
        </Field>
        <Field label="API Key（留空表示沿用已保存的 Key）">
          <Input.Password
            value={apiKey}
            onChange={(event) => setApiKey(event.target.value)}
            placeholder="sk-..."
            autoComplete="off"
          />
        </Field>
        <Field label="图片输入">
          <Flex align="center" gap={8}>
            <Switch size="small" checked={vision} onChange={(checked) => setVision(checked)} />
            <Typography.Text type="secondary" className="text-xs!">
              开启后会话里的截图会随请求发送；纯文本模型请保持关闭，避免超出接口的请求体限制。
            </Typography.Text>
          </Flex>
        </Field>
        <Typography.Text type="secondary" className="text-xs!">
          保存会合并写入全局模型配置并重新加载；Key 写进该配置。
        </Typography.Text>
      </Flex>
    </Modal>
  );
}
