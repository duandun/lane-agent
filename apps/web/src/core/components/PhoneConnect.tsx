import { useEffect, useRef, useState } from 'react';
import { App as AntdApp, Button, Modal, Typography } from 'antd';
import { MobileOutlined } from '@ant-design/icons';
import { chatScopeContainer } from '../lib/chatScope';
import { errorText } from '../lib/error';
import { pairingActive, requestPhonePairing, type PhonePairing } from '../lib/phone';
import { setLanCode, startLanAgent, stopLanAgent, subscribePhoneMessages } from '../lib/socket';

/**
 * 手机连接：配对码在有效期内复用，过期或手动重新生成时才向 lane-serve 申请新码。
 * 广播消息的订阅和连接码校验统一在 lib/socket.ts 里完成。
 */
export default function PhoneConnect({ onMessage }: { onMessage: (text: string) => void }) {
  const { message } = AntdApp.useApp();
  const [open, setOpen] = useState(false);
  const [pairing, setPairing] = useState(false);
  const [pair, setPair] = useState<PhonePairing | null>(null);
  const [now, setNow] = useState(Date.now());
  const lanHints = useRef<{ lan: string[]; token: string } | null>(null);

  useEffect(() => subscribePhoneMessages(onMessage), [onMessage]);

  // 弹窗打开时每秒刷新剩余有效期，过期后显示重新生成入口。
  useEffect(() => {
    if (!open || !pair) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [open, pair]);

  async function connect(force = false) {
    if (pairing) return;
    if (!force && pairingActive(pair, Date.now())) {
      await setLanCode(pair!.code);
      setOpen(true);
      return;
    }
    setPairing(true);
    try {
      if (!lanHints.current) lanHints.current = await startLanAgent();
      const data = await requestPhonePairing(lanHints.current ?? undefined);
      await setLanCode(data.code);
      setPair(data);
      setNow(Date.now());
      setOpen(true);
    } catch (cause) {
      lanHints.current = null;
      void stopLanAgent();
      message.error(`手机连接失败：${errorText(cause)}`);
    } finally {
      setPairing(false);
    }
  }

  const remaining = pair ? Math.max(0, pair.expiresAt - now) : 0;
  const expired = !!pair && remaining === 0;
  const minutes = Math.ceil(remaining / 60_000);

  return (
    <>
      <Button
        type="text"
        icon={<MobileOutlined />}
        loading={pairing}
        onClick={() => void connect()}
      >
        <span className="max-sm:hidden @max-2xl:hidden">手机连接</span>
      </Button>

      <Modal
        title="手机连接"
        open={open}
        getContainer={chatScopeContainer}
        onCancel={() => setOpen(false)}
        footer={null}
        width={340}
        centered
        destroyOnHidden
      >
        {pair && (
          <div className="flex flex-col items-center gap-3 py-2">
            <img
              src={pair.qr}
              alt="手机连接二维码"
              className={`h-[260px] w-[260px] rounded-lg bg-white p-2 ${
                expired ? 'opacity-40' : ''
              }`}
            />
            <Typography.Text type="secondary" className="text-xs!">
              连接码：<span className="font-mono">{pair.code}</span>
            </Typography.Text>
            <Typography.Text
              type={expired ? 'danger' : 'secondary'}
              className="text-center text-xs!"
            >
              {expired ? '配对码已过期，请重新生成。' : `有效期：剩余约 ${minutes} 分钟`}
            </Typography.Text>
            <Typography.Text type="secondary" className="text-center text-xs!">
              用手机扫码打开手机对话页。同一局域网会直连电脑，否则走服务器中继。
            </Typography.Text>
            <Button size="small" loading={pairing} onClick={() => void connect(true)}>
              重新生成配对码
            </Button>
          </div>
        )}
      </Modal>
    </>
  );
}
