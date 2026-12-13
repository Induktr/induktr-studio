import { type FC, useEffect, useId, useRef, useState } from 'react';

interface FooterProps {
  readonly subtext?: string;
}

type LegalPolicyId = 'refund' | 'terms' | 'privacy';

interface LegalPolicyDoc {
  readonly id: LegalPolicyId;
  readonly label: string;
  readonly title: string;
  readonly eyebrow: string;
  readonly sections: readonly {
    readonly heading: string;
    readonly body: string;
  }[];
}

const LEGAL_POLICIES: Record<LegalPolicyId, LegalPolicyDoc> = {
  refund: {
    id: 'refund',
    label: 'Refund & Cancellation Policy',
    title: 'Refund & Cancellation Policy',
    eyebrow: 'LEGAL / 01 · REFUNDS & CANCELLATIONS',
    sections: [
      {
        heading: 'Digital Downloads & Source Kits',
        body: 'Due to the immediate delivery of downloadable source code, UI kits, and architectural blueprints, all digital artifact purchases are final once accessed or downloaded. If a delivered archive is corrupted or materially defective, contact support@induktr.studio within 14 days for remediation or a full refund.',
      },
      {
        heading: '1-on-1 Engineering Advisory & Audits',
        body: 'Live 1-on-1 architecture audit and consultation sessions may be rescheduled or cancelled for a full refund up to 24 hours before the scheduled session time. Cancellations within 24 hours are eligible for a one-time reschedule.',
      },
      {
        heading: 'Refund Processing & Contact',
        body: 'Approved refunds are issued to the original payment method via Stripe within 5–10 business days. For all refund, cancellation, or billing inquiries, email support@induktr.studio.',
      },
    ],
  },
  terms: {
    id: 'terms',
    label: 'Terms of Service',
    title: 'Terms of Service',
    eyebrow: 'LEGAL / 02 · TERMS OF SERVICE',
    sections: [
      {
        heading: 'Commercial License for Templates & UI Kits',
        body: 'Purchasing an Induktr Studio template, starter platform, UI kit, or blueprint grants a non-exclusive, perpetual commercial license to use and modify the deliverables in unlimited personal or client production applications. Redistribution, resale, or republishing of the raw source kits as competing templates is prohibited.',
      },
      {
        heading: 'Closed-Loop Prepaid Store Credits',
        body: 'Prepaid Store Credits funded via Stripe Checkout are closed-loop credits redeemable solely for Induktr Studio digital goods and engineering advisory services. Store Credits are non-transferable, non-withdrawable, hold no cash value outside Induktr Studio, and cannot be exchanged for fiat currency or external payouts.',
      },
      {
        heading: 'Support & Governing Contact',
        body: 'Questions regarding licensing, deliverables, or account terms may be directed to support@induktr.studio.',
      },
    ],
  },
  privacy: {
    id: 'privacy',
    label: 'Privacy Policy',
    title: 'Privacy Policy',
    eyebrow: 'LEGAL / 03 · PRIVACY & DATA HANDLING',
    sections: [
      {
        heading: 'Payment Processing via Stripe Checkout',
        body: 'Card and checkout transactions are processed directly by Stripe. Induktr Studio does not store raw payment card numbers or CVV data on its servers; only Stripe session identifiers, payment status, and invoice metadata are persisted for fulfillment and accounting.',
      },
      {
        heading: 'Authentication & Account Metadata',
        body: 'When you sign in via Telegram Mini App or email, we store only the minimal identity metadata required to authenticate your session, deliver purchased digital artifacts, and maintain your Prepaid Store Credits ledger.',
      },
      {
        heading: 'GDPR & Data Deletion Requests',
        body: 'You may request access to, export of, or deletion of your personal account data at any time by emailing support@induktr.studio. Requests are processed within 30 days.',
      },
    ],
  },
};

const POLICY_ORDER: readonly LegalPolicyId[] = ['refund', 'terms', 'privacy'];

export const Footer: FC<FooterProps> = ({
  subtext = 'INDUKTR® / ENGINEERED IN THE LAB. BUILT FOR THE FIELD.',
}) => {
  const [activePolicy, setActivePolicy] = useState<LegalPolicyId | null>(null);
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const dialogTitleId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (activePolicy) {
      if (!dialog.open) {
        dialog.showModal();
      }
    } else if (dialog.open) {
      dialog.close();
    }
  }, [activePolicy]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if ('closedBy' in HTMLDialogElement.prototype) return;

    const isOutside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };

    let pressedOutside = false;
    const handlePointerDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e);
    };
    const handlePointerUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e)) {
        dialog.close();
      }
      pressedOutside = false;
    };

    dialog.addEventListener('pointerdown', handlePointerDown);
    dialog.addEventListener('pointerup', handlePointerUp);
    return () => {
      dialog.removeEventListener('pointerdown', handlePointerDown);
      dialog.removeEventListener('pointerup', handlePointerUp);
    };
  }, []);

  const currentDoc = activePolicy ? LEGAL_POLICIES[activePolicy] : null;

  return (
    <footer className="px-6 sm:px-8 py-5 border-t border-border-subtle flex flex-col lg:flex-row justify-between items-start lg:items-center gap-4 text-text-tertiary bg-bg-primary mt-auto">
      <div className="mono text-[0.72rem] tracking-wider">
        {subtext}
      </div>

      <nav aria-label="Legal and support" className="flex flex-wrap items-center gap-4">
        {POLICY_ORDER.map((policyId) => (
          <button
            key={policyId}
            type="button"
            onClick={() => setActivePolicy(policyId)}
            className="mono text-[0.72rem] tracking-wider bg-transparent border-0 p-0 text-text-secondary hover:text-accent-cyan cursor-pointer transition-colors underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-cyan rounded-sm"
          >
            {LEGAL_POLICIES[policyId].label}
          </button>
        ))}

        <a
          href="mailto:support@induktr.studio"
          className="mono text-[0.72rem] tracking-wider text-accent-cyan no-underline hover:underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-cyan rounded-sm"
        >
          support@induktr.studio
        </a>
      </nav>

      <div className="mono text-[0.72rem] tracking-wider">
        ILLUSTRATIVE TELEMETRY • STUDIO v2.0
      </div>

      <dialog
        ref={dialogRef}
        aria-labelledby={dialogTitleId}
        onClose={() => setActivePolicy(null)}
        {...({ closedby: 'any' } as Record<string, string>)}
        className="m-auto w-[min(92vw,40rem)] max-h-[85vh] overflow-y-auto rounded-xl bg-bg-card border border-border-card text-text-primary p-0 shadow-2xl"
      >
        {currentDoc && (
          <div className="p-6 sm:p-8 flex flex-col gap-5">
            <div className="flex items-start justify-between gap-4 border-b border-border-subtle pb-4">
              <div>
                <div className="mono text-[0.68rem] text-accent-cyan tracking-wider font-bold mb-1">
                  {currentDoc.eyebrow}
                </div>
                <h1 id={dialogTitleId} className="text-xl sm:text-2xl font-extrabold m-0 text-text-primary">
                  {currentDoc.title}
                </h1>
              </div>
              <form method="dialog">
                <button
                  type="submit"
                  aria-label="Close legal policy dialog"
                  className="mono px-3 py-1.5 rounded-md bg-bg-surface border border-border-card text-text-secondary hover:text-text-primary hover:border-accent-cyan text-xs font-bold cursor-pointer transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-cyan"
                >
                  Close ✕
                </button>
              </form>
            </div>

            <div className="flex flex-col gap-4">
              {currentDoc.sections.map((section) => (
                <section key={section.heading} className="flex flex-col gap-1.5">
                  <h2 className="text-sm font-bold text-text-primary m-0">
                    {section.heading}
                  </h2>
                  <p className="text-xs sm:text-sm text-text-secondary leading-relaxed m-0">
                    {section.body}
                  </p>
                </section>
              ))}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border-subtle pt-4">
              <span className="mono text-[0.68rem] text-text-tertiary">
                INDUKTR STUDIO · support@induktr.studio
              </span>
              <form method="dialog">
                <button
                  type="submit"
                  className="mono px-4 py-2 rounded-md bg-accent-cyan-solid text-[#071018] font-extrabold text-xs cursor-pointer hover:brightness-110 transition-all focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-cyan"
                >
                  Done
                </button>
              </form>
            </div>
          </div>
        )}
      </dialog>
    </footer>
  );
};
