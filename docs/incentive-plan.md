# Helix Payments FY2027 Sales Incentive Plan

Helix Payments is a fictional B2B payments company. This plan is the specification for the reference engine in `src/plan/`; every worked example below is produced by `npm run examples`.

## Purpose and scope

The plan pays Account Executives (AE) and Sales Managers (MGR) for new and renewal ARR closed from 1 Jan to 31 Dec 2027, with quarterly payouts on cumulative year-to-date results. Currency USD.

## Target incentive and measures

Each payee has an annual target incentive (TI), the amount earned at 100% on every measure.

| Role | Measure | Weight | Credited on | Curve |
| --- | --- | --- | --- | --- |
| AE | New ARR | 70% | Own new-business credits | New ARR curve |
| AE | Renewal ARR | 20% | Own renewal credits | Renewal curve |
| AE | MBO | 10% | Quarterly score | Linear, capped at 100% |
| MGR | Team New ARR | 80% | Direct reports' new-business credits | New ARR curve |
| MGR | MBO | 20% | Quarterly score | Linear, capped at 100% |

Component TI per quarter = annual TI × weight × 25% × eligibility fraction.

## Quotas

Annual quota is split 20% / 25% / 25% / 30% across Q1–Q4. Manager Team New ARR quota = 90% of the sum of direct reports' New ARR quotas.

**Proration:** eligibility fraction = active days in the quarter ÷ days in the quarter (hire and termination days count). Quarterly quota and component TI are both multiplied by it.

## Crediting rules

1. Credit = first-year ARR of closed-won deals, on the close date.
2. New-business deals credit New ARR; renewals credit Renewal ARR.
3. Split deals credit ARR × split %, rounded to the cent per line.
4. Managers are credited with every New ARR credit of their direct reports (a rollup, never added to AE totals).
5. New-business deals cancelled 90 days or fewer after close are reversed with a negative credit in the quarter of cancellation. Later cancellations and renewal cancellations are not clawed back.
6. Deals outside FY2027 earn nothing; clawbacks dated after 31 Dec 2027 belong to FY2028.

## Payout curves

New ARR (AE and MGR), earnings as % of component TI for attainment a:

| Attainment | Earnings |
| --- | --- |
| below 50% | 0 |
| 50% to 100% | a |
| 100% to 130% | 100% + 1.5 × (a − 100%) |
| above 130% | 145% + 2.0 × (a − 130%) |
| cap | 250% (reached at 182.5%) |

Renewal ARR: 0 below 80%, then equal to attainment, capped at 120%.

## MBO and SPIFF

**MBO:** score (0–100%) × the quarter's MBO component TI, paid each quarter, outside the YTD true-up.

**Q2 Fraud Shield SPIFF:** $500 per new-business deal closed 1 Apr–30 Jun 2027 that includes Fraud Shield with first-year ARR ≥ $20,000; max 5 per AE; paid to the largest split (first listed on a tie); not clawed back.

## Calculation and payment

For each quota measure: a = YTD credits ÷ YTD quota; YTD earned = curve(a) × YTD component TI.

Payout for the quarter = max(0, Σ YTD earned − paid on quota measures in prior quarters) + MBO + SPIFF.

- Negative balances are recovered from later quarters; anything still open after Q4 is forgiven.
- Zero YTD quota gives attainment 0.
- Credits rounded per split line; YTD earnings and payouts rounded half-up to the cent; attainment never rounded inside the calculation.
- Paid in the month after quarter close (April, July, October, January).

## Worked examples

Computed by the engine from `data/fy2027.json`. "Attainment" and "Curve" are for New ARR (Team New ARR for the manager); "YTD earned" includes Renewal ARR for AEs.

### High performer with accelerators and SPIFF: Noah Wright (P-1101, AE, NA)

Annual TI $62,000.00, New ARR quota $900,000.00, Renewal quota $350,000.00. New ARR is the first measure shown; Renewal ARR earnings are included in YTD earned.

| Quarter | Eligibility | YTD credit | YTD quota | Attainment | Curve | YTD earned | Paid before | Quota payout | MBO | SPIFF | Total payout |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Q1 | 100.0% | $265,700.00 | $180,000.00 | 147.6% | 180.2% | $23,274.11 | $0.00 | $23,274.11 | $1,550.00 | $0.00 | $24,824.11 |
| Q2 | 100.0% | $726,700.00 | $405,000.00 | 179.4% | 243.9% | $60,358.53 | $23,274.11 | $37,084.42 | $1,395.00 | $1,500.00 | $39,979.42 |
| Q3 | 100.0% | $1,208,950.00 | $630,000.00 | 191.9% | 250.0% | $92,535.00 | $60,358.53 | $32,176.47 | $1,550.00 | $0.00 | $33,726.47 |
| Q4 | 100.0% | $1,856,200.00 | $900,000.00 | 206.2% | 250.0% | $122,742.29 | $92,535.00 | $30,207.29 | $1,550.00 | $0.00 | $31,757.29 |

### Mid-quarter hire (proration): Samuel Nguyen (P-1104, AE, NA)

Annual TI $56,000.00, New ARR quota $1,000,000.00, Renewal quota $375,000.00. Hired 2027-03-15: Q1 quota and TI are scaled by the eligibility fraction.

| Quarter | Eligibility | YTD credit | YTD quota | Attainment | Curve | YTD earned | Paid before | Quota payout | MBO | SPIFF | Total payout |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Q1 | 18.9% | $28,500.00 | $37,777.78 | 75.4% | 75.4% | $2,031.17 | $0.00 | $2,031.17 | $264.44 | $0.00 | $2,295.61 |
| Q2 | 100.0% | $340,300.00 | $287,777.78 | 118.3% | 127.4% | $18,835.44 | $2,031.17 | $16,804.27 | $1,400.00 | $1,000.00 | $19,204.27 |
| Q3 | 100.0% | $492,200.00 | $537,777.78 | 91.5% | 91.5% | $26,987.76 | $18,835.44 | $8,152.32 | $1,260.00 | $0.00 | $9,412.32 |
| Q4 | 100.0% | $863,300.00 | $837,777.78 | 103.0% | 104.6% | $43,393.84 | $26,987.76 | $16,406.08 | $1,400.00 | $0.00 | $17,806.08 |

### Clawback: Elena Ramos (P-1139, AE, LATAM)

Annual TI $68,000.00, New ARR quota $800,000.00, Renewal quota $350,000.00. Deal D-27-01362 ($118,000.00) closed 2027-05-25 and was cancelled 2027-08-14; the reversal lands in the quarter of cancellation.

| Quarter | Eligibility | YTD credit | YTD quota | Attainment | Curve | YTD earned | Paid before | Quota payout | MBO | SPIFF | Total payout |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Q1 | 100.0% | $189,500.00 | $160,000.00 | 118.4% | 127.7% | $18,979.66 | $0.00 | $18,979.66 | $1,700.00 | $0.00 | $20,679.66 |
| Q2 | 100.0% | $563,750.00 | $360,000.00 | 156.6% | 198.2% | $54,704.25 | $18,979.66 | $35,724.59 | $1,190.00 | $1,000.00 | $37,914.59 |
| Q3 | 100.0% | $744,500.00 | $560,000.00 | 132.9% | 150.9% | $65,484.26 | $54,704.25 | $10,780.01 | $1,530.00 | $0.00 | $12,310.01 |
| Q4 | 100.0% | $1,112,000.00 | $800,000.00 | 139.0% | 163.0% | $93,908.00 | $65,484.26 | $28,423.74 | $1,360.00 | $0.00 | $29,783.74 |

### Sales manager (team rollup): Clara Mensah (P-1001, MGR, NA)

Annual TI $74,000.00, New ARR quota $5,850,000.00. Team New ARR quota = 90% of directs' quotas = $5,850,000.00.

| Quarter | Eligibility | YTD credit | YTD quota | Attainment | Curve | YTD earned | Paid before | Quota payout | MBO | SPIFF | Total payout |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Q1 | 100.0% | $1,153,550.00 | $1,170,000.00 | 98.6% | 98.6% | $14,591.91 | $0.00 | $14,591.91 | $2,960.00 | $0.00 | $17,551.91 |
| Q2 | 100.0% | $2,918,200.00 | $2,632,500.00 | 110.9% | 116.3% | $34,418.64 | $14,591.91 | $19,826.73 | $2,590.00 | $0.00 | $22,416.73 |
| Q3 | 100.0% | $4,627,200.00 | $4,095,000.00 | 113.0% | 119.5% | $53,055.56 | $34,418.64 | $18,636.92 | $2,590.00 | $0.00 | $21,226.92 |
| Q4 | 100.0% | $6,834,600.00 | $5,850,000.00 | 116.8% | 125.2% | $74,145.72 | $53,055.56 | $21,090.16 | $1,850.00 | $0.00 | $22,940.16 |

