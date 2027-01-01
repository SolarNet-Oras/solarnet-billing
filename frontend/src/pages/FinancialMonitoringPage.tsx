import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, ArrowRight, Banknote, BrainCircuit, ChartNoAxesCombined, CircleDollarSign, Download, Eye, FileText, Landmark, Loader2, Pencil, RefreshCw, ReceiptText, RotateCcw, ShieldAlert, ShieldCheck, Sparkles, Trash2, WalletCards, X } from 'lucide-react';
import { Link } from 'react-router-dom';
import { DashboardLayout } from '@/components/layout/DashboardLayout';
import { formatPHP } from '@/lib/currency';
import api from '@/services/api';
import { useAuth } from '@/hooks/useAuth';
import { useLiveDataRefresh } from '@/hooks/useLiveDataRefresh';

type WalletName = 'cash' | 'gcash' | 'paymongo' | 'bpi' | 'landbank' | 'check' | 'online';
type Wallet = {
  collections: number;
  cash_in: number;
  transfers_in: number;
  transfers_out: number;
  expenses: number;
  processing_fees: number;
  balance: number;
};
type DailyMetric = { date: string; billed: number; collections: number; cash_in: number; expenses: number; processing_fees: number; net_operating_movement: number };
type Allocation = { key: string; label: string; percent_of_planning_base: number; percent_of_collections: number; amount: number };
type AnomalyDetail = { id: string; resource_type?: 'invoice' | 'payment' | 'remittance'; record?: string | null; party?: string | null; account_number?: string | null; customer_id?: string | null; date?: string | null; status?: string | null; amount?: number | null; archived_at?: string | null; archive_reason?: string | null };
type Anomaly = { type: string; severity: 'review' | 'monitor'; message: string; amount_total?: number; customer?: { account_number?: string | null; full_name?: string | null }; payment_numbers?: string[]; invoice_numbers?: string[]; payment_count?: number; invoice_count?: number; remittance_count?: number; detail_count?: number; details?: AnomalyDetail[] };
type CollectorCashRow = {
  collector_id: string; collector_name: string; is_active: boolean;
  unremitted_payment_count: number; cash_on_hand: number; oldest_unremitted_date: string | null;
  awaiting_office_review: number; discrepancy_count: number; discrepancy_variance: number;
  period_cash_collected: number; period_cash_submitted: number; period_cash_liquidated: number; period_cash_verified: number;
  submission_progress_percent: number; verification_progress_percent: number;
};
type MonitoringData = {
  period: { month: string; start: string; end: string; timezone: string };
  flow: { billed: number; collections: number; cash_in: number; expenses: number; payment_processing_fees: number; net_collections_after_fees: number; net_operating_movement: number; collection_rate_percent: number | null; expense_ratio_percent: number | null };
  paymongo_settlements: { gross_amount: number; fee_amount: number; net_amount: number; confirmed_count: number; pending_count: number; overall: { gross_amount: number; fee_amount: number; net_amount: number; confirmed_count: number; tracking_started_at: string | null }; transactions: Array<{ payment_number: string | null; invoice_number: string | null; customer_name: string | null; account_number: string | null; payment_method: string | null; gross_amount: number; fee_amount: number; net_amount: number; paid_at: string | null }> };
  paymongo_account_position: { available: number | null; pending: number | null; live_balance: number | null; total_balance: number | null; next_payout_amount: number | null; next_payout_receive_at: string | null; currency: string; livemode: boolean | null; status: 'available' | 'unavailable'; message: string | null; refreshed_at: string };
  wallets: Record<WalletName, Wallet>;
  wallet_balance_as_of: string;
  daily_metrics: DailyMetric[];
  allocation_plan: { collection_base: number; planning_base: number; retained_operations: number; allocations: Allocation[]; note: string };
  accounts_receivable: { open_invoice_count: number; outstanding_balance: number; overdue_balance: number; available_advance_credit: number };
  remittances: {
    pending_count: number;
    pending_declared_amount: number;
    submitted_count: number;
    submitted_declared_amount: number;
    discrepancy_count: number;
    discrepancy_declared_amount: number;
    discrepancy_variance_amount: number;
  };
  collector_cash: { summary: { collector_count: number; cash_on_hand: number; awaiting_office_review: number; discrepancy_variance: number }; collectors: CollectorCashRow[] };
  study: { headline: string; findings: string[]; action_required: string };
  anomalies: { summary: { review_count: number; monitor_count: number; duplicate_payment_count: number; duplicate_invoice_count: number }; items: Anomaly[] };
  data_sources: string[];
  limitations: string[];
  generated_at: string;
};
type FinancialReport = {
  period: MonitoringData['period'] & { type: 'month' | 'quarter' | 'year'; label: string };
  payments: { cash_total: number; paymongo_gross: number; paymongo_fees: number; paymongo_net: number; other_collections: number; total_collected: number; rows: Array<{ channel: string; payment_number: string | null; invoice_number: string | null; customer_name: string | null; account_number: string | null; method: string | null; amount: number; fee: number; net: number; date: string | null; collector: string | null; remittance_status: string | null }> };
  expenses: { total: number; breakdown: Array<{ category: string; amount: number; count: number }>; wallet_breakdown: Array<{ wallet: string; amount: number; count: number }>; rows: Array<{ date: string | null; category: string; description: string; amount: number; payment_method: string | null; wallet: string | null; recorder: string | null; notes: string | null; reference: string | null }> };
  salaries: { released_total: number; rows: Array<{ employee: string; email: string | null; pay_date: string | null; status: string; gross_pay: number; deductions: number; net_pay: number; release_method: string | null; released_at: string | null; role_names: string[] }>; by_person: Array<{ person: string; role_group: 'employees' | 'administrators' | 'super_administrators'; role_names: string[]; amount: number; records: number }>; by_role_group: Array<{ role_group: 'employees' | 'administrators' | 'super_administrators'; amount: number; people: number }> };
  cash_advances: { total: number; rows: Array<{ date: string | null; description: string; amount: number; payment_method: string | null; recorder: string | null; notes: string | null }> };
  cash_out: { total: number; rows: Array<{ date: string | null; description: string; amount: number; payment_method: string | null; recorder: string | null; notes: string | null }> };
  paymongo_outflows: { total: number; external_expense_total: number; internal_transfer_total: number; rows: Array<{ id: string; date: string | null; category: string; description: string; transfer_purpose: string | null; amount: number; recipient: string | null; institution: string | null; reference: string | null; recorder: string | null; notes: string | null; classification: 'expense' | 'internal_transfer'; destination_wallet: string | null; can_classify: boolean; can_complete_internal_transfer: boolean }> };
  enabled_wallets: { bpi: boolean; landbank: boolean };
  profit: { revenue: number; operating_expenses: number; operating_profit: number; cash_movement_after_paymongo_outflows: number; status: 'profitable' | 'loss' | 'break_even' };
  birdseye: { headline: string; improvements: string[] };
  daily_metrics: DailyMetric[];
  generated_at: string;
};

const WALLET_DISPLAY: Array<{ key: WalletName; label: string; accent: string }> = [
  { key: 'cash', label: 'Cash', accent: 'text-emerald-600 dark:text-emerald-400' },
  { key: 'gcash', label: 'GCash + PayMongo', accent: 'text-violet-600 dark:text-violet-400' },
  { key: 'bpi', label: 'BPI', accent: 'text-blue-600 dark:text-blue-400' },
  { key: 'landbank', label: 'Landbank', accent: 'text-cyan-600 dark:text-cyan-400' },
  { key: 'check', label: 'Check Payment', accent: 'text-amber-600 dark:text-amber-400' },
];

const currentMonth = (): string => new Date().toISOString().slice(0, 7);

export default function FinancialMonitoringPage(): React.JSX.Element {
  const { user } = useAuth();
  const [month, setMonth] = useState(currentMonth());
  const [data, setData] = useState<MonitoringData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selectedAnomaly, setSelectedAnomaly] = useState<Anomaly | null>(null);
  const [report, setReport] = useState<FinancialReport | null>(null);
  const [reportPeriod, setReportPeriod] = useState<'month' | 'quarter' | 'year'>('month');
  const [reportLoading, setReportLoading] = useState(false);
  const [reportError, setReportError] = useState('');

  const load = useCallback(async (silent = false): Promise<void> => {
    if (!silent) {
      setLoading(true);
      setError('');
    }
    try {
      const response = await api.get('/financial-monitoring', { params: { month } });
      setData(response.data.data);
    } catch (requestError: any) {
      if (!silent) setError(requestError.response?.data?.message || 'Could not load financial monitoring.');
    } finally {
      if (!silent) setLoading(false);
    }
  }, [month]);

  useEffect(() => { void load(); }, [load]);
  useLiveDataRefresh(() => load(true), { enabled: !selectedAnomaly });

  const openReport = async (): Promise<void> => {
    setReportLoading(true);
    setReportError('');
    try {
      const response = await api.get('/financial-monitoring/report', { params: { month, period: reportPeriod } });
      setReport(response.data.data);
    } catch (requestError: any) {
      setReportError(requestError.response?.data?.message || 'Could not load the monthly financial report.');
    } finally {
      setReportLoading(false);
    }
  };

  const wallets = data?.wallets;
  const anomalies = data?.anomalies.items ?? [];
  const paymongoUsableBalance = data?.paymongo_account_position?.status === 'available'
    ? (data.paymongo_account_position.available ?? 0)
    : (wallets?.paymongo.balance ?? 0);
  const mergedGcashPaymongoAvailable = Math.max(0, wallets?.gcash.balance ?? 0) + paymongoUsableBalance;
  const totalWalletMovement = (wallets?.cash.balance ?? 0) + mergedGcashPaymongoAvailable + (wallets?.bpi.balance ?? 0) + (wallets?.landbank.balance ?? 0) + (wallets?.check.balance ?? 0);
  const refreshedAt = data?.generated_at ? new Date(data.generated_at).toLocaleString('en-PH') : null;
  const roleNames = [user?.role, ...(user?.roles ?? []).map((role) => typeof role === 'string' ? role : role.name)].filter(Boolean);
  const canReviewRemittances = roleNames.some((role) => ['super_admin', 'admin', 'cashier', 'office_admin'].includes(role as string));
  const isSuperAdmin = roleNames.includes('super_admin');
  const askFinanceAi = (): void => {
    window.dispatchEvent(new CustomEvent('solarnet:open-ai', {
      detail: { prompt: `Explain the verified Financial Monitoring study for ${month}. Use the finance tool, show Result, Data source, Calculation, Findings, Risk, Recommendation, and Action required. Do not change any financial record.` },
    }));
  };

  return (
    <DashboardLayout>
      <main className="mx-auto max-w-7xl space-y-5">
        <header className="flex flex-col gap-3 rounded-2xl border border-border bg-card p-4 sm:p-5 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <div className="flex items-center gap-2 text-foreground"><CircleDollarSign className="h-5 w-5 text-primary" /><h1 className="text-xl font-bold sm:text-2xl">Financial Monitoring</h1></div>
            <p className="mt-1 max-w-3xl text-sm text-muted-foreground">A concise, read-only operational flow from actual invoices, payments, remittances, advance credits, and Daily Operations.</p>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <label className="text-xs font-semibold text-muted-foreground">Month<input aria-label="Financial monitoring month" type="month" value={month} onChange={(event) => setMonth(event.target.value)} className="mt-1 block rounded-lg border border-input bg-background px-3 py-2 text-sm font-medium text-foreground [color-scheme:light] dark:[color-scheme:dark]" /></label>
            <label className="text-xs font-semibold text-muted-foreground">Report period<select aria-label="Financial report period" value={reportPeriod} onChange={(event) => setReportPeriod(event.target.value as 'month' | 'quarter' | 'year')} className="mt-1 block h-10 rounded-lg border border-input bg-background px-3 text-sm font-medium text-foreground"><option value="month">Monthly</option><option value="quarter">Quarterly</option><option value="year">Yearly</option></select></label>
            <button type="button" onClick={() => void openReport()} disabled={reportLoading} className="inline-flex h-10 items-center gap-2 rounded-lg border border-primary/30 bg-primary/10 px-3 text-sm font-semibold text-primary disabled:opacity-60"><FileText className="h-4 w-4" />{reportLoading ? 'Building…' : `${reportPeriod === 'month' ? 'Monthly' : reportPeriod === 'quarter' ? 'Quarterly' : 'Yearly'} report`}</button>
            <button type="button" onClick={() => void load()} disabled={loading} className="inline-flex h-10 items-center gap-2 rounded-lg bg-primary px-3 text-sm font-semibold text-primary-foreground disabled:opacity-60"><RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />Refresh</button>
          </div>
        </header>

        {error && <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300">{error}</p>}

        <section aria-live="polite" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <MetricCard icon={<ReceiptText className="h-4 w-4" />} label="Collections received" value={formatPHP(data?.flow.collections)} detail="Recognized company collections" />
          <MetricCard icon={<Banknote className="h-4 w-4" />} label="PayMongo net received" value={formatPHP(data?.paymongo_settlements.net_amount)} detail={`${formatPHP(data?.paymongo_settlements.fee_amount)} actual provider fees`} />
          <MetricCard icon={<WalletCards className="h-4 w-4" />} label="Net operating movement" value={formatPHP(data?.flow.net_operating_movement)} detail="Collections + cash in − expenses" positive={(data?.flow.net_operating_movement ?? 0) >= 0} />
          <MetricCard icon={<Landmark className="h-4 w-4" />} label="Outstanding receivables" value={formatPHP(data?.accounts_receivable.outstanding_balance)} detail={`${data?.accounts_receivable.open_invoice_count ?? 0} open invoice${(data?.accounts_receivable.open_invoice_count ?? 0) === 1 ? '' : 's'}`} />
        </section>

        <section className="rounded-2xl border border-border bg-card p-4 sm:p-5">
          <div className="flex flex-wrap items-start justify-between gap-3"><div><h2 className="font-semibold text-foreground">PayMongo settlement deductions</h2><p className="mt-1 text-sm text-muted-foreground">Actual provider-reported values only. Customer payments stay at their full gross amount; fees reduce operational cash, not invoice credit.</p></div><div className="text-right"><p className="text-lg font-bold text-foreground">Net {formatPHP(data?.paymongo_settlements.net_amount)}</p><p className="text-xs text-muted-foreground">{data?.paymongo_settlements.confirmed_count ?? 0} confirmed · {data?.paymongo_settlements.pending_count ?? 0} awaiting provider details</p></div></div>
          <div className="mt-4 grid gap-3 sm:grid-cols-3"><AllocationCard label="Gross customer payments" value={formatPHP(data?.paymongo_settlements.gross_amount)} detail="Full amount credited to invoices" /><AllocationCard label="PayMongo deductions" value={formatPHP(data?.paymongo_settlements.fee_amount)} detail="Actual transaction fees" accent="text-red-600 dark:text-red-400" /><AllocationCard label="Net settlement" value={formatPHP(data?.paymongo_settlements.net_amount)} detail="Gross less provider fee" accent="text-emerald-600 dark:text-emerald-400" /></div>
          <p className="mt-3 rounded-xl bg-muted px-3 py-2 text-xs text-muted-foreground">Overall since actual-fee tracking began: <b className="text-foreground">{formatPHP(data?.paymongo_settlements.overall.gross_amount)}</b> gross − <b className="text-red-600 dark:text-red-400">{formatPHP(data?.paymongo_settlements.overall.fee_amount)}</b> fees = <b className="text-emerald-600 dark:text-emerald-400">{formatPHP(data?.paymongo_settlements.overall.net_amount)}</b> net across {data?.paymongo_settlements.overall.confirmed_count ?? 0} confirmed transaction(s).</p>
          {!!data?.paymongo_settlements.transactions.length && <div className="mt-4 max-h-72 overflow-auto rounded-xl border border-border"><table className="w-full min-w-[720px] text-left text-xs"><thead className="sticky top-0 bg-muted text-muted-foreground"><tr><th className="p-2">Payment / customer</th><th className="p-2">Method</th><th className="p-2 text-right">Gross</th><th className="p-2 text-right">Fee</th><th className="p-2 text-right">Net</th></tr></thead><tbody>{data.paymongo_settlements.transactions.map((row, index) => <tr key={`${row.payment_number}-${index}`} className="border-t border-border"><td className="p-2"><b className="text-foreground">{row.payment_number ?? row.invoice_number}</b><br /><span className="text-muted-foreground">{row.customer_name} · {row.account_number}</span></td><td className="p-2 uppercase text-muted-foreground">{row.payment_method ?? 'PayMongo'}</td><td className="p-2 text-right text-foreground">{formatPHP(row.gross_amount)}</td><td className="p-2 text-right text-red-600 dark:text-red-400">−{formatPHP(row.fee_amount)}</td><td className="p-2 text-right font-semibold text-emerald-600 dark:text-emerald-400">{formatPHP(row.net_amount)}</td></tr>)}</tbody></table></div>}
        </section>

        <section className="rounded-xl border border-border bg-card p-2.5 sm:p-3">
          <div className="flex flex-wrap items-start justify-between gap-2"><div><div className="flex items-center gap-1.5"><ChartNoAxesCombined className="h-3.5 w-3.5 text-primary" /><h2 className="text-sm font-semibold text-foreground">Daily metrics graph</h2></div><p className="mt-0.5 text-xs text-muted-foreground">Collections, expenses, and net movement by day. Transfers are excluded.</p></div><div className="flex flex-wrap gap-x-2.5 gap-y-1 text-[11px] text-muted-foreground"><span><i className="mr-1 inline-block h-1.5 w-1.5 rounded-full bg-emerald-500" />Collections</span><span><i className="mr-1 inline-block h-1.5 w-1.5 rounded-full bg-amber-500" />Expenses</span><span><i className="mr-1 inline-block h-1.5 w-1.5 rounded-full bg-sky-500" />Net</span></div></div>
          <FinanceMetricsGraph metrics={data?.daily_metrics ?? []} />
          <div className="mt-2 grid gap-1 text-[11px] text-muted-foreground sm:grid-cols-2"><p>Collected-to-billed: <b className="text-foreground">{data?.flow.collection_rate_percent === null || data?.flow.collection_rate_percent === undefined ? '—' : `${data.flow.collection_rate_percent.toFixed(2)}%`}</b></p><p>Expense-to-collections: <b className="text-foreground">{data?.flow.expense_ratio_percent === null || data?.flow.expense_ratio_percent === undefined ? '—' : `${data.flow.expense_ratio_percent.toFixed(2)}%`}</b></p></div>
        </section>

        <section className="rounded-2xl border border-border bg-card p-4 sm:p-5">
          <div className="flex flex-wrap items-start justify-between gap-3"><div><h2 className="font-semibold text-foreground">Financial flow</h2><p className="mt-1 text-sm text-muted-foreground">Invoices are billed amounts. Only recorded payments are shown as collections.</p></div>{refreshedAt && <p className="text-xs text-muted-foreground">Updated {refreshedAt}</p>}</div>
          <div className="mt-4 grid gap-3 md:grid-cols-[1fr_auto_1fr_auto_1fr_auto_1fr] md:items-stretch">
            <FlowStep label="Invoiced" value={formatPHP(data?.flow.billed)} detail="Issued during selected month" />
            <FlowArrow />
            <FlowStep label="Collected" value={formatPHP(data?.flow.collections)} detail="Paid and recognized" accent="text-emerald-600 dark:text-emerald-400" />
            <FlowArrow />
            <FlowStep label="Cash in / expenses" value={`${formatPHP(data?.flow.cash_in)} / ${formatPHP(data?.flow.expenses)}`} detail="Non-billing operational entries" />
            <FlowArrow />
            <FlowStep label="Net movement" value={formatPHP(data?.flow.net_operating_movement)} detail="Transfers excluded" accent={(data?.flow.net_operating_movement ?? 0) < 0 ? 'text-red-600 dark:text-red-400' : 'text-primary'} />
          </div>
        </section>

        <section className="rounded-2xl border border-border bg-card p-4 sm:p-5">
          <div className="flex flex-wrap items-start justify-between gap-3"><div className="flex gap-2"><Banknote className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" /><div><h2 className="font-semibold text-foreground">Collector cash accountability</h2><p className="mt-1 max-w-3xl text-sm text-muted-foreground">Tracks every user assigned the Collector role. Expected cash on hand comes only from recorded cash payments that have no remittance yet; it does not include office collections or online payments.</p></div></div><span className="rounded-full bg-emerald-500/10 px-3 py-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-300">{data?.collector_cash?.summary.collector_count ?? 0} collector{(data?.collector_cash?.summary.collector_count ?? 0) === 1 ? '' : 's'}</span></div>
          <div className="mt-4 grid gap-3 sm:grid-cols-3"><AllocationCard label="Expected cash still on hand" value={formatPHP(data?.collector_cash?.summary.cash_on_hand)} detail="Cash payments not attached to any remittance" accent={(data?.collector_cash?.summary.cash_on_hand ?? 0) > 0 ? 'text-amber-700 dark:text-amber-300' : 'text-emerald-600 dark:text-emerald-400'} /><AllocationCard label="Submitted, awaiting office review" value={formatPHP(data?.collector_cash?.summary.awaiting_office_review)} detail="Already placed in a remittance; cashier validation is unfinished" /><AllocationCard label="Recorded discrepancy difference" value={formatPHP(data?.collector_cash?.summary.discrepancy_variance)} detail="Absolute difference between declared and received amounts" accent={(data?.collector_cash?.summary.discrepancy_variance ?? 0) > 0 ? 'text-red-600 dark:text-red-400' : 'text-foreground'} /></div>
          <div className="mt-4 grid gap-3 lg:grid-cols-2">{data?.collector_cash?.collectors.length ? data.collector_cash.collectors.map((collector) => <CollectorCashCard key={collector.collector_id} collector={collector} />) : <p className="rounded-xl border border-dashed border-border p-5 text-sm text-muted-foreground">No users with the Collector role were found.</p>}</div>
          <p className="mt-4 rounded-xl bg-muted px-3 py-2 text-xs leading-5 text-muted-foreground"><b className="text-foreground">Reading the flow:</b> Collected → submitted means the collector attached the payment to a remittance. Submitted → liquidated means office staff counted the cash. Verified means the remittance was accepted without a discrepancy. This monitor is read-only and never changes a payment or remittance.</p>
        </section>

        <section className="grid gap-4 xl:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)]">
          <article className="rounded-2xl border border-border bg-card p-4 sm:p-5"><div className="flex flex-wrap items-start justify-between gap-3"><div><div className="flex items-center gap-2"><Landmark className="h-4 w-4 text-primary" /><h2 className="font-semibold text-foreground">Collectibles allocation plan</h2></div><p className="mt-1 text-sm text-muted-foreground">Planning only. It does not reserve, transfer, approve, or lend funds.</p></div><p className="rounded-lg bg-primary/10 px-3 py-2 text-xs font-semibold text-primary">80% planning base</p></div>
            <div className="mt-4 grid gap-3 sm:grid-cols-2"><AllocationCard label="Planning base" value={formatPHP(data?.allocation_plan.planning_base)} detail={`80% of ${formatPHP(data?.allocation_plan.collection_base)}`} accent="text-primary" />{data?.allocation_plan.allocations.map((allocation) => <AllocationCard key={allocation.key} label={allocation.label} value={formatPHP(allocation.amount)} detail={`${allocation.percent_of_planning_base}% of plan · ${allocation.percent_of_collections}% of collections`} />)}<AllocationCard label="Operations retained" value={formatPHP(data?.allocation_plan.retained_operations)} detail="20% outside the allocation plan" /></div>
            <p className="mt-4 rounded-xl bg-muted px-3 py-2 text-xs text-muted-foreground">{data?.allocation_plan.note ?? 'Loading allocation policy…'}</p>
          </article>

          <article className="rounded-2xl border border-violet-200 bg-violet-50/50 p-4 sm:p-5 dark:border-violet-900/60 dark:bg-violet-950/20"><div className="flex flex-wrap items-start justify-between gap-3"><div className="flex gap-2"><BrainCircuit className="mt-0.5 h-5 w-5 shrink-0 text-violet-700 dark:text-violet-300" /><div><h2 className="font-semibold text-foreground">Finance study & AI interpreter</h2><p className="mt-1 text-sm text-muted-foreground">Deterministic study first; the AI only explains verified data.</p></div></div><button type="button" onClick={askFinanceAi} className="inline-flex items-center gap-2 rounded-lg bg-violet-700 px-3 py-2 text-sm font-semibold text-white hover:bg-violet-800 dark:bg-violet-500 dark:text-slate-950 dark:hover:bg-violet-400"><Sparkles className="h-4 w-4" />Ask Finance AI</button></div>
            <p className="mt-4 font-semibold text-foreground">{data?.study.headline ?? 'Loading finance study…'}</p><ul className="mt-3 list-disc space-y-2 pl-5 text-sm text-muted-foreground">{data?.study.findings.map((item) => <li key={item}>{item}</li>)}</ul><p className="mt-4 rounded-xl border border-violet-200 bg-background/80 px-3 py-2 text-xs text-muted-foreground dark:border-violet-900/60"><b className="text-foreground">Action required:</b> {data?.study.action_required ?? 'Loading…'}</p>
          </article>
        </section>

        <section className="rounded-2xl border border-border bg-card p-4 sm:p-5"><div className="flex flex-wrap items-start justify-between gap-3"><div className="flex gap-2"><ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" /><div><h2 className="font-semibold text-foreground">Detection anomalies</h2><p className="mt-1 text-sm text-muted-foreground">Read-only candidates from deterministic rules. Nothing is corrected automatically.</p></div></div><div className="flex flex-wrap gap-2 text-xs"><span className="rounded-full bg-amber-100 px-2 py-1 font-semibold text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">{data?.anomalies.summary.review_count ?? 0} to review</span><span className="rounded-full bg-sky-100 px-2 py-1 font-semibold text-sky-800 dark:bg-sky-950/60 dark:text-sky-300">{data?.anomalies.summary.monitor_count ?? 0} monitor</span><span className="rounded-full bg-muted px-2 py-1 font-semibold text-muted-foreground">Payments {data?.anomalies.summary.duplicate_payment_count ?? 0} · Invoices {data?.anomalies.summary.duplicate_invoice_count ?? 0}</span></div></div>
          <div className="mt-4 grid gap-3 md:grid-cols-2">{anomalies.length ? anomalies.map((item, index) => <AnomalyCard key={`${item.type}-${index}`} item={item} onView={() => setSelectedAnomaly(item)} />) : <p className="rounded-xl border border-dashed border-border p-4 text-sm text-muted-foreground">No review candidates were detected by the current duplicate-payment, duplicate-invoice, remittance, and overdue-receivable checks.</p>}</div>
        </section>

        {selectedAnomaly && <AnomalyDetailsDialog item={selectedAnomaly} canCorrect={isSuperAdmin} onClose={() => setSelectedAnomaly(null)} onChanged={() => { setSelectedAnomaly(null); void load(); }} />}
        {reportError && <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300">{reportError}</p>}
        {report && <FinancialReportDialog report={report} onClose={() => setReport(null)} onChanged={() => void openReport()} />}

        <section className="grid gap-4 lg:grid-cols-[minmax(0,1.5fr)_minmax(18rem,1fr)]">
          <article className="rounded-2xl border border-border bg-card p-4 sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-2"><div><h2 className="font-semibold text-foreground">Channel position</h2><p className="mt-1 text-sm text-muted-foreground">Running operational balances from all previous months through {data?.wallet_balance_as_of ?? 'today'}. The selected month does not limit these cards.</p></div><p className="text-sm font-semibold text-foreground">Overall available total {formatPHP(totalWalletMovement)}</p></div>
            <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {WALLET_DISPLAY.map(({ key, label, accent }) => {
                const base = wallets?.[key] ?? { collections: 0, processing_fees: 0, cash_in: 0, transfers_in: 0, transfers_out: 0, expenses: 0, balance: 0 };
                const availableBaseBalance = key === 'gcash' ? Math.max(0, base.balance) : base.balance;
                const provider = key === 'gcash' ? wallets?.paymongo : undefined;
                const wallet = provider ? {
                  collections: base.collections + provider.collections,
                  processing_fees: base.processing_fees + provider.processing_fees,
                  cash_in: base.cash_in + provider.cash_in,
                  transfers_in: base.transfers_in + provider.transfers_in,
                  transfers_out: base.transfers_out + provider.transfers_out,
                  expenses: base.expenses + provider.expenses,
                  balance: base.balance + provider.balance,
                } : base;
                const livePaymongoAvailable = data?.paymongo_account_position?.status === 'available' ? data.paymongo_account_position.available : null;
                const usableBalance = key === 'gcash' && livePaymongoAvailable !== null ? availableBaseBalance + livePaymongoAvailable : wallet.balance;
                return <article key={key} className="rounded-xl border border-border bg-background p-3"><p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{label}{key === 'gcash' ? ' available' : ''}</p><p className={`mt-1 text-xl font-bold ${accent}`}>{formatPHP(usableBalance)}</p>{key === 'gcash' && livePaymongoAvailable !== null && <p className="mt-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">Direct GCash + PayMongo available to cash out</p>}<dl className="mt-3 space-y-1 text-xs text-muted-foreground"><div className="flex justify-between gap-3"><dt>Collections</dt><dd>{formatPHP(wallet.collections)}</dd></div><div className="flex justify-between gap-3"><dt>Provider fees</dt><dd>−{formatPHP(wallet.processing_fees)}</dd></div><div className="flex justify-between gap-3"><dt>In / transfer in</dt><dd>{formatPHP(wallet.cash_in + wallet.transfers_in)}</dd></div><div className="flex justify-between gap-3"><dt>Expenses / transfer out</dt><dd>{formatPHP(wallet.expenses + wallet.transfers_out)}</dd></div></dl>{key === 'gcash' && <><div className="mt-3 grid grid-cols-2 gap-2 rounded-lg bg-muted p-2 text-[11px]"><div><span className="text-muted-foreground">Direct GCash available</span><p className="font-semibold text-foreground">{formatPHP(availableBaseBalance)}</p></div><div><span className="text-muted-foreground">PayMongo net ledger</span><p className="font-semibold text-foreground">{formatPHP(provider?.balance)}</p></div></div><PaymongoPosition position={data?.paymongo_account_position} /></>}</article>;
              })}
            </div>
          </article>

          <article className="rounded-2xl border border-border bg-card p-4 sm:p-5">
            <h2 className="font-semibold text-foreground">Controls requiring staff review</h2>
            <p className="mt-1 text-sm text-muted-foreground">These figures flag unfinished verification work. They do not automatically mean money is missing.</p>
            <div className="mt-4 space-y-3">
              <RemittanceReviewCard remittances={data?.remittances} canReview={canReviewRemittances} />
              <ReviewRow label="Overdue receivables" value={formatPHP(data?.accounts_receivable.overdue_balance)} detail="Remaining customer debt on open invoices whose due date has passed. This is money still collectible, not cash already received." warning={(data?.accounts_receivable.overdue_balance ?? 0) > 0} />
              <ReviewRow label="Available advance credit" value={formatPHP(data?.accounts_receivable.available_advance_credit)} detail="Customer money already recorded as unused credit and reserved for future invoices. It is not another unpaid balance." />
            </div>
          </article>
        </section>

        <section className="grid gap-4 lg:grid-cols-2">
          <article className="rounded-2xl border border-border bg-card p-4 sm:p-5"><div className="flex gap-2"><ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" /><div><h2 className="font-semibold text-foreground">Verified data sources</h2><ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-muted-foreground">{data?.data_sources.map((item) => <li key={item}>{item}</li>) ?? <li>Loading sources…</li>}</ul></div></div></article>
          <article className="rounded-2xl border border-amber-200 bg-amber-50/70 p-4 sm:p-5 dark:border-amber-900/60 dark:bg-amber-950/20"><div className="flex gap-2"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-400" /><div><h2 className="font-semibold text-foreground">Interpretation limits</h2><ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-muted-foreground">{data?.limitations.map((item) => <li key={item}>{item}</li>) ?? <li>Loading limits…</li>}</ul></div></div></article>
        </section>
      </main>
    </DashboardLayout>
  );
}

function PaymongoPosition({ position }: { position?: MonitoringData['paymongo_account_position'] }): React.JSX.Element {
  if (window.location.hostname.toLowerCase() === 'app.solarnetportal.com') return <></>;
  if (!position || position.status !== 'available') return <div className="mt-3 rounded-lg border border-dashed border-border p-2 text-[11px] text-muted-foreground"><b className="text-foreground">PayMongo wallet:</b> {position?.message ?? 'Loading live balance…'}</div>;
  const payoutDate = position.next_payout_receive_at ? new Date(position.next_payout_receive_at).toLocaleString('en-PH', { dateStyle: 'medium', timeStyle: 'short' }) : 'No scheduled payout returned';
  return <div className="mt-3 rounded-lg border border-violet-200 bg-violet-50/70 p-2.5 text-[11px] dark:border-violet-900/70 dark:bg-violet-950/20"><div className="flex items-center justify-between gap-2"><b className="text-violet-900 dark:text-violet-200">PayMongo wallet · {position.livemode ? 'LIVE' : 'TEST'}</b><span className="font-bold text-foreground">{formatPHP(position.live_balance ?? position.available)}</span></div><dl className="mt-2 space-y-1 text-muted-foreground"><div className="flex justify-between gap-2"><dt>Available now</dt><dd>{formatPHP(position.available)}</dd></div><div className="flex justify-between gap-2"><dt>Pending settlement</dt><dd>{formatPHP(position.pending)}</dd></div><div className="flex justify-between gap-2"><dt>Next payout</dt><dd className="font-semibold text-foreground">{position.next_payout_amount === null ? 'Not returned' : formatPHP(position.next_payout_amount)}</dd></div></dl><p className="mt-1.5 text-muted-foreground">Live wallet uses PayMongo's available balance exactly; pending settlement is displayed separately and is not added.</p><p className="mt-1.5 text-muted-foreground">Expected: {payoutDate}</p><a href="https://dashboard.paymongo.com/" target="_blank" rel="noreferrer" className="mt-2 inline-flex w-full items-center justify-center rounded-lg bg-violet-700 px-3 py-2 text-xs font-bold text-white hover:bg-violet-800">Open PayMongo securely</a><p className="mt-1.5 leading-4 text-muted-foreground">PayMongo validates the recipient and OTP. SolarNet records the cash-out only after a signed successful-transfer event.</p></div>;
}

function MetricCard({ icon, label, value, detail, positive }: { icon: React.ReactNode; label: string; value: string; detail: string; positive?: boolean }): React.JSX.Element {
  const valueClass = positive === undefined ? 'text-foreground' : positive ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400';
  return <article className="rounded-2xl border border-border bg-card p-4"><div className="flex items-center gap-2 text-muted-foreground">{icon}<p className="text-xs font-semibold uppercase tracking-wide">{label}</p></div><p className={`mt-2 text-2xl font-bold ${valueClass}`}>{value}</p><p className="mt-1 text-xs text-muted-foreground">{detail}</p></article>;
}

function FlowStep({ label, value, detail, accent = 'text-foreground' }: { label: string; value: string; detail: string; accent?: string }): React.JSX.Element {
  return <article className="rounded-xl border border-border bg-background p-3"><p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{label}</p><p className={`mt-1 text-lg font-bold ${accent}`}>{value}</p><p className="mt-1 text-xs text-muted-foreground">{detail}</p></article>;
}

function FlowArrow(): React.JSX.Element {
  return <div className="flex items-center justify-center text-muted-foreground"><ArrowRight className="h-4 w-4 rotate-90 md:rotate-0" /></div>;
}

function ReviewRow({ label, value, detail, warning = false }: { label: string; value: string; detail: string; warning?: boolean }): React.JSX.Element {
  return <div className="rounded-xl border border-border bg-background p-3"><div className="flex items-start justify-between gap-3"><div><p className="text-sm font-medium text-foreground">{label}</p><p className="mt-1 text-xs text-muted-foreground">{detail}</p></div><p className={`shrink-0 text-sm font-bold ${warning ? 'text-amber-700 dark:text-amber-400' : 'text-foreground'}`}>{value}</p></div></div>;
}

function RemittanceReviewCard({ remittances, canReview }: { remittances?: MonitoringData['remittances']; canReview: boolean }): React.JSX.Element {
  const pending = remittances?.pending_count ?? 0;
  const submitted = remittances?.submitted_count ?? 0;
  const discrepancies = remittances?.discrepancy_count ?? 0;

  return <div className={`rounded-xl border p-3.5 ${pending > 0 ? 'border-amber-300 bg-amber-50/70 dark:border-amber-900/70 dark:bg-amber-950/20' : 'border-border bg-background'}`}>
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div><p className="text-sm font-semibold text-foreground">Collector remittances awaiting review</p><p className="mt-1 text-xs leading-5 text-muted-foreground">Collector remittance records still open because they await office liquidation or contain a verified mismatch.</p></div>
      <div className="text-right"><p className={`text-lg font-bold ${pending > 0 ? 'text-amber-700 dark:text-amber-300' : 'text-foreground'}`}>{formatPHP(remittances?.pending_declared_amount)}</p><p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Combined declared amount</p></div>
    </div>
    <div className="mt-3 grid gap-2 sm:grid-cols-2">
      <div className="rounded-lg border border-border/70 bg-background/80 p-2.5"><p className="text-xs font-semibold text-foreground">{submitted} submitted</p><p className="mt-0.5 text-sm font-bold text-foreground">{formatPHP(remittances?.submitted_declared_amount)}</p><p className="mt-1 text-[11px] leading-4 text-muted-foreground">Waiting for an administrator or cashier to count and liquidate the collector cash.</p></div>
      <div className="rounded-lg border border-border/70 bg-background/80 p-2.5"><p className="text-xs font-semibold text-foreground">{discrepancies} with discrepancy</p><p className="mt-0.5 text-sm font-bold text-foreground">{formatPHP(remittances?.discrepancy_declared_amount)}</p><p className="mt-1 text-[11px] leading-4 text-muted-foreground">Already checked, but the received amount differed. Recorded difference: <b className="text-foreground">{formatPHP(remittances?.discrepancy_variance_amount)}</b>.</p></div>
    </div>
    <div className="mt-3 rounded-lg bg-background/70 p-2.5 text-[11px] leading-5 text-muted-foreground"><b className="text-foreground">What to do:</b> Open Remittances, compare each declaration with its linked payments and actual cash, liquidate and validate matching submissions, then investigate every recorded discrepancy according to your finance policy. The combined declared amount is not automatically a cash shortage.</div>
    <div className="mt-3 flex items-center justify-between gap-3"><p className="text-xs text-muted-foreground">{pending} record{pending === 1 ? '' : 's'} still require attention.</p>{canReview && <Link to="/remittances?needs_review=1" className="inline-flex items-center gap-1 rounded-lg bg-amber-600 px-3 py-2 text-xs font-semibold text-white hover:bg-amber-700">Review remittances <ArrowRight className="h-3.5 w-3.5" /></Link>}</div>
  </div>;
}

function CollectorCashCard({ collector }: { collector: CollectorCashRow }): React.JSX.Element {
  const hasCash = collector.cash_on_hand > 0;
  const progress = (value: number): string => collector.period_cash_collected > 0 ? `${value.toFixed(1)}%` : 'No cash collections';
  return <article className={`rounded-xl border p-3.5 ${hasCash ? 'border-amber-300/80 bg-amber-50/50 dark:border-amber-900/70 dark:bg-amber-950/15' : 'border-border bg-background'}`}>
    <div className="flex items-start justify-between gap-3"><div><div className="flex flex-wrap items-center gap-2"><p className="font-semibold text-foreground">{collector.collector_name}</p><span className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${collector.is_active ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300' : 'bg-muted text-muted-foreground'}`}>{collector.is_active ? 'Active' : 'Inactive'}</span></div><p className="mt-1 text-xs text-muted-foreground">{collector.unremitted_payment_count} unremitted cash payment{collector.unremitted_payment_count === 1 ? '' : 's'}{collector.oldest_unremitted_date ? ` · oldest ${collector.oldest_unremitted_date}` : ''}</p></div><div className="text-right"><p className={`text-lg font-bold ${hasCash ? 'text-amber-700 dark:text-amber-300' : 'text-emerald-600 dark:text-emerald-400'}`}>{formatPHP(collector.cash_on_hand)}</p><p className="text-[10px] uppercase tracking-wide text-muted-foreground">Expected on hand</p></div></div>
    <dl className="mt-3 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4"><div className="rounded-lg bg-background/80 p-2"><dt className="text-muted-foreground">Collected</dt><dd className="mt-1 font-bold text-foreground">{formatPHP(collector.period_cash_collected)}</dd></div><div className="rounded-lg bg-background/80 p-2"><dt className="text-muted-foreground">Submitted</dt><dd className="mt-1 font-bold text-foreground">{formatPHP(collector.period_cash_submitted)}</dd></div><div className="rounded-lg bg-background/80 p-2"><dt className="text-muted-foreground">Liquidated</dt><dd className="mt-1 font-bold text-foreground">{formatPHP(collector.period_cash_liquidated)}</dd></div><div className="rounded-lg bg-background/80 p-2"><dt className="text-muted-foreground">Verified</dt><dd className="mt-1 font-bold text-foreground">{formatPHP(collector.period_cash_verified)}</dd></div></dl>
    <div className="mt-3 space-y-2"><div><div className="mb-1 flex justify-between text-[11px]"><span className="text-muted-foreground">Submission progress</span><b className="text-foreground">{progress(collector.submission_progress_percent)}</b></div><div className="h-2 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-sky-500 transition-all" style={{ width: `${collector.period_cash_collected > 0 ? collector.submission_progress_percent : 0}%` }} /></div></div><div><div className="mb-1 flex justify-between text-[11px]"><span className="text-muted-foreground">Final verification progress</span><b className="text-foreground">{progress(collector.verification_progress_percent)}</b></div><div className="h-2 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-emerald-500 transition-all" style={{ width: `${collector.period_cash_collected > 0 ? collector.verification_progress_percent : 0}%` }} /></div></div></div>
    {(collector.awaiting_office_review > 0 || collector.discrepancy_count > 0) && <p className="mt-3 rounded-lg border border-border/60 bg-background/70 p-2 text-[11px] leading-5 text-muted-foreground">Awaiting office review: <b className="text-foreground">{formatPHP(collector.awaiting_office_review)}</b>{collector.discrepancy_count > 0 ? <> · {collector.discrepancy_count} discrepancy record{collector.discrepancy_count === 1 ? '' : 's'} totaling <b className="text-red-600 dark:text-red-400">{formatPHP(collector.discrepancy_variance)}</b> difference</> : null}</p>}
  </article>;
}

function AllocationCard({ label, value, detail, accent = 'text-foreground' }: { label: string; value: string; detail: string; accent?: string }): React.JSX.Element {
  return <div className="rounded-xl border border-border bg-background p-3"><p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{label}</p><p className={`mt-1 text-lg font-bold ${accent}`}>{value}</p><p className="mt-1 text-xs text-muted-foreground">{detail}</p></div>;
}

function AnomalyCard({ item, onView }: { item: Anomaly; onView: () => void }): React.JSX.Element {
  const identity = [item.customer?.full_name, item.customer?.account_number].filter(Boolean).join(' · ');
  const records = item.payment_numbers?.length ? item.payment_numbers.join(', ') : item.invoice_numbers?.join(', ');
  return <article className="flex flex-col rounded-xl border border-border bg-background p-3"><div className="flex flex-wrap items-start justify-between gap-2"><p className="text-sm font-semibold capitalize text-foreground">{item.type.replaceAll('_', ' ')}</p><span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${item.severity === 'review' ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300' : 'bg-sky-100 text-sky-800 dark:bg-sky-950/60 dark:text-sky-300'}`}>{item.severity}</span></div><p className="mt-2 text-sm text-muted-foreground">{item.message}</p>{identity && <p className="mt-2 text-xs font-medium text-foreground">{identity}</p>}{records && <p className="mt-1 break-words text-xs text-muted-foreground">{records}</p>}<div className="mt-auto flex items-end justify-between gap-3 pt-3">{item.amount_total !== undefined ? <p className="text-sm font-bold text-foreground">{formatPHP(item.amount_total)}</p> : <span />}<button type="button" onClick={onView} className="inline-flex items-center gap-1.5 rounded-lg border border-input bg-card px-3 py-2 text-xs font-semibold text-foreground hover:bg-muted"><Eye className="h-3.5 w-3.5" />View details</button></div></article>;
}

function MonthEndSummary({ report }: { report: FinancialReport }): React.JSX.Element {
  const statusLabel = report.profit.status === 'profitable' ? 'Profitable' : report.profit.status === 'loss' ? 'Loss for the month' : 'Break-even';
  const statusClass = report.profit.status === 'loss'
    ? 'border-red-200 bg-red-50 text-red-700 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-300'
    : report.profit.status === 'break_even'
      ? 'border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-300'
      : 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/60 dark:bg-emerald-950/30 dark:text-emerald-300';
  const resultClass = report.profit.status === 'loss' ? 'text-red-600 dark:text-red-400' : 'text-emerald-600 dark:text-emerald-400';
  const movementClass = report.profit.cash_movement_after_paymongo_outflows < 0 ? 'text-red-600 dark:text-red-400' : 'text-emerald-600 dark:text-emerald-400';

  return <section className="mb-4 rounded-2xl border border-border bg-card p-4 shadow-sm sm:p-5">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <p className="text-xs font-semibold uppercase tracking-[0.16em] text-primary">Month-end metrics</p>
        <h3 className="mt-1 text-lg font-bold text-foreground">Complete financial summary · {report.period.label}</h3>
        <p className="mt-1 max-w-3xl text-sm text-muted-foreground">A whole-month view of collected revenue, expenses, profitability, and where money moved. Detailed transactions follow below.</p>
      </div>
      <span className={`rounded-full border px-3 py-1 text-xs font-bold ${statusClass}`}>{statusLabel}</span>
    </div>
    <p className={`mt-4 rounded-xl border border-border bg-background p-3 text-sm font-semibold ${resultClass}`}>{report.birdseye.headline}</p>
    <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      <ReportKpi label="Total collected" value={formatPHP(report.payments.total_collected)} detail={`Cash ${formatPHP(report.payments.cash_total)} · PayMongo ${formatPHP(report.payments.paymongo_gross)}`} />
      <ReportKpi label="Total expenses" value={formatPHP(report.expenses.total)} detail={`${report.expenses.breakdown.length} categories · fees ${formatPHP(report.payments.paymongo_fees)}`} />
      <ReportKpi label="Net operating result" value={formatPHP(report.profit.operating_profit)} detail={`Revenue ${formatPHP(report.profit.revenue)} − expenses + fees ${formatPHP(report.profit.operating_expenses)}`} valueClass={resultClass} />
      <ReportKpi label="Money movement" value={formatPHP(report.profit.cash_movement_after_paymongo_outflows)} detail={`External outflows ${formatPHP(report.paymongo_outflows.external_expense_total)} · internal ${formatPHP(report.paymongo_outflows.internal_transfer_total)}`} valueClass={movementClass} />
    </div>
    <div className="mt-3 grid gap-3 border-t border-border pt-3 text-xs sm:grid-cols-3">
      <div><p className="font-semibold uppercase tracking-wide text-muted-foreground">PayMongo settlement</p><p className="mt-1 font-bold text-foreground">{formatPHP(report.payments.paymongo_net)} net</p><p className="text-muted-foreground">{formatPHP(report.payments.paymongo_gross)} gross · {formatPHP(report.payments.paymongo_fees)} fees</p></div>
      <div><p className="font-semibold uppercase tracking-wide text-muted-foreground">Other collections</p><p className="mt-1 font-bold text-foreground">{formatPHP(report.payments.other_collections)}</p><p className="text-muted-foreground">Outside cash and PayMongo channels</p></div>
      <div><p className="font-semibold uppercase tracking-wide text-muted-foreground">Money movement meaning</p><p className={`mt-1 font-bold ${movementClass}`}>{formatPHP(report.profit.cash_movement_after_paymongo_outflows)}</p><p className="text-muted-foreground">Operating result after external PayMongo outflows; internal transfers are excluded.</p></div>
    </div>
  </section>;
}

function FinancialReportCharts({ report }: { report: FinancialReport }): React.JSX.Element {
  const flowRows = [
    { label: 'Collected', value: report.payments.total_collected, color: 'fill-emerald-500' },
    { label: 'Expenses + fees', value: report.profit.operating_expenses, color: 'fill-amber-500' },
    { label: 'External outflows', value: report.paymongo_outflows.external_expense_total, color: 'fill-violet-500' },
    { label: 'Net result', value: report.profit.operating_profit, color: report.profit.operating_profit < 0 ? 'fill-red-500' : 'fill-sky-500' },
  ];
  const flowScale = Math.max(1, ...flowRows.map((row) => Math.abs(row.value)));
  const channelRows = [
    { label: 'Cash', value: report.payments.cash_total, color: 'bg-emerald-500' },
    { label: 'PayMongo', value: report.payments.paymongo_gross, color: 'bg-violet-500' },
    { label: 'Other', value: report.payments.other_collections, color: 'bg-sky-500' },
  ];
  const channelTotal = Math.max(1, channelRows.reduce((sum, row) => sum + Math.max(0, row.value), 0));
  const expenseRows = [...report.expenses.breakdown].sort((a, b) => b.amount - a.amount).slice(0, 6);
  const expenseScale = Math.max(1, ...expenseRows.map((row) => row.amount));

  return <section className="mt-4 grid gap-4 lg:grid-cols-2" aria-label="Financial report charts">
    <article className="rounded-xl border border-border bg-background p-3">
      <div className="flex items-start justify-between gap-3"><div><h3 className="font-semibold text-foreground">Flow comparison</h3><p className="mt-1 text-xs text-muted-foreground">Verified totals for the selected reporting period.</p></div><ChartNoAxesCombined className="h-4 w-4 text-primary" /></div>
      <svg className="mt-3 h-auto w-full" viewBox="0 0 520 190" role="img" aria-label="Collected, expenses, external outflows, and net result comparison">
        {flowRows.map((row, index) => {
          const y = 16 + index * 42;
          const barWidth = Math.max(4, (Math.abs(row.value) / flowScale) * 270);
          const valueLabel = row.value < 0 ? `−${formatPHP(Math.abs(row.value))}` : formatPHP(row.value);
          return <g key={row.label}>
            <text x="0" y={y + 12} className="fill-muted-foreground text-[11px]">{row.label}</text>
            <rect x="132" y={y} width="270" height="18" rx="5" className="fill-muted" />
            <rect x="132" y={y} width={barWidth} height="18" rx="5" className={row.color} />
            <text x="414" y={y + 13} className="fill-foreground text-[11px] font-semibold">{valueLabel}</text>
          </g>;
        })}
      </svg>
      <p className="mt-1 text-[11px] text-muted-foreground">Bar lengths use the largest absolute value in this report as the scale.</p>
    </article>

    <article className="rounded-xl border border-border bg-background p-3">
      <div className="flex items-start justify-between gap-3"><div><h3 className="font-semibold text-foreground">Collections by channel</h3><p className="mt-1 text-xs text-muted-foreground">Gross received amounts before provider fees.</p></div><WalletCards className="h-4 w-4 text-primary" /></div>
      <div className="mt-4 flex h-5 overflow-hidden rounded-full bg-muted" role="img" aria-label="Collections by payment channel">
        {channelRows.map((row) => <span key={row.label} className={row.color} style={{ width: `${(Math.max(0, row.value) / channelTotal) * 100}%` }} title={`${row.label}: ${formatPHP(row.value)}`} />)}
      </div>
      <div className="mt-4 grid gap-2 sm:grid-cols-3">{channelRows.map((row) => <div key={row.label} className="rounded-lg border border-border p-2"><div className="flex items-center gap-1.5 text-xs text-muted-foreground"><i className={`h-2 w-2 rounded-full ${row.color}`} />{row.label}</div><p className="mt-1 font-bold text-foreground">{formatPHP(row.value)}</p><p className="text-[11px] text-muted-foreground">{((Math.max(0, row.value) / channelTotal) * 100).toFixed(1)}% of collections</p></div>)}</div>
    </article>

    <article className="rounded-xl border border-border bg-background p-3 lg:col-span-2">
      <div className="flex items-start justify-between gap-3"><div><h3 className="font-semibold text-foreground">Top expense categories</h3><p className="mt-1 text-xs text-muted-foreground">Largest verified expense categories; remaining categories stay in the detailed table below.</p></div><ReceiptText className="h-4 w-4 text-primary" /></div>
      {expenseRows.length ? <div className="mt-4 space-y-3">{expenseRows.map((row) => <div key={row.category} className="grid grid-cols-[minmax(7rem,10rem)_1fr_auto] items-center gap-2 text-xs"><span className="truncate text-foreground" title={row.category}>{row.category}</span><div className="h-2 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-amber-500" style={{ width: `${Math.max(2, (row.amount / expenseScale) * 100)}%` }} /></div><span className="text-right font-semibold text-foreground">{formatPHP(row.amount)}</span></div>)}</div> : <p className="mt-4 rounded-lg border border-dashed border-border p-4 text-sm text-muted-foreground">No expense categories were recorded for this period.</p>}
    </article>
  </section>;
}

function PaymongoClassificationPanel({ report, onChanged }: { report: FinancialReport; onChanged: () => void }): React.JSX.Element {
  type Destination = 'expense' | 'cash' | 'gcash' | 'bpi' | 'landbank' | 'check';
  const [rowId, setRowId] = useState<string | null>(null);
  const [destination, setDestination] = useState<Destination>('expense');
  const [reference, setReference] = useState('');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const wallets = (['cash', 'gcash', 'bpi', 'landbank', 'check'] as const).filter((wallet) => wallet === 'cash' || wallet === 'gcash' || wallet === 'check' || (wallet === 'bpi' ? report.enabled_wallets.bpi : report.enabled_wallets.landbank));
  const label = (wallet: Destination): string => wallet === 'expense' ? 'External expense' : wallet === 'bpi' ? 'BPI' : wallet === 'landbank' ? 'Landbank' : wallet === 'gcash' ? 'GCash' : wallet === 'check' ? 'Check wallet' : 'Cash';
  const save = async (): Promise<void> => {
    if (!rowId) return;
    setBusy(true);
    setError('');
    try {
      await api.post(`/financial-monitoring/paymongo-outflows/${rowId}/classify`, {
        classification: destination === 'expense' ? 'expense' : 'transfer',
        destination_wallet: destination === 'expense' ? null : destination,
        reference: reference.trim() || null,
        notes: notes.trim() || null,
      });
      setRowId(null);
      setReference('');
      setNotes('');
      onChanged();
    } catch (requestError: any) {
      setError(requestError.response?.data?.message || 'Could not classify this PayMongo outflow.');
    } finally {
      setBusy(false);
    }
  };
  const rows = report.paymongo_outflows.rows.filter((row) => row.can_classify);
  if (!rows.length) return <></>;
  return <section className="mt-4 rounded-xl border border-border bg-card p-3"><div className="mb-3"><h3 className="font-semibold text-foreground">PayMongo routing review</h3><p className="mt-1 text-xs text-muted-foreground">Choose the final wallet for each Send Funds transaction. External expenses remain expenses; every choice and note is appended to the audit log.</p></div>{error && <p role="alert" className="mb-3 rounded-lg bg-red-50 p-2 text-xs text-red-700 dark:bg-red-950/40 dark:text-red-300">{error}</p>}<div className="divide-y divide-border rounded-lg border border-border">{rows.map((row) => <div key={row.id} className="p-3 text-sm"><div className="flex items-start justify-between gap-3"><div className="min-w-0"><b className="text-foreground">{row.description}</b><span className="block text-xs text-muted-foreground">{row.date || '—'}{[row.recipient, row.institution, row.reference].filter(Boolean).length ? ` · ${[row.recipient, row.institution, row.reference].filter(Boolean).join(' · ')}` : ''}</span><span className="mt-1 block text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{row.classification === 'internal_transfer' ? `Internal transfer${row.destination_wallet ? ` → ${row.destination_wallet}` : ''}` : 'Expense / external outflow'}</span></div><b className="shrink-0 text-foreground">{formatPHP(row.amount)}</b></div>{rowId === row.id ? <div className="mt-3 rounded-lg bg-muted p-3"><label className="block text-xs font-semibold text-foreground">Route / classification<select value={destination} onChange={(event) => setDestination(event.target.value as Destination)} className="mt-1 w-full rounded border border-input bg-background p-2 text-xs text-foreground"><option value="expense">External expense</option>{wallets.map((wallet) => <option key={wallet} value={wallet}>{label(wallet)}</option>)}</select></label><label className="mt-2 block text-xs font-semibold text-foreground">Reference (optional)<input value={reference} onChange={(event) => setReference(event.target.value)} className="mt-1 w-full rounded border border-input bg-background p-2 text-xs text-foreground" placeholder="Deposit or transfer reference" /></label><label className="mt-2 block text-xs font-semibold text-foreground">Note (optional)<input value={notes} onChange={(event) => setNotes(event.target.value)} className="mt-1 w-full rounded border border-input bg-background p-2 text-xs text-foreground" placeholder="Why this outflow was routed" /></label><div className="mt-3 flex gap-2"><button type="button" disabled={busy} onClick={() => void save()} className="rounded bg-primary px-3 py-1.5 text-xs font-bold text-primary-foreground disabled:opacity-50">{busy ? 'Saving…' : 'Save classification'}</button><button type="button" disabled={busy} onClick={() => setRowId(null)} className="rounded border border-input px-3 py-1.5 text-xs font-semibold text-foreground">Cancel</button></div></div> : <button type="button" onClick={() => { setRowId(row.id); setDestination('expense'); setError(''); }} className="mt-3 rounded border border-primary/40 bg-primary/10 px-3 py-1.5 text-xs font-semibold text-primary hover:bg-primary/20">Route funds / add note</button>}</div>)}</div></section>;
}

function FinancialReportDialog({ report, onClose, onChanged }: { report: FinancialReport; onClose: () => void; onChanged: () => void }): React.JSX.Element {
  type TransferDestination = 'expense' | 'cash' | 'gcash' | 'bpi' | 'landbank' | 'check';
  const [transferRowId, setTransferRowId] = useState<string | null>(null);
  const [transferDestination, setTransferDestination] = useState<TransferDestination>('expense');
  const [transferReference, setTransferReference] = useState('');
  const [transferNotes, setTransferNotes] = useState('');
  const [transferBusy, setTransferBusy] = useState(false);
  const [transferError, setTransferError] = useState('');
  const availableTransferWallets = (['cash', 'gcash', 'bpi', 'landbank', 'check'] as const).filter((wallet) => wallet === 'cash' || wallet === 'gcash' || wallet === 'check' || (wallet === 'bpi' ? report.enabled_wallets.bpi : report.enabled_wallets.landbank));

  const classifyPaymongoOutflow = async (rowId: string): Promise<void> => {
    setTransferBusy(true);
    setTransferError('');
    try {
      await api.post(`/financial-monitoring/paymongo-outflows/${rowId}/classify`, {
        classification: transferDestination === 'expense' ? 'expense' : 'transfer',
        destination_wallet: transferDestination === 'expense' ? null : transferDestination,
        reference: transferReference.trim() || null,
        notes: transferNotes.trim() || null,
      });
      setTransferRowId(null);
      setTransferReference('');
      setTransferNotes('');
      onChanged();
      } catch (requestError: any) {
      setTransferError(requestError.response?.data?.message || 'Could not classify the PayMongo outflow.');
      } finally {
      setTransferBusy(false);
    }
  };
  // Kept as a compatibility alias for the legacy BPI/Landbank row action.
  const completeInternalTransfer = classifyPaymongoOutflow;

  const printReport = (): void => {
    document.body.classList.add('financial-report-printing');
    window.print();
    window.setTimeout(() => document.body.classList.remove('financial-report-printing'), 500);
  };
  const resultClass = report.profit.status === 'loss' ? 'text-red-600 dark:text-red-400' : 'text-emerald-600 dark:text-emerald-400';
  return <div className="fixed inset-0 z-[95] flex items-center justify-center bg-slate-950/70 p-3 backdrop-blur-sm" role="dialog" aria-modal="true" aria-labelledby="financial-report-title" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <style>{`@media print { body.financial-report-printing > * { visibility: hidden !important; } body.financial-report-printing .financial-report-print { visibility: visible !important; position: absolute !important; inset: 0 !important; width: 100% !important; max-height: none !important; overflow: visible !important; box-shadow: none !important; } body.financial-report-printing .financial-report-print * { visibility: visible !important; } body.financial-report-printing { background: white !important; } }`}</style>
    <section className="financial-report-print flex max-h-[94vh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-2xl">
      <header className="flex items-start justify-between gap-3 border-b border-border p-4 sm:p-5"><div><div className="flex items-center gap-2"><FileText className="h-5 w-5 text-primary" /><h2 id="financial-report-title" className="text-lg font-bold text-foreground">Financial report · {report.period.month}</h2></div><p className="mt-1 text-sm text-muted-foreground">Read-only month-end view of collections, expenses, salaries, advances, and PayMongo outflows.</p><p className="mt-1 text-xs text-muted-foreground">Generated {formatAnomalyDate(report.generated_at)} · {report.period.timezone}</p></div><div className="flex shrink-0 gap-2"><button type="button" onClick={printReport} className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-2 text-xs font-semibold text-primary-foreground"><Download className="h-3.5 w-3.5" />Download PDF</button><button type="button" onClick={onClose} aria-label="Close report" className="rounded-lg p-2 text-muted-foreground hover:bg-muted hover:text-foreground"><X className="h-5 w-5" /></button></div></header>
      <div className="overflow-auto p-4 sm:p-5">
        <MonthEndSummary report={report} />
        <FinancialReportCharts report={report} />
        <SalaryTotalsSection salaries={report.salaries} />
        <PaymongoClassificationPanel report={report} onChanged={onChanged} />
        <div className="mt-4 grid gap-4 lg:grid-cols-[minmax(0,1.25fr)_minmax(18rem,.75fr)]"><section className="rounded-xl border border-border bg-background p-3"><h3 className="font-semibold text-foreground">Bird’s-eye view</h3><p className={`mt-1 text-sm font-bold ${resultClass}`}>{report.birdseye.headline}</p><dl className="mt-3 grid gap-2 text-xs sm:grid-cols-2"><div><dt className="text-muted-foreground">Revenue</dt><dd className="font-bold text-foreground">{formatPHP(report.profit.revenue)}</dd></div><div><dt className="text-muted-foreground">Operating expenses + fees</dt><dd className="font-bold text-foreground">{formatPHP(report.profit.operating_expenses)}</dd></div><div><dt className="text-muted-foreground">PayMongo outflows</dt><dd className="font-bold text-foreground">{formatPHP(report.paymongo_outflows.total)}<span className="block text-[11px] font-normal text-muted-foreground">External expenses {formatPHP(report.paymongo_outflows.external_expense_total)} · Internal transfers {formatPHP(report.paymongo_outflows.internal_transfer_total)}</span></dd></div><div><dt className="text-muted-foreground">Cash movement after external outflows</dt><dd className={`font-bold ${report.profit.cash_movement_after_paymongo_outflows < 0 ? 'text-red-600 dark:text-red-400' : 'text-emerald-600 dark:text-emerald-400'}`}>{formatPHP(report.profit.cash_movement_after_paymongo_outflows)}</dd></div></dl><ul className="mt-3 list-disc space-y-1 pl-5 text-xs text-muted-foreground">{report.birdseye.improvements.map((item) => <li key={item}>{item}</li>)}</ul></section><section className="rounded-xl border border-border bg-background p-3"><h3 className="font-semibold text-foreground">Daily movement</h3><FinanceMetricsGraph metrics={report.daily_metrics} /></section></div>
        <ReportSection title="Payments received" total={formatPHP(report.payments.total_collected)}><div className="overflow-x-auto"><table className="w-full min-w-[760px] text-left text-xs"><thead className="bg-muted text-muted-foreground"><tr><th className="p-2">Date</th><th className="p-2">Channel / customer</th><th className="p-2">Invoice</th><th className="p-2">Method</th><th className="p-2 text-right">Gross</th><th className="p-2 text-right">Fee</th><th className="p-2 text-right">Net</th></tr></thead><tbody>{report.payments.rows.length ? report.payments.rows.map((row, index) => <tr key={`${row.payment_number}-${index}`} className="border-t border-border"><td className="p-2 text-muted-foreground">{formatAnomalyDate(row.date)}</td><td className="p-2"><b className="text-foreground">{row.channel === 'paymongo' ? 'PayMongo' : row.channel === 'cash' ? 'Cash' : row.channel.replaceAll('_', ' ')}</b><span className="block text-muted-foreground">{row.customer_name || 'Customer unavailable'} · {row.account_number || '—'}</span></td><td className="p-2 text-muted-foreground">{row.invoice_number || row.payment_number || '—'}</td><td className="p-2 uppercase text-muted-foreground">{row.method || row.channel}</td><td className="p-2 text-right font-semibold text-foreground">{formatPHP(row.amount)}</td><td className="p-2 text-right text-red-600 dark:text-red-400">{row.fee ? `−${formatPHP(row.fee)}` : '—'}</td><td className="p-2 text-right font-semibold text-emerald-600 dark:text-emerald-400">{formatPHP(row.net)}</td></tr>) : <tr><td colSpan={7} className="p-4 text-center text-muted-foreground">No payments recorded for this month.</td></tr>}</tbody></table></div></ReportSection>
        <div className="mt-4 grid gap-4 lg:grid-cols-2"><ReportSection title="Expenses by category" total={formatPHP(report.expenses.total)}><div className="space-y-2">{report.expenses.breakdown.length ? report.expenses.breakdown.map((row) => <div key={row.category} className="flex items-center justify-between gap-3 rounded-lg bg-background p-2 text-sm"><span className="text-foreground">{row.category}<small className="ml-2 text-xs text-muted-foreground">{row.count} record{row.count === 1 ? '' : 's'}</small></span><b className="text-foreground">{formatPHP(row.amount)}</b></div>) : <p className="text-sm text-muted-foreground">No expenses recorded.</p>}</div><h4 className="mt-4 text-xs font-bold uppercase tracking-wide text-muted-foreground">Spent from each wallet</h4><div className="mt-2 grid gap-2 sm:grid-cols-2">{report.expenses.wallet_breakdown.length ? report.expenses.wallet_breakdown.map((row) => <div key={row.wallet} className="rounded-lg border border-border bg-background p-2"><p className="text-xs capitalize text-muted-foreground">{row.wallet.replaceAll('_', ' ')}</p><p className="font-bold text-foreground">{formatPHP(row.amount)}</p><p className="text-[11px] text-muted-foreground">{row.count} record{row.count === 1 ? '' : 's'}</p></div>) : <p className="text-xs text-muted-foreground">No wallet expense records.</p>}</div></ReportSection><ReportSection title="Salary by employee" total={formatPHP(report.salaries.released_total)}><div className="overflow-x-auto"><table className="w-full min-w-[520px] text-left text-xs"><thead className="bg-muted text-muted-foreground"><tr><th className="p-2">Employee</th><th className="p-2">Pay date</th><th className="p-2">Status</th><th className="p-2 text-right">Net pay</th></tr></thead><tbody>{report.salaries.rows.length ? report.salaries.rows.map((row, index) => <tr key={`${row.employee}-${row.pay_date}-${index}`} className="border-t border-border"><td className="p-2 text-foreground">{row.employee}<span className="block text-muted-foreground">{row.email || ''}</span></td><td className="p-2 text-muted-foreground">{row.pay_date || '—'}</td><td className="p-2 capitalize text-muted-foreground">{row.status}</td><td className="p-2 text-right font-semibold text-foreground">{formatPHP(row.net_pay)}</td></tr>) : <tr><td colSpan={4} className="p-4 text-center text-muted-foreground">No payroll disbursements scheduled or released.</td></tr>}</tbody></table></div></ReportSection></div>
      <div className="mt-4 grid gap-4 lg:grid-cols-3"><ReportSection title="Cash advances (C/A)" total={formatPHP(report.cash_advances.total)}><ReportRows rows={report.cash_advances.rows.map((row) => ({ date: row.date, label: row.description, amount: row.amount, detail: row.recorder || row.notes }))} /></ReportSection><ReportSection title="Cash out (C/O)" total={formatPHP(report.cash_out.total)}><ReportRows rows={report.cash_out.rows.map((row) => ({ date: row.date, label: row.description, amount: row.amount, detail: row.recorder || row.notes }))} /></ReportSection><ReportSection title="PayMongo cash-out / send-fund" total={formatPHP(report.paymongo_outflows.total)}><p className="mb-3 text-xs text-muted-foreground">Choose <b>Finish internal transfer</b> only when the recipient is SolarNet’s own BPI or Landbank account. External recipients remain expenses.</p>{transferError && <p role="alert" className="mb-3 rounded-lg bg-red-50 p-2 text-xs text-red-700 dark:bg-red-950/40 dark:text-red-300">{transferError}</p>}<div className="divide-y divide-border rounded-lg border border-border">{report.paymongo_outflows.rows.length ? report.paymongo_outflows.rows.map((row) => <div key={row.id} className="p-2 text-sm"><div className="flex items-start justify-between gap-3"><div className="min-w-0"><b className="text-foreground">{row.description}</b><span className="block text-xs text-muted-foreground">{row.date || '—'}{[row.recipient, row.institution, row.reference].filter(Boolean).length ? ` · ${[row.recipient, row.institution, row.reference].filter(Boolean).join(' · ')}` : ''}</span><span className="mt-1 block text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{row.classification === 'internal_transfer' ? `Internal transfer${row.destination_wallet ? ` → ${row.destination_wallet}` : ''}` : 'Expense / external outflow'}</span></div><b className="shrink-0 text-foreground">{formatPHP(row.amount)}</b></div>{row.can_complete_internal_transfer && row.classification === 'expense' && (transferRowId === row.id ? <div className="mt-2 rounded-lg bg-muted p-2">{availableTransferWallets.length ? <><label className="block text-xs font-semibold text-foreground">Deposit to<select value={transferDestination} onChange={(event) => setTransferDestination(event.target.value as 'bpi' | 'landbank')} className="mt-1 w-full rounded border border-input bg-background p-2 text-xs text-foreground">{availableTransferWallets.map((wallet) => <option key={wallet} value={wallet}>{wallet === 'bpi' ? 'BPI' : 'Landbank'}</option>)}</select></label><label className="mt-2 block text-xs font-semibold text-foreground">Reference (optional)<input value={transferReference} onChange={(event) => setTransferReference(event.target.value)} className="mt-1 w-full rounded border border-input bg-background p-2 text-xs text-foreground" placeholder="Bank deposit or transfer reference" /></label><label className="mt-2 block text-xs font-semibold text-foreground">Note (optional)<input value={transferNotes} onChange={(event) => setTransferNotes(event.target.value)} className="mt-1 w-full rounded border border-input bg-background p-2 text-xs text-foreground" placeholder="Own account transfer" /></label><div className="mt-2 flex gap-2"><button type="button" disabled={transferBusy} onClick={() => void completeInternalTransfer(row.id)} className="rounded bg-primary px-2 py-1.5 text-xs font-bold text-primary-foreground disabled:opacity-50">{transferBusy ? 'Saving…' : 'Save transfer'}</button><button type="button" disabled={transferBusy} onClick={() => { setTransferRowId(null); setTransferError(''); }} className="rounded border border-input px-2 py-1.5 text-xs font-semibold text-foreground">Cancel</button></div></> : <p className="text-xs text-muted-foreground">Enable BPI or Landbank in payment settings to finish this transfer.</p>}</div> : <button type="button" onClick={() => { setTransferRowId(row.id); setTransferDestination(availableTransferWallets[0] || 'bpi'); setTransferError(''); }} className="mt-2 rounded border border-primary/40 bg-primary/10 px-2 py-1.5 text-xs font-semibold text-primary hover:bg-primary/20">Finish internal transfer</button>)}</div>) : <p className="p-3 text-sm text-muted-foreground">No PayMongo outflows recorded.</p>}</div></ReportSection></div>
        <section className="mt-4 rounded-xl border border-border bg-muted/50 p-3 text-xs text-muted-foreground"><b className="text-foreground">Report note:</b> Cash collector payments are included when their remittance was liquidated in the selected month. PayMongo fees use provider-confirmed values only. This report is read-only; “Download PDF” opens your browser’s Save as PDF dialog.</section>
      </div>
      <footer className="flex justify-end border-t border-border p-3"><button type="button" onClick={onClose} className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground">Close report</button></footer>
    </section>
  </div>;
}

function roleGroupLabel(group: 'employees' | 'administrators' | 'super_administrators'): string {
  return group === 'super_administrators' ? 'Super Administrators' : group === 'administrators' ? 'Administrators' : 'Employees';
}

function SalaryTotalsSection({ salaries }: { salaries: FinancialReport['salaries'] }): React.JSX.Element {
  const total = salaries.by_person.reduce((sum, row) => sum + row.amount, 0);
  return <section className="mb-4 rounded-xl border border-border bg-card p-3"><div className="mb-3 flex items-center justify-between gap-3"><div><h3 className="font-semibold text-foreground">Salary totals by person</h3><p className="mt-1 text-xs text-muted-foreground">Aggregated from salary expense entries for the selected reporting period.</p></div><b className="text-sm text-foreground">{formatPHP(total)}</b></div><div className="mb-3 grid gap-2 sm:grid-cols-3">{salaries.by_role_group.map((group) => <div key={group.role_group} className="rounded-lg border border-border bg-background p-2"><p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{roleGroupLabel(group.role_group)}</p><p className="mt-1 font-bold text-foreground">{formatPHP(group.amount)}</p><p className="text-[11px] text-muted-foreground">{group.people} person{group.people === 1 ? '' : 's'}</p></div>)}</div>{salaries.by_person.length ? <div className="divide-y divide-border rounded-lg border border-border">{salaries.by_person.map((row) => <div key={`${row.role_group}-${row.person}`} className="flex items-center justify-between gap-3 p-2 text-sm"><div><b className="text-foreground">{row.person}</b><span className="block text-xs text-muted-foreground">{roleGroupLabel(row.role_group)}{row.role_names.length ? ` · ${row.role_names.join(', ')}` : ''} · {row.records} record{row.records === 1 ? '' : 's'}</span></div><b className="shrink-0 text-foreground">{formatPHP(row.amount)}</b></div>)}</div> : <p className="text-sm text-muted-foreground">No salary expenses recorded.</p>}</section>;
}

function ReportKpi({ label, value, detail, valueClass = 'text-foreground' }: { label: string; value: string; detail?: string; valueClass?: string }): React.JSX.Element {
  return <article className="rounded-xl border border-border bg-background p-3"><p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{label}</p><p className={`mt-1 text-xl font-bold ${valueClass}`}>{value}</p>{detail && <p className="mt-1 text-xs capitalize text-muted-foreground">{detail}</p>}</article>;
}

function ReportSection({ title, total, children }: { title: string; total: string; children: React.ReactNode }): React.JSX.Element {
  return <section className="mt-4 rounded-xl border border-border bg-card p-3"><div className="mb-3 flex items-center justify-between gap-3"><h3 className="font-semibold text-foreground">{title}</h3><b className="text-sm text-foreground">{total}</b></div>{children}</section>;
}

function ReportRows({ rows }: { rows: Array<{ date: string | null; label: string; amount: number; detail?: string | null }> }): React.JSX.Element {
  return rows.length ? <div className="divide-y divide-border rounded-lg border border-border">{rows.map((row, index) => <div key={`${row.date}-${row.label}-${index}`} className="flex items-center justify-between gap-3 p-2 text-sm"><div><b className="text-foreground">{row.label}</b><span className="block text-xs text-muted-foreground">{row.date || '—'}{row.detail ? ` · ${row.detail}` : ''}</span></div><b className="shrink-0 text-foreground">{formatPHP(row.amount)}</b></div>)}</div> : <p className="text-sm text-muted-foreground">No records recorded.</p>;
}

function AnomalyDetailsDialog({ item, canCorrect, onClose, onChanged }: { item: Anomaly; canCorrect: boolean; onClose: () => void; onChanged: () => void }): React.JSX.Element {
  const details = item.details ?? [];
  const title = item.type.replaceAll('_', ' ');
  const [editing, setEditing] = useState<AnomalyDetail | null>(null);
  const [dueDate, setDueDate] = useState('');
  const [status, setStatus] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState('');
  const [actionError, setActionError] = useState('');
  const beginCorrection = (detail: AnomalyDetail): void => {
    setEditing(detail); setDueDate(detail.date?.slice(0, 10) ?? ''); setStatus(detail.status ?? 'sent'); setReason(''); setActionError('');
  };
  const correctInvoice = async (): Promise<void> => {
    if (!editing || reason.trim().length < 10) { setActionError('Enter a correction reason of at least 10 characters.'); return; }
    setBusy(editing.id); setActionError('');
    try {
      await api.put(`/invoices/${editing.id}`, { due_date: dueDate, status, correction_reason: reason.trim() });
      onChanged();
    } catch (error: any) { setActionError(error.response?.data?.message || 'Invoice correction failed.'); }
    finally { setBusy(''); }
  };
  const deleteRecord = async (detail: AnomalyDetail): Promise<void> => {
    if (!window.confirm(`Delete ${detail.record}? This is allowed only when the existing safety checks pass.`)) return;
    setBusy(detail.id); setActionError('');
    try {
      if (detail.resource_type === 'invoice') await api.delete(`/invoices/${detail.id}`);
      else if (detail.resource_type === 'remittance') await api.delete(`/remittances/${detail.id}`);
      else throw new Error('Payments cannot be deleted from anomaly review; use an audited refund or correction.');
      onChanged();
    } catch (error: any) { setActionError(error.response?.data?.message || error.message || 'Delete failed.'); }
    finally { setBusy(''); }
  };
  const restoreCustomer = async (detail: AnomalyDetail): Promise<void> => {
    if (!detail.customer_id || reason.trim().length < 10) { setActionError('Enter a restoration reason of at least 10 characters.'); return; }
    setBusy(detail.id); setActionError('');
    try { await api.post(`/financial-monitoring/archived-customers/${detail.customer_id}/restore`, { reason: reason.trim() }); onChanged(); }
    catch (error: any) { setActionError(error.response?.data?.message || 'Customer restoration failed.'); }
    finally { setBusy(''); }
  };
  return <div className="fixed inset-0 z-[90] flex items-center justify-center bg-slate-950/70 p-3 backdrop-blur-sm" role="dialog" aria-modal="true" aria-labelledby="anomaly-details-title" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-2xl">
      <header className="flex items-start justify-between gap-3 border-b border-border p-4 sm:p-5"><div><h3 id="anomaly-details-title" className="font-bold capitalize text-foreground">{title}</h3><p className="mt-1 text-sm text-muted-foreground">{item.detail_count ?? details.length} record{(item.detail_count ?? details.length) === 1 ? '' : 's'} behind this detection · read-only</p></div><button type="button" onClick={onClose} aria-label="Close details" className="rounded-lg p-2 text-muted-foreground hover:bg-muted hover:text-foreground"><X className="h-5 w-5" /></button></header>
      <div className="overflow-auto p-3 sm:p-5">
        {details.length ? <table className="w-full min-w-[760px] text-left text-sm"><thead className="sticky top-0 bg-muted text-xs uppercase tracking-wide text-muted-foreground"><tr><th className="p-2.5">Record</th><th className="p-2.5">Customer / collector</th><th className="p-2.5">Date</th><th className="p-2.5">Status</th><th className="p-2.5 text-right">Amount</th>{canCorrect && <th className="p-2.5 text-right">Super Admin action</th>}</tr></thead><tbody>{details.map((detail) => <tr key={detail.id} className="border-t border-border"><td className="p-2.5 font-semibold text-foreground">{detail.record || detail.id}</td><td className="p-2.5 text-foreground">{detail.party || 'Not available'}{detail.account_number && <span className="block text-xs text-muted-foreground">{detail.account_number}</span>}{detail.archived_at && <span className="mt-1 block text-[11px] text-amber-700 dark:text-amber-300">Archived {formatAnomalyDate(detail.archived_at)}<br />Why: {detail.archive_reason}</span>}</td><td className="p-2.5 text-muted-foreground">{formatAnomalyDate(detail.date)}</td><td className="p-2.5 capitalize text-muted-foreground">{detail.status?.replaceAll('_', ' ') || '—'}</td><td className="p-2.5 text-right font-semibold text-foreground">{detail.amount === null || detail.amount === undefined ? '—' : formatPHP(detail.amount)}</td>{canCorrect && <td className="p-2.5"><div className="flex justify-end gap-1.5">{detail.resource_type === 'invoice' && !detail.customer_id && <button type="button" onClick={() => beginCorrection(detail)} className="inline-flex items-center gap-1 rounded-md border border-input px-2 py-1.5 text-xs font-semibold text-foreground hover:bg-muted"><Pencil className="h-3 w-3" />Correct</button>}{detail.customer_id && <button type="button" onClick={() => beginCorrection(detail)} className="inline-flex items-center gap-1 rounded-md border border-emerald-300 px-2 py-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-300"><RotateCcw className="h-3 w-3" />Restore</button>}{detail.resource_type !== 'payment' && <button type="button" disabled={busy === detail.id} onClick={() => void deleteRecord(detail)} className="inline-flex items-center gap-1 rounded-md border border-red-300 px-2 py-1.5 text-xs font-semibold text-red-700 disabled:opacity-50 dark:text-red-300"><Trash2 className="h-3 w-3" />Delete</button>}</div></td>}</tr>)}</tbody></table> : <p className="rounded-xl border border-dashed border-border p-5 text-sm text-muted-foreground">No underlying records were returned. Refresh Financial Monitoring and try again.</p>}
        {(item.detail_count ?? 0) > details.length && <p className="mt-3 text-xs text-muted-foreground">Showing the first {details.length} of {item.detail_count} records.</p>}
        {editing && <div className="mt-4 rounded-xl border border-primary/30 bg-primary/5 p-3"><div className="flex items-start justify-between gap-2"><div><p className="text-sm font-bold text-foreground">Correct {editing.record}</p><p className="text-xs text-muted-foreground">This action is available only to a Super Administrator.</p></div><button type="button" onClick={() => setEditing(null)} className="text-muted-foreground"><X className="h-4 w-4" /></button></div>{editing.customer_id ? <><p className="mt-3 text-xs text-muted-foreground">The customer was soft-archived on {formatAnomalyDate(editing.archived_at)}. {editing.archive_reason}</p><label className="mt-3 block text-xs font-semibold text-foreground">Reason for restoring<input value={reason} onChange={(event) => setReason(event.target.value)} className="mt-1 w-full rounded-lg border border-input bg-background px-3 py-2 text-sm" placeholder="Explain why this archive was incorrect" /></label><button type="button" disabled={busy === editing.id} onClick={() => void restoreCustomer(editing)} className="mt-3 inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50">{busy === editing.id && <Loader2 className="h-4 w-4 animate-spin" />}Restore archived customer</button></> : <><div className="mt-3 grid gap-3 sm:grid-cols-2"><label className="text-xs font-semibold text-foreground">Due date<input type="date" value={dueDate} onChange={(event) => setDueDate(event.target.value)} className="mt-1 w-full rounded-lg border border-input bg-background px-3 py-2 text-sm" /></label><label className="text-xs font-semibold text-foreground">Status<select value={status} onChange={(event) => setStatus(event.target.value)} className="mt-1 w-full rounded-lg border border-input bg-background px-3 py-2 text-sm"><option value="sent">Sent</option><option value="partial">Partially paid</option><option value="overdue">Overdue</option><option value="cancelled">Cancelled</option></select></label></div><label className="mt-3 block text-xs font-semibold text-foreground">Correction reason<input value={reason} onChange={(event) => setReason(event.target.value)} className="mt-1 w-full rounded-lg border border-input bg-background px-3 py-2 text-sm" placeholder="Explain the verified correction" /></label><button type="button" disabled={busy === editing.id} onClick={() => void correctInvoice()} className="mt-3 inline-flex items-center gap-2 rounded-lg bg-primary px-3 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-50">{busy === editing.id && <Loader2 className="h-4 w-4 animate-spin" />}Save correction</button></>}</div>}
        {actionError && <p role="alert" className="mt-3 rounded-lg border border-red-300 bg-red-50 p-2 text-xs text-red-700 dark:bg-red-950/30 dark:text-red-300">{actionError}</p>}
      </div>
      <footer className="flex justify-end border-t border-border p-3 sm:px-5"><button type="button" onClick={onClose} className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground">Close</button></footer>
    </section>
  </div>;
}

function formatAnomalyDate(value?: string | null): string {
  if (!value) return '—';
  const date = new Date(value.length === 10 ? `${value}T00:00:00` : value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('en-PH', value.length === 10 ? { dateStyle: 'medium' } : { dateStyle: 'medium', timeStyle: 'short' });
}

function FinanceMetricsGraph({ metrics }: { metrics: DailyMetric[] }): React.JSX.Element {
  if (!metrics.length) return <p className="mt-5 rounded-xl border border-dashed border-border p-5 text-sm text-muted-foreground">No days are available to graph for this period.</p>;
  const width = 760; const height = 142; const left = 40; const right = 12; const top = 10; const bottom = 24;
  const values = metrics.flatMap((metric) => [metric.collections, metric.expenses, metric.net_operating_movement]);
  const maximum = Math.max(1, ...values, 0); const minimum = Math.min(0, ...values); const range = Math.max(1, maximum - minimum);
  const x = (index: number): number => left + (index / Math.max(1, metrics.length - 1)) * (width - left - right);
  const y = (value: number): number => top + ((maximum - value) / range) * (height - top - bottom);
  const points = (key: keyof Pick<DailyMetric, 'collections' | 'expenses' | 'net_operating_movement'>): string => metrics.map((metric, index) => `${x(index)},${y(metric[key])}`).join(' ');
  const zeroLine = y(0); const labels = metrics.filter((_, index) => index === 0 || index === metrics.length - 1 || index % Math.max(1, Math.ceil(metrics.length / 6)) === 0);
  return <div className="mt-1.5 overflow-x-auto"><svg viewBox={`0 0 ${width} ${height}`} className="min-w-[27rem] w-full" role="img" aria-label="Daily collections, expenses, and net operating movement graph"><line x1={left} x2={width - right} y1={zeroLine} y2={zeroLine} className="stroke-border" strokeDasharray="3 3" /><text x={3} y={top + 4} className="fill-muted-foreground text-[9px]">{formatPHP(maximum)}</text><text x={3} y={height - bottom + 4} className="fill-muted-foreground text-[9px]">{formatPHP(minimum)}</text><polyline fill="none" stroke="currentColor" className="text-emerald-500" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" points={points('collections')} /><polyline fill="none" stroke="currentColor" className="text-amber-500" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" points={points('expenses')} /><polyline fill="none" stroke="currentColor" className="text-sky-500" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" points={points('net_operating_movement')} />{labels.map((metric) => { const index = metrics.indexOf(metric); return <text key={metric.date} x={x(index)} y={height - 7} textAnchor="middle" className="fill-muted-foreground text-[8px]">{metric.date.slice(8)}</text>; })}</svg></div>;
}
