/** Image model settings on the Plugins page. */
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { Context } from '@deepseek-ai/cordis'
import { VisionController } from './controller.ts'
import { VisionCard } from './VisionCard.tsx'
import { MarketingCard } from './MarketingCard.tsx'
import { MarketingSettingsController } from './marketing-controller.ts'
import { GenerationCard } from './GenerationCard.tsx'
import { GenerationSettingsController } from './generation-controller.ts'
import { en, zh, ja, es, fr, de, ru, pt, type LocaleKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap { 'settings.vision': LocaleKey }
}
/** Required browser services. */
export const inject = ['slots', 'locale', 'configForms']
/** Register only while the Host serves image settings.
 * @param ctx Browser plugin context.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register('settings.vision', { en, zh, ja, es, fr, de, ru, pt }))
  const t = ctx.locale.bind('settings.vision')
  const card = new VisionController(ctx.configForms.get('llm-vision'))
  ctx.effect(() => () => { card.dispose() })
  ctx.effect(() => ctx.configForms.whileServed(['llm-vision'], () => ctx.slots.inject('plugins.item', () => ctx.slots.register({
    name: 'plugins.item', id: 'vision-models', order: 5, label: () => t('title'), locale: 'settings.vision', inject: () => card.inject(),
  }, VisionCard))))
  const marketing = new MarketingSettingsController(ctx.configForms.get('marketing'))
  ctx.effect(() => () => { marketing.dispose() })
  ctx.effect(() => ctx.configForms.whileServed(['marketing'], () => ctx.slots.inject('plugins.item', () => ctx.slots.register({
    name: 'plugins.item', id: 'marketing-generation', order: 6, label: () => t('marketingTitle'), locale: 'settings.vision', inject: () => marketing.inject(),
  }, MarketingCard))))
  for (const [namespace, title, order] of [['news-video', 'newsTitle', 7], ['news-drama', 'dramaTitle', 8]] as const) {
    const controller = new GenerationSettingsController(ctx.configForms.get(namespace))
    ctx.effect(() => () => { controller.dispose() })
    ctx.effect(() => ctx.configForms.whileServed([namespace], () => ctx.slots.inject('plugins.item', () => ctx.slots.register({
      name: 'plugins.item', id: `${namespace}-generation`, order, label: () => t(title), locale: 'settings.vision', inject: () => controller.inject(),
    }, GenerationCard))))
  }
}
