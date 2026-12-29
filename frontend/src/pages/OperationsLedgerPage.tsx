import { useEffect, useMemo, useState } from 'react';
import { DashboardLayout } from '@/components/layout/DashboardLayout';
import api from '@/services/api';
import { formatPHP } from '@/lib/currency';
import { useAuth } from '@/hooks/useAuth';
import { Eye, X } from 'lucide-react';

type Entry = {
  id: string; description?: string; category?: string; type?: string; amount: number; payment_method: string;
  entry_date?: string; payment_date?: string; created_at?: string; updated_at?: string;
  reference?: string | null; transaction_id?: string | null; notes?: string | null;
  effect_type?: string | null; source_wallet?: string | null; destination_wallet?: string | null;
  external_recipient_name?: string | null; external_recipient_institution?: string | null;
  external_recipient_account_last4?: string | null; provider_transaction_id?: string | null;
  provider_reference_number?: string | null; transfer_purpose?: string | null; provider_fee?: number | null;
  can_complete_internal_transfer?: boolean;
  payment_number?: string; cash_counted_amount?: number | null; cash_change_amount?: number | null;
  cash_breakdown?: Array<{ denomination: number; count: number; amount?: number; kind?: 'bill' | 'coin' }> | null;
  customer?: { full_name: string; account_number: string };
  collector?: { name: string };
  receiver?: { name: string };
  recorder?: { name: string };
  remittance?: { id?: string; status?: string; submitted_at?: string | null; liquidated_at?: string | null; received_at?: string | null; liquidator?: { name: string } };
};
type Wallet = { collections: number; processing_fees: number; cash_in: number; transfers_in: number; transfers_out: number; expenses: number; balance: number };
type CashCount = { id: string; counted_amount: number; expected_cash_balance: number; variance: number; breakdown: Array<{ denomination: number; count: number; amount: number; kind: 'bill' | 'coin' }>; notes?: string | null; created_at: string; counter?: { name: string } };
type CashPosition = { amount: number; baseline_at?: string | null; breakdown: CashCount['breakdown'] };
type InstallationIncentive = { id:string; work_date:string; pool_amount:number; eligible_count:number; status:string; ticket?:{ticket_number:string;customer?:{full_name:string;account_number:string}}; allocations:Array<{id:string;share_amount:number;status:string;user?:{name:string}}> };
type PaymongoPosition = { available: number | null; pending: number | null; live_balance: number | null; total_balance: number | null; next_payout_amount: number | null; next_payout_receive_at: string | null; livemode: boolean | null; status: 'available' | 'unavailable'; message: string | null };
type Data = { collections: Entry[]; cash_in: Entry[]; transfers: Entry[]; expenses: Entry[]; installation_incentives?:InstallationIncentive[]; wallets: Record<'cash' | 'gcash' | 'paymongo' | 'bpi' | 'landbank', Wallet>; enabled_wallets?:{bpi:boolean;landbank:boolean}; wallet_balance_as_of?: string; paymongo_account_position?: PaymongoPosition; cash_count?: CashCount | null; cash_denomination_position?: CashPosition };

function DailyOperationsPaymongoPosition({ position }: { position?: PaymongoPosition }): React.JSX.Element {
  if (window.location.hostname.toLowerCase() === 'app.solarnetportal.com') return <></>;
  if (!position || position.status !== 'available') {
    return <div className="mt-3 rounded-xl border border-dashed border-border p-2.5 text-[11px] text-muted-foreground"><b className="text-foreground">Live PayMongo money:</b> {position?.message ?? 'Loading provider balance…'}</div>;
  }

  return <div className="mt-3 rounded-xl border border-violet-200 bg-violet-50/70 p-2.5 text-[11px] dark:border-violet-900/70 dark:bg-violet-950/20">
    <div className="flex items-center justify-between gap-2"><b className="text-violet-900 dark:text-violet-200">Live PayMongo wallet · {position.livemode ? 'LIVE' : 'TEST'}</b><span className="font-bold text-foreground">{formatPHP(position.live_balance ?? position.available)}</span></div>
    <dl className="mt-2 space-y-1.5">
      <div className="flex items-center justify-between gap-2 rounded-lg bg-emerald-100/80 px-2 py-1.5 dark:bg-emerald-950/50"><dt className="font-semibold text-emerald-900 dark:text-emerald-200">Available to cash out</dt><dd className="font-black text-emerald-800 dark:text-emerald-200">{formatPHP(position.available)}</dd></div>
      <div className="flex items-center justify-between gap-2 rounded-lg bg-amber-100/80 px-2 py-1.5 dark:bg-amber-950/50"><dt className="font-semibold text-amber-900 dark:text-amber-200">Pending · not available</dt><dd className="font-black text-amber-800 dark:text-amber-200">{formatPHP(position.pending)}</dd></div>
    </dl>
    <p className="mt-2 leading-4 text-muted-foreground">The live wallet amount is PayMongo's exact available balance. Pending settlement is shown separately and is not added to the live figure.</p>
  </div>;
}
type Definition = { id: string; type: string; description: string; payment_method: string; effect_type?: string | null; source_wallet?: string | null; destination_wallet?: string | null; active?: boolean };
type CashAdvanceEmployee = { id:string; name:string; roles?: string[]; eligible?: boolean; partner_dividend_eligible?: boolean };

const CASH_DENOMINATIONS = [{ denomination: 1000, kind: 'bill' }, { denomination: 500, kind: 'bill' }, { denomination: 200, kind: 'bill' }, { denomination: 100, kind: 'bill' }, { denomination: 50, kind: 'bill' }, { denomination: 20, kind: 'bill' }, { denomination: 20, kind: 'coin' }, { denomination: 10, kind: 'coin' }, { denomination: 5, kind: 'coin' }, { denomination: 1, kind: 'coin' }] as const;
const cashKey = (denomination: number, kind: string): string => `${denomination}_${kind}`;

const METHOD_LABELS: Record<string, string> = {
  cash: 'Cash', gcash: 'GCash', paymongo: 'PayMongo', bank_bpi: 'BPI', bank_landbank: 'Landbank',
  add_to_cash: 'Add to Cash', add_to_gcash: 'Add to GCash',
  deposit_to_bpi: 'Deposit to BPI', deposit_to_landbank: 'Deposit to Landbank',
};

export default function OperationsLedgerPage(): React.JSX.Element {
  const { user } = useAuth();
  const roleNames = [user?.role, ...(user?.roles || []).map((item) => typeof item === 'string' ? item : item.name)].filter(Boolean);
  const canTopUpCash = roleNames.includes('super_admin');
  const canRecordAllDailyTransactions = roleNames.some((role) => ['super_admin', 'admin', 'office_admin', 'cashier'].includes(String(role)));
  const canManageDropdowns = canTopUpCash || Boolean(user?.permissions?.includes('edit-settings'));
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [month, setMonth] = useState(new Date().toISOString().slice(0, 7));
  const [periodMode, setPeriodMode] = useState<'day' | 'month'>('day');
  const [data, setData] = useState<Data | null>(null);
  const [definitions, setDefinitions] = useState<Definition[]>([]);
  const [type, setType] = useState('');
  const [description, setDescription] = useState('');
  const [definitionId, setDefinitionId] = useState('');
  const [amount, setAmount] = useState('');
  const [reference, setReference] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState('');
  const [masterOpen, setMasterOpen] = useState(false);
  const [masterForm, setMasterForm] = useState({ type: '', description: '', effect_type: 'expense', payment_method: 'cash', source_wallet: '' });
  const [isSavingMaster, setIsSavingMaster] = useState(false);
  const [showCashTopUp, setShowCashTopUp] = useState(false);
  const [topUp, setTopUp] = useState({ destination_wallet: 'cash', amount: '', reference: '', notes: '', confirmation: '' });
  const [isSavingTopUp, setIsSavingTopUp] = useState(false);
  const [cashCounts, setCashCounts] = useState<Record<number, number>>({});
  const [cashCountNotes, setCashCountNotes] = useState('');
  const [isSavingCashCount, setIsSavingCashCount] = useState(false);
  const [cashPanelOpen, setCashPanelOpen] = useState(false);
  const [movementCashCounts, setMovementCashCounts] = useState<Record<number, number>>({});
  const [detailEntry, setDetailEntry] = useState<Entry | null>(null);
  const [cashAdvanceEmployees, setCashAdvanceEmployees] = useState<CashAdvanceEmployee[]>([]);
  const [cashAdvanceEmployeeId, setCashAdvanceEmployeeId] = useState('');
  const [cashAdvancePaymentMode, setCashAdvancePaymentMode] = useState('');
  const [cashAdvanceBank, setCashAdvanceBank] = useState('');
  const [cashAdvanceTermMonths, setCashAdvanceTermMonths] = useState('');
  const [internalTransferEntryId, setInternalTransferEntryId] = useState<string | null>(null);
  const [internalTransferDestination, setInternalTransferDestination] = useState<'bpi' | 'landbank'>('bpi');
  const [internalTransferReference, setInternalTransferReference] = useState('');
  const [internalTransferNotes, setInternalTransferNotes] = useState('');
  const [internalTransferBusy, setInternalTransferBusy] = useState(false);

  const activeDefinitions = useMemo(() => definitions.filter((definition) => definition.active !== false), [definitions]);
  const isMoneyInDefinition = (definition: Definition): boolean => definition.effect_type === 'cash_in' && !definition.source_wallet && ['cash', 'gcash', 'bpi', 'landbank'].includes(String(definition.destination_wallet));
  const types = useMemo(() => [...new Set(activeDefinitions.map((definition) => definition.type))], [activeDefinitions]);
  const descriptions = useMemo(() => [...new Set(activeDefinitions.filter((definition) => definition.type === type).map((definition) => definition.description))], [activeDefinitions, type]);
  const paymentOptions = useMemo(() => activeDefinitions.filter((definition) => definition.type === type && definition.description === description), [activeDefinitions, type, description]);
  const selectedDefinition = useMemo(() => activeDefinitions.find((definition) => definition.id === definitionId), [activeDefinitions, definitionId]);
  const selectedCashAdvanceEmployee = useMemo(() => cashAdvanceEmployees.find((employee) => employee.id === cashAdvanceEmployeeId), [cashAdvanceEmployees, cashAdvanceEmployeeId]);
  const cashAdvanceDescriptions = useMemo(() => {
    if (!selectedCashAdvanceEmployee?.eligible) return [];
    const values = ['Employee Salary Advance', 'Purchase Advance'];
    if (selectedCashAdvanceEmployee.partner_dividend_eligible) values.push('Partners Dividend Advance');
    return values;
  }, [selectedCashAdvanceEmployee]);
  const availableDescriptions = type === 'C/A' ? cashAdvanceDescriptions : descriptions;
  const requiresAdvanceTerm = type === 'C/A' && ['Employee Salary Advance', 'Partners Dividend Advance'].includes(description);
  const movementTouchesCash = selectedDefinition?.source_wallet === 'cash' || selectedDefinition?.destination_wallet === 'cash';
  const movementBreakdown = useMemo(() => CASH_DENOMINATIONS.map(({ denomination, kind }) => ({ denomination, kind, count: Math.max(0, Number(movementCashCounts[cashKey(denomination, kind)] || 0)), amount: denomination * Math.max(0, Number(movementCashCounts[cashKey(denomination, kind)] || 0)) })), [movementCashCounts]);
  const cashBreakdown = useMemo(() => CASH_DENOMINATIONS.map(({ denomination, kind }) => ({ denomination, kind, count: Math.max(0, Number(cashCounts[cashKey(denomination, kind)] || 0)), amount: denomination * Math.max(0, Number(cashCounts[cashKey(denomination, kind)] || 0)) })), [cashCounts]);
  const cashCountedTotal = useMemo(() => cashBreakdown.reduce((total, row) => total + row.amount, 0), [cashBreakdown]);

  useEffect(() => {
    if (type !== 'C/A') return;
    const method = cashAdvancePaymentMode === 'cash'
      ? 'cash'
      : cashAdvancePaymentMode === 'gcash'
        ? 'gcash'
        : cashAdvancePaymentMode === 'bank' && cashAdvanceBank
          ? cashAdvanceBank === 'landbank' ? 'bank_landbank' : 'bank_bpi'
          : '';
    const match = method && description
      ? activeDefinitions.find((definition) => definition.type === 'C/A' && definition.description === description && definition.payment_method === method)
      : undefined;
    setDefinitionId(match?.id ?? '');
  }, [type, description, cashAdvancePaymentMode, cashAdvanceBank, activeDefinitions]);

  const load = async (): Promise<void> => {
    const periodParams = periodMode === 'month' ? { month } : { date };
    const [ledger, master, advanceEmployees] = await Promise.allSettled([
      api.get('/financial-entries', { params: periodParams }),
      api.get('/transaction-definitions', { params: { include_inactive: canManageDropdowns && masterOpen } }),
      api.get('/financial-entries/cash-advance-employees'),
    ]);

    if (ledger.status === 'fulfilled') setData(ledger.value.data.data);
    if (master.status === 'fulfilled') setDefinitions(master.value.data.data);
    if (advanceEmployees.status === 'fulfilled') setCashAdvanceEmployees(advanceEmployees.value.data.data);

    if (ledger.status === 'rejected' && master.status === 'rejected') {
      setError('Could not load Daily Operations or its transaction dropdowns. Check this user\'s payment permissions.');
    } else if (ledger.status === 'rejected') {
      setError('Transaction choices loaded, but the Daily Operations ledger could not be loaded.');
    } else if (master.status === 'rejected') {
      setError('Daily Operations loaded, but the transaction dropdowns could not be loaded. Check this user\'s View Payments permission.');
    } else {
      setError('');
    }
  };
  useEffect(() => { void load(); }, [date, month, periodMode, masterOpen, canManageDropdowns]);

  const completeInternalTransfer = async (entryId: string): Promise<void> => {
    if (internalTransferBusy) return;
    const enabledWallets = data?.enabled_wallets;
    if (internalTransferDestination === 'bpi' && enabledWallets?.bpi === false) {
      setError('BPI is disabled in payment settings.');
      return;
    }
    if (internalTransferDestination === 'landbank' && enabledWallets?.landbank === false) {
      setError('Landbank is disabled in payment settings.');
      return;
    }
    setInternalTransferBusy(true);
    setError('');
    try {
      await api.post(`/financial-monitoring/paymongo-outflows/${entryId}/complete-internal-transfer`, {
        destination_wallet: internalTransferDestination,
        reference: internalTransferReference.trim() || null,
        notes: internalTransferNotes.trim() || null,
      });
      setInternalTransferEntryId(null);
      setInternalTransferReference('');
      setInternalTransferNotes('');
      await load();
    } catch (requestError: any) {
      setError(requestError.response?.data?.message || 'Could not complete the internal transfer.');
    } finally {
      setInternalTransferBusy(false);
    }
  };

  const save = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    if (isSaving || !definitionId) return;
    const definition = activeDefinitions.find((item) => item.id === definitionId);
    if (type === 'C/A' && (!cashAdvanceEmployeeId || !cashAdvancePaymentMode || (cashAdvancePaymentMode === 'bank' && !cashAdvanceBank) || (requiresAdvanceTerm && !cashAdvanceTermMonths))) {
      setError('Complete the employee, purpose, payment mode, bank (if needed), and repayment term before saving this cash advance.');
      return;
    }
    if (!canRecordAllDailyTransactions && definition && isMoneyInDefinition(definition)) {
      setError('Only an Administrator, Office Administrator, Cashier, or Super Administrator can record this money-in transaction.');
      return;
    }
    setError(''); setIsSaving(true);
    try {
      await api.post('/financial-entries', {
        transaction_definition_id: definitionId,
        employee_id: type === 'C/A' ? cashAdvanceEmployeeId : null,
        advance_type: type === 'C/A' ? description : null,
        advance_payment_mode: type === 'C/A' ? cashAdvancePaymentMode : null,
        advance_bank: type === 'C/A' && cashAdvancePaymentMode === 'bank' ? cashAdvanceBank : null,
        repayment_term_months: type === 'C/A' && requiresAdvanceTerm ? Number(cashAdvanceTermMonths) : null,
        amount: Number(amount), entry_date: date, reference: reference || null,
        idempotency_key: crypto.randomUUID(),
        cash_breakdown: movementTouchesCash ? movementBreakdown.map(({ denomination, kind, count }) => ({ denomination, kind, count })) : null,
      });
      setType(''); setDescription(''); setDefinitionId(''); setAmount(''); setReference('');
      setCashAdvanceEmployeeId('');
      setCashAdvancePaymentMode(''); setCashAdvanceBank(''); setCashAdvanceTermMonths('');
      setMovementCashCounts({});
      await load();
    } catch (requestError: any) { setError(requestError.response?.data?.message || 'Could not save this record.'); }
    finally { setIsSaving(false); }
  };

  const saveMaster = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    if (isSavingMaster) return;
    setError(''); setIsSavingMaster(true);
    try {
      await api.post('/transaction-definitions', { ...masterForm, source_wallet: masterForm.source_wallet || null });
      setMasterForm({ type: '', description: '', effect_type: 'expense', payment_method: 'cash', source_wallet: '' });
      await load();
    } catch (requestError: any) { setError(requestError.response?.data?.message || 'Could not save this dropdown option.'); }
    finally { setIsSavingMaster(false); }
  };

  const deactivateMaster = async (definition: Definition): Promise<void> => {
    if (!window.confirm(`Remove “${definition.type} → ${definition.description} → ${METHOD_LABELS[definition.payment_method] ?? definition.payment_method}” from future dropdowns? Historical records will be kept.`)) return;
    setError('');
    try { await api.delete(`/transaction-definitions/${definition.id}`); await load(); }
    catch (requestError: any) { setError(requestError.response?.data?.message || 'Could not remove this dropdown option.'); }
  };

  const saveCashTopUp = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    if (isSavingTopUp || topUp.confirmation !== 'ADD WALLET TOP UP') return;
    setError(''); setIsSavingTopUp(true);
    try {
      const response = await api.post('/financial-entries/cash-top-up', {
        destination_wallet: topUp.destination_wallet,
        amount: Number(topUp.amount), entry_date: date, reference: topUp.reference.trim(), notes: topUp.notes.trim(),
        confirmation: topUp.confirmation, idempotency_key: crypto.randomUUID(),
      });
      setTopUp({ destination_wallet: 'cash', amount: '', reference: '', notes: '', confirmation: '' });
      setShowCashTopUp(false);
      await load();
      window.alert(response.data?.message || 'Cash top-up recorded.');
    } catch (requestError: any) { setError(requestError.response?.data?.message || 'Could not record the cash top-up.'); }
    finally { setIsSavingTopUp(false); }
  };

  const saveCashCount = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    if (isSavingCashCount || periodMode !== 'day') return;
    setError(''); setIsSavingCashCount(true);
    try {
      const response = await api.post('/financial-entries/cash-count', {
        count_date: date,
        breakdown: cashBreakdown.map(({ denomination, kind, count }) => ({ denomination, kind, count })),
        notes: cashCountNotes.trim() || null,
      });
      setCashCounts({}); setCashCountNotes('');
      await load();
      window.alert(response.data?.message || 'Physical cash count saved.');
    } catch (requestError: any) { setError(requestError.response?.data?.message || 'Could not save the physical cash count.'); }
    finally { setIsSavingCashCount(false); }
  };

  const isOutgoing = (item: Entry): boolean => item.effect_type === 'expense' || item.type === 'expense' || (item.effect_type === 'transfer' && Boolean(item.source_wallet));
  const ledgerAmount = (item: Entry): number => Math.abs(Number(item.amount));
  const list = (items: Entry[], empty: string) => <div className="mt-3 divide-y divide-border text-sm">{items.length ? items.map((item) => {
    const actor = item.remittance?.liquidator?.name
      ? `Liquidated by ${item.remittance.liquidator.name}`
      : item.collector?.name
        ? `Collected by ${item.collector.name}`
        : item.receiver?.name
          ? `Received by ${item.receiver.name}`
        : item.recorder?.name
          ? `Recorded by ${item.recorder.name}`
          : item.payment_method === 'mobile_money' ? 'Online payment' : 'System record';
    const outgoing = isOutgoing(item);
    return <div key={item.id} className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-2 py-2"><span className="min-w-0 break-words"><b>{item.category || item.customer?.full_name || 'Client collection'}</b><span className="ml-2 break-words">{item.description || item.customer?.account_number || ''}</span><span className="ml-2 break-words text-muted-foreground">{METHOD_LABELS[item.payment_method] ?? item.payment_method}</span><small className="mt-1 block break-words text-xs text-muted-foreground">{actor}</small></span><span className="flex max-w-[8rem] flex-col items-end gap-1"><b className={`max-w-full break-all text-right text-xs sm:text-sm ${outgoing ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-700 dark:text-emerald-400'}`}>{formatPHP(ledgerAmount(item))}</b><button type="button" onClick={() => setDetailEntry(item)} className="inline-flex h-7 max-w-full items-center gap-1 rounded-md border border-input bg-background px-1.5 text-[10px] font-semibold leading-none text-foreground hover:bg-muted sm:px-2 sm:text-xs" aria-label={`View details for ${item.category || item.customer?.full_name || 'transaction'}`} title="View transaction details"><Eye className="h-3 w-3 shrink-0" /><span className="hidden sm:inline">Details</span></button>{item.can_complete_internal_transfer && <>{internalTransferEntryId === item.id ? <div className="mt-1 w-48 rounded-lg border border-primary/30 bg-muted p-2 text-left"><label className="block text-[10px] font-semibold text-foreground">Deposit to<select value={internalTransferDestination} onChange={(event) => setInternalTransferDestination(event.target.value as 'bpi' | 'landbank')} className="mt-1 w-full rounded border border-input bg-background p-1.5 text-xs text-foreground"><option value="bpi" disabled={data?.enabled_wallets?.bpi === false}>BPI</option><option value="landbank" disabled={data?.enabled_wallets?.landbank === false}>Landbank</option></select></label><input value={internalTransferReference} onChange={(event) => setInternalTransferReference(event.target.value)} className="mt-1 w-full rounded border border-input bg-background p-1.5 text-[10px] text-foreground" placeholder="Reference (optional)" /><input value={internalTransferNotes} onChange={(event) => setInternalTransferNotes(event.target.value)} className="mt-1 w-full rounded border border-input bg-background p-1.5 text-[10px] text-foreground" placeholder="Note (optional)" /><div className="mt-1 flex gap-1"><button type="button" disabled={internalTransferBusy} onClick={() => void completeInternalTransfer(item.id)} className="rounded bg-primary px-1.5 py-1 text-[10px] font-bold text-primary-foreground disabled:opacity-50">{internalTransferBusy ? 'Saving…' : 'Save'}</button><button type="button" disabled={internalTransferBusy} onClick={() => setInternalTransferEntryId(null)} className="rounded border border-input px-1.5 py-1 text-[10px] font-semibold text-foreground">Cancel</button></div></div> : <button type="button" onClick={() => { setInternalTransferEntryId(item.id); setInternalTransferDestination(data?.enabled_wallets?.bpi !== false ? 'bpi' : 'landbank'); }} className="rounded border border-primary/40 bg-primary/10 px-1.5 py-1 text-[10px] font-semibold text-primary hover:bg-primary/20">Finish internal transfer</button>}</>}</span></div>;
  }) : <p className="py-3 text-muted-foreground">{empty}</p>}</div>;
  const wallets: Array<['cash' | 'gcash' | 'bpi' | 'landbank', string, string]> = ([['cash', 'Cash', 'text-emerald-600'], ['gcash', 'GCash + PayMongo', 'text-violet-600'], ['bpi', 'BPI', 'text-blue-600'], ['landbank', 'Landbank', 'text-cyan-600']] as Array<['cash' | 'gcash' | 'bpi' | 'landbank', string, string]>).filter(([key])=>key==='bpi'?data?.enabled_wallets?.bpi!==false:key==='landbank'?data?.enabled_wallets?.landbank!==false:true);

  const cashMovementFields = movementTouchesCash && <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 dark:border-amber-800 dark:bg-amber-950/30"><p className="text-xs font-bold text-amber-950 dark:text-amber-100">Cash denominations required</p><p className="mt-1 text-xs text-amber-800 dark:text-amber-200">Enter the bills and coins physically added or released. The total must equal the transaction amount.</p><div className="mt-3 grid grid-cols-3 gap-2">{movementBreakdown.map((row) => <label key={cashKey(row.denomination, row.kind)} className="text-xs font-semibold text-foreground">₱{row.denomination.toLocaleString('en-PH')} {row.kind}<input min="0" max="100000" inputMode="numeric" type="number" value={movementCashCounts[cashKey(row.denomination, row.kind)] || ''} onChange={(event) => setMovementCashCounts((current) => ({ ...current, [cashKey(row.denomination, row.kind)]: Math.max(0, Math.trunc(Number(event.target.value) || 0)) }))} className="mt-1 w-full rounded border border-amber-300 bg-white p-2 text-gray-950" /></label>)}</div><p className="mt-3 text-right text-sm font-black text-amber-950 dark:text-amber-100">Denomination total: {formatPHP(movementBreakdown.reduce((total, row) => total + row.amount, 0))}</p></div>;

  const openCashBreakdown = (): void => { const rows = data?.cash_denomination_position?.breakdown ?? data?.cash_count?.breakdown ?? []; setCashCounts(Object.fromEntries(rows.map((row) => [cashKey(row.denomination, row.kind || (row.denomination >= 20 ? 'bill' : 'coin')), Math.max(0, row.count)]))); setCashPanelOpen(true); };
  const cashBreakdownButton = <button type="button" onClick={openCashBreakdown} className="self-end rounded-lg border border-emerald-400 bg-emerald-50 px-3 py-2 text-left shadow-sm transition hover:bg-emerald-100 dark:border-emerald-700 dark:bg-emerald-950/40 dark:hover:bg-emerald-900/50"><span className="block text-[10px] font-bold uppercase tracking-wide text-emerald-700 dark:text-emerald-300">Cash breakdown</span><span className="block text-sm font-black leading-tight text-emerald-900 dark:text-emerald-100">{formatPHP(Number(data?.cash_denomination_position?.amount ?? data?.cash_count?.counted_amount ?? 0))}</span></button>;
  const detailModal = detailEntry && <div className="fixed inset-0 z-[60] overflow-y-auto bg-black/65 p-3 sm:p-6"><article className="mx-auto max-w-2xl rounded-2xl border border-border bg-card shadow-2xl"><header className="flex items-start justify-between gap-4 border-b border-border p-5"><div><p className="text-xs font-bold uppercase tracking-wide text-primary">Transaction details</p><h2 className="mt-1 text-xl font-black text-foreground">{detailEntry.category || detailEntry.customer?.full_name || detailEntry.description || 'Daily operation'}</h2><p className="mt-1 text-sm text-muted-foreground">Record ID: {detailEntry.id}</p></div><button type="button" onClick={() => setDetailEntry(null)} className="rounded-lg border border-input p-2 text-foreground hover:bg-muted" aria-label="Close transaction details"><X className="h-5 w-5" /></button></header><div className="space-y-5 p-5"><div className="grid gap-3 sm:grid-cols-2"><div className="rounded-xl bg-muted p-3"><p className="text-xs text-muted-foreground">Amount</p><p className={`text-xl font-black ${isOutgoing(detailEntry) ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-700 dark:text-emerald-400'}`}>{formatPHP(ledgerAmount(detailEntry))}</p></div><div className="rounded-xl bg-muted p-3"><p className="text-xs text-muted-foreground">Payment channel</p><p className="font-bold text-foreground">{METHOD_LABELS[detailEntry.payment_method] ?? detailEntry.payment_method ?? 'Not recorded'}</p></div></div><dl className="grid gap-x-5 gap-y-3 text-sm sm:grid-cols-2">{[
    ['Type', detailEntry.type || detailEntry.effect_type], ['Description', detailEntry.description], ['Transfer purpose', detailEntry.transfer_purpose], ['Customer', detailEntry.customer ? `${detailEntry.customer.full_name} (${detailEntry.customer.account_number})` : null], ['Payment receipt', detailEntry.payment_number], ['Reference', detailEntry.reference], ['Transaction ID', detailEntry.transaction_id], ['Source wallet', detailEntry.source_wallet], ['Destination wallet', detailEntry.destination_wallet], ['Sent to', detailEntry.external_recipient_name], ['Recipient institution', detailEntry.external_recipient_institution], ['Recipient account', detailEntry.external_recipient_account_last4 ? `Ending ${detailEntry.external_recipient_account_last4}` : null], ['Provider transaction', detailEntry.provider_transaction_id], ['Provider reference', detailEntry.provider_reference_number], ['Provider fee', detailEntry.provider_fee ? formatPHP(detailEntry.provider_fee) : null], ['Recorded by', detailEntry.recorder?.name || detailEntry.receiver?.name || detailEntry.collector?.name || (detailEntry.provider_transaction_id ? 'PayMongo verified webhook' : null)], ['Entry/payment date', detailEntry.entry_date || detailEntry.payment_date], ['Created timestamp', detailEntry.created_at], ['Updated timestamp', detailEntry.updated_at], ['Liquidated timestamp', detailEntry.remittance?.liquidated_at], ['Received timestamp', detailEntry.remittance?.received_at], ['Notes', detailEntry.notes],
  ].filter((row) => row[1]).map(([label, value]) => <div key={label}><dt className="text-xs font-semibold text-muted-foreground">{label}</dt><dd className="mt-0.5 break-words font-medium text-foreground">{String(value).includes('T') && (label.includes('timestamp') || label.includes('date')) ? new Date(String(value)).toLocaleString('en-PH') : String(value)}</dd></div>)}</dl>{detailEntry.cash_breakdown && detailEntry.cash_breakdown.some((line) => Number(line.count) > 0) && <section><h3 className="font-bold text-foreground">Cash denominations</h3><div className="mt-2 overflow-hidden rounded-xl border border-border"><table className="w-full text-sm"><thead className="bg-muted text-left text-xs uppercase text-muted-foreground"><tr><th className="p-3">Pieces</th><th className="p-3">Denomination</th><th className="p-3">Type</th><th className="p-3 text-right">Amount</th></tr></thead><tbody>{detailEntry.cash_breakdown.filter((line) => Number(line.count) > 0).map((line, index) => <tr key={`${line.denomination}-${line.kind || 'cash'}-${index}`} className="border-t border-border"><td className="p-3 font-bold">{line.count}</td><td className="p-3">{formatPHP(line.denomination)}</td><td className="p-3 capitalize">{line.kind || (line.denomination >= 20 ? 'bill' : 'coin')}</td><td className="p-3 text-right font-bold">{formatPHP(Number(line.amount ?? line.denomination * line.count))}</td></tr>)}</tbody></table></div><p className="mt-2 text-right text-sm font-black text-foreground">Total: {formatPHP(detailEntry.cash_breakdown.reduce((sum, line) => sum + Number(line.amount ?? line.denomination * line.count), 0))}</p></section>}{detailEntry.cash_counted_amount != null && <p className="rounded-lg bg-muted p-3 text-sm text-foreground">Cash counted: <b>{formatPHP(Number(detailEntry.cash_counted_amount))}</b>{Number(detailEntry.cash_change_amount || 0) > 0 ? <> · Change: <b>{formatPHP(Number(detailEntry.cash_change_amount))}</b></> : null}</p>}</div></article></div>;
  const cashReconciliation = cashPanelOpen && <div className="fixed inset-0 z-50 overflow-y-auto bg-black/65 p-3 sm:p-6"><div className="mx-auto max-w-5xl rounded-2xl bg-background p-3 shadow-2xl"><div className="mb-3 flex justify-end"><button type="button" onClick={() => setCashPanelOpen(false)} className="rounded-lg border border-input bg-card px-4 py-2 text-sm font-bold text-foreground">Close cash breakdown</button></div><section className="grid gap-5 lg:grid-cols-[minmax(0,1.2fr)_minmax(18rem,.8fr)]">
    <form onSubmit={saveCashCount} className="rounded-2xl border border-emerald-300 bg-card p-5 shadow-sm dark:border-emerald-800">
      <div className="flex flex-wrap items-start justify-between gap-3"><div><h2 className="font-bold text-foreground">Cash breakdown</h2><p className="mt-1 text-sm text-muted-foreground">Count physical cash for {date}. This reconciles the Cash wallet and does not create income.</p></div><div className="rounded-xl bg-emerald-50 px-4 py-2 text-right dark:bg-emerald-950/40"><p className="text-xs font-semibold text-emerald-800 dark:text-emerald-300">Physical total</p><p className="text-xl font-black text-emerald-700 dark:text-emerald-300">{formatPHP(cashCountedTotal)}</p></div></div>
      <div className="mt-4 overflow-hidden rounded-xl border border-border"><table className="w-full text-sm"><thead className="bg-muted/70 text-left text-xs uppercase tracking-wide text-muted-foreground"><tr><th className="p-3">No. of pcs</th><th className="p-3">Denomination</th><th className="p-3">Type</th><th className="p-3 text-right">Amount</th></tr></thead><tbody>{cashBreakdown.map((row) => <tr key={cashKey(row.denomination, row.kind)} className="border-t border-border"><td className="p-2"><input aria-label={`Pieces of ${row.denomination} ${row.kind}`} min="0" max="100000" inputMode="numeric" type="number" value={cashCounts[cashKey(row.denomination, row.kind)] || ''} onChange={(event) => setCashCounts((current) => ({ ...current, [cashKey(row.denomination, row.kind)]: Math.max(0, Math.trunc(Number(event.target.value) || 0)) }))} className="w-24 rounded-lg border border-input bg-background px-3 py-2 text-foreground" /></td><td className="p-3 font-bold text-foreground">₱{row.denomination.toLocaleString('en-PH')}</td><td className="p-3 text-xs font-semibold uppercase text-muted-foreground">{row.kind === 'bill' ? 'Bills' : 'Coins'}</td><td className="p-3 text-right font-bold text-foreground">{formatPHP(row.amount)}</td></tr>)}</tbody></table></div>
      <textarea value={cashCountNotes} onChange={(event) => setCashCountNotes(event.target.value)} rows={2} maxLength={1000} placeholder="Count notes (optional)" className="mt-3 w-full rounded-lg border border-input bg-background p-3 text-sm text-foreground" />
      <button disabled={isSavingCashCount || periodMode !== 'day'} className="mt-3 w-full rounded-xl bg-emerald-600 px-4 py-3 font-bold text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50">{isSavingCashCount ? 'Saving cash count…' : periodMode === 'month' ? 'Choose a specific date to save' : 'Save daily cash count'}</button>
    </form>
    <article className="rounded-2xl border border-border bg-card p-5"><h2 className="font-bold text-foreground">Latest reconciliation</h2>{data?.cash_count ? <div className="mt-4 space-y-3"><div><p className="text-xs text-muted-foreground">Physical cash counted</p><p className="text-2xl font-black text-foreground">{formatPHP(Number(data.cash_count.counted_amount))}</p></div><div className="grid grid-cols-2 gap-3"><div className="rounded-xl bg-muted p-3"><p className="text-xs text-muted-foreground">Ledger cash</p><p className="font-bold text-foreground">{formatPHP(Number(data.cash_count.expected_cash_balance))}</p></div><div className={`rounded-xl p-3 ${Number(data.cash_count.variance) === 0 ? 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300' : 'bg-amber-50 text-amber-900 dark:bg-amber-950/40 dark:text-amber-200'}`}><p className="text-xs">Variance</p><p className="font-bold">{formatPHP(Number(data.cash_count.variance))}</p></div></div><div className="flex flex-wrap gap-2">{data.cash_count.breakdown.filter((row) => row.count > 0).map((row) => <span key={cashKey(row.denomination, row.kind || (row.denomination >= 20 ? 'bill' : 'coin'))} className="rounded-full border border-border bg-muted px-3 py-1 text-xs font-semibold text-foreground">{row.count} × ₱{row.denomination.toLocaleString('en-PH')} {row.kind || (row.denomination >= 20 ? 'bill' : 'coin')} = {formatPHP(row.amount)}</span>)}</div><p className="text-xs text-muted-foreground">Counted by {data.cash_count.counter?.name || 'authorized staff'} · {new Date(data.cash_count.created_at).toLocaleString('en-PH')}</p>{data.cash_count.notes && <p className="rounded-lg bg-muted p-3 text-sm text-foreground">{data.cash_count.notes}</p>}</div> : <p className="mt-4 text-sm text-muted-foreground">No physical cash count has been saved for this date.</p>}</article>
  </section></div></div>;

  return <DashboardLayout><main className="mx-auto max-w-6xl space-y-6">{cashReconciliation}{detailModal}
    <div className="flex flex-wrap justify-between gap-3"><div><h1 className="text-3xl font-bold text-foreground">Daily Operations</h1><p className="mt-1 text-muted-foreground">{periodMode === 'month' ? `Viewing all transactions for ${month}.` : `Viewing transactions for ${date}.`} New records use the selected date.</p></div><div className="flex flex-wrap gap-2">{canTopUpCash && <button type="button" onClick={() => setShowCashTopUp((open) => !open)} className="self-end rounded-lg bg-amber-500 px-3 py-2 text-sm font-bold text-slate-950 shadow-sm hover:bg-amber-400">{showCashTopUp ? 'Cancel wallet top-up' : 'Top up Cash / GCash / Banks'}</button>}{canManageDropdowns && <button type="button" onClick={() => setMasterOpen((open) => !open)} className="rounded-lg border border-input bg-background px-3 py-2 text-sm font-medium text-foreground">{masterOpen ? 'Close dropdown settings' : 'Manage dropdowns'}</button>}<label className="rounded-lg bg-blue-600 px-3 py-2 text-xs font-semibold text-white shadow-sm">Specific date<input type="date" value={date} onChange={(event) => { setDate(event.target.value); setPeriodMode('day'); }} className="mt-1 block w-full cursor-pointer rounded-md border border-blue-300 bg-white px-2 py-1.5 text-sm font-semibold text-blue-950 [color-scheme:light]" /></label><label className="rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white shadow-sm">Month<input type="month" value={month} onChange={(event) => { setMonth(event.target.value); setPeriodMode('month'); }} className="mt-1 block w-full cursor-pointer rounded-md border border-emerald-300 bg-white px-2 py-1.5 text-sm font-semibold text-emerald-950 [color-scheme:light]" /></label><button type="button" onClick={() => { setDate(new Date().toISOString().slice(0, 10)); setPeriodMode('day'); }} className="self-end rounded-lg bg-blue-600 px-3 py-2 text-sm font-semibold text-white shadow-sm hover:bg-blue-700">Today</button>{cashBreakdownButton}</div></div>
    {error && <p className="rounded-lg bg-red-50 p-3 text-red-700">{error}</p>}
    <section className="rounded-2xl border border-border bg-card p-5"><h2 className="font-semibold text-foreground">New installation incentives</h2><p className="mt-1 text-xs text-muted-foreground">Each approved new client creates a ₱500 incentive pool, divided equally among regular technicians/linemen who are still clocked in when the installation is approved. Staff who already clocked out receive no share. The 1st–15th period is released on the 15th; the 16th–30th period is released on the 30th (or the last day of a short month). No wallet is reduced until payroll is released.</p><div className="mt-3 divide-y divide-border">{data?.installation_incentives?.length?data.installation_incentives.map(pool=><article key={pool.id} className="py-3"><div className="flex flex-wrap justify-between gap-2"><div><b className="text-foreground">{pool.ticket?.customer?.full_name||'New client installation'}</b><p className="text-xs text-muted-foreground">{pool.ticket?.ticket_number} · {new Date(pool.work_date).toLocaleDateString('en-PH')} · {pool.eligible_count} eligible on-duty staff</p></div><b className="text-emerald-700 dark:text-emerald-300">{formatPHP(pool.pool_amount)}</b></div><div className="mt-2 flex flex-wrap gap-2">{pool.allocations.length?pool.allocations.map(allocation=><span key={allocation.id} className="rounded-full bg-primary/10 px-3 py-1 text-xs font-semibold text-primary">{allocation.user?.name}: {formatPHP(allocation.share_amount)}</span>):<span className="text-xs font-semibold text-amber-700 dark:text-amber-300">No regular technician/lineman was clocked in; no share allocated.</span>}</div></article>):<p className="py-4 text-sm text-muted-foreground">No approved new-client installation incentives for this period.</p>}</div></section>
    {canTopUpCash && showCashTopUp && <form onSubmit={saveCashTopUp} className="rounded-2xl border border-amber-300 bg-amber-50 p-5 dark:border-amber-700 dark:bg-amber-950/30"><h2 className="font-bold text-amber-950 dark:text-amber-100">Super Administrator wallet top-up</h2><p className="mt-1 text-sm text-amber-900 dark:text-amber-200">Adds new funds to Cash, GCash, BPI, or Landbank as a permanent, attributed ledger entry. This is not a customer collection or internal transfer.</p><div className="mt-4 grid gap-3 sm:grid-cols-2"><label className="text-xs font-semibold">Destination wallet *<select required value={topUp.destination_wallet} onChange={(e) => setTopUp({ ...topUp, destination_wallet: e.target.value })} className="mt-1 w-full rounded-lg border border-amber-300 bg-white p-2 text-gray-950"><option value="cash">Cash</option><option value="gcash">GCash</option><option value="bpi">BPI</option><option value="landbank">Landbank</option></select></label><label className="text-xs font-semibold">Amount<input required min="0.01" step="0.01" type="number" value={topUp.amount} onChange={(e) => setTopUp({ ...topUp, amount: e.target.value })} className="mt-1 w-full rounded-lg border border-amber-300 bg-white p-2 text-gray-950" /></label><label className="text-xs font-semibold sm:col-span-2">Source reference / receipt *<input required value={topUp.reference} onChange={(e) => setTopUp({ ...topUp, reference: e.target.value })} className="mt-1 w-full rounded-lg border border-amber-300 bg-white p-2 text-gray-950" placeholder="Owner funding receipt, GCash reference, deposit slip, or bank reference" /></label><label className="text-xs font-semibold sm:col-span-2">Reason / source of funds *<textarea required minLength={3} value={topUp.notes} onChange={(e) => setTopUp({ ...topUp, notes: e.target.value })} className="mt-1 w-full rounded-lg border border-amber-300 bg-white p-2 text-gray-950" rows={2} /></label><label className="text-xs font-semibold sm:col-span-2">Type ADD WALLET TOP UP to confirm<input required value={topUp.confirmation} onChange={(e) => setTopUp({ ...topUp, confirmation: e.target.value })} className="mt-1 w-full rounded-lg border border-amber-300 bg-white p-2 text-gray-950" /></label><button disabled={isSavingTopUp || topUp.confirmation !== 'ADD WALLET TOP UP'} className="rounded-lg bg-amber-500 p-2 font-bold text-slate-950 disabled:cursor-not-allowed disabled:opacity-50 sm:col-span-2">{isSavingTopUp ? 'Recording…' : 'Record wallet top-up'}</button></div></form>}
    <section><p className="mb-2 text-xs text-muted-foreground">Overall wallet balances through {data?.wallet_balance_as_of || 'today'}; previous months remain included even when the transaction list is filtered.</p><div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">{wallets.map(([key, name, color]) => { const base = data?.wallets?.[key] ?? { collections: 0, processing_fees: 0, cash_in: 0, transfers_in: 0, transfers_out: 0, expenses: 0, balance: 0 }; const availableBaseBalance = key === 'gcash' ? Math.max(0, base.balance) : base.balance; const provider = key === 'gcash' ? data?.wallets?.paymongo : undefined; const wallet = provider ? { collections: base.collections + provider.collections, processing_fees: base.processing_fees + provider.processing_fees, cash_in: base.cash_in + provider.cash_in, transfers_in: base.transfers_in + provider.transfers_in, transfers_out: base.transfers_out + provider.transfers_out, expenses: base.expenses + provider.expenses, balance: base.balance + provider.balance } : base; const livePaymongoAvailable = data?.paymongo_account_position?.status === 'available' ? data.paymongo_account_position.available : null; const usableBalance = key === 'gcash' && livePaymongoAvailable !== null ? availableBaseBalance + livePaymongoAvailable : wallet.balance; return <article key={key} className="rounded-2xl border border-border bg-card p-5"><p className="text-sm text-muted-foreground">Overall {name} {key === 'gcash' ? 'available ' : ''}balance</p><p className={`mt-2 text-2xl font-bold ${color}`}>{formatPHP(usableBalance)}</p>{key === 'gcash' && livePaymongoAvailable !== null && <p className="mt-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">Direct GCash available + live PayMongo available</p>}<p className="mt-2 text-xs text-muted-foreground">All collections {formatPHP(wallet.collections)} · Provider fees {formatPHP(wallet.processing_fees)} · All in {formatPHP(wallet.cash_in + wallet.transfers_in)} · All out {formatPHP(wallet.expenses + wallet.transfers_out)}</p>{key === 'gcash' && provider && <><div className="mt-3 grid grid-cols-2 gap-2 rounded-xl bg-muted p-2.5 text-[11px]"><div><span className="text-muted-foreground">Direct GCash available</span><p className="font-semibold text-foreground">{formatPHP(availableBaseBalance)}</p></div><div><span className="text-muted-foreground">PayMongo net ledger</span><p className="font-semibold text-foreground">{formatPHP(provider.balance)}</p></div></div><DailyOperationsPaymongoPosition position={data?.paymongo_account_position} /></>}{key === 'cash' && <p className="mt-2 text-[11px] text-emerald-700 dark:text-emerald-400">Collector cash is added only after cashier liquidation.</p>}</article>; })}</div></section>
    {canManageDropdowns && masterOpen && <section className="rounded-2xl border border-border bg-card p-5">
      <h2 className="font-semibold text-foreground">Transaction dropdown settings</h2>
      <p className="mt-1 text-sm text-muted-foreground">Define the record nature separately from its wallet. Cash, GCash, BPI, and Landbank are channels—not expense names.</p>
      <div className="mt-5 grid gap-6 lg:grid-cols-2">
        <form onSubmit={saveMaster} className="grid gap-3 sm:grid-cols-2">
          <label className="text-xs font-semibold text-muted-foreground">Record nature<select required value={masterForm.effect_type} onChange={(event) => { const effect_type = event.target.value; setMasterForm({ ...masterForm, effect_type, payment_method: effect_type === 'expense' ? 'cash' : 'add_to_cash', source_wallet: '' }); }} className="mt-1 w-full rounded-lg border border-input bg-background p-2 text-foreground"><option value="expense">Expense / money out</option><option value="cash_in">New funds / money in</option><option value="transfer">Internal wallet transfer</option></select></label>
          <label className="text-xs font-semibold text-muted-foreground">Type<input required value={masterForm.type} onChange={(event) => setMasterForm({ ...masterForm, type: event.target.value })} placeholder="e.g. Owner funding" className="mt-1 w-full rounded-lg border border-input bg-background p-2 text-foreground" /></label>
          <label className="text-xs font-semibold text-muted-foreground">Description<input required value={masterForm.description} onChange={(event) => setMasterForm({ ...masterForm, description: event.target.value })} placeholder="e.g. Working capital" className="mt-1 w-full rounded-lg border border-input bg-background p-2 text-foreground" /></label>
          <label className="text-xs font-semibold text-muted-foreground">{masterForm.effect_type === 'expense' ? 'Paid from wallet' : 'Destination wallet'}<select value={masterForm.payment_method} onChange={(event) => setMasterForm({ ...masterForm, payment_method: event.target.value })} className="mt-1 w-full rounded-lg border border-input bg-background p-2 text-foreground">{masterForm.effect_type === 'expense' ? <><option value="cash">Cash</option><option value="gcash">GCash</option><option value="bank_bpi">BPI</option><option value="bank_landbank">Landbank</option></> : <><option value="add_to_cash">Cash</option><option value="add_to_gcash">GCash</option><option value="deposit_to_bpi">BPI</option><option value="deposit_to_landbank">Landbank</option></>}</select></label>
          {masterForm.effect_type === 'transfer' && <label className="text-xs font-semibold text-muted-foreground sm:col-span-2">Source wallet<select required value={masterForm.source_wallet} onChange={(event) => setMasterForm({ ...masterForm, source_wallet: event.target.value })} className="mt-1 w-full rounded-lg border border-input bg-background p-2 text-foreground"><option value="">Select source wallet</option><option value="cash">Cash</option><option value="gcash">GCash</option><option value="bpi">BPI</option><option value="landbank">Landbank</option></select></label>}
          <button disabled={isSavingMaster} className="rounded-lg bg-primary p-2 font-semibold text-primary-foreground disabled:opacity-50 sm:col-span-2">{isSavingMaster ? 'Saving…' : 'Add dropdown option'}</button>
        </form>
        <div className="max-h-72 overflow-auto rounded-lg border border-border"><table className="w-full text-left text-xs"><thead className="sticky top-0 bg-card text-muted-foreground"><tr><th className="p-2">Type</th><th className="p-2">Description</th><th className="p-2">Nature</th><th className="p-2">Wallet</th><th className="p-2">Status</th><th className="p-2"></th></tr></thead><tbody>{definitions.map((definition) => <tr key={definition.id} className="border-t border-border"><td className="p-2">{definition.type}</td><td className="p-2">{definition.description}</td><td className="p-2">{definition.effect_type === 'cash_in' ? 'Money in' : definition.effect_type === 'transfer' ? 'Transfer' : 'Expense'}</td><td className="p-2">{METHOD_LABELS[definition.payment_method] ?? definition.payment_method}</td><td className="p-2">{definition.active === false ? 'Inactive' : 'Active'}</td><td className="p-2">{definition.active !== false && <button type="button" onClick={() => void deactivateMaster(definition)} className="text-red-600 hover:underline">Remove</button>}</td></tr>)}</tbody></table></div>
      </div>
    </section>}
    <section className="grid gap-6 lg:grid-cols-3"><form onSubmit={save} className="rounded-2xl border border-border bg-card p-5"><h2 className="font-semibold text-foreground">Add daily record</h2><p className="mt-1 text-xs text-muted-foreground">Choose each field in order. Invalid combinations cannot be saved.</p><p className="mt-2 rounded-lg bg-violet-50 p-2 text-[11px] leading-4 text-violet-900 dark:bg-violet-950/30 dark:text-violet-200"><b>Wallet safety:</b> Direct GCash and PayMongo are displayed together but spent separately. Manual GCash records cannot move PayMongo money. Transfers made on PayMongo's official dashboard reduce the live balance and are recorded automatically after verification.</p><div className="mt-4 space-y-3">
       <label className="block text-xs font-semibold text-muted-foreground">Type of transaction<select required value={type} onChange={(event) => { setType(event.target.value); setDescription(''); setDefinitionId(''); setCashAdvanceEmployeeId(''); setCashAdvancePaymentMode(''); setCashAdvanceBank(''); setCashAdvanceTermMonths(''); }} className="mt-1 w-full rounded-lg border border-input bg-background p-2 text-sm text-foreground"><option value="">Select transaction type</option>{types.map((item) => <option key={item} value={item}>{item}</option>)}</select></label>
       {type==='C/A'&&<label className="block text-xs font-semibold text-muted-foreground">Employee / application user<select required value={cashAdvanceEmployeeId} onChange={event=>{setCashAdvanceEmployeeId(event.target.value);setDescription('');setDefinitionId('');setCashAdvancePaymentMode('');setCashAdvanceBank('');setCashAdvanceTermMonths('');}} className="mt-1 w-full rounded-lg border border-input bg-background p-2 text-sm text-foreground"><option value="">Select employee or user</option>{cashAdvanceEmployees.map(employee=><option key={employee.id} value={employee.id} disabled={!employee.eligible}>{employee.name}{employee.roles?.length ? ` — ${employee.roles.join(', ')}` : ''}{!employee.eligible ? ' — payroll setup required' : ''}</option>)}</select><span className="mt-1 block text-[11px] font-normal text-muted-foreground">Payroll-eligible active employees and application users are listed. Termed advances are deducted on the 30th payroll up to available salary.</span></label>}
       <label className="block text-xs font-semibold text-muted-foreground">Description<select required disabled={!type || (type==='C/A' && !cashAdvanceEmployeeId)} value={description} onChange={(event) => { setDescription(event.target.value); setDefinitionId(''); setCashAdvancePaymentMode(''); setCashAdvanceBank(''); setCashAdvanceTermMonths(''); }} className="mt-1 w-full rounded-lg border border-input bg-background p-2 text-sm text-foreground disabled:opacity-50"><option value="">{type ? (type === 'C/A' && !cashAdvanceEmployeeId ? 'Select an employee first' : 'Select description') : 'Select a type first'}</option>{availableDescriptions.map((item) => <option key={item} value={item}>{item}</option>)}</select></label>
       {type==='C/A' && <>
         <label className="block text-xs font-semibold text-muted-foreground">Payment mode<select required disabled={!description} value={cashAdvancePaymentMode} onChange={(event) => { setCashAdvancePaymentMode(event.target.value); setCashAdvanceBank(''); setDefinitionId(''); }} className="mt-1 w-full rounded-lg border border-input bg-background p-2 text-sm text-foreground disabled:opacity-50"><option value="">{description ? 'Select payment mode' : 'Select a description first'}</option><option value="cash">Cash</option><option value="gcash">GCash</option><option value="bank">Bank</option></select></label>
         {cashAdvancePaymentMode==='bank' && <label className="block text-xs font-semibold text-muted-foreground">Bank<select required value={cashAdvanceBank} onChange={(event) => { setCashAdvanceBank(event.target.value); setDefinitionId(''); }} className="mt-1 w-full rounded-lg border border-input bg-background p-2 text-sm text-foreground"><option value="">Select bank</option><option value="bpi">BPI</option><option value="landbank">LandBank</option></select></label>}
         {requiresAdvanceTerm && <label className="block text-xs font-semibold text-muted-foreground">Term of payment<select required value={cashAdvanceTermMonths} onChange={(event) => setCashAdvanceTermMonths(event.target.value)} className="mt-1 w-full rounded-lg border border-input bg-background p-2 text-sm text-foreground"><option value="">Select term</option><option value="1">1 month</option><option value="2">2 months</option><option value="3">3 months</option></select></label>}
       </>}
       {type !== 'C/A' && <>
      <label className="block text-xs font-semibold text-muted-foreground">Payment method<select required disabled={!description} value={definitionId} onChange={(event) => setDefinitionId(event.target.value)} className="mt-1 w-full rounded-lg border border-input bg-background p-2 text-sm text-foreground disabled:opacity-50"><option value="">{description ? 'Select payment method' : 'Select a description first'}</option>{paymentOptions.map((option) => {const restricted=!canRecordAllDailyTransactions&&isMoneyInDefinition(option);return <option key={option.id} value={option.id} disabled={restricted}>{METHOD_LABELS[option.payment_method] ?? option.payment_method}{restricted?' — Office finance staff only':''}</option>})}</select>{!canRecordAllDailyTransactions&&paymentOptions.some(isMoneyInDefinition)&&<span className="mt-1 block text-[11px] font-normal text-muted-foreground">Money-in records require an Administrator, Office Administrator, Cashier, or Super Administrator.</span>}</label>
       </>}
       <label className="block text-xs font-semibold text-muted-foreground">Amount<input required min="0.01" step="0.01" type="number" value={amount} onChange={(event) => setAmount(event.target.value)} className="mt-1 w-full rounded-lg border border-input bg-background p-2 text-foreground" /></label>
      <label className="block text-xs font-semibold text-muted-foreground">Reference / OR number <span className="font-normal">(optional)</span><input value={reference} onChange={(event) => setReference(event.target.value)} className="mt-1 w-full rounded-lg border border-input bg-background p-2 text-foreground" /></label>
      {cashMovementFields}
      <button disabled={isSaving || !definitionId || (type==='C/A'&&!cashAdvanceEmployeeId)} className="w-full rounded-lg bg-primary p-2 font-semibold text-primary-foreground disabled:cursor-not-allowed disabled:opacity-50">{isSaving ? 'Saving…' : 'Save record'}</button>
    </div></form><article className="rounded-2xl border border-border bg-card p-5"><h2 className="font-semibold text-foreground">Outgoing payments & expenses</h2><p className="mt-1 text-xs text-muted-foreground">Salary releases and other money-out records are recorded automatically and shown as negative amounts.</p>{list(data?.expenses ?? [], 'No outgoing expenses for this day.')}</article><article className="rounded-2xl border border-border bg-card p-5"><h2 className="font-semibold text-foreground">Cash in</h2>{list(data?.cash_in ?? [], 'No cash-in records for this day.')}</article></section>
    <section className="grid gap-6 lg:grid-cols-2"><article className="rounded-2xl border border-border bg-card p-5"><h2 className="font-semibold text-foreground">Internal transfers</h2>{list(data?.transfers ?? [], 'No internal transfers for this day.')}</article><article className="rounded-2xl border border-border bg-card p-5"><h2 className="font-semibold text-foreground">Client payment collections</h2>{list(data?.collections ?? [], 'No client collections for this day.')}</article></section>
  </main></DashboardLayout>;
}
