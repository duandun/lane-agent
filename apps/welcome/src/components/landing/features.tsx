import {
  Blocks,
  Cat,
  Check,
  FileCode2,
  Keyboard,
  Layers,
  Monitor,
  Moon,
  MousePointer2,
  Pencil,
  Plus,
  QrCode,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Sun,
  Terminal,
  Users,
  Waypoints,
  Zap,
} from 'lucide-react';
import type { ReactNode } from 'react';
import SectionIntro from './section-intro';

export default function Features() {
  return (
    <section id="features" className="relative scroll-mt-24 border-t border-line">
      <div className="mx-auto max-w-7xl px-5 py-20 sm:px-8 sm:py-28">
        <SectionIntro
          icon={Sparkles}
          label="它不止会回答"
          title={
            <>
              从定位文件到跑完检查，
              <br className="hidden sm:block" />
              整条链路都在你的项目里完成。
            </>
          }
        >
          Lane 把 agent
          能力装进一个干净的外壳。你可以看着它思考，在需要授权时拦住它，也可以让几个任务在后台各自推进。
        </SectionIntro>

        <div className="mt-12 grid gap-4 md:grid-cols-6">
          <article className="bento reveal p-6 sm:p-8 md:col-span-3">
            <div className="flex items-center gap-2 text-xs font-bold text-ink-soft">
              <Terminal className="size-4 text-brand" aria-hidden="true" />
              真实项目，真实操作
            </div>
            <h3 className="mt-3 text-2xl font-extrabold tracking-tight text-ink">
              在你的项目里动手
            </h3>
            <p className="mt-2 max-w-md text-sm leading-6 text-ink-soft">
              读文件、改代码、执行命令；PDF、Word、Excel
              也能直接读。改动直接落在工作目录里，不是一段需要你复制粘贴的答案。
            </p>
            <DiffVisual />
          </article>

          <article className="bento bento-wash reveal p-6 sm:p-8 md:col-span-3">
            <div className="flex items-center gap-2 text-xs font-bold text-ink-soft">
              <Zap className="size-4 text-brand" aria-hidden="true" />
              过程透明
            </div>
            <h3 className="mt-3 text-2xl font-extrabold tracking-tight text-ink">每一步都看得见</h3>
            <p className="mt-2 max-w-md text-sm leading-6 text-ink-soft">
              思考与工具调用按顺序展开，运行中自动打开，结束后收成一行。需要授权时决定权在你；切到别的会话，它继续在后台跑。
            </p>
            <ActivityVisual />
          </article>

          <article className="bento reveal p-6 md:col-span-3">
            <LaptopIcon />
            <h3 className="mt-4 text-lg font-extrabold tracking-tight text-ink">
              桌面端，开箱即用
            </h3>
            <p className="mt-2 text-sm leading-6 text-ink-soft">
              内置 agent 运行时与 agent-desktop 技能，不需要先装 Node、npm 或命令行工具。
            </p>
            <div className="mt-4 flex flex-wrap gap-1.5 text-[11px] font-semibold text-ink-soft">
              {['macOS', 'Windows', 'Linux'].map((platform) => (
                <span
                  key={platform}
                  className="rounded-md border border-line bg-surface-2 px-2 py-1"
                >
                  {platform}
                </span>
              ))}
            </div>
          </article>

          <article className="bento reveal p-6 md:col-span-3">
            <ThemeVisual />
            <h3 className="mt-4 text-lg font-extrabold tracking-tight text-ink">
              白天黑夜，跟着你
            </h3>
            <p className="mt-2 text-sm leading-6 text-ink-soft">
              浅色、深色或跟随系统。切换只改变外壳，不打断手上的任务。
            </p>
            <div className="mt-4 flex flex-wrap gap-1.5 text-[11px] font-semibold text-ink-soft">
              {['跟随系统', '浅色', '深色'].map((mode) => (
                <span key={mode} className="rounded-md border border-line bg-surface-2 px-2 py-1">
                  {mode}
                </span>
              ))}
            </div>
          </article>
        </div>

        <article className="bento reveal mt-4 grid gap-6 p-6 sm:p-8 lg:grid-cols-[1fr_1.05fr] lg:items-center">
          <div>
            <div className="flex items-center gap-2 text-xs font-bold text-ink-soft">
              <Blocks className="size-4 text-brand" aria-hidden="true" />
              模型自由
            </div>
            <h3 className="mt-3 text-2xl font-extrabold tracking-tight text-ink">
              自定义模型，想加几个加几个。
            </h3>
            <p className="mt-2 max-w-lg text-sm leading-6 text-ink-soft">
              内置模型之外，还可以接入任意 OpenAI 兼容供应商。一个供应商下可以添加多个模型，
              保存后直接出现在模型选择器里；每个会话记住自己的模型，新建会话沿用默认。
            </p>
            <ul className="mt-5 space-y-2.5 text-sm leading-6 text-ink-soft">
              {[
                'OpenAI 兼容接口，Provider / 模型 ID / Base URL 自己填',
                '一个供应商下可挂多个模型，编辑和删除互不影响',
                '模型按会话记住，切回时恢复；新建会话沿用全局默认',
                '配置写进本地服务，Key 不上传',
              ].map((item) => (
                <li key={item} className="flex gap-2">
                  <Check className="mt-1 size-3.5 shrink-0 text-ok" aria-hidden="true" />
                  {item}
                </li>
              ))}
            </ul>
          </div>
          <ModelVisual />
        </article>

        <article className="bento reveal mt-4 grid gap-6 p-6 sm:p-8 lg:grid-cols-[1fr_1.05fr] lg:items-center">
          <div>
            <div className="flex items-center gap-2 text-xs font-bold text-ink-soft">
              <Users className="size-4 text-brand" aria-hidden="true" />
              角色分工
            </div>
            <h3 className="mt-3 text-2xl font-extrabold tracking-tight text-ink">
              换个角色，换个思路。
            </h3>
            <p className="mt-2 max-w-lg text-sm leading-6 text-ink-soft">
              顶部角色选择器里，前端工程师、代码审查员、后端工程师、测试工程师、技术写手各有自己的提示词和关注点，切换后立刻换一种回答方式。没找到合适的？新增一个，填好名称、描述和提示词就能用。
            </p>
            <ul className="mt-5 space-y-2.5 text-sm leading-6 text-ink-soft">
              {[
                '内置前端、后端、审查、测试、写作五种角色',
                '每个角色有自己的提示词与侧重点',
                '新增角色可单独指定模型，默认跟随当前模型',
                '角色选择随会话保存，后台任务不会串角色',
              ].map((item) => (
                <li key={item} className="flex gap-2">
                  <Check className="mt-1 size-3.5 shrink-0 text-ok" aria-hidden="true" />
                  {item}
                </li>
              ))}
            </ul>
          </div>
          <RoleVisual />
        </article>

        <article className="bento reveal mt-4 grid gap-6 p-6 sm:p-8 lg:grid-cols-[1fr_1.05fr] lg:items-center">
          <div>
            <div className="flex items-center gap-2 text-xs font-bold text-ink-soft">
              <Layers className="size-4 text-brand" aria-hidden="true" />
              多会话并行
            </div>
            <h3 className="mt-3 text-2xl font-extrabold tracking-tight text-ink">
              一个在跑，另一个照常开工。
            </h3>
            <p className="mt-2 max-w-lg text-sm leading-6 text-ink-soft">
              左侧按项目目录分成工作区，每条会话都会标出状态：运行中、待审批、待表单或出错。切到别的会话或工作区，原来的任务继续在后台跑；需要你决定时，列表会亮起来。
            </p>
            <ul className="mt-5 space-y-2.5 text-sm leading-6 text-ink-soft">
              {[
                '运行中切走不中断，切回能看到已经生成的内容',
                '待审批 / 待表单 / 出错直接标在列表里，不会被自动放行',
                '运行中新建会话、跨工作区切换都不再被拦',
                '模型、权限和角色按会话记住，切回时恢复',
                '长会话在顶部继续加载更早的消息，翻多久都不丢上下文',
              ].map((item) => (
                <li key={item} className="flex gap-2">
                  <Check className="mt-1 size-3.5 shrink-0 text-ok" aria-hidden="true" />
                  {item}
                </li>
              ))}
            </ul>
          </div>
          <figure className="mx-auto w-full max-w-[320px]">
            <div className="overflow-hidden rounded-2xl border border-line bg-surface shadow-[0_24px_60px_-32px_rgba(12,22,38,0.3)]">
              <img
                src="/shots/multi-session.webp"
                alt="Lane 左侧会话列表：修复登录重定向显示运行中，补一组回归测试待表单，整理接口文档待审批"
                width={260}
                height={300}
                loading="lazy"
                decoding="async"
                className="block w-full"
              />
            </div>
            <figcaption className="mt-3 flex items-center gap-2 px-1 text-xs text-ink-soft">
              <span className="size-1.5 rounded-full bg-ok" />
              真实侧栏 · 切换只换视图，后台继续跑
            </figcaption>
          </figure>
        </article>

        <article className="bento reveal mt-4 grid gap-6 p-6 sm:p-8 lg:grid-cols-[0.95fr_1.05fr] lg:items-center">
          <div>
            <div className="flex items-center gap-2 text-xs font-bold text-ink-soft">
              <ShieldCheck className="size-4 text-brand" aria-hidden="true" />
              该你决定时
            </div>
            <h3 className="mt-3 text-2xl font-extrabold tracking-tight text-ink">
              需要授权或补充信息时，它会停下来。
            </h3>
            <p className="mt-2 max-w-lg text-sm leading-6 text-ink-soft">
              写文件、执行命令前先问你；需要澄清时给出结构化选项。切回对应会话处理，其他任务继续在后台跑。
            </p>
            <ul className="mt-5 space-y-2.5 text-sm leading-6 text-ink-soft">
              {[
                '单次允许 / 拒绝，也可以一键切换为完全权限',
                '选项可以直接点，也能输入自定义答案',
                '后台会话的待审批 / 待表单直接标在列表里',
              ].map((item) => (
                <li key={item} className="flex gap-2">
                  <Check className="mt-1 size-3.5 shrink-0 text-ok" aria-hidden="true" />
                  {item}
                </li>
              ))}
            </ul>
          </div>
          <div className="grid gap-4">
            <figure>
              <img
                src="/shots/permission-modal.webp"
                alt="Lane 的工具审批弹窗：bash 请求执行 pwd，可拒绝、切换完全权限或允许本次"
                width={560}
                height={280}
                loading="lazy"
                decoding="async"
                className="block w-full rounded-xl border border-line"
              />
              <figcaption className="mt-2 px-1 text-xs text-ink-soft">
                工具审批 · 允许、拒绝或切换完全权限
              </figcaption>
            </figure>
            <figure>
              <img
                src="/shots/question-form.webp"
                alt="Lane 的结构化提问卡片：周末想做什么，选项写代码、爬山、看电影"
                width={900}
                height={290}
                loading="lazy"
                decoding="async"
                className="block w-full rounded-xl border border-line"
              />
              <figcaption className="mt-2 px-1 text-xs text-ink-soft">
                结构化提问 · 点选项或输入自定义答案
              </figcaption>
            </figure>
          </div>
        </article>

        <article className="bento reveal mt-4 grid gap-6 p-6 sm:p-8 lg:grid-cols-[1fr_1.05fr] lg:items-center">
          <div>
            <div className="flex items-center gap-2 text-xs font-bold text-ink-soft">
              <Waypoints className="size-4 text-brand" aria-hidden="true" />
              对话轨迹
            </div>
            <h3 className="mt-3 text-2xl font-extrabold tracking-tight text-ink">
              每一步，都有迹可循。
            </h3>
            <p className="mt-2 max-w-lg text-sm leading-6 text-ink-soft">
              切到「轨迹」就能看到一轮对话里每次模型调用、思考、回复和工具调用的完整记录。顶部输入 /
              模型 /
              工具三条泳道按先后顺序对齐，点任意记录查看耗时、TTFT、token、成本和完整输入输出。
            </p>
            <ul className="mt-5 space-y-2.5 text-sm leading-6 text-ink-soft">
              {[
                '轮次、模型调用、工具调用分层展示，支持搜索和折叠',
                '输入 / 模型 / 工具三层轨迹带，固定宽度按顺序排列',
                '检查器看耗时、TTFT、token、成本、输入输出与输入上下文',
                '运行中实时跟随，长会话可继续加载更早记录',
              ].map((item) => (
                <li key={item} className="flex gap-2">
                  <Check className="mt-1 size-3.5 shrink-0 text-ok" aria-hidden="true" />
                  {item}
                </li>
              ))}
            </ul>
          </div>
          <TrajectoryVisual />
        </article>

        <article className="bento reveal mt-4 grid gap-6 p-6 sm:p-8 lg:grid-cols-[1fr_280px] lg:items-center">
          <div>
            <div className="flex items-center gap-2 text-xs font-bold text-ink-soft">
              <Smartphone className="size-4 text-brand" aria-hidden="true" />
              手机联动
            </div>
            <h3 className="mt-3 text-2xl font-extrabold tracking-tight text-ink">
              扫一下，任务跟着你走。
            </h3>
            <p className="mt-2 max-w-lg text-sm leading-6 text-ink-soft">
              在聊天页点「手机连接」，生成 6 位连接码和二维码。手机扫码后能看到当前对话的实时快照，
              直接发指令，agent
              提问时也能就地在手机上作答——同一局域网优先直连这台电脑，换到其他网络自动回退服务器中继。监控页能看到所有已连接设备，切换页面也不会断开。
            </p>
            <ul className="mt-5 space-y-2.5 text-sm leading-6 text-ink-soft">
              {[
                '扫码配对，6 位连接码 2 小时内有效',
                '同一局域网直连电脑，延迟更低、不绕服务器',
                '离开局域网自动回退中继，连接不中断',
                'agent 提问需要确认时，直接在手机上作答',
                '手机上的指令回到同一个 agent，上下文不中断',
                '监控页列出全部设备，局域网直连也会上报在线状态',
                '在手机页和监控页之间切换，连接不会重建',
              ].map((item) => (
                <li key={item} className="flex gap-2">
                  <Check className="mt-1 size-3.5 shrink-0 text-ok" aria-hidden="true" />
                  {item}
                </li>
              ))}
            </ul>
          </div>
          <PhoneVisual />
        </article>

        <article className="bento reveal mt-4 grid gap-6 p-6 sm:p-8 lg:grid-cols-[1.05fr_0.95fr] lg:items-center">
          <div>
            <div className="flex items-center gap-2 text-xs font-bold text-ink-soft">
              <MousePointer2 className="size-4 text-brand" aria-hidden="true" />
              操控你的电脑
            </div>
            <h3 className="mt-3 text-2xl font-extrabold tracking-tight text-ink">
              不只写代码，也能操控桌面应用。
            </h3>
            <p className="mt-2 max-w-lg text-sm leading-6 text-ink-soft">
              内置 agent-desktop，Lane
              能看见并操作你的电脑：点击按钮、填写表单、滚动页面、读取界面状态。
              它在你本机执行，辅助功能与屏幕录制权限由系统把关。
            </p>
            <ul className="mt-5 grid gap-2 text-sm text-ink-soft sm:grid-cols-3">
              {[
                ['看见界面', '读取无障碍树'],
                ['点击与输入', '操作真实应用'],
                ['本机执行', '权限由你授予'],
              ].map(([title, detail]) => (
                <li
                  key={title}
                  className="rounded-xl border border-line bg-surface-2/70 px-3 py-2.5"
                >
                  <p className="flex items-center gap-1.5 font-semibold text-ink">
                    <Check className="size-3.5 text-ok" aria-hidden="true" />
                    {title}
                  </p>
                  <p className="mt-0.5 text-xs">{detail}</p>
                </li>
              ))}
            </ul>
          </div>
          <DesktopControlVisual />
        </article>

        <article className="bento reveal mt-4 grid gap-6 p-6 sm:p-8 lg:grid-cols-[1fr_240px] lg:items-center">
          <div>
            <div className="flex items-center gap-2 text-xs font-bold text-ink-soft">
              <Cat className="size-4 text-brand" aria-hidden="true" />
              你的智能小伙伴
            </div>
            <h3 className="mt-3 text-2xl font-extrabold tracking-tight text-ink">
              它会陪你一起忙，也会替你着急。
            </h3>
            <p className="mt-2 max-w-xl text-sm leading-6 text-ink-soft">
              小猫还是小鹰，随你挑。发呆时它打哈欠，思考时转圈，读到文件时抱紧不放，跑命令时飞到一边，
              需要你授权时举起爪子等你。按住它，还能拖到屏幕的任何角落。
            </p>
            <div className="mt-5 flex flex-wrap gap-1.5">
              {['发呆', '思考', '阅读', '执行', '等待授权', '出错'].map((state) => (
                <span
                  key={state}
                  className="rounded-full border border-line bg-surface-2 px-2.5 py-1 text-[11px] font-semibold text-ink-soft"
                >
                  {state}
                </span>
              ))}
            </div>
          </div>

          <div className="group relative mx-auto w-full max-w-[240px]">
            <div className="overflow-hidden rounded-[28px] border border-line bg-[#f1f3f5] transition-transform duration-300 group-hover:-translate-y-1 dark:bg-[#0f1115]">
              <img
                src="/companions/cat-light.webp"
                alt="Lane 的小猫伙伴抱着文件工作"
                width={230}
                height={250}
                loading="lazy"
                decoding="async"
                className="block w-full transition-transform duration-500 group-hover:scale-[1.03] dark:hidden"
              />
              <img
                src="/companions/cat-dark.webp"
                alt="Lane 的小猫伙伴在深色主题下待命"
                width={230}
                height={250}
                loading="lazy"
                decoding="async"
                className="hidden w-full transition-transform duration-500 group-hover:scale-[1.03] dark:block"
              />
            </div>
            <span className="absolute left-3 top-3 inline-flex items-center gap-1 rounded-full bg-[#0c1626]/90 px-2 py-1 text-[10px] font-bold text-white backdrop-blur">
              <span className="size-1.5 rounded-full bg-ok" />
              在线
            </span>
            <span className="absolute bottom-3 right-3 rounded-full border border-line bg-surface/90 px-2 py-1 text-[10px] font-semibold text-ink-soft backdrop-blur">
              按住拖动
            </span>
          </div>
        </article>
      </div>
    </section>
  );
}

function ModelVisual() {
  const rows = [
    { name: 'Mimo V2.6 Flash', id: 'mimo', custom: false, active: true },
    { name: 'DeepSeek Chat', id: 'custom-deepseek', custom: true, active: false },
    { name: 'Kimi K2', id: 'custom-kimi', custom: true, active: false },
    { name: 'Qwen3 Coder', id: 'custom-qwen', custom: true, active: false },
  ];

  return (
    <div className="rounded-2xl border border-line bg-surface-2/70 p-4">
      <div className="flex items-center justify-between border-b border-line pb-2.5">
        <span className="flex items-center gap-1.5 text-[11px] font-semibold text-ink-soft">
          <Blocks className="size-3.5 text-brand" aria-hidden="true" />
          模型选择
        </span>
        <span className="font-mono text-[10px] text-ink-soft">3 个自定义</span>
      </div>

      <div className="mt-3 space-y-1.5">
        {rows.map((row) => (
          <div
            key={row.id}
            className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs ${
              row.active
                ? 'border-brand/30 bg-accent/60 text-ink'
                : 'border-line bg-surface text-ink-soft'
            }`}
          >
            <span className="flex min-w-0 items-center gap-2">
              <span
                className={`size-1.5 shrink-0 rounded-full ${row.active ? 'bg-ok' : 'bg-line'}`}
              />
              <span className="truncate">{row.name}</span>
              {row.custom && (
                <span className="shrink-0 rounded-full border border-brand/20 bg-brand/10 px-1.5 py-0.5 text-[9px] font-semibold text-brand">
                  自定义
                </span>
              )}
            </span>
            {row.active ? (
              <Check className="size-3.5 shrink-0 text-ok" aria-hidden="true" />
            ) : (
              <span className="shrink-0 font-mono text-[10px] text-ink-soft">{row.id}</span>
            )}
          </div>
        ))}
      </div>

      <div className="mt-2 flex items-center justify-center gap-1.5 rounded-lg border border-dashed border-line px-3 py-2 text-[11px] font-semibold text-ink-soft">
        <Plus className="size-3.5" aria-hidden="true" />
        添加自定义模型
      </div>
    </div>
  );
}

function RoleVisual() {
  const roles = [
    { name: '前端工程师', detail: 'React / 交互与样式', active: true },
    { name: '代码审查员', detail: '审查改动，只挑关键问题' },
    { name: '后端工程师', detail: '服务端 / API / 数据库' },
    { name: '测试工程师', detail: '测试用例、边界与回归' },
    { name: '技术写手', detail: '文档、README、说明' },
  ];

  return (
    <div className="rounded-2xl border border-line bg-surface-2/70 p-4">
      <div className="flex items-center justify-between border-b border-line pb-2.5">
        <span className="flex items-center gap-1.5 text-[11px] font-semibold text-ink-soft">
          <Users className="size-3.5 text-brand" aria-hidden="true" />
          角色选择
        </span>
        <span className="font-mono text-[10px] text-ink-soft">{roles.length} 个角色</span>
      </div>

      <div className="mt-3 space-y-1.5">
        {roles.map((role) => (
          <div
            key={role.name}
            className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs ${
              role.active
                ? 'border-brand/30 bg-accent/60 text-ink'
                : 'border-line bg-surface text-ink-soft'
            }`}
          >
            <span className="flex min-w-0 items-center gap-2">
              <span
                className={`size-1.5 shrink-0 rounded-full ${role.active ? 'bg-ok' : 'bg-line'}`}
              />
              <span className="truncate">{role.name}</span>
            </span>
            <span className="shrink-0 text-[10px] text-ink-soft">{role.detail}</span>
          </div>
        ))}
      </div>

      <div className="mt-2 flex items-center justify-center gap-1.5 rounded-lg border border-dashed border-line px-3 py-2 text-[11px] font-semibold text-ink-soft">
        <Plus className="size-3.5" aria-hidden="true" />
        新增角色
      </div>
    </div>
  );
}

function PhoneVisual() {
  return (
    <div className="relative mx-auto w-full max-w-[260px]">
      <div className="overflow-hidden rounded-[28px] border border-line bg-surface p-2 shadow-[0_24px_60px_-32px_rgba(12,22,38,0.35)]">
        <div className="overflow-hidden rounded-[22px] border border-line">
          <img
            src="/shots/phone-card.webp"
            alt="手机扫码后与 Lane 的对话：发送任务、接收结果和文件改动"
            width={390}
            height={529}
            loading="lazy"
            decoding="async"
            className="block w-full"
          />
        </div>
      </div>
      <div className="absolute -bottom-4 -left-4 rounded-xl border border-line bg-surface px-3 py-2">
        <span className="flex items-center gap-1.5 text-[10px] font-semibold text-ink">
          <QrCode className="size-3.5 text-brand" aria-hidden="true" />
          局域网直连
        </span>
        <span className="mt-0.5 block font-mono text-sm tracking-[0.2em] text-ink">123456</span>
      </div>
    </div>
  );
}

function TrajectoryVisual() {
  const lanes = [
    {
      label: '输入',
      cells: [
        'bg-line',
        null,
        null,
        'bg-line',
        null,
        null,
        null,
        'bg-line',
        null,
        null,
        null,
        'bg-line',
        null,
      ],
    },
    {
      label: '模型',
      cells: [
        null,
        'bg-brand',
        'bg-violet-400',
        null,
        'bg-brand',
        'bg-sky-400',
        null,
        'bg-brand',
        'bg-violet-400',
        null,
        'bg-brand',
        null,
        'bg-sky-400',
      ],
    },
    {
      label: '工具',
      cells: [
        null,
        null,
        null,
        'bg-emerald-500',
        null,
        null,
        'bg-emerald-500',
        null,
        null,
        'bg-amber-400',
        null,
        'bg-emerald-500',
        null,
      ],
    },
  ];

  return (
    <div className="rounded-2xl border border-line bg-surface-2/70 p-4">
      <div className="flex flex-col gap-1.5">
        {lanes.map((lane) => (
          <div key={lane.label} className="flex items-center gap-2">
            <span className="w-7 shrink-0 text-[10px] text-ink-soft">{lane.label}</span>
            <div className="flex gap-[3px]">
              {lane.cells.map((color, index) => (
                <span
                  key={index}
                  className={`h-3 w-[14px] rounded-[2px] ${color ?? 'bg-transparent'}`}
                />
              ))}
            </div>
          </div>
        ))}
      </div>

      <div className="mt-3 space-y-1 border-t border-line pt-3">
        <div className="flex items-center gap-2 text-xs">
          <span className="size-1.5 rounded-full bg-brand" />
          <span className="font-semibold text-ink">模型调用 1</span>
          <span className="font-mono text-[10px] text-ink-soft">4.5s</span>
          <span className="ml-auto rounded-full border border-line bg-surface px-2 py-0.5 text-[10px] text-ink-soft">
            TTFT 350ms
          </span>
        </div>
        <div className="flex items-center gap-2 rounded-md bg-surface px-2 py-1 text-[11px] text-ink-soft">
          <Check className="size-3 text-ok" aria-hidden="true" /> 思考 · 976ms
        </div>
        <div className="flex items-center gap-2 rounded-md bg-surface px-2 py-1 text-[11px] text-ink-soft">
          <Terminal className="size-3 text-brand" aria-hidden="true" /> bash · npm run check · 400ms
        </div>
      </div>

      <div className="mt-2 rounded-lg border border-line bg-surface p-2 font-mono text-[10px] text-ink-soft">
        检查器：1.2k in / 340 out · $0.0023 · 输入上下文 2 条
      </div>
    </div>
  );
}

function DesktopControlVisual() {
  return (
    <div className="relative overflow-hidden rounded-2xl border border-line bg-surface-2/70 p-4">
      <div className="flex items-center gap-1.5 border-b border-line pb-2.5">
        <span className="size-2 rounded-full bg-[#ff5f57]" />
        <span className="size-2 rounded-full bg-[#febc2e]" />
        <span className="size-2 rounded-full bg-[#28c840]" />
        <span className="ml-2 font-mono text-[10px] text-ink-soft">Preview · 导出</span>
      </div>

      <div className="relative mt-4 space-y-2">
        <div className="flex items-center justify-between rounded-lg border border-line bg-surface px-3 py-2 text-xs">
          <span className="text-ink">导出为 PDF</span>
          <span className="rounded-md bg-brand px-2.5 py-1 text-[10px] font-bold text-primary-foreground">
            导出
          </span>
        </div>
        <div className="flex items-center justify-between rounded-lg border border-line bg-surface px-3 py-2 text-xs">
          <span className="text-ink">文件名</span>
          <span className="font-mono text-ink-soft">Q3-report.pdf</span>
        </div>
        <div className="flex flex-wrap gap-1.5 pt-1 font-mono text-[10px] text-ink-soft">
          <span className="inline-flex items-center gap-1 rounded-full border border-line bg-surface px-2 py-1">
            <MousePointer2 className="size-3" aria-hidden="true" /> click
          </span>
          <span className="inline-flex items-center gap-1 rounded-full border border-line bg-surface px-2 py-1">
            <Keyboard className="size-3" aria-hidden="true" /> type
          </span>
          <span className="inline-flex items-center gap-1 rounded-full border border-line bg-surface px-2 py-1">
            <Monitor className="size-3" aria-hidden="true" /> read
          </span>
        </div>

        <MousePointer2
          className="absolute right-14 top-5 size-5 text-brand drop-shadow-[0_2px_4px_rgba(32,85,240,0.35)]"
          aria-hidden="true"
        />
      </div>
    </div>
  );
}

function DiffVisual() {
  return (
    <div className="mt-6 overflow-hidden rounded-xl border border-line bg-surface-2/80 font-mono text-[11px] leading-6">
      <div className="flex items-center justify-between border-b border-line px-3 py-2 text-ink-soft">
        <span className="flex items-center gap-1.5">
          <FileCode2 className="size-3.5" aria-hidden="true" />
          DownloadSection.tsx
        </span>
        <span className="flex items-center gap-1 text-ok">
          <Check className="size-3" aria-hidden="true" /> +8 −8
        </span>
      </div>
      <div className="overflow-x-auto p-3">
        <p className="whitespace-pre text-ink-soft">
          {' '}
          &lt;DownloadButton className=
          <span className="text-destructive line-through decoration-destructive/60">
            &quot;bg-slate-900&quot;
          </span>
          <span className="text-ok">&quot;bg-[#2055f0]&quot;</span> /&gt;
        </p>
        <p className="whitespace-pre text-ink-soft">
          {' '}
          &lt;section className=
          <span className="text-destructive line-through decoration-destructive/60">
            &quot;gap-6&quot;
          </span>
          <span className="text-ok">&quot;gap-4 sm:gap-6&quot;</span> /&gt;
        </p>
      </div>
    </div>
  );
}

function ActivityVisual() {
  return (
    <div className="mt-6 rounded-xl border border-line bg-surface p-2 text-xs">
      <div className="flex items-center gap-2 rounded-lg px-2 py-1.5 font-semibold text-ink">
        <span className="grid size-5 place-items-center rounded-full bg-accent text-accent-foreground">
          <Zap className="size-3" aria-hidden="true" />
        </span>
        已处理
        <span className="font-normal text-ink-soft">1 次思考 · 3 个工具</span>
        <Check className="ml-auto size-3.5 text-ok" aria-hidden="true" />
      </div>
      <div className="ml-4 border-l border-line pl-3">
        <Row
          icon={<Sparkles className="size-3" />}
          name="思考"
          detail="先定位按钮样式，再确认移动端断点"
        />
        <Row icon={<FileCode2 className="size-3" />} name="read" detail="DownloadSection.tsx" />
        <Row icon={<Pencil className="size-3" />} name="edit" detail="Updated 1 file. +8 −8" />
        <Row icon={<Terminal className="size-3" />} name="bash" detail="npm run check" />
      </div>
    </div>
  );
}

function Row({ icon, name, detail }: { icon: ReactNode; name: string; detail: string }) {
  return (
    <div className="flex items-center gap-2 py-1.5 text-ink-soft">
      <span className="text-ink-soft">{icon}</span>
      <span className="font-mono text-[11px] text-ink">{name}</span>
      <span className="truncate">{detail}</span>
      <Check className="ml-auto size-3 shrink-0 text-ok" aria-hidden="true" />
    </div>
  );
}

function ThemeVisual() {
  return (
    <div className="flex items-center gap-1.5" aria-hidden="true">
      <span className="grid size-9 place-items-center rounded-full border border-line bg-surface-2 text-ink-soft">
        <Sun className="size-4" />
      </span>
      <span className="h-px w-4 bg-line" />
      <span className="grid size-9 place-items-center rounded-full border border-line bg-[#0c1626] text-[#f2f6ff]">
        <Moon className="size-4" />
      </span>
    </div>
  );
}

function LaptopIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" className="size-5 text-brand" aria-hidden="true">
      <rect x="4" y="5" width="16" height="11" rx="2" stroke="currentColor" strokeWidth="1.8" />
      <path d="M2 19h20" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}
