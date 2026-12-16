import type { Translate } from './index.tsx'

const sections = ['upstream', 'mit', 'notices', 'changes', 'contributing'] as const
declare const __CLEAN_REMOTE_INFO__: {
  readonly version: string
  readonly author: string
  readonly about: Record<typeof sections[number], string>
}

/** The documents are fixed at build time. Display text only; never parse user HTML. */
export function About({ t }: { t: Translate }) {
  const { author, version, about } = __CLEAN_REMOTE_INFO__
  return <section aria-label={t('about')}>
    <h3>{t('about')}</h3>
    <div className="card about">
      <div className="row"><span>{t('derivativeAuthor')} · {author}</span><p>v{version}</p></div>
      {sections.map(key => <details key={key}>
        <summary>{t(key)}</summary>
        <div className="doc-text" lang={key === 'mit' ? 'en' : 'zh-CN'} tabIndex={0}>{about[key]}</div>
      </details>)}
    </div>
  </section>
}
