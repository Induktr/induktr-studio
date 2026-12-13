import { type FC, type FormEvent, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery } from 'urql';
import {
  type DirectStripeCheckoutResponse,
  type ProductCategory,
  type ProductItem,
  ProductCategorySchema,
  ProductItemSchema,
  type PurchaseResponse,
  type StripeCheckoutSessionResponse,
  type WalletPurchaseOutcome,
  type WalletSummary,
} from '@induktr/contracts';
import {
  CREATE_DIRECT_STRIPE_CHECKOUT_MUTATION,
  CREATE_STRIPE_TOPUP_MUTATION,
  GET_MY_WALLET_QUERY,
  GET_PRODUCTS_QUERY,
  PURCHASE_WITH_WALLET_MUTATION,
  SYNC_DIRECT_STRIPE_PURCHASE_MUTATION,
} from '@/shared/api/operations';
import { getStripeClient } from '@/shared/lib/stripe';

export interface StorefrontProps {
  readonly onCheckout?: (productId: string, method: 'telegram' | 'card') => void | Promise<void>;
}

export type { ProductCategory, ProductItem };
export { ProductCategorySchema, ProductItemSchema };

const TOP_UP_PRESETS_USD = [29, 100, 250] as const;
const PENDING_DIRECT_PURCHASE_STORAGE_KEY = 'induktr_pending_direct_purchase';

function formatStorefrontGraphQLError(
  error: { message?: string } | undefined,
  fallback: string,
): string {
  const raw = error?.message?.trim() ?? '';
  if (!raw) return fallback;

  if (
    raw.includes('503') ||
    raw.includes('unreachable') ||
    raw.includes('Failed to fetch') ||
    raw.includes('Internal Server Error') ||
    raw.includes('[Network]')
  ) {
    return 'API server is unreachable on :4000. Start @induktr/api (bun dev) and retry.';
  }

  if (
    raw.includes('STRIPE_SECRET_KEY') ||
    raw.includes('Payment gateway is not configured')
  ) {
    return 'Stripe checkout is not configured on the API server (set STRIPE_SECRET_KEY or ALLOW_MOCK_PAYMENT=true).';
  }

  if (raw.includes('ThrottlerException') || raw.includes('Too Many Requests')) {
    return 'Rate limit reached — please wait a moment and try again.';
  }

  const cleaned = raw.replace(/^\[(GraphQL|Network)\]\s*/, '').trim();
  return cleaned || fallback;
}

interface PendingDirectPurchase {
  readonly purchaseId: string;
  readonly productId: string;
  readonly sessionId: string;
}

function readPendingDirectPurchase(): PendingDirectPurchase | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(PENDING_DIRECT_PURCHASE_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'purchaseId' in parsed &&
      'productId' in parsed &&
      'sessionId' in parsed &&
      typeof parsed.purchaseId === 'string' &&
      typeof parsed.productId === 'string' &&
      typeof parsed.sessionId === 'string'
    ) {
      return {
        purchaseId: parsed.purchaseId,
        productId: parsed.productId,
        sessionId: parsed.sessionId,
      };
    }
    return null;
  } catch {
    return null;
  }
}

function savePendingDirectPurchase(pending: PendingDirectPurchase): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(PENDING_DIRECT_PURCHASE_STORAGE_KEY, JSON.stringify(pending));
  } catch {
    // Ignore storage quota or private-mode restrictions
  }
}

function clearPendingDirectPurchase(): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(PENDING_DIRECT_PURCHASE_STORAGE_KEY);
  } catch {
    // Ignore storage access errors
  }
}

function getInitialDirectStripeStatus(): string | null {
  if (typeof window === 'undefined') return null;
  const params = new URLSearchParams(window.location.search);
  const stripeStatus = params.get('stripe_status');
  if (stripeStatus === 'direct_cancelled') {
    return 'Direct Stripe checkout was cancelled. No charge was made.';
  }
  if (stripeStatus === 'direct_success') {
    const pending = readPendingDirectPurchase();
    const sessionId = params.get('session_id') ?? pending?.sessionId ?? null;
    const purchaseId = params.get('purchase_id') ?? pending?.purchaseId ?? null;
    if (sessionId && purchaseId) {
      return 'Verifying direct Stripe payment...';
    }
  }
  return null;
}

function formatUsdFromCents(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

function generateIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `idemp-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function resolveSafeStripeCheckoutUrl(rawUrl: string): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const parsed = new URL(rawUrl, window.location.origin);
    const isStripeHost =
      parsed.protocol === 'https:' &&
      (parsed.hostname === 'checkout.stripe.com' || parsed.hostname.endsWith('.stripe.com'));
    const isSameOrigin = parsed.origin === window.location.origin;
    if (!isStripeHost && !isSameOrigin) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

function validateTopUpAmount(rawValue: string): { amountUsd: number | null; error: string | null } {
  const trimmed = rawValue.trim();
  if (!trimmed) {
    return { amountUsd: null, error: 'Enter a USD amount between $5 and $10,000.' };
  }
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 5 || parsed > 10000) {
    return { amountUsd: null, error: 'Amount must be between $5.00 and $10,000.00 USD.' };
  }
  return { amountUsd: Math.round(parsed * 100) / 100, error: null };
}

const RAW_FALLBACK_PRODUCTS: readonly ProductItem[] = [
  {
    id: '4a9b2c3d-3333-4aaa-bbbb-000000000003',
    slug: 'sovereign-saas-platform',
    title: 'Sovereign SaaS Starter Platform',
    type: 'APPS_TEMPLATES',
    category: 'APPS_TEMPLATES',
    priceUsd: 249,
    description: 'Production-ready turnkey SaaS platform with multi-tenant RBAC, Neon PostgreSQL, Bun Elysia edge runtime, and Tailwind v4.\nDeploy within 5 minutes with zero cloud vendor lock-in.',
    tier: 'TIER 01 / TURNKEY FULL-STACK APP',
    badge: 'REPO + DEPLOY',
    version: 'v2.4',
    fileSize: '48.2 MB',
    componentCount: 52,
    features: ['Next.js 15 & Bun', 'Neon PostgreSQL', 'Tailwind v4 tokens', 'HMAC Auth & Stripe'],
  },
  {
    id: '4a9b2c3d-4444-4aaa-bbbb-000000000004',
    slug: 'high-performance-storefront',
    title: 'High-Performance Headless Storefront',
    type: 'APPS_TEMPLATES',
    category: 'APPS_TEMPLATES',
    priceUsd: 199,
    description: 'Sub-15ms edge commerce engine with sub-second LCP, optimistic local cart, and Stripe & Telegram checkout.\nEngineered for high conversion rates and zero hydration overhead.',
    tier: 'TIER 01 / E-COMMERCE ENGINE',
    badge: 'REACT + STRIPE',
    version: 'v3.1',
    fileSize: '36.4 MB',
    componentCount: 38,
    features: ['Sub-second LCP', 'Edge Cart Sync', 'Stripe & Telegram Stars', 'Zero Hydration Drift'],
  },
  {
    id: '4a9b2c3d-1111-4aaa-bbbb-000000000001',
    slug: 'modular-ui-kit',
    title: 'Modular UI Kit v2.0',
    type: 'UI_KITS',
    category: 'UI_KITS',
    priceUsd: 29,
    description: 'OKLCH · Radix Primitives · FSD 2.1\n48 editable components. One coherent engineering design language without runtime CSS-in-JS overhead.',
    tier: 'TIER 02 / COMPONENT SYSTEM',
    badge: 'FIG + TSX',
    version: 'v2.0',
    fileSize: '24.8 MB',
    componentCount: 48,
    features: ['OKLCH tokens', 'Radix primitives', 'FSD 2.1 slices', 'Dark/Light/Cyber'],
  },
  {
    id: '4a9b2c3d-2222-4aaa-bbbb-000000000002',
    slug: 'architecture-cheatsheets',
    title: 'Architecture Cheatsheets v1.4',
    type: 'CHEATSHEETS',
    category: 'CHEATSHEETS',
    priceUsd: 69,
    description: 'V8 Internals · Scheduler API · Distributed Consensus · Event loop maps\n24 concise sheets for high-leverage architectural decisions that scale.',
    tier: 'TIER 03 / SYSTEM ARCHITECTURE',
    badge: 'PDF + MD',
    version: 'v1.4',
    fileSize: '8.2 MB',
    componentCount: 24,
    features: ['V8 Internals', 'Scheduler API', 'Event loop maps', 'Database Indexing'],
  },
  {
    id: '4a9b2c3d-6666-4aaa-bbbb-000000000006',
    slug: 'architectural-dictionary',
    title: 'Induktr Architectural Dictionary',
    type: 'DICTIONARY',
    category: 'CHEATSHEETS',
    priceUsd: 39,
    description:
      'Canonical engineering glossary, distributed systems invariants, and React 19 / Bun terminology.\nZero-ambiguity vocabulary for high-velocity architecture reviews.',
    tier: 'TIER 03 / ENGINEERING TERMINOLOGY',
    badge: 'MD + GLOSSARY',
    version: 'v1.0',
    fileSize: '4.6 MB',
    componentCount: 120,
    features: ['Systems Invariants', 'FSD 2.1 Lexicon', 'Concurrency Patterns', 'Zero-Mock Terms'],
  },
  {
    id: '4a9b2c3d-5555-4aaa-bbbb-000000000005',
    slug: 'architecture-audit-consultation',
    title: 'Full-Cycle Architecture Audit & Consultation',
    type: 'SERVICES',
    category: 'SERVICES',
    priceUsd: 299,
    description: '3-hour private technical session with Induktr principal systems engineers.\nDeep profiling of query plans, state bottlenecks, edge caches, and step-by-step remediation roadmap.',
    tier: 'TIER 04 / ENGINEERING CONSULTATION',
    badge: '1-ON-1 / 3H',
    version: 'Live Session',
    fileSize: 'Full Audit Report',
    componentCount: 1,
    features: ['Query Plan Profiling', 'Bottleneck Elimination', 'Zero-Mock Transition', 'Executive Roadmap'],
  },
];

const fallbackValidation = ProductItemSchema.array().safeParse(RAW_FALLBACK_PRODUCTS);
if (!fallbackValidation.success) {
  console.warn('[StorefrontWidget] FALLBACK_PRODUCTS failed schema validation:', fallbackValidation.error);
  throw new Error(`[StorefrontWidget] Invalid FALLBACK_PRODUCTS schema: ${fallbackValidation.error.message}`);
}
export const FALLBACK_PRODUCTS: ProductItem[] = fallbackValidation.data;

const CATEGORY_TABS: { id: ProductCategory; label: string; sublabel: string }[] = [
  { id: 'ALL', label: 'ALL', sublabel: 'Complete Catalog' },
  { id: 'APPS_TEMPLATES', label: 'APPS & SITES', sublabel: 'Turnkey Applications' },
  { id: 'UI_KITS', label: 'UI KITS', sublabel: 'Component Systems' },
  { id: 'CHEATSHEETS', label: 'CHEATSHEETS', sublabel: 'Blueprints & Dictionaries' },
  { id: 'SERVICES', label: 'SERVICES', sublabel: 'Engineering Audits' },
];

function matchesCategory(product: ProductItem, category: ProductCategory): boolean {
  if (category === 'ALL') return true;
  if (product.category === category) return true;
  const pType = product.type.toUpperCase();
  if (category === 'APPS_TEMPLATES') {
    return (
      pType === 'APPS_TEMPLATES' ||
      pType === 'APP_TEMPLATE' ||
      pType.includes('APP') ||
      pType.includes('SITE')
    );
  }
  if (category === 'UI_KITS') {
    return pType === 'UI_KITS' || pType.includes('UI_KIT') || product.slug.includes('ui-kit');
  }
  if (category === 'CHEATSHEETS') {
    return (
      pType === 'CHEATSHEETS' ||
      pType === 'DICTIONARY' ||
      pType.includes('CHEATSHEET') ||
      pType.includes('DICTIONARY') ||
      product.slug.includes('cheatsheet') ||
      product.slug.includes('dictionary')
    );
  }
  if (category === 'SERVICES') {
    return pType === 'SERVICES' || pType.includes('SERVICE') || pType.includes('AUDIT');
  }
  return false;
}

export type CheckoutPhase = 'IDLE' | 'PROCESSING' | 'CONFIRMED' | 'ERROR';

export const StorefrontWidget: FC<StorefrontProps> = ({ onCheckout }) => {
  const [activeCategory, setActiveCategory] = useState<ProductCategory>('ALL');
  const [purchasedIds, setPurchasedIds] = useState<string[]>([]);
  const [downloadingSlugs, setDownloadingSlugs] = useState<Record<string, boolean>>({});
  const [checkoutPhases, setCheckoutPhases] = useState<Record<string, CheckoutPhase>>({});
  const [isTopUpOpen, setIsTopUpOpen] = useState(false);
  const [customTopUpAmount, setCustomTopUpAmount] = useState('100');
  const [topUpInputTouched, setTopUpInputTouched] = useState(false);
  const [topUpInputError, setTopUpInputError] = useState<string | null>(null);
  const [isTopUpSubmitting, setIsTopUpSubmitting] = useState(false);
  const [walletStatusMessage, setWalletStatusMessage] = useState<string | null>(
    getInitialDirectStripeStatus,
  );
  const [walletErrorMessage, setWalletErrorMessage] = useState<string | null>(null);
  const [downloadUrlsByProduct, setDownloadUrlsByProduct] = useState<Record<string, string>>({});
  const [directCheckoutConfirmation, setDirectCheckoutConfirmation] = useState<{
    message: string;
    downloadUrl: string | null;
  } | null>(null);
  const topUpPanelId = useId();
  const customTopUpInputId = useId();
  const customTopUpHintId = useId();
  const customTopUpErrorId = useId();
  const lastMethodsRef = useRef<Map<string, 'telegram' | 'card'>>(new Map());
  const activeControllersRef = useRef<Map<string, AbortController>>(new Map());
  const syncedDirectSessionRef = useRef<string | null>(null);

  useEffect(() => {
    const controllers = activeControllersRef.current;
    return () => {
      for (const ctrl of controllers.values()) {
        ctrl.abort();
      }
      controllers.clear();
    };
  }, []);

  const [{ data }] = useQuery<{ products: ProductItem[] }>({ query: GET_PRODUCTS_QUERY });
  const [{ data: walletData }, reexecuteWallet] = useQuery<{ myWallet: WalletSummary | null }>({
    query: GET_MY_WALLET_QUERY,
    requestPolicy: 'cache-and-network',
  });
  const [, executeCreateStripeTopUp] = useMutation<{
    createStripeTopUpSession: StripeCheckoutSessionResponse;
  }>(CREATE_STRIPE_TOPUP_MUTATION);
  const [, executePurchaseWithWallet] = useMutation<{
    purchaseWithWallet: WalletPurchaseOutcome;
  }>(PURCHASE_WITH_WALLET_MUTATION);
  const [, executeCreateDirectStripeCheckout] = useMutation<{
    createDirectStripeCheckout: DirectStripeCheckoutResponse;
  }>(CREATE_DIRECT_STRIPE_CHECKOUT_MUTATION);
  const [, executeSyncDirectStripePurchase] = useMutation<{
    syncDirectStripePurchase: PurchaseResponse;
  }>(SYNC_DIRECT_STRIPE_PURCHASE_MUTATION);

  const wallet = walletData?.myWallet ?? null;
  const balanceCents = wallet?.balanceCents ?? 0;
  const balanceUsdFormatted = formatUsdFromCents(balanceCents);

  const rawProducts: ProductItem[] =
    data?.products && data.products.length > 0 ? data.products : FALLBACK_PRODUCTS;

  const rawProductsRef = useRef<readonly ProductItem[]>(rawProducts);
  useEffect(() => {
    rawProductsRef.current = rawProducts;
  }, [rawProducts]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const stripeStatus = params.get('stripe_status');

    if (stripeStatus === 'direct_cancelled') {
      clearPendingDirectPurchase();
      return;
    }

    if (stripeStatus !== 'direct_success') return;

    const pending = readPendingDirectPurchase();
    const sessionId = params.get('session_id') ?? pending?.sessionId ?? null;
    const purchaseId = params.get('purchase_id') ?? pending?.purchaseId ?? undefined;

    if (!sessionId) return;

    const syncKey = `${purchaseId ?? 'no-purchase-id'}:${sessionId}`;
    if (syncedDirectSessionRef.current === syncKey) return;
    syncedDirectSessionRef.current = syncKey;

    const controller = new AbortController();

    void (async () => {
      try {
        const res = await executeSyncDirectStripePurchase({
          sessionId,
          purchaseId,
        });
        if (controller.signal.aborted) return;

        if (res.error || !res.data?.syncDirectStripePurchase) {
          throw new Error(
            formatStorefrontGraphQLError(
              res.error,
              'Unable to verify direct Stripe purchase.',
            ),
          );
        }

        const purchase = res.data.syncDirectStripePurchase;
        clearPendingDirectPurchase();
        reexecuteWallet({ requestPolicy: 'network-only' });

        const matchedProduct = rawProductsRef.current.find(
          (item) => item.id === purchase.productId || item.slug === purchase.productId,
        );
        const idsToMark = [purchase.productId];
        if (matchedProduct?.slug && !idsToMark.includes(matchedProduct.slug)) {
          idsToMark.push(matchedProduct.slug);
        }
        if (matchedProduct?.id && !idsToMark.includes(matchedProduct.id)) {
          idsToMark.push(matchedProduct.id);
        }

        setPurchasedIds((prev) => {
          const next = new Set(prev);
          for (const id of idsToMark) {
            next.add(id);
          }
          return Array.from(next);
        });

        setCheckoutPhases((prev) => {
          const next = { ...prev };
          for (const id of idsToMark) {
            next[id] = 'CONFIRMED';
          }
          return next;
        });

        if (purchase.downloadUrl) {
          const url = purchase.downloadUrl;
          setDownloadUrlsByProduct((prev) => {
            const next = { ...prev };
            for (const id of idsToMark) {
              next[id] = url;
            }
            return next;
          });
        }

        setWalletStatusMessage(null);
        setDirectCheckoutConfirmation({
          message: matchedProduct
            ? `Direct Stripe payment verified for ${matchedProduct.title}. Instant access unlocked.`
            : `Direct Stripe payment verified ($${purchase.amountUsd.toFixed(2)} USD). Instant access unlocked.`,
          downloadUrl: purchase.downloadUrl ?? null,
        });
      } catch (err) {
        if (!controller.signal.aborted) {
          setWalletStatusMessage(null);
          setWalletErrorMessage(
            err instanceof Error ? err.message : 'Direct Stripe payment verification failed.',
          );
        }
      }
    })();

    return () => {
      controller.abort();
    };
  }, [executeSyncDirectStripePurchase, reexecuteWallet]);

  const categoryCounts = useMemo(() => {
    const counts: Record<ProductCategory, number> = {
      ALL: rawProducts.length,
      APPS_TEMPLATES: 0,
      UI_KITS: 0,
      CHEATSHEETS: 0,
      SERVICES: 0,
    };
    for (const tab of CATEGORY_TABS) {
      if (tab.id !== 'ALL') {
        counts[tab.id] = rawProducts.filter((p) => matchesCategory(p, tab.id)).length;
      }
    }
    return counts;
  }, [rawProducts]);

  const filteredProducts = useMemo(() => {
    return rawProducts.filter((p) => matchesCategory(p, activeCategory));
  }, [rawProducts, activeCategory]);

  const renewProductSignal = (key: string): AbortSignal => {
    const existing = activeControllersRef.current.get(key);
    if (existing) {
      existing.abort();
    }
    const next = new AbortController();
    activeControllersRef.current.set(key, next);
    return next.signal;
  };

  const handlePurchase = (id: string, method: 'telegram' | 'card') => {
    if (checkoutPhases[id] === 'PROCESSING') return;

    lastMethodsRef.current.set(id, method);
    setCheckoutPhases((prev) => ({ ...prev, [id]: 'PROCESSING' }));

    const signal = renewProductSignal(`checkout:${id}`);
    const timerId = setTimeout(() => {
      if (signal.aborted) return;
      void (async () => {
        try {
          if (onCheckout) {
            await onCheckout(id, method);
          }
          if (!signal.aborted) {
            setPurchasedIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
            setCheckoutPhases((prev) => ({ ...prev, [id]: 'CONFIRMED' }));
          }
        } catch {
          if (!signal.aborted) {
            setCheckoutPhases((prev) => ({ ...prev, [id]: 'ERROR' }));
          }
        }
      })();
    }, 450);

    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timerId);
        setCheckoutPhases((prev) => (prev[id] === 'PROCESSING' ? { ...prev, [id]: 'IDLE' } : prev));
      },
      { once: true },
    );
  };

  const handleDownload = (product: ProductItem) => {
    const slug = product.slug;
    if (downloadingSlugs[slug]) return;
    const resolvedUrl =
      downloadUrlsByProduct[product.id] ??
      downloadUrlsByProduct[slug] ??
      `https://cdn.induktr.studio/artifacts/${slug}.zip`;
    const signal = renewProductSignal(`download:${slug}`);
    setDownloadingSlugs((prev) => ({ ...prev, [slug]: true }));

    const timerId = setTimeout(() => {
      if (!signal.aborted) {
        setDownloadingSlugs((prev) => ({ ...prev, [slug]: false }));
        window.open(resolvedUrl, '_blank', 'noopener,noreferrer');
      }
    }, 600);

    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timerId);
        setDownloadingSlugs((prev) => ({ ...prev, [slug]: false }));
      },
      { once: true },
    );
  };

  const handleDirectStripeCheckout = async (product: ProductItem) => {
    const key = product.slug || product.id;
    if (checkoutPhases[key] === 'PROCESSING') return;

    lastMethodsRef.current.set(key, 'card');
    const signal = renewProductSignal(`direct-stripe:${key}`);
    setWalletErrorMessage(null);
    setDirectCheckoutConfirmation(null);
    setWalletStatusMessage(`Initializing Direct Stripe Checkout for ${product.title}...`);
    setCheckoutPhases((prev) => ({ ...prev, [key]: 'PROCESSING' }));

    try {
      void getStripeClient();
      const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';
      const successUrl = `${origin}/?tab=store&stripe_status=direct_success&session_id={CHECKOUT_SESSION_ID}`;
      const cancelUrl = `${origin}/?tab=store&stripe_status=direct_cancelled`;

      const res = await executeCreateDirectStripeCheckout({
        input: {
          productId: product.id || product.slug,
          successUrl,
          cancelUrl,
          idempotencyKey: generateIdempotencyKey(),
        },
      });

      if (signal.aborted) return;

      if (res.error || !res.data?.createDirectStripeCheckout) {
        throw new Error(
          formatStorefrontGraphQLError(
            res.error,
            'Unable to initialize direct Stripe checkout.',
          ),
        );
      }

      const { purchaseId, sessionId, checkoutUrl } = res.data.createDirectStripeCheckout;
      const safeUrl = resolveSafeStripeCheckoutUrl(checkoutUrl);
      if (!safeUrl) {
        throw new Error('Blocked untrusted Stripe checkout redirect origin.');
      }

      savePendingDirectPurchase({
        purchaseId,
        productId: product.id || product.slug,
        sessionId,
      });

      setWalletStatusMessage('Redirecting to verified Stripe Checkout...');
      window.location.assign(safeUrl);
    } catch (err) {
      if (!signal.aborted) {
        setWalletStatusMessage(null);
        setCheckoutPhases((prev) => ({ ...prev, [key]: 'ERROR' }));
        setWalletErrorMessage(
          err instanceof Error ? err.message : 'Direct Stripe checkout initialization failed.',
        );
      }
    }
  };

  const handleStripeTopUp = async (amountUsd: number, sourceKey = 'header') => {
    if (isTopUpSubmitting) return;
    const signal = renewProductSignal(`stripe-topup:${sourceKey}`);
    setIsTopUpSubmitting(true);
    setWalletErrorMessage(null);
    setWalletStatusMessage(`Initializing Stripe checkout for $${amountUsd.toFixed(2)} USD...`);

    try {
      void getStripeClient();
      const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';
      const successUrl = `${origin}/?tab=client-hub&section=billing&stripe_status=success&session_id={CHECKOUT_SESSION_ID}`;
      const cancelUrl = `${origin}/?tab=client-hub&section=billing&stripe_status=cancelled`;

      const res = await executeCreateStripeTopUp({
        input: {
          amountUsd,
          successUrl,
          cancelUrl,
          idempotencyKey: generateIdempotencyKey(),
        },
      });

      if (signal.aborted) return;

      if (res.error || !res.data?.createStripeTopUpSession) {
        throw new Error(
          formatStorefrontGraphQLError(
            res.error,
            'Unable to initialize Stripe top-up session.',
          ),
        );
      }

      const { checkoutUrl } = res.data.createStripeTopUpSession;
      const safeUrl = resolveSafeStripeCheckoutUrl(checkoutUrl);
      if (!safeUrl) {
        throw new Error('Blocked untrusted Stripe checkout redirect origin.');
      }

      setWalletStatusMessage('Redirecting to verified Stripe Checkout...');
      window.location.assign(safeUrl);
    } catch (err) {
      if (!signal.aborted) {
        setWalletStatusMessage(null);
        setWalletErrorMessage(
          err instanceof Error ? err.message : 'Stripe checkout initialization failed.',
        );
      }
    } finally {
      if (!signal.aborted) {
        setIsTopUpSubmitting(false);
      }
    }
  };

  const handleCustomTopUpSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setTopUpInputTouched(true);
    const { amountUsd, error } = validateTopUpAmount(customTopUpAmount);
    if (error || amountUsd === null) {
      setTopUpInputError(error ?? 'Invalid amount.');
      return;
    }
    setTopUpInputError(null);
    void handleStripeTopUp(amountUsd, 'custom');
  };

  const handleWalletPurchase = async (product: ProductItem) => {
    const key = product.slug || product.id;
    if (checkoutPhases[key] === 'PROCESSING') return;

    const signal = renewProductSignal(`wallet-checkout:${key}`);
    setWalletErrorMessage(null);
    setWalletStatusMessage(null);
    setCheckoutPhases((prev) => ({ ...prev, [key]: 'PROCESSING' }));

    try {
      const res = await executePurchaseWithWallet({
        input: {
          productId: product.id || product.slug,
          idempotencyKey: generateIdempotencyKey(),
        },
      });

      if (signal.aborted) return;

      if (res.error || !res.data?.purchaseWithWallet) {
        throw new Error(
          formatStorefrontGraphQLError(
            res.error,
            'Studio Credits purchase failed.',
          ),
        );
      }

      setPurchasedIds((prev) => (prev.includes(key) ? prev : [...prev, key]));
      setCheckoutPhases((prev) => ({ ...prev, [key]: 'CONFIRMED' }));
      setWalletStatusMessage(
        `Acquired ${product.title} via Studio Credits (${formatUsdFromCents(
          res.data.purchaseWithWallet.wallet.balanceCents,
        )} remaining).`,
      );
      reexecuteWallet({ requestPolicy: 'network-only' });
    } catch (err) {
      if (!signal.aborted) {
        setCheckoutPhases((prev) => ({ ...prev, [key]: 'ERROR' }));
        setWalletErrorMessage(
          err instanceof Error ? err.message : 'Studio Credits purchase interrupted.',
        );
      }
    }
  };

  return (
    <section className="flex flex-col gap-8 w-full">
      {/* Header Bar */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-end gap-4">
        <div>
          <div className="mono text-xs text-accent-cyan tracking-wider font-semibold mb-2">
            02 / THE SOVEREIGN STORE &amp; KNOWLEDGE BASE
          </div>
          <h2 className="text-3xl sm:text-4xl font-extrabold tracking-tight mb-2 text-text-primary">
            The lab, distilled.
          </h2>
          <p className="text-text-secondary m-0 text-[1.05rem]">
            Turnkey production apps, foundational UI kits, and battle-tested architectural blueprints. Zero abstraction tax.
          </p>
        </div>

        <div className="flex flex-col items-start sm:items-end gap-1.5 shrink-0">
          <div className="flex flex-wrap items-center gap-3">
            {/* Induktr Studio Prepaid Credits HUD */}
            <div className="mono flex items-center gap-3 px-3.5 py-1.5 rounded-full bg-bg-surface border border-border-card text-xs">
              <span className="text-text-tertiary">STUDIO CREDITS:</span>
              <span className="font-extrabold text-accent-green">{balanceUsdFormatted}</span>
              <button
                type="button"
                aria-expanded={isTopUpOpen}
                aria-controls={topUpPanelId}
                onClick={() => setIsTopUpOpen((prev) => !prev)}
                className="px-2.5 py-1 rounded-full bg-accent-cyan/15 border border-accent-cyan/40 text-accent-cyan font-bold cursor-pointer hover:bg-accent-cyan/25 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-cyan"
              >
                Top Up Credits via Stripe
              </button>
            </div>

            <div className="mono flex items-center gap-2 px-3 py-1.5 rounded-full bg-sky-400/10 border border-sky-400/25 text-accent-cyan text-xs font-bold tracking-normal">
              <span className="w-1.5 h-1.5 rounded-full bg-accent-cyan shadow-[0_0_8px_var(--accent-cyan)]" />
              CATALOG: {rawProducts.length} ARTIFACTS VERIFIED
            </div>
          </div>
          <p className="mono text-[0.68rem] text-text-tertiary m-0">
            Non-transferable, non-withdrawable prepaid credits redeemable solely for Induktr Studio digital goods &amp; advisory.
          </p>
        </div>
      </div>

      {/* Collapsible Quick Top Up via Stripe Drawer */}
      {isTopUpOpen && (
        <div
          id={topUpPanelId}
          className="card-layer p-5 border border-accent-cyan/30 flex flex-col gap-4"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <div className="mono text-xs text-accent-cyan font-bold tracking-wider">
                INDUKTR STUDIO PREPAID CREDITS · STRIPE TOP-UP
              </div>
              <p className="text-text-secondary text-xs m-0 mt-1">
                Pre-fund your Studio Credits via Stripe Checkout for instant 1-click asset settlement. Non-transferable, non-withdrawable prepaid credits redeemable solely for Induktr Studio digital goods &amp; advisory.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {TOP_UP_PRESETS_USD.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  aria-disabled={isTopUpSubmitting}
                  onClick={() => {
                    if (!isTopUpSubmitting) {
                      void handleStripeTopUp(preset, `preset-${preset}`);
                    }
                  }}
                  className="mono px-3 py-1.5 rounded-md bg-bg-surface border border-border-card text-text-primary text-xs font-bold cursor-pointer hover:border-accent-cyan transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-cyan"
                >
                  {`+$${preset}`}
                </button>
              ))}
            </div>
          </div>

          <form
            onSubmit={handleCustomTopUpSubmit}
            noValidate
            className="flex flex-col sm:flex-row sm:items-end gap-3 border-t border-border-subtle pt-4"
          >
            <div className="flex flex-col gap-1 flex-1 max-w-xs">
              <label
                htmlFor={customTopUpInputId}
                className="mono text-xs font-bold text-text-secondary"
              >
                Custom USD Deposit ($5 – $10,000)
              </label>
              <input
                id={customTopUpInputId}
                name="topUpAmountUsd"
                type="text"
                inputMode="decimal"
                value={customTopUpAmount}
                onChange={(e) => {
                  setCustomTopUpAmount(e.target.value);
                  if (topUpInputError) {
                    setTopUpInputError(null);
                  }
                }}
                onBlur={() => {
                  setTopUpInputTouched(true);
                  const { error } = validateTopUpAmount(customTopUpAmount);
                  setTopUpInputError(error);
                }}
                aria-invalid={Boolean(topUpInputTouched && topUpInputError)}
                aria-describedby={`${customTopUpHintId}${topUpInputError ? ` ${customTopUpErrorId}` : ''}`}
                className="mono px-3 py-2 rounded-md bg-bg-surface border border-border-card text-text-primary text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-cyan"
              />
              <span id={customTopUpHintId} className="mono text-[0.68rem] text-text-tertiary">
                Settled via Stripe Checkout in USD.
              </span>
              {topUpInputTouched && topUpInputError && (
                <p id={customTopUpErrorId} role="alert" className="mono text-xs text-accent-danger m-0">
                  {topUpInputError}
                </p>
              )}
            </div>

            <button
              type="submit"
              aria-disabled={isTopUpSubmitting}
              className="mono px-4 py-2.5 rounded-md bg-accent-cyan-solid text-[#071018] font-extrabold text-xs cursor-pointer hover:brightness-110 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-cyan"
            >
              {isTopUpSubmitting ? 'Initializing Stripe...' : 'Deposit via Stripe ↗'}
            </button>
          </form>
        </div>
      )}

      {directCheckoutConfirmation && (
        <output
          aria-live="polite"
          className="mono text-xs px-4 py-3 rounded-md bg-green-500/10 border border-accent-green/40 text-accent-green flex flex-wrap items-center justify-between gap-3"
        >
          <span>✓ {directCheckoutConfirmation.message}</span>
          {directCheckoutConfirmation.downloadUrl && (
            <a
              href={directCheckoutConfirmation.downloadUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="px-3 py-1 rounded bg-accent-green/20 border border-accent-green/50 text-accent-green font-bold no-underline hover:bg-accent-green/30 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-green"
            >
              Download Artifact ⭳
            </a>
          )}
        </output>
      )}

      {walletStatusMessage && (
        <output
          aria-live="polite"
          className="block mono text-xs px-4 py-2.5 rounded-md bg-sky-500/10 border border-accent-cyan/30 text-accent-cyan"
        >
          {walletStatusMessage}
        </output>
      )}

      {walletErrorMessage && (
        <div
          role="alert"
          aria-live="assertive"
          className="mono text-xs px-4 py-2.5 rounded-md bg-red-500/10 border border-accent-danger/40 text-accent-danger"
        >
          ⚠ {walletErrorMessage}
        </div>
      )}

      {/* Reactive Category Filter Bar */}
      <fieldset className="flex flex-wrap items-center gap-2 border-0 border-b border-border-subtle p-0 pb-4 m-0">
        <legend className="sr-only">Product categories</legend>
        {CATEGORY_TABS.map((tab) => {
          const isActive = activeCategory === tab.id;
          const count = categoryCounts[tab.id];

          return (
            <button
              key={tab.id}
              type="button"
              aria-pressed={isActive}
              onClick={() => setActiveCategory(tab.id)}
              className={`mono relative text-xs font-bold px-3.5 py-2 rounded-lg cursor-pointer transition-colors flex items-center gap-2 border focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-cyan ${
                isActive
                  ? 'bg-accent-cyan/15 text-accent-cyan border-accent-cyan/40 border-b-2 border-b-accent-cyan shadow-[0_0_12px_rgba(38,181,244,0.15)]'
                  : 'bg-bg-surface text-text-secondary border-border-subtle hover:border-border-card hover:text-text-primary'
              }`}
            >
              <span>{tab.label}</span>
              <span
                className={`text-[0.68rem] px-1.5 py-0.5 rounded-full font-semibold transition-colors ${
                  isActive
                    ? 'bg-accent-cyan text-[#071018]'
                    : 'bg-bg-card text-text-tertiary'
                }`}
              >
                {count}
              </span>
            </button>
          );
        })}
      </fieldset>

      {/* Products Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {filteredProducts.map((product) => {
          const isApp = product.type === 'APPS_TEMPLATES';
          const isUiKit = product.type === 'UI_KITS' || product.slug.includes('ui-kit');
          const isService = product.type === 'SERVICES';

          let tierAccent = 'text-accent-purple';
          let borderGlow = 'border-border-card';
          if (isApp) {
            tierAccent = 'text-accent-cyan';
            borderGlow = 'border-sky-500/20';
          } else if (isUiKit) {
            tierAccent = 'text-accent-cyan';
            borderGlow = 'border-sky-500/20';
          } else if (isService) {
            tierAccent = 'text-accent-green';
            borderGlow = 'border-green-500/20';
          }

          const isPurchased =
            purchasedIds.includes(product.slug) ||
            purchasedIds.includes(product.id) ||
            checkoutPhases[product.slug] === 'CONFIRMED' ||
            checkoutPhases[product.id] === 'CONFIRMED';
          const isProcessing =
            checkoutPhases[product.slug] === 'PROCESSING' ||
            checkoutPhases[product.id] === 'PROCESSING';
          const isCheckoutError =
            checkoutPhases[product.slug] === 'ERROR' ||
            checkoutPhases[product.id] === 'ERROR';

          return (
            <div
              key={product.id || product.slug}
              className={`card-layer p-8 flex flex-col justify-between gap-6 transition-all hover:border-accent-cyan/40 ${borderGlow}`}
            >
              <div className="flex flex-col gap-3">
                <div className="flex justify-between items-start gap-4">
                  <span className={`mono text-xs ${tierAccent} tracking-wider font-bold`}>
                    {product.tier || 'TIER 01 / ARCHITECTURE ARTIFACT'}
                  </span>
                  <div className="flex items-baseline gap-1">
                    <span className="text-4xl font-extrabold leading-none text-text-primary">
                      ${product.priceUsd}
                    </span>
                    {isService && (
                      <span className="mono text-xs text-text-tertiary">/ SESSION</span>
                    )}
                  </div>
                </div>

                <h3 className="text-2xl sm:text-[1.85rem] font-extrabold tracking-tight my-1 text-text-primary">
                  {product.title}
                </h3>

                {/* Visual Technical Box */}
                <div className="bg-bg-surface border border-border-subtle rounded-xl p-5 flex flex-col gap-4">
                  <div className="flex justify-between items-center">
                    <span className={`mono text-xs ${tierAccent}`}>
                      {isApp && 'systems / turnkey / runtime'}
                      {isUiKit && 'shared / ui / primitives'}
                      {isService && 'consultation / live-profile'}
                      {!isApp && !isUiKit && !isService && 'architecture / runtime.md'}
                    </span>
                    <div className="flex items-center gap-2">
                      <span className="mono text-[0.65rem] text-accent-cyan border border-sky-400/30 px-1.5 py-0.5 rounded">
                        STANDARDS: FSD 2.1 + SSG
                      </span>
                      <span className="mono text-[0.65rem] text-text-tertiary border border-border-subtle px-1.5 py-0.5 rounded">
                        {product.badge || 'PROD READY'}
                      </span>
                    </div>
                  </div>

                  {isApp && (
                    <div className="grid grid-cols-3 gap-2">
                      <div className="mono py-2 px-1 rounded bg-bg-card border border-border-subtle text-center text-[0.68rem] text-text-secondary">
                        EDGE TTFB &lt;15ms
                      </div>
                      <div className="mono py-2 px-1 rounded bg-sky-500/12 border border-sky-400/30 shadow-[0_0_10px_rgba(38,181,244,0.18)] text-center text-[0.68rem] font-bold text-accent-cyan">
                        LCP 0.35s
                      </div>
                      <div className="mono py-2 px-1 rounded bg-bg-card border border-border-subtle text-center text-[0.68rem] text-text-secondary">
                        POSTGRES NEON
                      </div>
                    </div>
                  )}

                  {isUiKit && (
                    <div className="flex items-center gap-3">
                      <button
                        type="button"
                        className="px-4 py-2 rounded bg-accent-cyan-solid text-[#071018] font-bold text-xs border-0 cursor-pointer"
                      >
                        Deploy ↗
                      </button>
                      <span className="mono inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-green-500/10 text-accent-green text-[0.72rem] font-semibold">
                        <span className="w-1.5 h-1.5 rounded-full bg-accent-green" />
                        200 OK
                      </span>

                      {/* Color Swatches */}
                      <div className="flex gap-1.5 ml-auto">
                        <span className="w-4 h-4 rounded bg-accent-cyan" />
                        <span className="w-4 h-4 rounded bg-accent-purple" />
                        <span className="w-4 h-4 rounded bg-accent-green" />
                      </div>
                    </div>
                  )}

                  {isService && (
                    <div className="grid grid-cols-3 gap-2">
                      <div className="mono py-2 px-1 rounded bg-bg-card border border-border-subtle text-center text-[0.68rem] text-text-secondary">
                        01. PROFILING
                      </div>
                      <div className="mono py-2 px-1 rounded bg-green-500/12 border border-accent-green shadow-[0_0_10px_rgba(74,222,128,0.2)] text-center text-[0.68rem] font-bold text-accent-green">
                        02. TRACING
                      </div>
                      <div className="mono py-2 px-1 rounded bg-bg-card border border-border-subtle text-center text-[0.68rem] text-text-secondary">
                        03. ROADMAP
                      </div>
                    </div>
                  )}

                  {!isApp && !isUiKit && !isService && (
                    <div className="grid grid-cols-3 gap-2">
                      <div className="mono py-2 px-1 rounded bg-bg-card border border-border-subtle text-center text-[0.68rem] text-text-secondary">
                        CALL STACK
                      </div>
                      <div className="mono py-2 px-1 rounded bg-purple-500/12 border border-accent-purple shadow-[0_0_10px_rgba(192,132,252,0.25)] text-center text-[0.68rem] font-bold text-accent-purple">
                        μ TASKS
                      </div>
                      <div className="mono py-2 px-1 rounded bg-bg-card border border-border-subtle text-center text-[0.68rem] text-text-secondary">
                        RENDER
                      </div>
                    </div>
                  )}

                  <div className="mono text-[0.68rem] text-text-tertiary flex flex-wrap gap-2 items-center">
                    {product.version && <span>{product.version}</span>}
                    {product.fileSize && <span>• {product.fileSize}</span>}
                    {product.features && (
                      <span className="text-text-secondary">
                        • {product.features.slice(0, 3).join(' / ')}
                      </span>
                    )}
                  </div>
                </div>

                <p className="text-text-secondary text-[0.95rem] leading-relaxed m-0 whitespace-pre-line">
                  {product.description}
                </p>
              </div>

              {/* Action Buttons with Transparent Payment Gateway Handshake Feedback */}
              <div className="flex flex-col gap-3">
                {isProcessing ? (
                  <button
                    type="button"
                    aria-disabled="true"
                    aria-label="Payment authorization in progress"
                    onClick={(e) => e.preventDefault()}
                    className="mono flex items-center justify-center gap-2 p-3.5 rounded-md bg-sky-500/15 border border-accent-cyan text-accent-cyan font-bold text-sm cursor-wait motion-safe:animate-pulse focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-cyan"
                  >
                    <span className="w-2 h-2 rounded-full bg-accent-cyan motion-safe:animate-ping" />
                    Authorizing Gateway Handshake...
                  </button>
                ) : isPurchased ? (
                  <button
                    type="button"
                    aria-disabled={Boolean(downloadingSlugs[product.slug])}
                    onClick={() => handleDownload(product)}
                    className="mono flex items-center justify-center gap-2 p-3.5 rounded-md bg-green-500/15 border border-accent-green text-accent-green font-extrabold text-sm cursor-pointer hover:bg-green-500/25 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-green"
                  >
                    {downloadingSlugs[product.slug]
                      ? 'Generating Presigned Link...'
                      : isService
                      ? '✓ RESERVED • Telemetry Dispatched'
                      : '✓ PAID & VERIFIED • Download ⭳'}
                  </button>
                ) : isCheckoutError ? (
                  <div className="flex flex-col gap-2" role="alert">
                    <button
                      type="button"
                      onClick={() => {
                        const lastMethod = lastMethodsRef.current.get(product.slug) ?? 'card';
                        if (lastMethod === 'card' && !onCheckout) {
                          void handleDirectStripeCheckout(product);
                        } else {
                          handlePurchase(product.slug, lastMethod);
                        }
                      }}
                      className="mono flex items-center justify-center gap-2 p-3.5 rounded-md bg-red-500/15 border border-accent-danger text-accent-danger font-bold text-sm cursor-pointer hover:bg-red-500/25 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-danger"
                    >
                      ⚠ Gateway Handshake Interrupted • Retry ↺
                    </button>
                  </div>
                ) : (
                  <div className="flex flex-col gap-2.5">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <button
                        type="button"
                        onClick={() => handlePurchase(product.slug, 'telegram')}
                        className="mono flex items-center justify-center gap-2 p-3.5 rounded-md bg-accent-cyan-solid text-[#071018] font-extrabold border-0 text-sm cursor-pointer shadow-[0_4px_14px_rgba(38,181,244,0.3)] hover:brightness-110 active:scale-[0.98] transition-all"
                      >
                        Telegram Checkout ✈
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          if (onCheckout) {
                            handlePurchase(product.slug, 'card');
                          } else {
                            void handleDirectStripeCheckout(product);
                          }
                        }}
                        className="mono flex items-center justify-center gap-2 p-3.5 rounded-md bg-bg-surface text-text-primary font-bold border border-border-card text-sm cursor-pointer hover:border-accent-cyan transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-cyan"
                      >
                        {isApp ? 'Buy & Customize ⚡' : isService ? 'Book Direct ⚡' : 'Pay with Card 💳'}
                      </button>
                    </div>

                    {(() => {
                      const priceCents = Math.round(product.priceUsd * 100);
                      const canPayWithWallet = balanceCents >= priceCents;
                      const deficitUsd = Math.max(5, Math.ceil((priceCents - balanceCents) / 100));

                      return canPayWithWallet ? (
                        <button
                          type="button"
                          onClick={() => void handleWalletPurchase(product)}
                          className="mono flex items-center justify-center gap-2 p-3 rounded-md bg-green-500/15 border border-accent-green/40 text-accent-green font-bold text-xs cursor-pointer hover:bg-green-500/25 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-green"
                        >
                          {`Pay with Store Credits (-$${product.priceUsd})`}
                        </button>
                      ) : (
                        <button
                          type="button"
                          aria-disabled={isTopUpSubmitting}
                          onClick={() => {
                            if (!isTopUpSubmitting) {
                              void handleStripeTopUp(deficitUsd, product.slug);
                            }
                          }}
                          className="mono flex items-center justify-center gap-2 p-3 rounded-md bg-bg-surface border border-accent-cyan/35 text-accent-cyan font-bold text-xs cursor-pointer hover:bg-sky-500/10 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-cyan"
                        >
                          {`Top Up +$${deficitUsd} via Stripe`}
                        </button>
                      );
                    })()}
                  </div>
                )}

                <div className="mono text-[0.68rem] text-text-tertiary tracking-wider">
                  {isApp && 'FULL SOURCE CODE / COMMERCIAL LICENSE / IMMEDIATE ACCESS'}
                  {isUiKit && 'FIGMA + REACT / COMMERCIAL LICENSE / LIFETIME UPDATES'}
                  {isService && 'PRIVATE VIDEO SESSION / CALENDAR SYNC / WRITTEN DELIVERABLE'}
                  {!isApp && !isUiKit && !isService && 'PDF + MARKDOWN / LIFETIME UPDATES / INSTANT ACCESS'}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
};
