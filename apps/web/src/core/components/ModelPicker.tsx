import { useEffect, useState, type ReactNode } from 'react';
import { App as AntdApp, Button, Dropdown, Flex } from 'antd';
import { DeleteOutlined, DownOutlined, EditOutlined, PlusOutlined } from '@ant-design/icons';
import type { Client } from '../lib/client';
import { errorText } from '../lib/error';
import {
  deleteProviderModel,
  loadModelConfig,
  saveModelConfig,
  withModelReasoningEffort,
} from '../lib/laneConfig';
import { useAppStore, type CustomModel } from '../lib/store';
import CustomModelModal from './CustomModelModal';

const CUSTOM_ADD_VALUE = '__custom_add__';

const REASONING_ITEMS = [
  { key: 'auto' as const, label: '默认推理' },
  { key: 'low' as const, label: '低推理' },
  { key: 'medium' as const, label: '中推理' },
  { key: 'high' as const, label: '高推理' },
];

type ModelOption = {
  value: string;
  label: string;
  providerID: string;
  modelID: string;
  reasoningEffort?: 'low' | 'medium' | 'high';
};

/** 模型下拉 + 推理强度 + 自定义模型弹窗；模型偏好存在全局 store。 */
export default function ModelPicker({
  client,
  location,
  onOptionsChange,
}: {
  client: Client;
  location: string;
  onOptionsChange?: (options: Array<{ value: string; label: string }>) => void;
}) {
  const { message } = AntdApp.useApp();
  const model = useAppStore((state) => state.model);
  const setModel = useAppStore((state) => state.setModel);
  const customModels = useAppStore((state) => state.customModels);
  const removeCustomModel = useAppStore((state) => state.removeCustomModel);
  const [modelOptions, setModelOptions] = useState<ModelOption[]>([]);
  const [customOpen, setCustomOpen] = useState(false);
  const [editingModel, setEditingModel] = useState<CustomModel | null>(null);

  async function loadModels() {
    try {
      const page = await client.model.list(location ? { location } : {});
      const options = page.data.map((item) => ({
        value: `${item.provider}/${item.id}`,
        label: item.name ?? item.id,
        providerID: item.provider,
        modelID: item.id,
        ...(item.reasoningEffort ? { reasoningEffort: item.reasoningEffort } : {}),
      }));
      setModelOptions(options);
      onOptionsChange?.(options.map(({ value, label }) => ({ value, label })));
    } catch {
      // 模型列表属于可选 UI；失败时使用服务端默认模型。
    }
  }

  useEffect(() => {
    void loadModels();
  }, [client, location]);

  const currentReasoningEffort =
    modelOptions.find((option) => option.value === `${model?.providerID}/${model?.id}`)
      ?.reasoningEffort ?? 'auto';
  const currentReasoningItem =
    REASONING_ITEMS.find((item) => item.key === currentReasoningEffort) ?? REASONING_ITEMS[0];

  async function changeReasoningEffort(effort: 'auto' | 'low' | 'medium' | 'high') {
    if (!model) return;
    try {
      const config = await loadModelConfig(client, location);
      withModelReasoningEffort(config, model.providerID, model.id, effort);
      await saveModelConfig(client, location, config);
      await loadModels();
    } catch (cause) {
      message.error(errorText(cause));
    }
  }

  const currentCustomModel =
    customModels.find(
      (item) => item.providerID === model?.providerID && item.modelID === model?.id
    ) ?? null;

  async function deleteCustomModel(custom: CustomModel) {
    if (currentCustomModel === custom) return;
    try {
      await deleteProviderModel(client, location, custom.providerID, custom.modelID);
      removeCustomModel(custom);
      message.success('自定义模型已删除');
      await loadModels();
    } catch (cause) {
      message.error(errorText(cause));
    }
  }

  function renderModelOption(option: {
    value?: unknown;
    label?: ReactNode;
    data?: ModelOption;
  }): ReactNode {
    if (String(option.value) === CUSTOM_ADD_VALUE) {
      return (
        <span className="flex w-full items-center justify-center gap-1.5 text-[13px] text-(--muted)">
          <PlusOutlined className="text-[11px]" />
          添加自定义模型
        </span>
      );
    }

    const { providerID = '', modelID = '' } = option.data ?? {};
    const label = option.data?.label ?? option.label;
    const selected = !!model && `${providerID}/${modelID}` === `${model.providerID}/${model.id}`;
    const custom = customModels.find(
      (item) => item.providerID === providerID && item.modelID === modelID
    );

    return (
      <div className="group flex w-full min-w-0 items-center gap-2.5">
        <span
          className={`h-2 w-2 shrink-0 rounded-full ${selected ? 'bg-(--ok)' : 'bg-(--line)'}`}
        />
        <span className="min-w-0 truncate text-[13px] text-(--text)">{label}</span>
        {custom && (
          <span className="shrink-0 rounded-full border border-(--accent)/30 bg-(--accent)/10 px-1.5 py-px text-[11px] leading-4 text-(--accent)">
            自定义
          </span>
        )}
        <span className="ml-auto flex shrink-0 items-center gap-1">
          <span
            className={`font-mono text-[11px] text-(--muted) ${selected ? 'hidden' : ''} ${
              custom ? 'group-hover:hidden' : ''
            }`}
          >
            {providerID}
          </span>
          {custom && (
            <span
              className="hidden items-center group-hover:flex"
              onMouseDown={(event) => event.preventDefault()}
              onClick={(event) => event.stopPropagation()}
            >
              <Button
                size="small"
                type="text"
                title="编辑"
                icon={<EditOutlined />}
                onClick={() => {
                  setEditingModel(custom);
                  setCustomOpen(true);
                }}
              />
              <Button
                size="small"
                type="text"
                danger
                title={selected ? '当前模型不能删除' : '删除'}
                disabled={selected}
                icon={<DeleteOutlined />}
                onClick={() => void deleteCustomModel(custom)}
              />
            </span>
          )}
        </span>
      </div>
    );
  }

  function pickModel(value: string) {
    const slash = value.indexOf('/');
    if (slash < 0) return;
    setModel({ providerID: value.slice(0, slash), id: value.slice(slash + 1) });
  }

  return (
    <Flex vertical={false} gap={6}>
      <Dropdown
        trigger={['click']}
        styles={{ root: { width: 'fit-content' } }}
        menu={{
          selectable: true,
          style: { maxHeight: 320, overflowY: 'auto' },
          selectedKeys: model ? [`${model.providerID}/${model.id}`] : [],
          items: [
            ...modelOptions.map((option) => ({
              key: option.value,
              label: renderModelOption({
                value: option.value,
                label: option.label,
                data: option,
              }),
            })),
            { type: 'divider' as const },
            {
              key: CUSTOM_ADD_VALUE,
              label: (
                <span className="flex w-full items-center gap-1.5 text-[13px] text-(--muted)">
                  <PlusOutlined className="text-[11px]" />
                  添加自定义模型
                </span>
              ),
            },
          ],
          onClick: ({ key }) => {
            if (key === CUSTOM_ADD_VALUE) {
              setEditingModel(null);
              setCustomOpen(true);
              return;
            }
            pickModel(key);
          },
        }}
      >
        <Button size="small" type="text" className="w-[170px]! justify-between max-sm:w-[118px]!">
          <span className="min-w-0 truncate">
            {model
              ? (modelOptions.find((option) => option.value === `${model.providerID}/${model.id}`)
                  ?.label ?? model.id)
              : '选择模型'}
          </span>
          <DownOutlined className="text-[10px]!" />
        </Button>
      </Dropdown>
      <Dropdown
        trigger={['click']}
        disabled={!model}
        menu={{
          selectable: true,
          selectedKeys: [currentReasoningEffort],
          items: REASONING_ITEMS,
          onClick: ({ key }) =>
            void changeReasoningEffort(key as 'auto' | 'low' | 'medium' | 'high'),
        }}
      >
        <Button size="small" type="text" disabled={!model} className="max-w-[110px]!">
          {currentReasoningItem.label}
          <DownOutlined className="text-[10px]!" />
        </Button>
      </Dropdown>
      <CustomModelModal
        open={customOpen}
        client={client}
        directory={location}
        current={model}
        editing={editingModel}
        onClose={() => {
          setCustomOpen(false);
          setEditingModel(null);
        }}
        onSaved={async (saved) => {
          await loadModels();
          setModel({ providerID: saved.providerID, id: saved.modelID });
        }}
      />
    </Flex>
  );
}
