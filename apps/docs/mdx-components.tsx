import type { ComponentProps } from 'react'
import { useMDXComponents as getDocsComponents } from 'nextra-theme-docs'
import { Steps } from 'nextra/components'
import { LoopPipeline } from '@mushi-mushi/marketing-ui'
import { Playground } from './components/Playground'
import { MigrationHub } from './components/MigrationHub'
import { MigrationChecklist } from './components/MigrationChecklist'
import { EffortBadge, RiskBadge } from './components/MigrationBadges'
import { EditorialHero } from './components/EditorialHero'
import { Pillars } from './components/Pillars'
import { ComparisonTable } from './components/ComparisonTable'
import { QuickstartGrid } from './components/QuickstartGrid'
import { InventoryModelDiagram, GatesStrip } from './components/InventoryDiagram'
import { SpecTracePipeline } from './components/SpecTracePipeline'
import { JudgeLoops, JudgeScoreBreakdown, FineTunePipeline } from './components/JudgeDiagram'
import { MultiRepoFlowDiagram } from './components/MultiRepoFlow'
import { DocScreenshot } from './components/DocScreenshot'
import { AdminDocHero } from './components/AdminDocHero'
import { DocsMediaShowcase } from './components/DocsMediaShowcase'
import { OssTrustStrip } from './components/OssTrustStrip'
import { WhereToStartGrid } from './components/WhereToStartGrid'
import { TroubleshootingAccordion } from './components/TroubleshootingAccordion'
import { SdkEnvMatrix } from './components/SdkEnvMatrix'
import { EvolutionDiagram } from './components/EvolutionDiagram'
import { LoopComparison } from './components/LoopComparison'
import { PricingEstimator } from './components/PricingEstimator'
import { OpenMetrics } from './components/OpenMetrics'
import { InThirtySeconds, YouWillSee } from './components/OnboardingBoxes'
import { Walkthrough } from './components/Walkthrough'
import { HowItWorksFlow } from './components/HowItWorksFlow'
import { FrameworkPicker } from './components/FrameworkPicker'
import { Mascot } from './components/Mascot'
import { DocsTable } from './components/DocsTable'
import { CheckOffer } from './lib/check-offer'
import {
  CinematicEditorialHero,
  DiagnosisScrollStage,
  ScrollReveal,
  ClosingCta,
  ComparisonScrub,
  LandingJsonLd,
  LandingFaq,
  SampleDiagnosisCard,
  MediatorMap,
  PricingStrip,
  LandingAudience,
  LandingFeatures,
  LandingPromise,
  LandingStory,
  PageWay,
  LandingBeforeAfter,
  LandingPlugIn,
  LandingInstall,
} from './components/landing'

const docsComponents = getDocsComponents()

export const useMDXComponents = (components?: Record<string, unknown>) => ({
  ...docsComponents,
  // A shared sentence (`{SOME_LEDE}`) alone on a line renders without a <p>,
  // so it has no space above it. `<Lede>{SOME_LEDE}</Lede>` is a normal paragraph.
  Lede: docsComponents.p,
  table: (props: ComponentProps<'table'>) => <DocsTable {...props} as={docsComponents.table} />,
  Steps,
  LoopPipeline,
  Playground,
  MigrationHub,
  MigrationChecklist,
  EffortBadge,
  RiskBadge,
  EditorialHero,
  Pillars,
  ComparisonTable,
  QuickstartGrid,
  InventoryModelDiagram,
  GatesStrip,
  SpecTracePipeline,
  JudgeLoops,
  JudgeScoreBreakdown,
  FineTunePipeline,
  MultiRepoFlowDiagram,
  DocScreenshot,
  Walkthrough,
  HowItWorksFlow,
  AdminDocHero,
  DocsMediaShowcase,
  OssTrustStrip,
  PageWay,
  WhereToStartGrid,
  TroubleshootingAccordion,
  SdkEnvMatrix,
  EvolutionDiagram,
  LoopComparison,
  PricingEstimator,
  OpenMetrics,
  InThirtySeconds,
  YouWillSee,
  FrameworkPicker,
  Mascot,
  // Words about the free check show only while it is on (ADR 0150).
  CheckOffer,
  CinematicEditorialHero,
  DiagnosisScrollStage,
  ScrollReveal,
  ClosingCta,
  ComparisonScrub,
  LandingJsonLd,
  LandingFaq,
  SampleDiagnosisCard,
  MediatorMap,
  PricingStrip,
  LandingAudience,
  LandingFeatures,
  LandingPromise,
  LandingStory,
  LandingBeforeAfter,
  LandingPlugIn,
  LandingInstall,
  ...(components ?? {}),
})
