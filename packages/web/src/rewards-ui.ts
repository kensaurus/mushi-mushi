/**
 * FILE: packages/web/src/rewards-ui.ts
 * PURPOSE: The tier badge and the "Earn rewards" question, as DOM. Loaded on
 *          demand (rewards.ts): most apps show neither.
 */
import { MUSHI_COLORS_LIGHT } from '@mushi-mushi/core';

function host(id: string, style: Partial<CSSStyleDeclaration>, html: string): { el: HTMLElement; shadow: ShadowRoot } {
  const el = document.createElement('div');
  el.id = id;
  Object.assign(el.style, { position: 'fixed', right: '16px', fontFamily: 'system-ui, sans-serif', ...style });
  const shadow = el.attachShadow({ mode: 'closed' });
  shadow.innerHTML = html;
  return { el, shadow };
}

export function tierBadge(name: string): HTMLElement {
  // 56px: above the widget button.
  const { el, shadow } = host('mushi-tier-badge', { bottom: '56px', zIndex: '2147483645' }, `
    <style>
      :host { display: block; }
      .badge {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 4px 10px;
        border-radius: 999px;
        background: rgba(0,0,0,0.75);
        color: #fff;
        font-size: 11px;
        font-weight: 600;
        letter-spacing: 0.02em;
        backdrop-filter: blur(6px);
        cursor: default;
        user-select: none;
      }
      .dot {
        width: 6px;
        height: 6px;
        border-radius: 50%;
        background: ${MUSHI_COLORS_LIGHT.accent};
        flex-shrink: 0;
      }
    </style>
    <div class="badge">
      <span class="dot"></span>
      <span></span>
    </div>
  `);
  // Text, never markup: a tier's name is free text.
  shadow.querySelector('.dot + span')!.textContent = name;
  return el;
}

export function consentBanner(onChoice: (granted: boolean) => void): HTMLElement {
  const { el, shadow } = host('mushi-consent-banner', { bottom: '80px', zIndex: '2147483646', maxWidth: '280px' }, `
    <style>
      :host { display: block; }
      .banner {
        background: ${MUSHI_COLORS_LIGHT.paperRaised};
        border: 1px solid ${MUSHI_COLORS_LIGHT.ruleStrong};
        border-radius: 12px;
        box-shadow: 0 8px 24px rgba(0,0,0,0.12);
        padding: 14px 16px;
        font-size: 13px;
        line-height: 1.5;
        color: ${MUSHI_COLORS_LIGHT.inkMuted};
      }
      .title { font-weight: 700; margin-bottom: 6px; color: ${MUSHI_COLORS_LIGHT.ink}; }
      .actions { display: flex; gap: 8px; margin-top: 10px; }
      button {
        flex: 1;
        padding: 6px 10px;
        border-radius: 6px;
        border: none;
        cursor: pointer;
        font-size: 12px;
        font-weight: 600;
      }
      .accept { background: ${MUSHI_COLORS_LIGHT.accent}; color: ${MUSHI_COLORS_LIGHT.paperRaised}; }
      .decline { background: ${MUSHI_COLORS_LIGHT.paper}; color: ${MUSHI_COLORS_LIGHT.inkMuted}; }
    </style>
    <div class="banner">
      <div class="title">🎯 Earn rewards</div>
      <div>Help improve this app and earn points, badges, and perks for your contributions.</div>
      <div class="actions">
        <button class="accept" id="accept">Enable</button>
        <button class="decline" id="decline">No thanks</button>
      </div>
    </div>
  `);
  shadow.getElementById('accept')?.addEventListener('click', () => onChoice(true));
  shadow.getElementById('decline')?.addEventListener('click', () => onChoice(false));
  return el;
}
