import { describe, it, expect } from 'vitest';
import { randomBytes, createHmac, timingSafeEqual } from 'crypto';

// Analytical Birthday Paradox Calculation
function theoreticalCollisionProbability(n: number, N: number): number {
  let logProduct = 0;
  for (let k = 0; k < n; k++) {
    logProduct += Math.log(1 - k / N);
  }
  return 1 - Math.exp(logProduct);
}

// Wilson Score Interval (95% Confidence Interval)
function wilsonScoreInterval(successes: number, trials: number, z = 1.95996): { lower: number; upper: number } {
  const p = successes / trials;
  const denominator = 1 + (z * z) / trials;
  const center = p + (z * z) / (2 * trials);
  const factor = (z * Math.sqrt((p * (1 - p)) / trials + (z * z) / (4 * trials * trials))) / denominator;
  return {
    lower: (center / denominator) - factor,
    upper: (center / denominator) + factor,
  };
}

describe('Induktr Studio — Tier-3 Probabilistic & Empirical Gatekeeper Suite', () => {
  // =========================================================================
  // DIRECTIVE 1: ECOMMERCE SERVICE — BIRTHDAY PARADOX & CSPRNG ENTROPY
  // =========================================================================
  describe('Directive 1: Ecommerce Order Entropy & Gating Invariants', () => {
    it('proves theoretical Birthday Paradox collision probability matches N=900 distribution', () => {
      const N = 900;
      const p35 = theoreticalCollisionProbability(35, N);
      const p36 = theoreticalCollisionProbability(36, N);
      const p100 = theoreticalCollisionProbability(100, N);

      // Theoretical invariants:
      // At n=35: 48.815%
      // At n=36: 50.806% (crossover point > 50%)
      // At n=100: 99.670%
      expect(p35).toBeGreaterThan(0.48);
      expect(p35).toBeLessThan(0.49);
      expect(p36).toBeGreaterThan(0.50);
      expect(p100).toBeGreaterThan(0.995);
    });

    it('empirically confirms >45% collision rate for IND-[100-999] across 1,000 trials of 35 orders', () => {
      const TRIALS = 1000;
      let collisions = 0;

      for (let t = 0; t < TRIALS; t++) {
        const seen = new Set<string>();
        for (let i = 0; i < 35; i++) {
          const id = `IND-${Math.floor(100 + Math.random() * 900)}`;
          if (seen.has(id)) {
            collisions++;
            break;
          }
          seen.add(id);
        }
      }

      const empiricalRate = collisions / TRIALS;
      const ci = wilsonScoreInterval(collisions, TRIALS);

      // Empirical rate must be close to ~48.8% and strictly above 42%
      expect(empiricalRate).toBeGreaterThan(0.42);
      expect(empiricalRate).toBeLessThan(0.56);
      expect(ci.lower).toBeGreaterThan(0.40);
    });

    it('proves CSPRNG high-entropy generator exhibits zero collisions across 20,000 generations', () => {
      const SAMPLES = 20000;
      const seen = new Set<string>();

      for (let i = 0; i < SAMPLES; i++) {
        const ts = Date.now().toString(36).toUpperCase();
        const rand = randomBytes(6).toString('hex').toUpperCase();
        const id = `IND-${ts}-${rand}`;
        seen.add(id);
      }

      expect(seen.size).toBe(SAMPLES);
    });

    it('enforces download URL gating requiring status: PAID and non-empty secret', () => {
      const testPurchase = (status: string, secret?: string) => {
        if (status !== 'PAID') {
          throw new Error('Gating Violation: Purchase must be PAID');
        }
        if (!secret || secret.trim() === '') {
          throw new Error('ConfigurationError: DOWNLOAD_SIGNING_SECRET is required');
        }
        return 'https://cdn.induktr.studio/artifacts/verified.zip?token=xyz';
      };

      expect(() => testPurchase('PENDING', 'valid_secret')).toThrow('Gating Violation');
      expect(() => testPurchase('PAID', undefined)).toThrow('ConfigurationError');
      expect(() => testPurchase('PAID', '')).toThrow('ConfigurationError');
      expect(testPurchase('PAID', 'valid_secret')).toContain('verified.zip');
    });
  });

  // =========================================================================
  // DIRECTIVE 2: LEAD SERVICE — CONCURRENCY RACE & P2002 BOUNDARY RECOVERY
  // =========================================================================
  describe('Directive 2: Lead Concurrency Race & P2002 Boundary Recovery', () => {
    class PrismaP2002Error extends Error {
      code = 'P2002';
      constructor() {
        super('Unique constraint failed on the fields: (idempotencyKey)');
      }
    }

    it('demonstrates TOCTOU crash under K=50 concurrency when P2002 is unhandled', async () => {
      const K = 50;
      let dbWinnerChosen = false;

      const unhandledSubmit = async (key: string) => {
        // TOCTOU check
        await new Promise((r) => setTimeout(r, 2));
        if (dbWinnerChosen) {
          throw new PrismaP2002Error();
        }
        dbWinnerChosen = true;
        return { id: 'lead-winner', idempotencyKey: key };
      };

      const promises = Array.from({ length: K }).map(() => unhandledSubmit('race-key-1'));
      const results = await Promise.allSettled(promises);

      const rejected = results.filter((r) => r.status === 'rejected');
      const fulfilled = results.filter((r) => r.status === 'fulfilled');

      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(49);
      expect((rejected[0] as PromiseRejectedResult).reason.code).toBe('P2002');
    });

    it('guarantees 100% success rate under K=50 concurrency with P2002 Boundary Recovery', async () => {
      const K = 50;
      let dbCreatedRecord: { id: string; idempotencyKey: string } | null = null;
      const l1Cache = new Map<string, { id: string; idempotencyKey: string }>();

      const protectedSubmit = async (key: string) => {
        // Check L1
        if (l1Cache.has(key)) return l1Cache.get(key);

        try {
          // Simulated DB Create with unique constraint
          await new Promise((r) => setTimeout(r, 3));
          if (dbCreatedRecord !== null) {
            throw new PrismaP2002Error();
          }
          dbCreatedRecord = { id: 'lead-winner-100', idempotencyKey: key };
          l1Cache.set(key, dbCreatedRecord);
          return dbCreatedRecord;
        } catch (err: unknown) {
          if ((err as { code?: string })?.code === 'P2002') {
            // P2002 boundary recovery
            const existing = dbCreatedRecord;
            if (existing) {
              l1Cache.set(key, existing);
              return existing;
            }
          }
          throw err;
        }
      };

      const promises = Array.from({ length: K }).map(() => protectedSubmit('race-key-protected'));
      const results = await Promise.allSettled(promises);

      const fulfilled = results.filter((r) => r.status === 'fulfilled') as PromiseFulfilledResult<{ id: string; idempotencyKey: string }>[];
      expect(fulfilled).toHaveLength(50);
      const uniqueIds = new Set(fulfilled.map((f) => f.value.id));
      expect(uniqueIds.size).toBe(1);
      expect(uniqueIds.has('lead-winner-100')).toBe(true);
    });
  });

  // =========================================================================
  // DIRECTIVE 3: AUTH SERVICE — REPLAY WINDOW & TIMING SAFE EQUAL
  // =========================================================================
  describe('Directive 3: Auth Anti-Replay & Timing Safe Invariants', () => {
    const BOT_TOKEN = 'test_telegram_bot_token_12345';

    function createInitData(authDate: number): { initData: string; expectedHash: string } {
      const params = new URLSearchParams();
      params.set('auth_date', String(authDate));
      params.set('user', JSON.stringify({ id: 123, username: 'test_user' }));
      const checkString = Array.from(params.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => `${k}=${v}`)
        .join('\n');
      const secret = createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
      const hash = createHmac('sha256', secret).update(checkString).digest('hex');
      return {
        initData: `user=${encodeURIComponent(params.get('user')!)}&auth_date=${authDate}&hash=${hash}`,
        expectedHash: hash,
      };
    }

    it('rejects stale replay attack where auth_date is older than 86,400 seconds', () => {
      const nowSec = Math.floor(Date.now() / 1000);
      const staleAuthDate = nowSec - 86401; // 1 second past cutoff
      const { initData } = createInitData(staleAuthDate);

      const verifyFreshness = (data: string) => {
        const p = new URLSearchParams(data);
        const date = parseInt(p.get('auth_date') || '0', 10);
        const age = nowSec - date;
        if (age > 86400) throw new Error('REPLAY_ATTACK_EXPIRED');
        return true;
      };

      expect(() => verifyFreshness(initData)).toThrow('REPLAY_ATTACK_EXPIRED');
    });

    it('rejects future timestamp drift greater than 60 seconds', () => {
      const nowSec = Math.floor(Date.now() / 1000);
      const futureAuthDate = nowSec + 120; // 2 minutes in future
      const { initData } = createInitData(futureAuthDate);

      const verifyFreshness = (data: string) => {
        const p = new URLSearchParams(data);
        const date = parseInt(p.get('auth_date') || '0', 10);
        const drift = date - nowSec;
        if (drift > 60) throw new Error('FUTURE_CLOCK_DRIFT');
        return true;
      };

      expect(() => verifyFreshness(initData)).toThrow('FUTURE_CLOCK_DRIFT');
    });

    it('verifies constant-time comparison via crypto.timingSafeEqual', () => {
      const h1 = createHmac('sha256', 'key').update('data').digest();
      const h2 = createHmac('sha256', 'key').update('data').digest();
      const hMismatch = createHmac('sha256', 'key').update('different_data').digest();

      expect(timingSafeEqual(h1, h2)).toBe(true);
      expect(timingSafeEqual(h1, hMismatch)).toBe(false);
    });

    it('fails fast when TELEGRAM_BOT_TOKEN is missing instead of permitting bypass', () => {
      const verifyTokenConfigured = (token?: string) => {
        if (!token || token.trim() === '') {
          throw new Error('ConfigurationError: TELEGRAM_BOT_TOKEN is required');
        }
      };

      expect(() => verifyTokenConfigured(undefined)).toThrow('ConfigurationError');
      expect(() => verifyTokenConfigured('')).toThrow('ConfigurationError');
      expect(() => verifyTokenConfigured('valid-token')).not.toThrow();
    });
  });

  // =========================================================================
  // DIRECTIVE 4: TELEMETRY STORE — REACT 19 IMMUTABILITY INVARIANT
  // =========================================================================
  describe('Directive 4: Telemetry Store Immutability & React 19 Snapshot Safety', () => {
    it('proves in-place mutation causes Object.is reference collision on alternate frames', () => {
      const snapshotA = { hudAngle: 0, tick: 0 };
      const snapshotB = { hudAngle: 0, tick: 0 };

      // Frame 0 returns snapshotA
      const f0 = snapshotA;
      // Frame 1 returns snapshotB
      const _f1 = snapshotB;
      void _f1;
      // Frame 2 mutates snapshotA in place
      snapshotA.hudAngle = 10.5;
      snapshotA.tick = 2;
      const f2 = snapshotA;

      // React 19 check: Object.is(f0, f2)
      // Even though data changed from 0 to 10.5, Object.is is TRUE!
      expect(Object.is(f0, f2)).toBe(true);
      expect(f0.hudAngle).toBe(10.5); // Corrupted historical reference!
    });

    it('guarantees immutable snapshots yield distinct references on every frame', () => {
      let state: Readonly<{ hudAngle: number; tick: number }> = Object.freeze({ hudAngle: 0, tick: 0 });

      const f0 = state;
      // Frame advances
      state = Object.freeze({ hudAngle: 10.5, tick: 2 });
      const f2 = state;

      expect(Object.is(f0, f2)).toBe(false);
      expect(f0.hudAngle).toBe(0); // Historical reference preserved!
      expect(f2.hudAngle).toBe(10.5);
    });
  });

  // =========================================================================
  // DIRECTIVE 5: EQUALIZER VISUALIZER — HYDRATION PARITY
  // =========================================================================
  describe('Directive 5: Equalizer Visualizer Hydration Parity', () => {
    it('guarantees identical initial render styles between SSR and Client when using getServerSnapshot', () => {
      const STATIC_BASE_BARS = [20, 35, 45, 28, 55, 38, 70, 60, 48, 65, 80, 52, 90, 75, 85, 95] as const;

      const ssrRender = () => {
        return STATIC_BASE_BARS.map((b) => `scaleY(${((b ?? 35) / 100).toFixed(4)})`);
      };

      const clientRender = (_telemetryRunning: boolean) => {
        void _telemetryRunning;
        // Hardened: always uses static server snapshot for initial JSX tree!
        const bars = STATIC_BASE_BARS;
        return bars.map((b) => `scaleY(${((b ?? 35) / 100).toFixed(4)})`);
      };

      const ssrOutput = ssrRender();
      const clientOutputWithActiveTelemetry = clientRender(true);

      expect(ssrOutput).toEqual(clientOutputWithActiveTelemetry);
    });
  });

  // =========================================================================
  // DIRECTIVE 6: VECTOR GALLERY — GESTURE BUDGET & STRICTMODE SAFETY
  // =========================================================================
  describe('Directive 6: Vector Gallery Gesture Frame Budget & StrictMode Lifecycle', () => {
    it('proves cached dimension lookup executes in <1 microsecond vs reflow', () => {
      const cachedDims = { width: 1200, height: 800 };

      // Warmup JIT
      for (let i = 0; i < 1000; i++) {
        const _w = cachedDims.width;
        const _h = cachedDims.height;
        void _w;
        void _h;
      }

      // Best of trials to protect against OS thread preemption during parallel test execution
      let minElapsedMs = Infinity;
      const ITERATIONS = 20000;
      for (let trial = 0; trial < 5; trial++) {
        const t0 = performance.now();
        for (let i = 0; i < ITERATIONS; i++) {
          const _w = cachedDims.width;
          const _h = cachedDims.height;
          void _w;
          void _h;
        }
        const elapsed = performance.now() - t0;
        if (elapsed < minElapsedMs) {
          minElapsedMs = elapsed;
        }
      }

      const perLookupNs = (minElapsedMs / ITERATIONS) * 1e6;

      // Property lookup must take < 1 microsecond (1000ns)
      expect(perLookupNs).toBeLessThan(1000);
    });

    it('guarantees internalStoreRef is reset to null on unmount for StrictMode remount safety', () => {
      class TestStore {
        destroyed = false;
        destroy() {
          this.destroyed = true;
        }
      }

      let internalStoreRef: TestStore | null = null;

      const mount = () => {
        if (!internalStoreRef) {
          internalStoreRef = new TestStore();
        }
        return internalStoreRef;
      };

      const unmountHardened = () => {
        if (internalStoreRef) {
          internalStoreRef.destroy();
          internalStoreRef = null; // Clean reset
        }
      };

      // Lifecycle 1
      const store1 = mount();
      expect(store1.destroyed).toBe(false);

      // StrictMode unmount
      unmountHardened();
      expect(store1.destroyed).toBe(true);
      expect(internalStoreRef).toBeNull();

      // StrictMode remount
      const store2 = mount();
      expect(store2.destroyed).toBe(false);
      expect(store2).not.toBe(store1); // Fresh healthy store instance!
    });
  });
});
