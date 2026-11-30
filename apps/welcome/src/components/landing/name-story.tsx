import { Route } from 'lucide-react';
import SectionIntro from './section-intro';

export default function NameStory() {
  return (
    <section id="name" className="scroll-mt-24 border-t border-line">
      <div className="mx-auto max-w-7xl px-5 py-20 sm:px-8 sm:py-28">
        <SectionIntro
          icon={Route}
          label="名字的由来"
          title={
            <>
              一个「澜」字，
              <br className="hidden sm:block" />
              一条叫 Lane 的小路。
            </>
          }
        ></SectionIntro>

        <div className="mt-12 grid gap-4 md:grid-cols-2">
          <article className="bento reveal p-6 sm:p-8">
            <div className="flex items-end gap-4">
              <span className="text-6xl leading-none font-black tracking-[-0.04em] text-ink">
                澜
              </span>
              <div className="pb-1">
                <p className="font-mono text-[11px] tracking-[0.2em] text-ink-soft">LÁN</p>
                <p className="mt-1 text-xs text-ink-soft">中文名</p>
              </div>
            </div>
            <p className="mt-6 max-w-md text-sm leading-7 text-ink-soft">
              取「波澜」的意思：有快的劲头，也有「静水深流」的稳——做事快，但不毛躁。单字，好叫，不像工具名，更像一个搭档。
            </p>
          </article>

          <article className="bento bento-wash reveal p-6 sm:p-8">
            <div className="flex items-end gap-4">
              <span className="text-5xl font-extrabold tracking-tight text-ink">Lane</span>
              <div className="pb-1">
                <p className="font-mono text-[11px] tracking-[0.2em] text-ink-soft">/leɪn/</p>
                <p className="mt-1 text-xs text-ink-soft">英文名</p>
              </div>
            </div>
            <p className="mt-6 max-w-md text-sm leading-7 text-ink-soft">
              读音和「澜」几乎一致，中英文能对应上同一个人；本义是小路、航道，跟写代码、找路径这件事天然贴合。一个音节，签在注释或提交记录里也清爽，
              <span className="font-mono">— Lane</span>。
            </p>
          </article>
        </div>
      </div>
    </section>
  );
}
