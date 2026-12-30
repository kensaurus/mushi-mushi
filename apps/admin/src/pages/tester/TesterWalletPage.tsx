/**
 * TesterWalletPage: the points a tester has, what they can become, this year's gift cards against
 * the yearly limits, and every change. While nothing can be redeemed, the changes stand above the rewards.
 */
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { StackedShareBar } from '../../components/charts/StackedShareBar'
import { TesterBar, TesterPageName } from '../../components/tester/tester-ui'
import { usePageData } from '../../lib/usePageData'
import { TESTER_API_OPTS } from '../../lib/tester-page-data'
import { apiFetch } from '../../lib/supabase'
import { useToast } from '../../lib/toast'
import { refreshTesterStatus } from '../../lib/useTesterStatus'
import { plainApiError } from '../../lib/humanizeApiError'
import { Badge, Btn, ListRow, ListRows, PageColumns, Section } from '../../components/ui'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { PageLoadError } from '../../components/PageLoadError'
import { PanelSkeleton } from '../../components/skeletons/PanelSkeleton'
import { PAGE_CONTENT_STACK } from '../../lib/pageLayout'
import { HelpNote } from '../../components/ui/HelpNote'
import { consoleDate } from '../../lib/format'

interface CatalogItem {
  id: string
  name: string
  description: string
  pointsCost: number
  valueUsd: number
  category: 'pro' | 'giftcard'
  icon: string
  isAvailable: boolean
  unavailableReason?: string
  etaHours: number | null
  conversionPreview: string
}

interface LedgerEntry {
  id: string
  type: 'credit' | 'debit'
  points: number
  reason: string
  createdAt: string
}

interface PendingRedemption {
  id: string
  kind: string
  pointsSpent: number
  faceValueUsd: number | null
  status: string
  requestedAt: string
  processedAt: string | null
}

interface WalletData {
  balance: number
  totalEarned: number
  totalRedeemed: number
  ytdGiftCardUsd: number
  kycThresholdUsd: number
  kycCapUsd: number
  kycRequired: boolean
  kycCleared: boolean
  nextRedemptionEtaHours: number | null
  pendingRedemptions: PendingRedemption[]
  recentLedger: LedgerEntry[]
  catalog: CatalogItem[]
}

interface WalletResponse {
  ok: boolean
  data: WalletData
}

const LEDGER_REASON_LABEL: Record<string, string> = {
  submission_accepted: 'Report accepted',
  redemption: 'Points redeemed',
  reversal: 'Points refunded',
  bonus: 'Bonus points',
}

export function MilestoneBar({ ytd, threshold, cap, kycCleared }: {
  ytd: number; threshold: number; cap: number; kycCleared: boolean
}) {
  const thresholdPct = Math.min(100, Math.max(0, (threshold / cap) * 100))
  const overThreshold = ytd >= threshold
  const verify = overThreshold && !kycCleared

  return (
    <Section title="Gift card milestone">
      <p className="text-sm text-fg">
        ${ytd.toFixed(0)} redeemed this year
        {verify && ' · identity verification required'}
        {overThreshold && kycCleared && ' · KYC cleared ✓'}
        {!overThreshold && ` · $${(threshold - ytd).toFixed(0)} until KYC required`}
      </p>
      <div className="mt-3">
        <TesterBar value={ytd} max={cap} mark={{ at: threshold, title: `KYC required at $${threshold}` }} needsYou={verify} />
      </div>
      {/* The gate's words stand under its mark; the two ends of the bar have the line below. */}
      <div className="relative mt-1.5 h-5 text-xs text-fg-secondary">
        <span data-testid="kyc-gate-label" className="absolute top-0 -translate-x-1/2 whitespace-nowrap" style={{ left: `${thresholdPct}%` }}>
          ${threshold} · KYC gate
        </span>
      </div>
      <div className="flex justify-between text-xs text-fg-secondary">
        <span>$0</span>
        <span>${cap} annual cap</span>
      </div>
      {verify ? (
        <div className="mt-3">
          <Btn kind="open" variant="ghost" size="sm" to="/tester/settings#kyc">
            Complete KYC
          </Btn>
        </div>
      ) : null}
    </Section>
  )
}

/** In-app route to the KYC form (router-relative, so the base path is kept). */
const KYC_SETTINGS = { pathname: '/tester/settings', hash: '#kyc' } as const

export function TesterWalletPage() {
  const toast = useToast()
  const navigate = useNavigate()
  const { data: raw, loading, error, reload } = usePageData<WalletResponse | WalletData>(
    '/v1/tester/wallet',
    TESTER_API_OPTS,
  )
  const [redeeming, setRedeeming] = useState<string | null>(null)
  /** The reward the question on screen is about: points are spent only on its answer. */
  const [asking, setAsking] = useState<CatalogItem | null>(null)

  // Normalise nested .data wrapper
  const wallet: WalletData | null = raw
    ? ('data' in raw && raw.data ? (raw as WalletResponse).data : raw as unknown as WalletData)
    : null

  function askToRedeem(item: CatalogItem) {
    if (!wallet) return
    if (wallet.balance < item.pointsCost) {
      toast.error(`You need ${item.pointsCost.toLocaleString()} pts but only have ${wallet.balance.toLocaleString()}.`)
      return
    }
    if (item.category === 'giftcard' && wallet.kycRequired && !wallet.kycCleared) {
      // window.location skipped the router basename and left the console in
      // production (/mushi-mushi/admin/ → /tester/settings, a 404).
      toast.info('Add your tax details first — gift cards over the yearly limit need them.')
      navigate(KYC_SETTINGS)
      return
    }
    setAsking(item)
  }

  async function handleRedeem(item: CatalogItem) {
    setRedeeming(item.id)
    try {
      const res = await apiFetch('/v1/tester/wallet/redeem', {
        method: 'POST',
        scope: 'none',
        body: JSON.stringify({
          catalogItemId: item.id,
          clientEventId: crypto.randomUUID(),
        }),
      })
      if ((res as { ok?: boolean }).ok) {
        toast.success(`Redemption submitted. ${item.category === 'pro' ? 'Credit applied to your subscription.' : 'Gift card will arrive via email.'}`)
        reload()
        // The header balance pill has its own status instance.
        refreshTesterStatus()
      } else {
        const code = (res as { error?: { code?: string; message?: string } }).error?.code
        const msg  = (res as { error?: { code?: string; message?: string } }).error?.message ?? 'Redemption failed.'
        if (code === 'kyc_required') {
          toast.error('Identity verification required. Opening Settings…')
          navigate(KYC_SETTINGS)
        } else if (code === 'region_not_supported') {
          toast.error('Gift cards are not available in your region.')
        } else if (code === 'budget_exceeded') {
          toast.error('This app has reached its monthly payout budget. Try again next month or choose Pro credit.')
        } else {
          toast.error(`${plainApiError({ code, message: msg }, 'Redemption failed.')} Check your balance and try Pro credit if gift cards are blocked in your region.`)
        }
      }
    } finally {
      setRedeeming(null)
      setAsking(null)
    }
  }

  const redeemed = Math.max(0, wallet?.totalRedeemed ?? 0)
  const anyOpen = wallet?.catalog.some((item) => item.isAvailable) ?? false

  const redeem = wallet ? (
    <Section title="Redeem points">
      <p className="text-sm text-fg-secondary">
        Pro credit skips the $599/yr gift-card KYC gate and pays a 1.3× bonus.
        {anyOpen ? ' Each reward below says whether it is open now.' : null}
      </p>
      <ul className="mt-2 divide-y divide-rule-subtle">
        {wallet.catalog.map((item) => {
          const missing = item.pointsCost - wallet.balance
          return (
            <li key={item.id} className="flex flex-wrap items-start gap-x-4 gap-y-2 py-3">
              <div className="min-w-0 flex-1 basis-60 text-sm">
                <p className="flex flex-wrap items-center gap-2 font-medium text-fg">
                  {item.name}
                  {item.category === 'pro' ? <Badge>1.3× premium</Badge> : null}
                </p>
                <p className="text-fg-secondary">{item.description}</p>
                {item.conversionPreview ? <p className="text-fg-secondary">{item.conversionPreview}</p> : null}
                {item.unavailableReason && anyOpen ? <p className="text-fg">{item.unavailableReason}</p> : null}
                {item.isAvailable && missing > 0 ? <p className="text-fg">You need {missing.toLocaleString()} more pts.</p> : null}
              </div>
              <div className="flex shrink-0 items-center gap-3">
                <span className="text-sm tabular-nums text-fg">{item.pointsCost.toLocaleString()} pts</span>
                <Btn kind="send" glyph="pay"
                  variant="ghost"
                  size="sm"
                  aria-label={`Redeem ${item.name}`}
                  disabled={!item.isAvailable || missing > 0}
                  loading={redeeming === item.id}
                  onClick={() => askToRedeem(item)}
                >
                  Redeem
                </Btn>
              </div>
            </li>
          )
        })}
      </ul>
      {/* Money and KYC copy stays on screen as one line (text walls round 3, regression fix). */}
      <div className="flex flex-wrap items-center gap-1 border-t border-rule-subtle pt-3 text-xs text-fg-secondary">
        <span>
          1,000 pts = $10 gift card · gift cards capped at ${wallet.kycCapUsd ?? 599}/yr before KYC.
        </span>
        <HelpNote>
          1,000 pts = $10 gift card (Tremendous) or $13 Mushi Mushi Pro credit (1.3× premium).
          {wallet.nextRedemptionEtaHours !== null && ` Gift card delivery: ~${wallet.nextRedemptionEtaHours}h based on recent orders.`}
        </HelpNote>
      </div>
    </Section>
  ) : null

  const recent = wallet ? (
    <Section title="Recent activity">
      {wallet.recentLedger.length > 0 ? (
        <ListRows aria-label="Recent activity">
          {wallet.recentLedger.map((entry) => (
            <ListRow
              key={entry.id}
              title={LEDGER_REASON_LABEL[entry.reason] ?? entry.reason}
              sub={consoleDate(entry.createdAt)}
              meta={
                <span className="text-sm font-medium tabular-nums text-fg">
                  {entry.type === 'credit' ? '+' : '-'}
                  {entry.points.toLocaleString()} pts
                </span>
              }
            />
          ))}
        </ListRows>
      ) : (
        <div className="space-y-3 text-sm">
          <p className="text-fg">No points yet. Join an app and report a bug to earn the first ones.</p>
          <Btn kind="open" variant="ghost" size="sm" to="/tester/apps">
            Browse apps
          </Btn>
        </div>
      )}
    </Section>
  ) : null

  return (
    <div className={PAGE_CONTENT_STACK}>
      <TesterPageName>Wallet</TesterPageName>

      {loading ? <PanelSkeleton rows={5} label="Loading your wallet" /> : null}
      {error ? <PageLoadError error={error} resource="your wallet" onRetry={reload} /> : null}

      {!loading && wallet ? (
        <>
          <div data-first-section="">
            <Section title="Your points">
              <p className="text-sm text-fg">
                <span className="font-semibold tabular-nums">{wallet.balance.toLocaleString()} pts</span> in your wallet. {anyOpen ? 'Use them for Mushi Mushi Pro credit (1.3× bonus) or a gift card via Tremendous.' : "Redeeming isn't open yet. Your points stay in your wallet."}
              </p>
              {/* Drawn only where the two parts make up what was earned. */}
              {redeemed > 0 && redeemed + wallet.balance === wallet.totalEarned ? (
                <StackedShareBar
                  className="mt-3"
                  ariaLabel={`${wallet.totalEarned.toLocaleString()} points earned`}
                  segments={[
                    { key: 'left', label: 'in your wallet', value: wallet.balance, barClass: 'bg-brand', textClass: 'text-brand', glyph: '●' },
                    { key: 'redeemed', label: 'redeemed', value: redeemed, barClass: 'bg-part-grey-2', textClass: 'text-part-grey-2', glyph: '■' },
                  ]}
                />
              ) : wallet.totalEarned > 0 ? (
                <p className="mt-1 text-sm tabular-nums text-fg-secondary">{wallet.totalEarned.toLocaleString()} earned · {redeemed.toLocaleString()} redeemed</p>
              ) : null}
            </Section>
          </div>

          <PageColumns
            asideLabel="Gift cards this year and your redemptions"
            aside={
              <>
                <MilestoneBar
                  ytd={wallet.ytdGiftCardUsd}
                  threshold={wallet.kycThresholdUsd ?? 400}
                  cap={wallet.kycCapUsd ?? 599}
                  kycCleared={wallet.kycCleared}
                />
                {wallet.pendingRedemptions.length > 0 ? (
                  <Section title="Redemptions on their way">
                    <ul className="divide-y divide-rule-subtle text-sm">
                      {wallet.pendingRedemptions.map((r) => (
                        <li key={r.id} className="py-2 first:pt-0 last:pb-0">
                          <p className="flex flex-wrap items-center justify-between gap-2 font-medium text-fg">
                            {r.kind === 'mushi_pro_credit' ? 'Mushi Mushi Pro credit' : `Gift card — $${r.faceValueUsd?.toFixed(0) ?? '?'}`}
                            <Badge tone={r.status === 'processing' ? 'info' : 'neutral'}>{r.status === 'processing' ? 'Processing' : 'Pending'}</Badge>
                          </p>
                          <p className="text-fg-secondary">
                            {r.pointsSpent.toLocaleString()} pts · requested {consoleDate(r.requestedAt)}
                          </p>
                        </li>
                      ))}
                    </ul>
                  </Section>
                ) : null}
              </>
            }
          >
            {anyOpen ? redeem : recent}
            {anyOpen ? recent : redeem}
          </PageColumns>
          {asking ? (
            <ConfirmDialog
              title={`Redeem ${asking.name}?`}
              body={`This spends ${asking.pointsCost.toLocaleString()} points. You keep ${(wallet.balance - asking.pointsCost).toLocaleString()}.`}
              confirmLabel={`Spend ${asking.pointsCost.toLocaleString()} points`}
              confirmKind="send"
              focusCancel
              loading={redeeming === asking.id}
              onConfirm={() => handleRedeem(asking)}
              onCancel={() => setAsking(null)}
            />
          ) : null}
        </>
      ) : null}
    </div>
  )
}
