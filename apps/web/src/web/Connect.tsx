import { useEffect, useState } from 'react';
import { Alert, Button, Card, Form, Input, Typography } from 'antd';
import { Welcome } from '@ant-design/x';
import { LockOutlined, FolderOpenOutlined, LinkOutlined } from '@ant-design/icons';
import { appBridge } from '@core/lib/bridge';
import { DEFAULT_CONN, makeClient, type Conn } from '@core/lib/client';
import { errorText } from '@core/lib/error';
import laneIcon from '@assets/favicon.svg';

/** 连接表单：先用 token 调 health 校验服务端，通过后再保存 Conn。 */
export default function Connect({
  initial,
  onConnect,
}: {
  initial: Conn;
  onConnect: (conn: Conn) => void;
}) {
  const [form] = Form.useForm<Conn>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Electron 端会启动内置 CLI 的本地服务；没有保存过其它地址时自动填上。
  useEffect(() => {
    if (!appBridge) return;
    let alive = true;
    appBridge.localService().then((service) => {
      if (!alive || !service) return;
      const current = String(form.getFieldValue('baseUrl') ?? '');
      if (current && current !== DEFAULT_CONN.baseUrl) return;
      form.setFieldsValue({ baseUrl: service.url, token: service.token });
    });
    return () => {
      alive = false;
    };
  }, [form]);

  async function pickDirectory() {
    if (!appBridge) return;
    const path = await appBridge.selectDirectory();
    if (path) form.setFieldValue('directory', path);
  }

  async function submit(values: Conn) {
    const next: Conn = {
      baseUrl: values.baseUrl.trim(),
      token: values.token ?? '',
      directory: appBridge ? (values.directory ?? '').trim() : DEFAULT_CONN.directory,
    };

    // 浏览器版没有 app 目录，留空时由服务端用它启动时的工作目录。
    if (appBridge && !next.directory) {
      setError('请选择项目目录');
      return;
    }

    setPending(true);
    setError(null);
    try {
      await makeClient(next).health();
      onConnect(next);
    } catch (cause) {
      setError(`${errorText(cause)}${appBridge ? '' : '（检查服务地址、token 和 CORS）'}`);
    } finally {
      setPending(false);
    }
  }

  // Web 端不能选择本机目录，固定用默认工作区。
  const initialValues: Conn = appBridge
    ? initial
    : { ...initial, directory: DEFAULT_CONN.directory };

  return (
    <div className="flex min-h-dvh flex-col items-center justify-center gap-4 px-4 py-8">
      <Card
        className="w-full max-w-[480px] border! border-(--line)! bg-(--panel)! [&_.ant-form]:mt-5! [&_.ant-form-item-label>label]:text-(--muted)! [&_.ant-welcome]:pb-2! [&_.ant-welcome]:pt-1!"
        variant="borderless"
      >
        <Welcome
          variant="borderless"
          icon={<img src={laneIcon} alt="Lane" width={52} height={52} />}
          title="Lane"
          description={
            appBridge
              ? '桌面端 AI agent。服务由应用在本机启动。'
              : '浏览器端的 AI agent 外壳。连接你自己启动的 Lane 内核。'
          }
        />

        <Form
          form={form}
          layout="vertical"
          initialValues={initialValues}
          requiredMark={false}
          onFinish={(values) => void submit(values)}
        >
          <Form.Item
            name="baseUrl"
            label="服务地址"
            rules={[{ required: true, message: '请填写服务地址' }]}
            hidden={!!appBridge}
          >
            <Input
              prefix={<LinkOutlined />}
              placeholder="http://127.0.0.1:随机端口"
              autoComplete="url"
            />
          </Form.Item>

          <Form.Item
            name="token"
            label="访问 token"
            rules={[{ required: true, message: '请填写 token' }]}
            hidden={!!appBridge}
          >
            <Input.Password
              prefix={<LockOutlined />}
              placeholder="从内核启动日志复制 token"
              autoComplete="off"
            />
          </Form.Item>

          <Form.Item
            name="directory"
            label="项目目录"
            extra="agent 会在这个目录里读写文件、执行命令。"
          >
            <Input
              prefix={<FolderOpenOutlined />}
              placeholder="/path/to/your/project"
              disabled={!appBridge}
              suffix={
                appBridge ? (
                  <Button variant="filled" size="small" onClick={() => void pickDirectory()}>
                    选择
                  </Button>
                ) : undefined
              }
            />
          </Form.Item>

          {error && (
            <Alert
              className="mb-4"
              type="error"
              showIcon
              title={error}
              closable={{ onClose: () => setError(null) }}
            />
          )}

          <Button type="primary" htmlType="submit" block size="large" loading={pending}>
            连接
          </Button>
        </Form>
      </Card>

      {!appBridge && (
        <Card
          className="w-full max-w-[480px] border! border-(--line)! bg-(--panel)! [&_.ant-card-body]:grid! [&_.ant-card-body]:gap-2!"
          size="small"
          variant="borderless"
        >
          <Typography.Text type="secondary" className="text-xs!">
            先在终端启动服务
          </Typography.Text>
          <pre className="m-0 overflow-x-auto font-mono text-xs leading-[1.7] text-(--muted)">{`bun run build:main
node dist/kernel.mjs
# 复制日志里的 http://127.0.0.1:PORT 和 token`}</pre>
        </Card>
      )}
    </div>
  );
}
