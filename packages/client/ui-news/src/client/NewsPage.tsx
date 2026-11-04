/** News library, source health and article selection; retained data comes from resources. */
import { Fragment, useState, type ReactNode } from 'react'
import { Button, Input, Modal, IconGlobeOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { NewsArticleImage, NewsArticleMaterials, NewsArticleRow, NewsQuery, NewsSettings, NewsSnapshot } from '@deepseek-ai/dsh-news-collector/client'
import { newsAddress } from './address.ts'
import { MusicPicker, type MusicActions } from './MusicPicker.tsx'
import { SourceEditor } from './SourceEditor.tsx'
import type { NewsLocaleKey } from './locales.ts'
import css from './NewsPage.module.css'

/** Browser actions owned by the mounted plugin, independent of page lifetime. */
export interface NewsActions extends MusicActions {
  collect: () => Promise<NewsLocaleKey | null>
  saveSources: (settings: NewsSettings) => Promise<NewsLocaleKey | null>
  create: (article: NewsArticleRow) => Promise<NewsLocaleKey | null>
}
/** Page runtime, localized copy and injected actions. */
export type NewsPageProps = PropsRuntime<'main'> & PropsLocale<'news.page'> & InjectFace<NewsActions>

/** Render the existing globe glyph in the news navigation entry.
 * @param props Navigation-owned icon dimensions.
 * @returns Shared icon, without a new plugin glyph.
 */
export function NewsIcon({ size }: PropsRuntime<'sidebar.panellist'>): ReactNode {
  return <IconGlobeOutlineRegular size={size} />
}

/** Render source-backed news with date filters and durable source settings.
 * @param props Resource hook and news actions.
 * @returns The news page and any open article or source editor.
 */
export function NewsPage(props: NewsPageProps): ReactNode {
  const { t, useResource, collect, create } = props
  const [query, setQuery] = useState<NewsQuery>({ day: 'published-today', sourceId: '', category: '', search: '', offset: 0, limit: 20 })
  const [retry, setRetry] = useState(0)
  const resource = useResource<'news-list'>(`${newsAddress(query)}&retry=${retry}`)
  const data = resource.value
  const [musicOpen, setMusicOpen] = useState(false)
  const [editor, setEditor] = useState<NewsSettings | null>(null)
  const [selected, setSelected] = useState<NewsArticleRow | null>(null)
  const [pending, setPending] = useState(false)
  const [preparing, setPreparing] = useState<NewsArticleRow['id'] | null>(null)
  const [error, setError] = useState<NewsLocaleKey | null>(null)
  const filter = (patch: Partial<NewsQuery>) => { setQuery(current => ({ ...current, ...patch, offset: 0 })) }
  const run = async () => {
    setPending(true); setError(null)
    try { setError(await collect()) } finally { setPending(false) }
  }
  const startDraft = async (article: NewsArticleRow) => {
    setPreparing(article.id); setError(null)
    try { setError(await create(article)) } finally { setPreparing(null) }
  }
  const stamp = (value: string | null) => value ? new Intl.DateTimeFormat(undefined, { timeZone: data?.timeZone ?? 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date(value)) : t('unknownDate')
  return <section className={css.page} data-news-state={resource.status}>
    <header className={css.header}>
      <div><h1>{t('title')}</h1><p>{t('subtitle')}</p></div>
      <div className={css.actions}>
        <Button variant="outline" onClick={() => { setMusicOpen(true) }}>{t('musicTitle')}</Button>
        <Button variant="outline" disabled={!data || pending || data.collecting} onClick={() => { if (data) setEditor(data.settings) }}>{t('settings')}</Button>
        <Button variant="primary" disabled={pending || data?.collecting} onClick={() => { void run() }}>{t(pending || data?.collecting ? 'collecting' : 'refresh')}</Button>
      </div>
    </header>
    <div className={css.filters}>
      <select aria-label={t('allDates')} value={query.day} onChange={(e) => { filter({ day: e.target.value as NewsQuery['day'] }) }}>
        <option value="published-today">{t('publishedToday')}</option><option value="collected-today">{t('collectedToday')}</option><option value="all">{t('allDates')}</option>
      </select>
      <select aria-label={t('allSources')} value={query.sourceId} onChange={(e) => { filter({ sourceId: e.target.value }) }}>
        <option value="">{t('allSources')}</option>{data?.settings.sources.map(source => <option key={source.id} value={source.id}>{source.name}</option>)}
      </select>
      <select aria-label={t('allCategories')} value={query.category} onChange={(e) => { filter({ category: e.target.value }) }}>
        <option value="">{t('allCategories')}</option>{[...new Set(data?.settings.sources.map(source => source.category))].map(category => <option key={category} value={category}>{category}</option>)}
      </select>
      <Input aria-label={t('search')} placeholder={t('search')} value={query.search} maxLength={200} onChange={(e) => { filter({ search: e.target.value }) }} />
    </div>
    <p className={css.muted}>{t('dateHint')}{data && <> · {t('timezone', { zone: data.timeZone })}</>}</p>
    {resource.status === 'failed' && <div role="alert" className={css.error}>{t('listError')} <Button variant="ghost" onClick={() => { setRetry(value => value + 1) }}>{t('retry')}</Button></div>}
    {error && <p role="alert" className={css.error}>{t(error)}</p>}
    {data?.failure && <p role="alert" className={css.error}>{t('STORAGE_FAILED')}</p>}
    {!data && resource.status !== 'failed' && <div className={css.skeleton} aria-busy="true" />}
    {data && <>
      <div className={css.summary}><span>{t('matches', { count: data.totalMatching })} · {t('total', { count: data.totalStored })}</span><span>{t('lastAttempt')}：{data.lastAttemptAt ? stamp(data.lastAttemptAt) : t('never')}</span></div>
      <SourceHealth data={data} t={t} stamp={stamp} />
      {!data.rows.length ? <div className={css.empty}><h2>{t('empty')}</h2><p>{t('emptyHint')}</p></div> : <div className={css.articles}>{data.rows.map(article => <article key={article.id} className={css.article}>
        {article.imageUrl && <ArticleImage src={article.imageUrl} className={css.articleImage} />}
        <div className={css.meta}>{article.speaker && <>{t('speakerPost', { speaker: article.speaker })} · </>}{article.sourceName} · {article.category} · {stamp(article.publishedAt)}</div>
        <h2><button type="button" className={css.titleButton} onClick={() => { setSelected(article) }}>{article.title}</button></h2>
        <p className={css.excerpt}>{article.summary}</p>
        <div className={css.actions}><Button variant="ghost" size="sm" onClick={() => { setSelected(article) }}>{t('details')}</Button><a href={article.url} target="_blank" rel="noopener noreferrer">{t('openOriginal')}</a><Button variant="outline" size="sm" disabled={preparing !== null} onClick={() => { void startDraft(article) }}>{t(preparing === article.id ? 'preparing' : 'create')}</Button></div>
      </article>)}</div>}
      {data.totalMatching > query.limit && <nav className={css.pagination} aria-label={t('page', { page: query.offset / query.limit + 1 })}><Button variant="ghost" disabled={query.offset === 0} onClick={() => { setQuery(value => ({ ...value, offset: Math.max(0, value.offset - value.limit) })) }}>{t('prev')}</Button><span>{t('page', { page: query.offset / query.limit + 1 })}</span><Button variant="ghost" disabled={query.offset + query.limit >= data.totalMatching} onClick={() => { setQuery(value => ({ ...value, offset: value.offset + value.limit })) }}>{t('next')}</Button></nav>}
    </>}
    {musicOpen && <MusicPicker {...props} onClose={() => { setMusicOpen(false) }} />}
    {editor && <SourceEditor initial={editor} t={t} save={props.saveSources} onClose={() => { setEditor(null) }} />}
    {selected && <ArticleDetail {...props} article={selected} stamp={stamp} onClose={() => { setSelected(null) }} />}
  </section>
}

/** Source image; a failed remote load removes it and leaves the article text in place. */
function ArticleImage({ src, className }: { src: string; className: string | undefined }): ReactNode {
  const [failed, setFailed] = useState(false)
  return failed ? null : <img src={src} className={className} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => { setFailed(true) }} />
}

function SourceHealth({ data, t, stamp }: { data: NewsSnapshot; t: NewsPageProps['t']; stamp: (value: string | null) => string }): ReactNode {
  return <details className={css.health}><summary>{t('sourceHealth')} · {data.settings.sources.length}</summary><div className={css.healthRows}>{data.settings.sources.map((source) => {
    const status = data.sources.find(item => item.id === source.id)
    const reason = status?.errorCode
    const key = reason === 'INVALID_FEED' || reason === 'INVALID_ITEMS' || reason === 'INVALID_RESPONSE' || reason === 'AUTHOR_CHECK_FAILED' || reason === 'HTTP_ERROR' || reason === 'FEED_TOO_LARGE' ? reason : 'FETCH_FAILED'
    return <div key={source.id}><span>{source.name}</span><span className={status?.state === 'failed' ? css.error : css.muted}>{!source.enabled ? t('sourceDisabled') : !status ? t('sourceUnused') : status.state === 'succeeded' ? t('sourceOk', { added: status.added, seen: status.seen }) : t(key)}{status?.lastSuccessAt && <> · {t('lastSuccess')} {stamp(status.lastSuccessAt)}</>}{!!status?.skipped && <> · {t('skipped', { count: status.skipped })}</>}</span></div>
  })}</div></details>
}

function SavedImage({ useResource, t, articleId, image }: Pick<NewsPageProps, 'useResource' | 't'> & {
  articleId: NewsArticleRow['id']
  image: NewsArticleImage
}): ReactNode {
  const [retry, setRetry] = useState(0)
  const address = `dsh-resource://news-image/${articleId}?url=${encodeURIComponent(image.url)}&retry=${retry}`
  const result = useResource<'news-image'>(address)
  if (result.value) return <img src={result.value} className={css.detailImage} alt={image.alt} />
  if (result.status !== 'failed') return <div className={css.imageSkeleton} aria-busy="true" />
  return <p role="alert" className={css.imageNotice}>{t('imageError')} <Button variant="ghost" size="sm" onClick={() => { setRetry(value => value + 1) }}>{t('retry')}</Button> <a href={image.url} target="_blank" rel="noopener noreferrer">{t('openImage')}</a></p>
}

/** Original article text with each saved image at its position in the article. */
function ArticleBody({ materials, ...props }: Pick<NewsPageProps, 'useResource' | 't'> & { materials: NewsArticleMaterials }): ReactNode {
  const { t } = props
  const paragraphs = materials.content.split('\n')
  const render = (images: NewsArticleImage[]) => images.map(image => (
    <SavedImage key={image.url} {...props} articleId={materials.articleId} image={image} />
  ))
  return <div className={css.content}>
    {materials.warnings.includes('RETAINED_POST') && <p className={css.muted}>{t('excerptHint')}</p>}
    {paragraphs.map((paragraph, index) => <Fragment key={index}>
      {render(materials.images.filter(image => image.line === index))}
      <p className={css.paragraph}>{paragraph}</p>
    </Fragment>)}
    {render(materials.images.filter(image => image.line >= paragraphs.length))}
    {materials.warnings.includes('IMAGES_TRUNCATED') && <p className={css.muted}>{t('imagesTruncated', { count: materials.images.length })}</p>}
    {materials.warnings.includes('CONTENT_TRUNCATED') && <p className={css.muted}>{t('truncated')}</p>}
  </div>
}

function ArticleDetail(props: NewsPageProps & {
  article: NewsArticleRow
  stamp: (value: string | null) => string
  onClose: () => void
}): ReactNode {
  const { article, useResource, t, stamp, onClose } = props
  const [retry, setRetry] = useState(0)
  const retained = useResource<'news-article'>(`dsh-resource://news-article/${article.id}?retry=${retry}`)
  const prepared = useResource<'news-materials'>(`dsh-resource://news-materials/${article.id}?retry=${retry}`)
  return <Modal open title={article.title} closeLabel={t('close')} onClose={onClose} className={css.dialog ?? ''} contentClassName={css.dialogContent ?? ''} footer={<a href={article.url} target="_blank" rel="noopener noreferrer">{t('openOriginal')}</a>}>
    <p className={css.meta}>{article.speaker && <>{t('speakerPost', { speaker: article.speaker })} · </>}{article.sourceName} · {t('published')} {stamp(article.publishedAt)}<br />{t('collected')} {stamp(article.firstCollectedAt)}</p>
    {prepared.value ? <ArticleBody useResource={useResource} t={t} materials={prepared.value.materials} /> : <>
      {article.imageUrl && <ArticleImage src={article.imageUrl} className={css.detailImage} />}
      {prepared.status === 'failed'
        ? <p role="alert">{t('detailError')} <Button variant="ghost" size="sm" onClick={() => { setRetry(value => value + 1) }}>{t('retry')}</Button></p>
        : <p className={css.muted} aria-busy="true">{t('preparing')}</p>}
      {retained.value && <div className={css.content}><p className={css.muted}>{t('excerptHint')}</p>{retained.value.content || t('noContent')}{retained.value.contentTruncated && <p>{t('truncated')}</p>}</div>}
    </>}
  </Modal>
}
