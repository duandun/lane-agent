import { useEffect, useRef, useState } from 'react';
import { Alert, App as AntdApp, Button, Flex, Input, Modal, Typography } from 'antd';
import { styled } from 'styled-components';
import type { Block } from '../lib/blocks';
import { chatScopeContainer } from '../lib/chatScope';
import type { Client, Conn } from '../lib/client';
import { errorText } from '../lib/error';
import { useLaneCompletion } from '../hooks/useLaneChat';
import { draftSkill, parseSkill, transcript } from '../lib/skillDraft';
import type { SavedModel } from '../lib/store';
import Field from './Field';

const NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

// 「用 AI 重写」按钮：主色渐变底，hover 时退回 antd 默认主按钮样式。
const GradientButton = styled(Button)`
  &.ant-btn-primary:not([disabled]):not(.ant-btn-dangerous) {
    > span {
      position: relative;
    }

    &::before {
      content: '';
      background: var(--ai-avatar);
      position: absolute;
      inset: -1px;
      opacity: 1;
      transition: all 0.3s;
      border-radius: inherit;
    }

    &:hover::before {
      opacity: 0;
    }
  }
`;

/**
 * 把当前轮次的操作整理成 SKILL.md 草稿，
 * 用户确认后写入 ~/.agents/skills/<name>/SKILL.md。
 */
export default function SaveSkillModal({
  open,
  blocks,
  client,
  conn,
  location,
  model,
  onClose,
  onSaved,
}: {
  open: boolean;
  blocks: Block[];
  client: Client;
  conn?: Conn;
  location?: string;
  model?: SavedModel | null;
  onClose: () => void;
  onSaved: (saved: { path: string; name: string }) => void;
}) {
  const { message } = AntdApp.useApp();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [body, setBody] = useState('');
  const [warnings, setWarnings] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // 打开时快照 blocks，流式输出继续追加也不能覆盖用户已经改过的草稿。
  const blocksRef = useRef(blocks);
  const binRef = useRef<string | undefined>(undefined);
  const touchedRef = useRef(false);

  // 流式重写：流式文本直接写进 SKILL.md 栏目，结束后再解析成表单字段。
  const {
    completion: preview,
    complete,
    stop,
    isLoading: rewriting,
    setCompletion,
  } = useLaneCompletion({
    baseUrl: conn?.baseUrl,
    token: conn?.token,
    location,
    getRequest: () => ({
      ...(model ? { model: { providerID: model.providerID, id: model.id } } : {}),
      skill: 'create-skill',
    }),
    onFinish: (_prompt, text) => applyRewrite(text),
    onError: (cause) => {
      setCompletion('');
      setError(errorText(cause));
    },
  });

  function applyRewrite(text: string) {
    const parsed = parseSkill(text);
    if (!parsed) {
      // 解析失败也把原文留在 SKILL.md 栏目里，用户可以继续手动改。
      setBody(text.trim());
      setCompletion('');
      setError('模型返回的内容不是 SKILL.md，已放进 SKILL.md 栏目，请手动修改');
      return;
    }
    if (parsed.name) setName(parsed.name);
    if (parsed.description) setDescription(parsed.description);
    setBody(parsed.body);
    setWarnings([]);
    setError(null);
    touchedRef.current = true;
    setCompletion('');
    message.success('已用 AI 重写草稿');
  }

  // 流式输出里一旦出现 name:，名称栏就实时跟着变。
  useEffect(() => {
    if (!rewriting) return;
    const streamed = parseSkill(preview);
    if (streamed?.body) setBody(streamed.body);
    if (streamed?.name) setName(streamed.name);
    if (streamed?.description) setDescription(streamed.description);
  }, [preview, rewriting]);

  // 弹窗关闭（或组件卸载）时打断还在跑的 AI 重写，并清掉流式预览。
  useEffect(() => {
    if (open) return;
    stop();
    setCompletion('');
  }, [open, stop, setCompletion]);
  useEffect(() => () => stop(), [stop]);

  useEffect(() => {
    blocksRef.current = blocks;
  }, [blocks]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    touchedRef.current = false;
    setCompletion('');
    const base = draftSkill(blocksRef.current);
    setName(base.name);
    setDescription(base.description);
    setBody(base.body);
    setWarnings(base.warnings);
    setError(null);

    // 装好 agent-desktop 时用绝对路径，和内置 skill 的命令重写保持一致。
    void client.skill
      .list(location ? { location } : undefined)
      .then((info) => {
        binRef.current = info.agentDesktopBin ?? undefined;
        if (cancelled || touchedRef.current || !info.agentDesktopBin) return;
        const next = draftSkill(blocksRef.current, { bin: info.agentDesktopBin });
        setName(next.name);
        setDescription(next.description);
        setBody(next.body);
        setWarnings(next.warnings);
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [open]);

  // 让当前模型看完整对话重写草稿；失败时保留手动可编辑的规则草稿。
  function rewrite() {
    if (!conn) return;
    stop();
    setError(null);
    complete(transcript(blocksRef.current));
  }

  async function save(overwrite = false) {
    if (!NAME_RE.test(name)) {
      setError('名称只能是 kebab-case：小写字母、数字和 -');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const result = await client.skill.save({
        name,
        description,
        body,
        overwrite,
      });
      if (result.ok) {
        message.success(`已保存到 ${result.path}`);
        onSaved({ path: result.path, name });
        onClose();
        return;
      }
      if (result.reason === 'exists' && !overwrite) {
        Modal.confirm({
          title: '同名 skill 已存在',
          content: `覆盖 ${name} 的 SKILL.md？`,
          okText: '覆盖',
          cancelText: '取消',
          getContainer: chatScopeContainer,
          onOk: () => save(true),
        });
        return;
      }
      setError(result.message ?? '保存失败');
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      title="存为技能"
      open={open}
      getContainer={chatScopeContainer}
      okText="保存"
      cancelText="取消"
      width={720}
      confirmLoading={saving}
      okButtonProps={{ disabled: rewriting }}
      onCancel={onClose}
      onOk={() => void save()}
      mask={{ closable: false }}
    >
      <Flex vertical gap={12}>
        <Flex justify="space-between" align="center" gap={12}>
          <Typography.Text type="secondary" className="text-xs!">
            把本轮操作写成可复用的 skill；保存后刷新技能列表即可使用。
          </Typography.Text>
          <GradientButton
            size="small"
            type="primary"
            loading={rewriting}
            disabled={!conn}
            onClick={() => rewrite()}
          >
            用 AI 重写
          </GradientButton>
        </Flex>

        {warnings.length > 0 && (
          <Alert
            type="warning"
            showIcon
            title="草稿里有需要确认的地方"
            description={
              <ul className="m-0 pl-4">
                {warnings.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            }
          />
        )}
        {error && <Alert type="error" showIcon title={error} />}

        <Field label="名称（kebab-case）">
          <div className={rewriting ? 'rainbow-border' : undefined}>
            <Input
              value={name}
              readOnly={rewriting}
              onChange={(event) => {
                touchedRef.current = true;
                setName(event.target.value);
              }}
            />
          </div>
        </Field>
        <Field label="描述（决定 agent 何时加载它）">
          <div className={rewriting ? 'rainbow-border' : undefined}>
            <Input.TextArea
              value={description}
              readOnly={rewriting}
              onChange={(event) => {
                touchedRef.current = true;
                setDescription(event.target.value);
              }}
              autoSize={{ minRows: 2, maxRows: 4 }}
            />
          </div>
        </Field>
        <Field label="SKILL.md">
          <div className={rewriting ? 'rainbow-border' : undefined}>
            <Input.TextArea
              value={body}
              readOnly={rewriting}
              onChange={(event) => {
                touchedRef.current = true;
                setBody(event.target.value);
              }}
              rows={16}
              className="font-mono text-xs!"
            />
          </div>
        </Field>
      </Flex>
    </Modal>
  );
}
