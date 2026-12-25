/** What a support ticket is about, as an icon beside its subject; the category's name is written elsewhere on the row. */
import { IconBilling, IconChat, IconIntelligence, IconReports } from '../icons'

const ICON: Record<string, typeof IconChat> = { bug: IconReports, feature: IconIntelligence, billing: IconBilling }

export function TicketCategoryIcon({ category }: { category: string }) {
  const Icon = ICON[category] ?? IconChat
  return <Icon className="size-3.5 shrink-0 text-fg-secondary" />
}
