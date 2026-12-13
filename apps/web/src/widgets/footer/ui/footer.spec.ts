import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { Footer } from './footer';

describe('Footer Stripe Compliance & Legal Dialogs', () => {
  it('renders accessible legal policy triggers, contact email, and native dialog element', () => {
    const html = renderToString(createElement(Footer, {}));

    expect(html).toContain('aria-label="Legal and support"');
    expect(html).toContain('Refund &amp; Cancellation Policy');
    expect(html).toContain('Terms of Service');
    expect(html).toContain('Privacy Policy');
    expect(html).toContain('mailto:support@induktr.studio');
    expect(html).toContain('support@induktr.studio');
    expect(html).toContain('<dialog');
    expect(html).toContain('closedby="any"');
  });
});
