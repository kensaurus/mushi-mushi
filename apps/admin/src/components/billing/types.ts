/**
 * FILE: apps/admin/src/components/billing/types.ts
 */

export type BillingTabId = 'overview' | 'plans' | 'support'

/** Reports the nightly clean-up deletes after a move to a plan that keeps less; null = could not be counted. */
export interface HistoryLoss {
  keeps_days: number
  reports: number | null
}

export interface BillingStats {
  projectId: string | null
  projectName: string | null
  organizationId: string | null
  billingMode: 'stripe' | 'complimentary' | null
  planId: string
  planDisplayName: string
  subscriptionStatus: string | null
  isComplimentary: boolean
  hasStripeCustomer: boolean
  paymentOk: boolean
  cancelAtPeriodEnd: boolean
  reportsUsed: number
  reportsLimit: number | null
  usagePct: number | null
  overQuota: boolean
  approachingQuota: boolean
  /** Phase 2: diagnoses metering — null when the plan doesn't have a diagnoses limit. */
  diagnosesUsed?: number | null
  diagnosesLimit?: number | null
  diagnosesUsagePct?: number | null
  overDiagnosisQuota?: boolean
  byokUncapped?: boolean
  approachingDiagnosisQuota?: boolean
  fixesAttempted: number
  fixesSucceeded: number
  llmCostUsdMonth: number
  /** Hard monthly spend cap in USD — when set, replaces LLM COGS tile in snapshot. */
  monthlySpendCapUsd?: number | null
  periodEnd: string | null
  /** When the included diagnoses reset: the gate's calendar month, also for annual plans. */
  quotaResetsAt?: string | null
  /** When a paid plan renews (its Stripe period end); null without one. */
  renewsAt?: string | null
  billingInterval?: 'monthly' | 'annual' | null
  /** Price of a diagnosis past the allowance; null when the plan has no overage (Free, annual). */
  overageRateDiagnoses?: number | null
  projectCount: number
  /** All the team's apps, the number a plan's app limit counts. Missing while it is not known. */
  teamApps?: number | null
  freeLimitReports: number
  pastDueProjects: number
  unpaidProjects: number
}

export const EMPTY_BILLING_STATS: BillingStats = {
  projectId: null,
  projectName: null,
  organizationId: null,
  billingMode: null,
  planId: 'hobby',
  planDisplayName: 'Free',
  subscriptionStatus: null,
  isComplimentary: false,
  hasStripeCustomer: false,
  paymentOk: false,
  cancelAtPeriodEnd: false,
  reportsUsed: 0,
  reportsLimit: null,
  usagePct: null,
  overQuota: false,
  approachingQuota: false,
  fixesAttempted: 0,
  fixesSucceeded: 0,
  llmCostUsdMonth: 0,
  periodEnd: null,
  projectCount: 0,
  freeLimitReports: 1000,
  pastDueProjects: 0,
  unpaidProjects: 0,
}

export interface PlanCatalog {
  id: 'free_cloud' | 'indie' | 'pro' | 'enterprise' | string
  display_name: string
  position: number
  monthly_price_usd: number
  base_price_lookup_key: string | null
  overage_price_lookup_key: string | null
  included_reports_per_month: number | null
  overage_unit_amount_decimal: number | null
  included_diagnoses_per_month?: number | null
  overage_unit_amount_decimal_diagnoses?: number | null
  /** Apps a team may watch on this plan; null = no limit (2026-10-28). */
  max_projects?: number | null
  /** The plan's own spend cap, before a team sets another. */
  monthly_spend_cap_usd?: number | null
  retention_days: number
  seat_limit: number | null
  is_self_serve: boolean
  active: boolean
  feature_flags: Record<string, unknown>
  /** USD a year from the Stripe Price checkout charges; null/absent = not offered or not readable. */
  annual_price_usd?: number | null
  /** Whole-percent saving of annual over 12 monthly payments, derived from the two prices. */
  annual_discount_pct?: number | null
}

interface ProjectTier {
  id: string
  display_name: string
  monthly_price_usd: number
  included_reports_per_month: number | null
  overage_unit_amount_decimal: number | null
  included_diagnoses_per_month?: number | null
  overage_unit_amount_decimal_diagnoses?: number | null
  /** The cap in force: the team's own over the plan's (PlanCatalog has the plan's). */
  monthly_spend_cap_usd?: number | null
  retention_days: number
  feature_flags: Record<string, unknown>
}

export interface BillingProject {
  project_id: string
  /** The team the app belongs to; apps per team is the plan limit. */
  organization_id?: string | null
  project_name: string
  plan: string
  tier?: ProjectTier
  subscription: {
    status?: string
    plan_id?: string | null
    stripe_price_id?: string | null
    current_period_start?: string
    current_period_end?: string
    cancel_at_period_end?: boolean
    synthetic?: boolean
    /** The Stripe item extra diagnoses are billed on; annual plans have none. */
    overage_subscription_item_id?: string | null
    /** Annual plans have no overage; they stop at the included diagnoses. */
    billing_interval?: 'monthly' | 'annual'
  } | null
  customer: {
    stripe_customer_id?: string
    default_payment_ok?: boolean
    email?: string | null
  } | null
  billing_mode?: 'stripe' | 'complimentary'
  /** Paying teams only: what is deleted once the paid period ends, if they cancel. */
  cancel_history_loss?: HistoryLoss | null
  period_start: string
  usage: {
    reports: number
    fixes: number
    fixesSucceeded?: number
    tokens: number
  }
  llm_cost_usd_this_month?: number
  limit_reports: number | null
  over_quota: boolean
  usage_pct?: number | null
  /** The team's diagnoses this month, every app pooled (a plan is the team's). */
  diagnoses_used?: number | null
  limit_diagnoses?: number | null
  diagnoses_usage_pct?: number | null
  over_diagnosis_quota?: boolean
  /** ADR 0063: free project on its own AI key — never stopped at the diagnosis cap. */
  byok_uncapped?: boolean
  spend_cap_usd?: number | null
  alert_email?: string | null
  usage_series?: {
    days: Array<{ day: string; reports: number }>
  } | null
}

export interface BillingResponse {
  projects: BillingProject[]
  plans?: PlanCatalog[]
  free_limit_reports_per_month: number
}

export interface Invoice {
  id: string
  number: string | null
  status: string
  amount_due: number
  amount_paid: number
  currency: string
  created: number
  hosted_invoice_url: string | null
  invoice_pdf: string | null
  period_start: number
  period_end: number
  /** Unix seconds of Stripe's next retry on an unpaid invoice (Stripe's own field). */
  next_payment_attempt?: number | null
}

export interface SupportInfo {
  email: string
  url: string
  operator_notifications_enabled: boolean
}

export interface SupportTicket {
  id: string
  project_id: string | null
  subject: string
  body?: string
  category: string
  status: 'open' | 'in_progress' | 'resolved' | 'closed' | 'cancelled'
  plan_id: string | null
  admin_response?: string | null
  admin_responded_at?: string | null
  created_at: string
  updated_at: string
  resolved_at: string | null
  cancelled_at?: string | null
}
