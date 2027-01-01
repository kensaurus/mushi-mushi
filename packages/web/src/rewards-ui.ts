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

/**
 * Version of CONSENT_COPY, stored with every answer. Change a word below, in
 * any language, and this changes with it: older answers then name the words
 * they were given to.
 */
export const CONSENT_TEXT_VERSION = 'mushi-2027-01-01';

/**
 * What a yes records (rewards.ts, end_user_activity), all of it: pages, minutes, pressed
 * elements, the app's own actions. Reports earn points without a yes, so they are not on the
 * list: a no stops their points (rewards-answer.ts, noWithReport). Record something new and it is named here first.
 * The question in every language of the widget (i18n/).
 * Kept here so it loads with the question.
 */
export const CONSENT_COPY: Record<string, { title: string; body: string; yes: string; no: string }> = {
  en: {
    title: 'Earn rewards',
    body: 'Help improve this app and earn points, badges and perks. If you say yes, the app records with your account: the pages you open, how long you stay, the buttons you press and other steps you complete. Reports you send earn points unless you say no.',
    yes: 'Enable',
    no: 'No thanks',
  },
  ja: {
    title: '特典を受け取る',
    body: 'アプリの改善に協力すると、ポイント、バッジ、特典がもらえます。参加すると、開いたページ、利用時間、押したボタン、そのほかの完了した操作が、あなたのアカウントとともに記録されます。送信した報告には、「参加しない」を選ばないかぎりポイントが付きます。',
    yes: '参加する',
    no: '参加しない',
  },
  th: {
    title: 'รับรางวัล',
    body: 'ช่วยปรับปรุงแอปนี้ แล้วรับคะแนน เหรียญตรา และสิทธิพิเศษ หากคุณเข้าร่วม แอปจะบันทึกข้อมูลต่อไปนี้ไว้กับบัญชีของคุณ: หน้าที่คุณเปิด ระยะเวลาที่คุณใช้งาน ปุ่มที่คุณกด และขั้นตอนอื่น ๆ ที่คุณทำสำเร็จ รายงานที่คุณส่งจะได้รับคะแนน เว้นแต่คุณจะปฏิเสธ',
    yes: 'เข้าร่วม',
    no: 'ไม่ ขอบคุณ',
  },
  es: {
    title: 'Gana recompensas',
    body: 'Ayuda a mejorar esta aplicación y gana puntos, insignias y ventajas. Si aceptas, la aplicación registra con tu cuenta: las páginas que abres, el tiempo que pasas, los botones que pulsas y otros pasos que completas. Los informes que envías dan puntos, salvo que digas que no.',
    yes: 'Activar',
    no: 'No, gracias',
  },
  zh: {
    title: '获取奖励',
    body: '帮助改进此应用，即可获得积分、徽章和福利。如果您同意，应用会将以下内容与您的账户一起记录：您打开的页面、停留时间、点击的按钮以及完成的其他操作。您提交的报告会获得积分，除非您选择不参加。',
    yes: '开启',
    no: '不用了',
  },
  de: {
    title: 'Belohnungen verdienen',
    body: 'Hilf mit, diese App besser zu machen, und verdiene Punkte, Abzeichen und Vorteile. Wenn du zustimmst, speichert die App zu deinem Konto: die Seiten, die du öffnest, wie lange du bleibst, die Knöpfe, die du drückst, und andere Schritte, die du abschließt. Meldungen, die du sendest, bringen Punkte, außer du lehnst ab.',
    yes: 'Mitmachen',
    no: 'Nein danke',
  },
  fr: {
    title: 'Gagner des récompenses',
    body: 'Aidez à améliorer cette appli et gagnez des points, des badges et des avantages. Si vous acceptez, l’appli enregistre avec votre compte : les pages que vous ouvrez, le temps que vous y passez, les boutons que vous touchez et les autres étapes que vous terminez. Les signalements que vous envoyez rapportent des points, sauf si vous refusez.',
    yes: 'Participer',
    no: 'Non merci',
  },
  ko: {
    title: '리워드 받기',
    body: '이 앱을 더 좋게 만드는 데 참여하고 포인트, 배지, 혜택을 받으세요. 참여하면 앱이 회원님의 계정과 함께 다음 내용을 기록해요: 여는 페이지, 머무는 시간, 누르는 버튼, 완료한 그 밖의 단계. 보내신 제보에는 거절하지 않는 한 포인트가 쌓여요.',
    yes: '참여하기',
    no: '괜찮아요',
  },
};

const CONTROLS = 'a[href],button,input,select,textarea,summary,[role="button"],[role="link"],[role="tab"]';

/** Does `el` lie over one of the page's own controls? */
function coversControl(el: HTMLElement): boolean {
  if (typeof document.elementsFromPoint !== 'function') return false;
  const r = el.getBoundingClientRect();
  const step = 16;
  for (let y = r.top + 1; y < r.bottom; y += step) {
    for (let x = r.left + 1; x < r.right; x += step) {
      const under = document.elementsFromPoint(x, y).find((hit) => hit !== el);
      if (under?.closest(CONTROLS)) return true;
    }
  }
  return false;
}

export interface ConsentQuestionOptions {
  /** The widget's corner, offsets and language. */
  place?: (el: HTMLElement) => void;
  /** Shown even when no free place is left. */
  requested?: boolean;
  /** null: closed with Escape, no answer. The version names the text and language they read. */
  onChoice: (granted: boolean | null, textVersion: string) => void;
}

/** Shows the question. Returns what takes it away. */
export function consentQuestion({ place, requested, onChoice }: ConsentQuestionOptions): () => void {
  const edge = (side: string) => `var(--mushi-${side}, calc(24px + env(safe-area-inset-${side}, 0px)))`;
  const { el, shadow } = host('mushi-consent-banner', { right: '', zIndex: '2147483646' }, `
    <style>
      :host { display: block; box-sizing: border-box; width: fit-content; max-width: 280px; }
      :host([data-corner$="right"]) { left: 8px; right: ${edge('right')}; margin-left: auto; }
      :host([data-corner$="left"]) { right: 8px; left: ${edge('left')}; margin-right: auto; }
      :host([data-corner^="bottom"]) { bottom: ${edge('bottom')}; }
      :host([data-corner^="top"]) { top: ${edge('top')}; }
      .banner {
        box-sizing: border-box;
        max-height: calc(100vh - 32px);
        max-height: calc(100dvh - 32px);
        overflow: auto;
        background: ${MUSHI_COLORS_LIGHT.paperRaised};
        border: 1px solid ${MUSHI_COLORS_LIGHT.ruleStrong};
        border-radius: 12px;
        box-shadow: 0 8px 24px rgba(0,0,0,0.12);
        padding: 14px 16px;
        font-size: 13px;
        line-height: 1.5;
        overflow-wrap: anywhere;
        color: ${MUSHI_COLORS_LIGHT.inkMuted};
      }
      .title { font-weight: 700; margin-bottom: 6px; color: ${MUSHI_COLORS_LIGHT.ink}; }
      .actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
      button {
        flex: 1 1 auto;
        min-width: 44px;
        min-height: 44px;
        max-width: 100%;
        padding: 6px 10px;
        border-radius: 6px;
        border: none;
        cursor: pointer;
        font-family: inherit;
        font-size: 13px;
        font-weight: 600;
        line-height: 1.3;
      }
      button:focus-visible { outline: 2px solid ${MUSHI_COLORS_LIGHT.ink}; outline-offset: 2px; }
      .accept { background: ${MUSHI_COLORS_LIGHT.accent}; color: ${MUSHI_COLORS_LIGHT.paperRaised}; }
      .decline { background: ${MUSHI_COLORS_LIGHT.paper}; color: ${MUSHI_COLORS_LIGHT.inkMuted}; }
    </style>
    <div class="banner" role="region" aria-labelledby="title">
      <div class="title" id="title"></div>
      <div id="body"></div>
      <div class="actions">
        <button type="button" class="accept" id="accept"></button>
        <button type="button" class="decline" id="decline"></button>
      </div>
    </div>
  `);
  let lang = '';
  const putByLauncher = () => {
    el.dataset.corner = 'bottom-right';
    place?.(el);
    lang ||= CONSENT_COPY[el.lang] ? el.lang : 'en';
    el.lang = lang;
  };
  putByLauncher();
  const copy = CONSENT_COPY[lang]!;
  shadow.getElementById('title')!.textContent = copy.title;
  shadow.getElementById('body')!.textContent = copy.body;
  shadow.getElementById('accept')!.textContent = copy.yes;
  shadow.getElementById('decline')!.textContent = copy.no;

  // Where the keyboard came from: it goes back there when the question closes.
  let from: HTMLElement | null = null;
  const inside = () => shadow.activeElement !== null;
  shadow.addEventListener('focusin', (e) => {
    const last = (e as FocusEvent).relatedTarget;
    if (last instanceof HTMLElement && !shadow.contains(last)) from = last;
  });
  const answer = (granted: boolean | null) => {
    const back = inside() ? from : null;
    onChoice(granted, `${CONSENT_TEXT_VERSION}/${lang}`);
    if (back?.isConnected) back.focus();
  };
  shadow.getElementById('accept')!.addEventListener('click', () => answer(true));
  shadow.getElementById('decline')!.addEventListener('click', () => answer(false));
  shadow.addEventListener('keydown', (e) => {
    if ((e as KeyboardEvent).key !== 'Escape') return;
    // Only from inside, so a dialog of the page keeps its own Escape.
    e.stopPropagation();
    answer(null);
  });

  /** By the launcher; else at the other edge; else hidden until a place is free. */
  const settle = () => {
    putByLauncher();
    el.style.visibility = '';
    if (!coversControl(el)) return;
    const near = el.dataset.corner!;
    el.dataset.corner = near.startsWith('top') ? near.replace('top', 'bottom') : near.replace('bottom', 'top');
    if (!coversControl(el)) return;
    el.dataset.corner = near;
    if (!requested) el.style.visibility = 'hidden';
  };
  document.body.appendChild(el);
  settle();

  // A click may open another page or a menu. After a scroll it stays where it is, unless
  // one of the page's controls is now under it, so it does not jump about while somebody reads.
  let timer: ReturnType<typeof setTimeout> | undefined;
  // The launcher moves clear of bars that mount late, 1.2 s after it is there: follow it.
  const late = setTimeout(() => { if (!inside()) settle(); }, 1500);
  const later = (e: Event) => {
    if (e.target === el || inside()) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (inside()) return;
      if (e.type !== 'scroll' || el.style.visibility === 'hidden' || coversControl(el)) settle();
    }, 300);
  };
  const events = ['scroll', 'resize', 'click'];
  for (const name of events) window.addEventListener(name, later, { capture: true, passive: true });
  return () => {
    clearTimeout(timer);
    clearTimeout(late);
    for (const name of events) window.removeEventListener(name, later, { capture: true });
    el.remove();
  };
}
