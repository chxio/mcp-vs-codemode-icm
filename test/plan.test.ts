import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { newArrCurve, renewalCurve } from '../src/plan/curves.ts';
import { allCredits, calculate, dealCredits, primaryPayee, resultFor, spiffAwards } from '../src/plan/engine.ts';
import { round2 } from '../src/plan/money.ts';
import { eligibility, quarterOf } from '../src/plan/periods.ts';
import { dataset, deal, payee } from './fixtures.ts';

const close = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} ≉ ${b}`);

describe('curves', () => {
  it('New ARR curve: threshold, linear, accelerators, cap', () => {
    assert.equal(newArrCurve(0.4999), 0);
    close(newArrCurve(0.5), 0.5);
    close(newArrCurve(1.0), 1.0);
    close(newArrCurve(1.2), 1.3); // 1 + 1.5 × 0.2
    close(newArrCurve(1.3), 1.45);
    close(newArrCurve(1.5), 1.85); // 1.45 + 2 × 0.2
    close(newArrCurve(1.825), 2.5);
    assert.equal(newArrCurve(3), 2.5);
    assert.equal(newArrCurve(Number.NaN), 0);
  });

  it('Renewal curve: 80% threshold, 1:1, capped at 120%', () => {
    assert.equal(renewalCurve(0.79), 0);
    close(renewalCurve(0.8), 0.8);
    close(renewalCurve(1.1), 1.1);
    assert.equal(renewalCurve(1.6), 1.2);
  });
});

describe('periods and money', () => {
  it('quarterOf respects the plan year', () => {
    assert.equal(quarterOf('2027-03-31'), 'Q1');
    assert.equal(quarterOf('2027-04-01'), 'Q2');
    assert.equal(quarterOf('2027-12-31'), 'Q4');
    assert.equal(quarterOf('2026-12-31'), null);
    assert.equal(quarterOf('2028-01-01'), null);
  });

  it('eligibility counts hire and termination days inclusively', () => {
    assert.equal(eligibility('2025-01-01', null, 'Q1'), 1);
    close(eligibility('2027-03-15', null, 'Q1'), 17 / 90); // 15..31 March
    assert.equal(eligibility('2027-09-01', null, 'Q2'), 0);
    close(eligibility('2025-01-01', '2027-06-30', 'Q2'), 1);
    assert.equal(eligibility('2025-01-01', '2027-06-30', 'Q3'), 0);
    close(eligibility('2027-02-01', '2027-02-01', 'Q1'), 1 / 90);
  });

  it('round2 rounds half away from zero, robust to float error', () => {
    assert.equal(round2(1.005), 1.01);
    assert.equal(round2(2.675), 2.68);
    assert.equal(round2(-1.005), -1.01);
    assert.equal(round2(-0.001), 0);
    assert.ok(Object.is(round2(-0.001), 0));
  });
});

describe('crediting', () => {
  it('splits credit by percentage, rounded per line', () => {
    const d = deal({ close_date: '2027-05-10', arr: 33_333, splits: [{ payee_id: 'A', pct: 70 }, { payee_id: 'B', pct: 30 }] });
    const lines = dealCredits(d);
    assert.deepEqual(lines.map((l) => [l.payee_id, l.amount, l.quarter]), [['A', 23_333.1, 'Q2'], ['B', 9_999.9, 'Q2']]);
  });

  it('claws back a new deal cancelled within 90 days, in the quarter of cancellation', () => {
    const d = deal({ close_date: '2027-03-20', arr: 50_000, status: 'cancelled', cancel_date: '2027-06-18', splits: [{ payee_id: 'A', pct: 100 }] });
    const lines = dealCredits(d);
    assert.deepEqual(lines.map((l) => [l.kind, l.amount, l.quarter]), [['booking', 50_000, 'Q1'], ['clawback', -50_000, 'Q2']]);
  });

  it('does not claw back after 90 days, or renewals', () => {
    const late = deal({ close_date: '2027-03-20', arr: 50_000, status: 'cancelled', cancel_date: '2027-06-19', splits: [{ payee_id: 'A', pct: 100 }] });
    assert.equal(dealCredits(late).length, 1);
    const ren = deal({ type: 'renewal', close_date: '2027-03-20', arr: 50_000, status: 'cancelled', cancel_date: '2027-04-01', splits: [{ payee_id: 'A', pct: 100 }] });
    assert.equal(dealCredits(ren).length, 1);
  });

  it('ignores deals closed outside the plan year and clawbacks dated after it', () => {
    assert.equal(dealCredits(deal({ close_date: '2026-12-31', arr: 1, splits: [{ payee_id: 'A', pct: 100 }] })).length, 0);
    const cross = deal({ close_date: '2027-11-15', arr: 10_000, status: 'cancelled', cancel_date: '2028-01-10', splits: [{ payee_id: 'A', pct: 100 }] });
    assert.deepEqual(dealCredits(cross).map((l) => l.kind), ['booking']);
  });

  it('rolls AE New ARR (bookings and clawbacks) up to the manager, never renewals', () => {
    const ds = dataset({
      payees: [payee({ id: 'M', role: 'MGR' }), payee({ id: 'A', manager_id: 'M' })],
      deals: [
        deal({ close_date: '2027-02-01', arr: 10_000, splits: [{ payee_id: 'A', pct: 100 }] }),
        deal({ type: 'renewal', close_date: '2027-02-01', arr: 7_000, splits: [{ payee_id: 'A', pct: 100 }] }),
        deal({ close_date: '2027-02-01', arr: 4_000, status: 'cancelled', cancel_date: '2027-02-20', splits: [{ payee_id: 'A', pct: 100 }] }),
      ],
    });
    const mgr = allCredits(ds).filter((l) => l.payee_id === 'M');
    assert.deepEqual(mgr.map((l) => [l.kind, l.amount]), [['rollup', 10_000], ['rollup', 4_000], ['rollup_clawback', -4_000]]);
  });
});

describe('SPIFF', () => {
  const ae = payee({ id: 'A' });
  const q2 = (i: number, over: Partial<Parameters<typeof deal>[0]> = {}) =>
    deal({ id: `S-${i}`, close_date: `2027-05-${String(10 + i).padStart(2, '0')}`, arr: 20_000, products: ['Payments Core', 'Fraud Shield'], splits: [{ payee_id: 'A', pct: 100 }], ...over });

  it('pays $500 per qualifying deal, at most 5 per AE, in close-date order', () => {
    const ds = dataset({ payees: [ae], deals: [1, 2, 3, 4, 5, 6, 7].map((i) => q2(i)) });
    const awards = spiffAwards(ds).get('A') ?? [];
    assert.deepEqual(awards.map((a) => a.deal_id), ['S-1', 'S-2', 'S-3', 'S-4', 'S-5']);
  });

  it('requires Q2, Fraud Shield, new business, ARR ≥ 20,000 (cancelled still counts)', () => {
    const ds = dataset({
      payees: [ae],
      deals: [
        q2(1, { arr: 19_999.99 }),
        q2(2, { products: ['Payments Core'] }),
        q2(3, { type: 'renewal' }),
        q2(4, { close_date: '2027-07-01' }),
        q2(5, { status: 'cancelled', cancel_date: '2027-06-01' }),
      ],
    });
    assert.deepEqual((spiffAwards(ds).get('A') ?? []).map((a) => a.deal_id), ['S-5']);
  });

  it('goes to the largest split, first listed on a tie', () => {
    assert.equal(primaryPayee(deal({ close_date: '2027-05-01', arr: 1, splits: [{ payee_id: 'A', pct: 40 }, { payee_id: 'B', pct: 60 }] })), 'B');
    assert.equal(primaryPayee(deal({ close_date: '2027-05-01', arr: 1, splits: [{ payee_id: 'A', pct: 50 }, { payee_id: 'B', pct: 50 }] })), 'A');
  });
});

describe('calculation', () => {
  it('computes a full year with cumulative true-up, MBO and SPIFF', () => {
    // Quota 1,000,000 → quarterly 200k / 250k / 250k / 300k. TI 60,000 → New ARR 10,500 / quarter.
    const a = payee({ id: 'A' });
    const ds = dataset({
      payees: [a],
      deals: [
        deal({ close_date: '2027-02-15', arr: 160_000, splits: [{ payee_id: 'A', pct: 100 }] }), // Q1: 80% attainment
        deal({ close_date: '2027-05-15', arr: 290_000, products: ['Fraud Shield'], splits: [{ payee_id: 'A', pct: 100 }] }), // YTD 450k/450k
      ],
      mbo_scores: [{ payee_id: 'A', quarter: 'Q1', score: 0.9 }, { payee_id: 'A', quarter: 'Q2', score: 1.4 }],
    });
    const calc = calculate(ds);
    const q1 = resultFor(calc, 'A', 'Q1');
    close(q1.measures[0]?.attainment ?? -1, 0.8);
    assert.equal(q1.measures[0]?.ytd_earned, 8_400); // 0.8 × 10,500
    assert.equal(q1.measures[1]?.ytd_earned, 0); // renewal below threshold
    assert.equal(q1.mbo.payout, 1_350); // 0.9 × 1,500
    assert.equal(q1.total_payout, 9_750);

    const q2 = resultFor(calc, 'A', 'Q2');
    close(q2.measures[0]?.attainment ?? -1, 1.0);
    assert.equal(q2.measures[0]?.ytd_earned, 21_000);
    assert.equal(q2.quota_payout, 12_600); // 21,000 − 8,400 already paid
    assert.equal(q2.mbo.payout, 1_500); // score capped at 100%
    assert.equal(q2.spiff.payout, 500);
    assert.equal(q2.total_payout, 14_600);
  });

  it('recovers a clawback-driven negative balance from later quarters', () => {
    const a = payee({ id: 'A', annual_quota_renewal_arr: 0 });
    const ds = dataset({
      payees: [a],
      deals: [
        deal({ close_date: '2027-03-01', arr: 200_000, status: 'cancelled', cancel_date: '2027-05-01', splits: [{ payee_id: 'A', pct: 100 }] }),
        deal({ close_date: '2027-08-01', arr: 600_000, splits: [{ payee_id: 'A', pct: 100 }] }),
      ],
    });
    const calc = calculate(ds);
    assert.equal(resultFor(calc, 'A', 'Q1').quota_payout, 10_500); // 100% of Q1
    const q2 = resultFor(calc, 'A', 'Q2');
    assert.equal(q2.quota_ytd_earned, 0); // clawed back: 0 / 450k
    assert.equal(q2.quota_payout, 0); // no negative payout
    const q3 = resultFor(calc, 'A', 'Q3');
    // YTD 600k / 700k = 85.71% → 0.857142… × 31,500 = 27,000; minus 10,500 paid = 16,500
    assert.equal(q3.quota_ytd_earned, 27_000);
    assert.equal(q3.quota_payout, 16_500);
  });

  it('prorates quota and TI for a mid-quarter hire so attainment is undistorted', () => {
    const a = payee({ id: 'A', hire_date: '2027-03-15', annual_quota_renewal_arr: 0 });
    const ds = dataset({ payees: [a], deals: [deal({ close_date: '2027-03-25', arr: 200_000 * (17 / 90), splits: [{ payee_id: 'A', pct: 100 }] })] });
    const q1 = resultFor(calculate(ds), 'A', 'Q1');
    close(q1.eligibility, 17 / 90);
    close(q1.measures[0]?.attainment ?? -1, 1, 1e-6);
    assert.equal(q1.measures[0]?.ytd_earned, round2(10_500 * (17 / 90)));
  });

  it('caps New ARR earnings at 250% of YTD component TI', () => {
    const a = payee({ id: 'A', annual_quota_renewal_arr: 0 });
    const ds = dataset({ payees: [a], deals: [deal({ close_date: '2027-01-10', arr: 1_000_000, splits: [{ payee_id: 'A', pct: 100 }] })] });
    const q1 = resultFor(calculate(ds), 'A', 'Q1');
    assert.equal(q1.measures[0]?.curve_pct, 2.5);
    assert.equal(q1.measures[0]?.ytd_earned, 26_250);
  });

  it('pays a manager on team rollup with a 0.8 weight and no SPIFF', () => {
    const m = payee({ id: 'M', role: 'MGR', plan_id: 'PLAN-MGR-FY27', annual_ti: 80_000, annual_quota_new_arr: 900_000, annual_quota_renewal_arr: 0 });
    const a = payee({ id: 'A', manager_id: 'M' });
    const ds = dataset({
      payees: [m, a],
      deals: [deal({ close_date: '2027-05-01', arr: 405_000, products: ['Fraud Shield'], splits: [{ payee_id: 'A', pct: 100 }] })],
      mbo_scores: [{ payee_id: 'M', quarter: 'Q2', score: 1 }],
    });
    const calc = calculate(ds);
    const q2 = resultFor(calc, 'M', 'Q2');
    close(q2.measures[0]?.attainment ?? -1, 1.0); // 405k / (180k + 225k)
    assert.equal(q2.measures[0]?.ytd_earned, 32_000); // 0.8 × 80,000 × 0.5
    assert.equal(q2.spiff.payout, 0);
    assert.equal(q2.mbo.payout, 4_000);
    assert.equal(q2.total_payout, 36_000);
  });
});
