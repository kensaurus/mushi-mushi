import type { MushiReportCategory, MushiReportFeeling } from '@mushi-mushi/core';

export interface MushiLocale {
  widget: {
    trigger: string;
    /** @deprecated Not shown by the widget; unused since 1.42. */
    title?: string;
    close: string;
    back: string;
    /** @deprecated Not shown by the widget; unused since 1.42. */
    submit?: string;
    submitting: string;
    /** @deprecated Not shown by the widget; unused since 1.42. */
    submitted?: string;
    /** @deprecated Not shown by the widget; unused since 1.42. */
    error?: string;
    /** Panel action that hides the floating launcher until the tab closes. */
    hideLauncher?: string;
  };
  step1: {
    /** @deprecated The 3-step flow is retired (Plan 018); unused since 1.30. */
    heading?: string;
    /** @deprecated Unused since 1.30. */
    reportSectionLabel?: string;
    /** @deprecated Unused since 1.30. */
    moreNavLabel?: string;
    /** Labels of the header overflow menu. */
    moreNav: {
      /** @deprecated Unused since 1.30 — see `panel.yourReports`. */
      yourReports?: string;
      /** @deprecated Unused since 1.30. */
      yourReportsDesc?: string;
      /** @deprecated Unused since 1.30. */
      unreadNew?: string;
      communityIdeas: string;
      /** @deprecated Unused since 1.30. */
      communityIdeasDesc?: string;
      leaderboard: string;
      /** @deprecated Unused after 1.49.1: the widget offers no email sign-in. */
      joinCommunity?: string;
      myAccount: string;
    };
    categories: Record<MushiReportCategory, string>;
    /** @deprecated Unused since 1.30. */
    categoryDescriptions?: Record<MushiReportCategory, string>;
    /** @deprecated Unused since 1.30. */
    moreCategoriesLabel?: string;
    /** @deprecated Unused since 1.30. */
    moreCategoriesCount?: string;
  };
  step2: {
    /** @deprecated Unused since 1.30. */
    heading?: string;
    /** Optional sub-chips shown after a type is picked (the first four, minus "Other"). */
    intents: Record<Exclude<MushiReportCategory, 'other'>, string[]> & {
      /** @deprecated Unused from 1.48.0: a report with no type shows "What happened?", never quick picks. */
      other?: string[];
    };
  };
  step3: {
    /** @deprecated Unused since 1.30. */
    heading?: string;
    /** Placeholder of the one-screen report textarea. */
    descriptionPlaceholder: string;
    /** Placeholder when the Idea chip is picked. */
    featurePlaceholder: string;
    /** @deprecated Unused since 1.30. */
    featureExamples?: string[];
    /** @deprecated Unused since 1.30. */
    otherPlaceholder?: string;
    /** Footer shortcut hint; `{key}` is ⌘ on Apple platforms, Ctrl elsewhere. */
    submitHint: string;
    /** @deprecated Unused since 1.30 — the hint is "Add a few words". */
    charsNeeded?: string;
    screenshotButton: string;
    screenshotAttached: string;
    screenshotCapturing: string;
    /** @deprecated The web widget now shows `screenshotRetry` + `screenshotErrors`; kept for type compatibility. */
    screenshotFailed?: string;
    /** Screenshot button label after a failed capture. */
    screenshotRetry: string;
    /** Offered after a failed capture: user-consented tab share (getDisplayMedia). */
    screenshotShareTab: string;
    /** The report was stopped on the device (filter, classifier, host hook); the text is kept. */
    notSentBlocked: string;
    /** The SDK's own send limiter refused the report; the text is kept. */
    notSentThrottled: string;
    /** Offline or failing, and the browser could not keep the report encrypted to send later; the text is kept. */
    notSentNotSaved: string;
    /** Shown after Send captured a screenshot the reporter hasn't seen yet: may it go too? */
    screenshotReview: string;
    /** Send's own words at that moment. The same "Send" twice read as sent after the first press. */
    sendWithScreenshot?: string;
    /** The second choice beside it: sends the report and drops the screenshot. */
    sendWithoutScreenshot?: string;
    /** Why the last capture failed, shown under the attachment row. */
    screenshotErrors: {
      permission: string;
      unsupported: string;
      taint: string;
      timeout: string;
      csp: string;
      error: string;
    };
    /** Alt text for the attached-screenshot preview image. */
    screenshotPreviewAlt: string;
    /** Default privacy caption shown beside the screenshot preview. */
    screenshotSensitiveHint: string;
    /** @deprecated Not shown by the widget; unused since 1.42. */
    elementButton?: string;
    elementSelected: string;
    elementCapturing: string;
    elementFailed: string;
    elementSelectorHint: string;
    /** @deprecated Unused since 1.30. */
    optional?: string;
    /** @deprecated Unused since 1.30 — core `reporterCopy().ui.addWords`. */
    tooShort?: string;
    /** @deprecated Unused since 1.30. */
    examplePrompts?: string[];
  };
  /** One-screen report, header and notification copy (Plan 018 §1). */
  panel: {
    /** Report screen title. */
    title: string;
    /** @deprecated Unused from 1.48.0: host categories show as tiles after the words, with no "More…". */
    more?: string;
    /** Element picker button. */
    pointAt: string;
    remove: string;
    markUp: string;
    /** Privacy sentence: the tooltip and screen-reader text of the footer 🔒 line. */
    privacy: string;
    /**
     * The footer 🔒 line itself, a few words (ADR 0070). Optional so a custom
     * locale written before 1.40 still type-checks; English fills the gap.
     */
    privacyShort?: string;
    /**
     * Intent first (owner's console audit, 2026-12-16; ADR 0131 N1): the one-line, optional first
     * question, "What were you trying to do?". Falls back to English.
     */
    trying?: string;
    /** The free text, asked last and optional: never "What happened?" a second time. */
    details?: string;
    /** Shown when Send has nothing yet: what is enough to send. */
    needSomething?: string;
    /** The link that turns the report into an idea, now that the type is not asked first. */
    ideaInstead?: string;
    /** The same link once the report is an idea: back to a problem. */
    problemInstead?: string;
    /** Accessible name of the report-type tile group. */
    typeQuestion?: string;
    /** Textarea prompt per picked type; `other` is also the prompt before a pick. */
    prompts?: Partial<Record<'bug' | 'slow' | 'visual' | 'confusing' | 'idea' | 'other', string>>;
    /** Length meter under the textarea; `{n}` = characters still needed. */
    charsLeft?: string;
    /** Announced once when the description reaches the minimum. */
    ready?: string;
    /** Big line under the success check. */
    delivered?: string;
    send: string;
    /** Header pill that opens "Your reports". */
    yourReports: string;
    /** Badge text on the pill; `{n}` placeholder. */
    newCount: string;
    /** Header overflow menu button label. */
    moreOptions: string;
    /** Title of the report detail view. */
    reportTitle: string;
    /** Web push opt-in button. */
    notifyMe: string;
    notifyOn: string;
    /**
     * The optional "What happened?" choices (ADR 0131). Optional so a locale
     * without them still type-checks; the widget falls back to English.
     */
    feeling?: {
      /** Visible question and the radio group's accessible name; says it is optional. */
      question: string;
      choices: Record<MushiReportFeeling, string>;
    };
  };
  assistant: {
    defaultLabel: string;
    defaultGreeting: string;
    inputPlaceholder: string;
    sendAriaLabel: string;
    /** @deprecated Not shown by the widget; unused since 1.42. */
    hubDescription?: string;
    thinking: string;
    /** Primary recovery CTA when Ask cannot resolve (clarify / error). */
    fileReportCta: string;
    /** Softer footer escape when the thread already has turns. */
    stillStuckCta: string;
    /**
     * Always shown above the conversation: the person is talking to an AI
     * (EU AI Act Art. 50(1)). Optional for custom locales; English is the fallback.
     */
    aiNotice?: string;
    errors: {
      noResponse: string;
      /** The app has no AI key for the assistant yet (server code ASSISTANT_NEEDS_KEY). */
      notSetUp: string;
      /** The message is above the server's limit of 2,000 characters; `{n}` = its length. */
      tooLong: string;
      generic: string;
    };
  };
  flows: {
    /** @deprecated Unused since 1.30 (no brand eyebrow in the header). */
    eyebrows?: {
      inbox: string;
      roadmap: string;
      community: string;
      identity: string;
      signIn: string;
      allApps: string;
      receipt: string;
      thread: string;
    };
    reports: {
      title: string;
      loading: string;
      /** Under the list when an AI wrote a row's title (EU AI Act Art. 50(2)). English is the fallback. */
      aiTitlesNote?: string;
      /** The list while the last person on this device has not signed in again. English is the fallback. */
      signInToSee?: string;
      /** @deprecated Unused since 1.30 — core `ui.empty`. */
      empty?: string;
      /** @deprecated Unused since 1.30. */
      leaderboardLink?: string;
    };
    roadmap: {
      title: string;
      loading: string;
      empty: string;
      shipped: string;
      vote: string;
      voted: string;
      voteCount: string;
      untitled: string;
    };
    leaderboard: {
      title: string;
      loading: string;
      empty: string;
      /** @deprecated Unused after 1.49.1: the widget offers no email sign-in. */
      signInPrompt?: string;
      myRank: string;
      footer: string;
      anon: string;
    };
    account: {
      title: string;
      /** @deprecated Unused after 1.49.1: the widget offers no email sign-in. */
      checkEmailTitle?: string;
      /** @deprecated Unused after 1.49.1: the widget offers no email sign-in. */
      joinTitle?: string;
      /** @deprecated Unused after 1.49.1: the widget offers no email sign-in. */
      emailLabel?: string;
      /** @deprecated Unused after 1.49.1: the widget offers no email sign-in. */
      emailPlaceholder?: string;
      /** @deprecated Unused after 1.49.1: the widget offers no email sign-in. */
      signInPrompt?: string;
      /** @deprecated Unused after 1.49.1: the widget offers no email sign-in. */
      magicLinkSent?: string;
      /** @deprecated Unused after 1.49.1: the widget offers no email sign-in. */
      resendEmail?: string;
      /** @deprecated Unused after 1.49.1: the widget offers no email sign-in. */
      sendLink?: string;
      /** @deprecated Unused after 1.49.1: the widget offers no email sign-in. */
      sending?: string;
      crossAppReports: string;
      viewLeaderboard: string;
      signOut: string;
      rankSummary: string;
    };
    crossApp: {
      title: string;
      loading: string;
      empty: string;
      unknownApp: string;
    };
    thread: {
      /** @deprecated Unused since 1.30 — see `panel.reportTitle`. */
      title?: string;
      loading: string;
      /** @deprecated Unused since 1.30 — core `ui.noReplies`. */
      empty?: string;
      /** @deprecated Unused since 1.30 — core `ui.yes`. */
      confirmFixed?: string;
      /** @deprecated Unused since 1.30 — core `ui.notYet`. */
      notFixed?: string;
      replyPlaceholder: string;
      /** @deprecated Unused since 1.30 — see `panel.send`. */
      send?: string;
      /** @deprecated Unused since 1.30 — core `ui.loadError`. */
      loadFailed?: string;
      /** @deprecated Unused since 1.30 — core `ui.retry`. */
      retry?: string;
    };
    success: {
      /** @deprecated Unused since 1.30 — the receipt title is core `ui.sent`. */
      title?: string;
      /** Closes the panel from the success step. */
      done: string;
      trackReport: string;
      receipt: string;
      delivering: string;
      queuedOffline: string;
      queuedHint: string;
      rateLimited: string;
      rateLimitedHint: string;
      quotaBlocked: string;
      quotaBlockedHint: string;
      /** The app's report key was revoked or changed: the report is kept and retried (UW-KEY). */
      keyRejectedHint: string;
      permanentFailed: string;
      permanentFailedHint: string;
      retrying: string;
      retryingHint: string;
      trackOnMushi: string;
      slaDefault: string;
      /** After a report sent before signing in: its replies open once they sign in. English is the fallback. */
      signInToFollow?: string;
      screenshotDropped: string;
    };
    featureRequest: {
      /** @deprecated Not shown by the widget; unused since 1.42. */
      label?: string;
      /** @deprecated Unused since 1.30. */
      description?: string;
    };
    /** Beta-mode strip on the category step. */
    betaStrip: {
      /** Default status line when the host sets no message; `{appName}` placeholder. */
      defaultMessage: string;
      /** Optional contact line, rendered as a mailto link; `{email}` placeholder. Nothing is emailed. */
      contactHint: string;
      /** Who sees the report; `{appName}` placeholder. */
      teamSees: string;
      /** Same, when the host gave no app name. */
      teamSeesGeneric: string;
      /** aria-label for the strip. */
      ariaLabel: string;
    };
    /** Collapsible changelog row (beta mode). */
    changelog: {
      /** `{version}` placeholder. */
      whatsNew: string;
    };
    /** Link text of the "Bug reports by Mushi Mushi" mark (widget.brandFooter). No placeholders. */
    poweredBy: string;
  };
}
