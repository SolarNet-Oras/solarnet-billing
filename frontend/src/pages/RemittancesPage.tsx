import { useEffect, useMemo, useRef, useState } from 'react';
import { Banknote, Calculator, CheckCircle2, Eye, ExternalLink, Landmark, Send, Smartphone, X } from 'lucide-react';
import { DashboardLayout } from '@/components/layout/DashboardLayout';
import { useAuth } from '@/hooks/useAuth';
import api from '@/services/api';
import { attachPaymongoQrPh } from '@/services/paymongoQrService';
import { useSearchParams } from 'react-router-dom';
import SmartCollectorPlanner from '@/components/collections/SmartCollectorPlanner';
import { useLiveDataRefresh } from '@/hooks/useLiveDataRefresh';
import { listOfflineCollections, saveOfflineCollection, type OfflineCollectionRecord } from '@/lib/offlineSupport';

type Invoice = { id: string; invoice_number: string; due_date: string; due_date_local?: string; balance: number; status?: string; previous_balance?: number; customer_outstanding?: number; customer?: { id?: string; account_number: string; full_name: string; address?: string; status?: string } };
type CashLine = { denomination: number; kind: 'bill' | 'coin'; count: number; amount: number };
type Checkout = { checkout_url: string; reference_number: string; invoice_number: string; checkout_session_id?: string };
type QrPayment = { checkout_id: string; payment_intent_id: string; client_key: string; public_key: string; base_url?: string; qr_image_url?: string | null; reference_number: string; invoice_number: string; amount: number; status: string; expires_at?: string | null };
type RemittancePayment = { amount: number; payment_method: 'cash' | 'mobile_money' | 'bank_transfer' | 'check' | 'cheque'; payment_number: string; payment_date?: string | null; reference?: string | null; customer?: { account_number: string; full_name: string; address?: string | null } | null; invoice?: { invoice_number: string } | null; allocations?: { amount: number; invoice?: { invoice_number: string } | null }[]; refunds?: { amount: number }[] };
type Remittance = { id: string; declared_amount: number; cash_counted_amount?: number | null; cash_returned_amount?: number; cash_breakdown?: CashLine[] | null; cash_return_breakdown?: CashLine[] | null; liquidation_variance?: number; status: string; submitted_at: string; liquidated_at?: string | null; liquidated_by?: string | null; received_at?: string | null; collector?: { name: string }; liquidator?: { name: string }; receiver?: { name: string }; payments?: RemittancePayment[] };

const DENOMINATIONS = [{ denomination: 1000, kind: 'bill' }, { denomination: 500, kind: 'bill' }, { denomination: 200, kind: 'bill' }, { denomination: 100, kind: 'bill' }, { denomination: 50, kind: 'bill' }, { denomination: 20, kind: 'bill' }, { denomination: 20, kind: 'coin' }, { denomination: 10, kind: 'coin' }, { denomination: 5, kind: 'coin' }, { denomination: 1, kind: 'coin' }] as const;
const denominationKey = (denomination: number, kind: string) => `${denomination}_${kind}`;
const peso = (amount: number) => `₱${Number(amount || 0).toLocaleString('en-PH', { minimumFractionDigits: 2 })}`;
const dateTime = (value?: string | null) => value ? new Date(value).toLocaleString('en-PH') : '—';

export default function RemittancesPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const needsReview = searchParams.get('needs_review') === '1';
  const dueTodayOnly = searchParams.get('due_today') === '1';
  const dashboardFilter = searchParams.get('filter') || '';
  const attemptFilter = searchParams.get('attempt') || '';
  const { user } = useAuth();
  const collector = user?.role === 'collector' || user?.roles?.some((role) => typeof role === 'string' ? role === 'collector' : role.name === 'collector');
  const superAdmin = user?.role === 'super_admin' || user?.roles?.some((role) => typeof role === 'string' ? role === 'super_admin' : role.name === 'super_admin');
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [collectionSearch, setCollectionSearch] = useState('');
  const [collectionSort, setCollectionSort] = useState<'due_date' | 'address'>('due_date');
  const [unremitted, setUnremitted] = useState(0);
  const [remittances, setRemittances] = useState<Remittance[]>([]);
  const [remittanceMonth, setRemittanceMonth] = useState('');
  const [remittanceDateOrder, setRemittanceDateOrder] = useState<'newest' | 'oldest'>('newest');
  const [paymentInvoice, setPaymentInvoice] = useState<Invoice | null>(null);
  const [paymentContext, setPaymentContext] = useState<'standard' | 'smart_planner'>('standard');
  const [paymentMethod, setPaymentMethod] = useState<'cash' | 'mobile_money' | 'bank_transfer' | 'check'>('cash');
  const [bankName, setBankName] = useState<'BPI' | 'Landbank'>('BPI');
  const [paymentAmount, setPaymentAmount] = useState('');
  const [reference, setReference] = useState('');
  const [checkNumber, setCheckNumber] = useState('');
  const [checkout, setCheckout] = useState<Checkout | null>(null);
  const [qrPayment, setQrPayment] = useState<QrPayment | null>(null);
  const [qrCode, setQrCode] = useState('');
  const [liquidationTarget, setLiquidationTarget] = useState<Remittance | null>(null);
  const [verifyTarget, setVerifyTarget] = useState<Remittance | null>(null);
  const [detailsTarget, setDetailsTarget] = useState<Remittance | null>(null);
  const [receivedAmount, setReceivedAmount] = useState('');
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [returnCounts, setReturnCounts] = useState<Record<string, number>>({});
  const [excessAction, setExcessAction] = useState<'' | 'return_change' | 'accept_overage'>('');
  const [showExcessDialog, setShowExcessDialog] = useState(false);
  const [shortageReason, setShortageReason] = useState('');
  const [expenseReceiptReference, setExpenseReceiptReference] = useState('');
  const [expenseReceipt, setExpenseReceipt] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const signatureCanvas = useRef<HTMLCanvasElement | null>(null);
  const remittanceSubmitInFlight = useRef(false);
  const liquidationInFlight = useRef(false);
  const validationInFlight = useRef(false);
  const [drawingSignature, setDrawingSignature] = useState(false);
  const [signaturePresent, setSignaturePresent] = useState(false);
  const [familySigner, setFamilySigner] = useState(false);
  const [familySignerName, setFamilySignerName] = useState('');
  const [cashStep, setCashStep] = useState<'details' | 'signature'>('details');
  const [attemptTarget, setAttemptTarget] = useState<Invoice | null>(null);
  const [attemptReason, setAttemptReason] = useState('not_around');
  const [attemptVisitDate, setAttemptVisitDate] = useState('');
  const [attemptList, setAttemptList] = useState<any[]>([]);
  const [showAttemptPicker, setShowAttemptPicker] = useState(false);
  const [online, setOnline] = useState<boolean>(() => typeof navigator === 'undefined' || navigator.onLine);
  const [offlineCollections, setOfflineCollections] = useState<OfflineCollectionRecord[]>(() => listOfflineCollections());
  const paymentInFlight = useRef(false);

  useEffect(() => {
    const handleOnline = () => setOnline(true);
    const handleOffline = () => setOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  useEffect(() => {
    const refreshOfflineCollections = () => setOfflineCollections(listOfflineCollections());
    refreshOfflineCollections();
    window.addEventListener('solarnet:offline-collections-updated', refreshOfflineCollections);
    window.addEventListener('solarnet:offline-sync-complete', refreshOfflineCollections);
    window.addEventListener('solarnet:offline-sync-failed', refreshOfflineCollections);
    return () => {
      window.removeEventListener('solarnet:offline-collections-updated', refreshOfflineCollections);
      window.removeEventListener('solarnet:offline-sync-complete', refreshOfflineCollections);
      window.removeEventListener('solarnet:offline-sync-failed', refreshOfflineCollections);
    };
  }, []);

  const load = async (search = collectionSearch, sort = collectionSort, month = remittanceMonth, dateOrder = remittanceDateOrder) => {
    const response = collector
      ? await api.get('/collector/dashboard', { params: { per_page: 200, q: search.trim() || undefined, sort }, headers: { 'Cache-Control': 'no-cache' } })
      : await api.get('/remittances', { params: { month: month || undefined, date_order: dateOrder, needs_review: needsReview ? 1 : undefined }, headers: { 'Cache-Control': 'no-cache' } });
    if (collector) {
      const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date());
      const cachedHeader = typeof response.headers?.get === 'function'
        ? response.headers.get('x-solarnet-offline-cache') === 'true'
        : String((response.headers as unknown as Record<string, unknown> | undefined)?.['x-solarnet-offline-cache'] || '') === 'true';
      const requestedSearch = search.trim().toLowerCase();
      const sourceInvoices = (response.data?.invoices?.data || []) as Invoice[];
      const searchableInvoices = cachedHeader && requestedSearch
        ? sourceInvoices.filter((invoice) => [
          invoice.customer?.full_name,
          invoice.customer?.account_number,
          invoice.customer?.address,
          invoice.invoice_number,
        ].some((value) => String(value || '').toLowerCase().includes(requestedSearch)))
        : sourceInvoices;
      setInvoices(searchableInvoices.filter((invoice: Invoice) => {
        if (dueTodayOnly && String(invoice.due_date_local || invoice.due_date).slice(0, 10) !== today) return false;
        const customerStatus = String(invoice.customer?.status || '').toLowerCase();
        if (dashboardFilter === 'suspended' && customerStatus !== 'suspended') return false;
        if (dashboardFilter === 'disconnected' && customerStatus !== 'expired') return false;
        // Disconnected accounts are intentionally excluded from the normal
        // collection queue. The dashboard's Disconnected card supplies the
        // explicit filter when a collector needs to review them.
        if (!dashboardFilter && customerStatus === 'expired') return false;
        if (dashboardFilter === 'unpaid' && !(Number(invoice.balance) > 0 && ['sent', 'overdue', 'partial'].includes(String(invoice.status)))) return false;
        if (dashboardFilter === 'overdue' && !(Number(invoice.balance) > 0 && String(invoice.status) === 'overdue' && customerStatus === 'active')) return false;
        return true;
      }).map((invoice: Invoice) => ({
        ...invoice,
        due_date: invoice.due_date_local || invoice.due_date,
      })));
      setUnremitted(Number(response.data?.unremitted_amount || 0));
    } else setRemittances(response.data?.data || []);
  };
  useEffect(() => { void load(collectionSearch, collectionSort, remittanceMonth, remittanceDateOrder); }, [collector, collectionSort, remittanceMonth, remittanceDateOrder, needsReview, dueTodayOnly, dashboardFilter]);
  useEffect(() => { setReturnCounts({}); setExcessAction(''); setShowExcessDialog(false); }, [liquidationTarget?.id]);
  useEffect(() => { if (attemptFilter) { const all = JSON.parse(localStorage.getItem('solarnet_collection_attempts') || '[]'); setAttemptList(all.filter((attempt: any) => attemptFilter === '3' ? Number(attempt.attempt_number) >= 3 : Number(attempt.attempt_number) === Number(attemptFilter))); } }, [attemptFilter]);
  useLiveDataRefresh(
    () => load(collectionSearch, collectionSort, remittanceMonth, remittanceDateOrder),
    { enabled: !busy && !paymentInvoice && !liquidationTarget && !verifyTarget },
  );

  const paymentTotals = (item: Remittance) => {
    const totals = (item.payments || []).reduce((all, payment) => ({ ...all, [payment.payment_method]: (all[payment.payment_method] || 0) + Number(payment.amount) }), {} as Record<string, number>);
    totals.cash = Number(totals.cash || 0) + Number(item.liquidation_variance || 0);
    return totals;
  };
  const cashExpected = Number((liquidationTarget?.payments || []).filter((payment) => payment.payment_method === 'cash').reduce((sum, payment) => sum + Number(payment.amount), 0));
  const breakdown = useMemo<CashLine[]>(() => DENOMINATIONS.map(({ denomination, kind }) => ({ denomination, kind, count: Number(counts[denominationKey(denomination, kind)] || 0), amount: denomination * Number(counts[denominationKey(denomination, kind)] || 0) })), [counts]);
  const cashCounted = breakdown.reduce((total, line) => total + line.amount, 0);
  const returnBreakdown = useMemo<CashLine[]>(() => DENOMINATIONS.map(({ denomination, kind }) => ({ denomination, kind, count: Number(returnCounts[denominationKey(denomination, kind)] || 0), amount: denomination * Number(returnCounts[denominationKey(denomination, kind)] || 0) })), [returnCounts]);
  const cashReturned = returnBreakdown.reduce((total, line) => total + line.amount, 0);
  const cashRetained = cashCounted - cashReturned;
  const cashMatches = Math.round(cashExpected * 100) === Math.round(cashRetained * 100);
  const cashShortage = cashRetained < cashExpected;
  const cashExcess = cashCounted > cashExpected;
  const liquidationReady = cashMatches || (cashExcess && excessAction === 'accept_overage' && cashReturned === 0) || (cashShortage && ['travel_expense_gas', 'customer_invoice_discount'].includes(shortageReason) && Boolean(expenseReceiptReference.trim()));

  const closePayment = () => { setPaymentInvoice(null); setPaymentContext('standard'); setCheckout(null); setQrPayment(null); setQrCode(''); setReference(''); setCheckNumber(''); setSignaturePresent(false); setFamilySigner(false); setFamilySignerName(''); setCashStep('details'); };
  const openPayment = (invoice: Invoice, context: 'standard' | 'smart_planner' = 'standard') => { setPaymentInvoice(invoice); setPaymentContext(context); setPaymentAmount(String(invoice.customer_outstanding || invoice.balance)); setPaymentMethod('cash'); setReference(''); setCheckNumber(''); setCheckout(null); setQrPayment(null); setQrCode(''); setSignaturePresent(false); setFamilySigner(false); setFamilySignerName(''); setCashStep('details'); };
  const saveAttempt = () => { if (!attemptTarget) return; const key = 'solarnet_collection_attempts'; const current = JSON.parse(localStorage.getItem(key) || '[]'); const prior = current.filter((attempt: any) => attempt.customer?.id === attemptTarget.customer?.id).length; current.unshift({ id: crypto.randomUUID(), customer: attemptTarget.customer, invoice_number: attemptTarget.invoice_number, reason: attemptReason, next_visit: attemptVisitDate, attempt_number: prior + 1, created_at: new Date().toISOString() }); localStorage.setItem(key, JSON.stringify(current)); setAttemptTarget(null); setAttemptVisitDate(''); };
  const signaturePoint = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = signatureCanvas.current;
    if (!canvas) return null;
    const bounds = canvas.getBoundingClientRect();
    return { x: (event.clientX - bounds.left) * (canvas.width / bounds.width), y: (event.clientY - bounds.top) * (canvas.height / bounds.height) };
  };
  const startSignature = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = signatureCanvas.current;
    const point = signaturePoint(event);
    if (!canvas || !point) return;
    canvas.setPointerCapture(event.pointerId);
    const context = canvas.getContext('2d');
    context?.beginPath();
    context?.moveTo(point.x, point.y);
    setDrawingSignature(true);
  };
  const drawSignature = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawingSignature) return;
    const point = signaturePoint(event);
    const context = signatureCanvas.current?.getContext('2d');
    if (!point || !context) return;
    context.lineWidth = 5;
    context.lineCap = 'round';
    context.strokeStyle = '#0f172a';
    context.lineTo(point.x, point.y);
    context.stroke();
    setSignaturePresent(true);
  };
  const endSignature = () => setDrawingSignature(false);
  const clearSignature = () => {
    const canvas = signatureCanvas.current;
    canvas?.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height);
    setSignaturePresent(false);
  };
  const signatureFingerprint = () => {
    const canvas = signatureCanvas.current;
    const context = canvas?.getContext('2d');
    if (!canvas || !context) return '';
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    return Array.from({ length: 32 }, (_, cell) => {
      const column = cell % 8;
      const row = Math.floor(cell / 8);
      let ink = 0;
      for (let y = Math.floor(row * canvas.height / 4); y < Math.floor((row + 1) * canvas.height / 4); y += 4) for (let x = Math.floor(column * canvas.width / 8); x < Math.floor((column + 1) * canvas.width / 8); x += 4) {
        const offset = (y * canvas.width + x) * 4;
        if (pixels[offset + 3] > 0 && pixels[offset] < 180) ink++;
      }
      return ink >= 3 ? '1' : '0';
    }).join('');
  };

  const submitRemittance = async () => {
    if (remittanceSubmitInFlight.current) return;
    if (!window.confirm(`Submit ${peso(unremitted)} to the cashier for validation? Only physical cash requires a bill count.`)) return;
    remittanceSubmitInFlight.current = true;
    setBusy(true);
    try { const response = await api.post('/collector/remittances', {}); window.alert(response.data?.message || 'Remittance submitted.'); await load(); }
    catch (error: any) { window.alert(error.response?.data?.message || 'Could not submit the remittance.'); }
    finally { remittanceSubmitInFlight.current = false; setBusy(false); }
  };

  const recordPayment = async () => {
    if (!paymentInvoice || paymentMethod === 'mobile_money') return;
    if (paymentInFlight.current) return;
    const amount = Number(paymentAmount);
    const collectibleBalance = Number(paymentInvoice.customer_outstanding || paymentInvoice.balance);
    if (!Number.isFinite(amount) || amount <= 0 || amount > collectibleBalance) return window.alert(`Enter an amount up to ${peso(collectibleBalance)}.`);
    if (paymentMethod === 'bank_transfer' && !reference.trim()) return window.alert('Enter the bank transaction reference.');
    if (paymentMethod === 'check' && !checkNumber.trim()) return window.alert('Enter the check number.');
    if (paymentMethod === 'cash' && cashStep === 'details') { setCashStep('signature'); return; }
    if (paymentMethod === 'cash' && !signaturePresent) return window.alert('The client or an authorized family member must sign before confirming cash payment.');
    paymentInFlight.current = true;
    setBusy(true);
    try {
      const paymentPath = paymentContext === 'smart_planner'
        ? `/collector/plans/invoices/${paymentInvoice.id}/collect`
        : `/collector/invoices/${paymentInvoice.id}/collect`;
      // Cash, bank, and check receipts all get a stable client-side
      // transaction ID. If the connection drops after the server accepts the
      // receipt, replaying the queued request is idempotent instead of
      // creating a duplicate payment. PayMongo/GCash never reaches this path.
      const transactionId = `COLLECTION-${paymentMethod.toUpperCase()}-${typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`}`;
      const response = await api.post(paymentPath, {
        amount,
        payment_method: paymentMethod,
        transaction_id: transactionId,
        reference: paymentMethod === 'bank_transfer' ? `${bankName} — ${reference.trim()}` : paymentMethod === 'check' ? `Check No. ${checkNumber.trim()}` : (reference.trim() || undefined),
        check_number: paymentMethod === 'check' ? checkNumber.trim() : undefined,
        payer_signature: paymentMethod === 'cash' ? signatureCanvas.current?.toDataURL('image/png') : undefined,
        payer_signature_fingerprint: paymentMethod === 'cash' ? signatureFingerprint() : undefined,
        signature_signer_type: paymentMethod === 'cash' ? (familySigner ? 'family' : 'client') : undefined,
        signature_signer_name: paymentMethod === 'cash' && familySigner ? familySignerName.trim() : undefined,
      });
      const queuedOffline = response.status === 202 || response.data?.status === 'queued_offline';
      if (queuedOffline) {
        const methodLabel = paymentMethod === 'cash' ? 'Cash' : paymentMethod === 'bank_transfer' ? 'Bank' : 'Check';
        saveOfflineCollection({
          id: response.data?.queue_id,
          transaction_id: transactionId,
          invoice_id: paymentInvoice.id,
          invoice_number: paymentInvoice.invoice_number,
          customer_name: paymentInvoice.customer?.full_name,
          account_number: paymentInvoice.customer?.account_number,
          amount,
          payment_method: paymentMethod,
          state: 'processed_offline',
          created_at: new Date().toISOString(),
        });
        window.alert(`${methodLabel} payment saved on this device. It will sync automatically when the connection returns.`);
      }
      window.dispatchEvent(new CustomEvent('solarnet:collection-updated', { detail: { payment: response.data?.payment } }));
      closePayment();
      await load();
    } catch (error: any) { window.alert(error.response?.data?.message || 'Could not record payment.'); }
    finally { paymentInFlight.current = false; setBusy(false); }
  };

  const startGcashCheckout = async () => {
    if (!paymentInvoice) return;
    if (!online) return window.alert('GCash / PayMongo requires an internet connection. Cash collection remains available offline.');
    setBusy(true);
    try {
      const paymentPath = paymentContext === 'smart_planner'
        ? `/collector/plans/invoices/${paymentInvoice.id}/gcash-checkout`
        : `/collector/invoices/${paymentInvoice.id}/gcash-checkout`;
      const response = await api.post(paymentPath);
      const created = response.data?.checkout as Checkout;
      if (!created?.checkout_url) throw new Error('PayMongo did not return a checkout link.');
      setCheckout(created);
    } catch (error: any) { window.alert(error.response?.data?.message || error.message || 'Could not start GCash checkout.'); }
    finally { setBusy(false); }
  };

  const startQrPhPayment = async () => {
    if (!paymentInvoice) return;
    if (!online) return window.alert('QR Ph / PayMongo requires an internet connection. Cash collection remains available offline.');
    setBusy(true);
    try {
      const paymentPath = paymentContext === 'smart_planner'
        ? `/collector/plans/invoices/${paymentInvoice.id}/qr-ph`
        : `/collector/invoices/${paymentInvoice.id}/qr-ph`;
      const response = await api.post(paymentPath);
      let payment = response.data?.payment as QrPayment;
      if (!payment?.qr_image_url) {
        const qr = await attachPaymongoQrPh({ publicKey: payment.public_key, baseUrl: payment.base_url, paymentIntentId: payment.payment_intent_id, clientKey: payment.client_key });
        const attached = await api.post(`/collector/invoices/${paymentInvoice.id}/qr-ph/${payment.checkout_id}/attach`, qr);
        payment = attached.data?.payment as QrPayment;
      }
      if (!payment?.qr_image_url) throw new Error('PayMongo did not return the dynamic QR Ph image.');
      setQrPayment(payment);
      setQrCode(payment.qr_image_url);
    } catch (error: any) { window.alert(error.response?.data?.message || error.message || 'Could not start QR Ph payment.'); }
    finally { setBusy(false); }
  };

  const reconcileGcashCheckout = async (quiet = false) => {
    if (!paymentInvoice || (!checkout?.checkout_session_id && !qrPayment?.checkout_id)) return;
    try {
      const response = qrPayment
        ? await api.post(`/collector/invoices/${paymentInvoice.id}/qr-ph/${qrPayment.checkout_id}/reconcile`)
        : await api.post(`/collector/invoices/${paymentInvoice.id}/gcash-checkouts/${checkout?.checkout_session_id}/reconcile`);
      if (response.data?.paid) {
        if (!quiet) window.alert('GCash payment confirmed. The invoice has been updated.');
        closePayment();
        window.dispatchEvent(new CustomEvent('solarnet:collection-updated'));
        await load();
      } else if (!quiet) window.alert('Payment is still awaiting PayMongo confirmation. Please complete GCash, then check again.');
    } catch (error: any) { if (!quiet) window.alert(error.response?.data?.message || 'Could not check the GCash payment.'); }
  };

  useEffect(() => {
    if (!paymentInvoice || (!checkout?.checkout_session_id && !qrPayment?.checkout_id)) return;
    const interval = window.setInterval(() => { void reconcileGcashCheckout(true); }, 5000);
    return () => window.clearInterval(interval);
  }, [paymentInvoice, checkout, qrPayment]);

  const liquidate = async () => {
    if (!liquidationTarget || !liquidationReady || liquidationInFlight.current) return;
    liquidationInFlight.current = true;
    setBusy(true);
    try { const form = new FormData(); breakdown.forEach((row, index) => { form.append(`cash_breakdown[${index}][denomination]`, String(row.denomination)); form.append(`cash_breakdown[${index}][kind]`, row.kind); form.append(`cash_breakdown[${index}][count]`, String(row.count)); }); if (cashExcess) form.append('excess_action', excessAction); if (excessAction === 'return_change') returnBreakdown.forEach((row, index) => { form.append(`cash_return_breakdown[${index}][denomination]`, String(row.denomination)); form.append(`cash_return_breakdown[${index}][kind]`, row.kind); form.append(`cash_return_breakdown[${index}][count]`, String(row.count)); }); if (cashShortage) { form.append('shortage_reason', shortageReason); form.append('expense_receipt_reference', expenseReceiptReference.trim()); if (expenseReceipt) form.append('expense_receipt', expenseReceipt); } const response = await api.post(`/remittances/${liquidationTarget.id}/liquidate`, form); window.alert(response.data?.message || 'Cash liquidated.'); setLiquidationTarget(null); setCounts({}); setReturnCounts({}); setExcessAction(''); setShortageReason(''); setExpenseReceiptReference(''); setExpenseReceipt(null); await load(); }
    catch (error: any) { window.alert(error.response?.data?.message || 'Could not liquidate cash.'); }
    finally { liquidationInFlight.current = false; setBusy(false); }
  };
  const validate = async () => {
    if (!verifyTarget || validationInFlight.current) return;
    const received = Number(receivedAmount);
    if (!Number.isFinite(received) || received < 0) return window.alert('Enter the amount received.');
    validationInFlight.current = true;
    setBusy(true);
    try { const response = await api.post(`/remittances/${verifyTarget.id}/receive`, { received_amount: received }); window.alert(response.data?.message || 'Remittance validated.'); setVerifyTarget(null); await load(); }
    catch (error: any) { window.alert(error.response?.data?.message || 'Could not validate remittance.'); }
    finally { validationInFlight.current = false; setBusy(false); }
  };

  const cancelWrongSubmission = async (remittance: Remittance) => {
    if (!window.confirm('Remove this fully refunded wrong submission from the liquidation queue? Payment and refund audit records will remain available.')) return;
    setBusy(true);
    try {
      const response = await api.delete(`/remittances/${remittance.id}`);
      window.alert(response.data?.message || 'Wrong submission removed from the liquidation queue.');
      await load();
    } catch (error: any) {
      window.alert(error.response?.data?.message || 'Could not remove this remittance submission.');
    } finally {
      setBusy(false);
    }
  };

  return <DashboardLayout><main className="space-y-6 p-4 md:p-6">
    {attemptFilter && <section className="rounded-2xl border border-amber-300 bg-amber-50 p-4 text-amber-950"><h2 className="font-bold">Collection attempts</h2><div className="mt-3 grid gap-2 md:grid-cols-2">{attemptList.map((attempt) => <div key={attempt.id} className="rounded-xl border border-amber-200 bg-white p-3"><p className="font-semibold">{attempt.customer?.full_name || 'Client'}</p><p className="text-xs">{attempt.customer?.account_number || ''} · {attempt.invoice_number}</p><p className="mt-1 text-sm">{attempt.reason === 'not_around' ? 'Client not around' : attempt.reason === 'no_money' ? 'No money available' : 'Refused to pay'}</p>{attempt.next_visit && <p className="text-xs">Next visit: {attempt.next_visit}</p>}</div>)}{!attemptList.length && <p className="text-sm">No saved attempts in this category.</p>}</div></section>}
    {collector && invoices.length > 0 && <button type="button" title="Record collection attempt" onClick={() => { setAttemptTarget(invoices[0]); setAttemptReason('not_around'); }} className="fixed bottom-5 right-5 z-40 rounded-lg border border-amber-400 bg-amber-500 px-3 py-2 text-sm font-semibold text-white shadow-lg hover:bg-amber-600" aria-label="Record collection attempt">⚑ Attempt</button>}
    {detailsTarget && <RemittanceDetailsModal remittance={detailsTarget} onClose={() => setDetailsTarget(null)} />}
    <header><h1 className="flex items-center gap-2 text-2xl font-bold"><Banknote className="text-primary" />{collector ? 'Collection Desk' : 'Remittances'}</h1><p className="mt-1 text-sm text-muted-foreground">{collector ? 'Cash collections are liquidated by the cashier. GCash is confirmed directly by PayMongo.' : 'Count physical cash, then validate the submitted remittance.'}</p></header>
    {!collector && needsReview && <div className="flex flex-col justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-amber-950 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-100 sm:flex-row sm:items-center"><div><p className="font-semibold">Showing remittances that need review</p><p className="mt-1 text-xs">Only submitted remittances awaiting liquidation or validation, and discrepancy records, are displayed.</p></div><button type="button" onClick={() => { setSearchParams({}); setRemittanceMonth(''); }} className="shrink-0 rounded-lg border border-amber-400 px-3 py-2 text-xs font-semibold">Show all remittances</button></div>}
    {collector ? <>
      <section className="flex flex-col gap-4 rounded-2xl border bg-primary/5 p-5 sm:flex-row sm:items-center sm:justify-between"><div><p className="text-sm text-muted-foreground">Pending remittance</p><p className="text-3xl font-bold">{peso(unremitted)}</p><p className="mt-1 text-xs text-muted-foreground">Only recorded cash requires cashier liquidation. PayMongo GCash payments settle directly to the invoice.</p></div><button disabled={!unremitted || busy} onClick={() => void submitRemittance()} className="shrink-0 rounded-xl bg-primary px-4 py-2 text-primary-foreground disabled:opacity-50"><Send className="mr-2 inline h-4 w-4" />Submit remittance</button></section>
      <SmartCollectorPlanner onCollect={(invoice) => openPayment(invoice as Invoice, 'smart_planner')} />
      {offlineCollections.length > 0 && <section className="rounded-2xl border border-amber-300 bg-amber-50/70 p-4 dark:border-amber-900/60 dark:bg-amber-950/20">
        <div className="flex flex-col gap-1 sm:flex-row sm:items-end sm:justify-between">
          <div><h2 className="font-bold text-amber-950 dark:text-amber-100">Offline collection receipts</h2><p className="text-xs text-amber-900/80 dark:text-amber-200/80">Receipts saved without internet use one fixed transaction ID, so reconnecting syncs them once without duplicates.</p></div>
          <span className="text-xs font-semibold text-amber-900 dark:text-amber-200">{offlineCollections.length} local receipt{offlineCollections.length === 1 ? '' : 's'}</span>
        </div>
        <div className="mt-3 grid gap-2 sm:grid-cols-2">
          {offlineCollections.slice(0, 12).map((receipt) => {
            const synced = receipt.state === 'synced';
            const failed = receipt.state === 'failed';
            const method = receipt.payment_method === 'bank_transfer' ? 'Bank' : receipt.payment_method === 'check' || receipt.payment_method === 'cheque' ? 'Check' : 'Cash';
            return <div key={`${receipt.scope}-${receipt.transaction_id}`} className="flex items-start justify-between gap-3 rounded-xl border border-amber-200 bg-white/80 p-3 text-sm dark:border-amber-900/50 dark:bg-background/40">
              <div className="min-w-0"><p className="truncate font-semibold">{receipt.customer_name || receipt.account_number || 'Collection receipt'}</p><p className="text-xs text-muted-foreground">{receipt.invoice_number || receipt.invoice_id || 'Invoice'} · {method} · {peso(receipt.amount)}</p><p className="mt-1 truncate text-[11px] text-muted-foreground">{receipt.transaction_id}</p></div>
              <span className={`shrink-0 rounded-full px-2 py-1 text-[11px] font-semibold ${synced ? 'bg-emerald-100 text-emerald-800' : failed ? 'bg-red-100 text-red-800' : 'bg-amber-200 text-amber-900'}`}>{synced ? 'Synced' : failed ? 'Sync failed' : 'Processed offline · waiting to sync'}</span>
            </div>;
          })}
        </div>
      </section>}
      <form onSubmit={(event) => { event.preventDefault(); void load(collectionSearch, collectionSort); }} className="grid gap-3 rounded-2xl border bg-card p-4 sm:grid-cols-[minmax(0,1fr)_220px_auto] sm:items-end">
        <label className="text-sm font-medium">Search collections<input value={collectionSearch} onChange={(event) => setCollectionSearch(event.target.value)} placeholder="Client, account, address, or invoice" className="mt-1 w-full rounded-lg border bg-background px-3 py-2" /></label>
        <label className="text-sm font-medium">Sort by<select value={collectionSort} onChange={(event) => setCollectionSort(event.target.value as 'due_date' | 'address')} className="mt-1 w-full rounded-lg border bg-background px-3 py-2"><option value="due_date">Due date</option><option value="address">Address A to Z</option></select></label>
        <button type="submit" className="rounded-lg bg-primary px-4 py-2 font-semibold text-primary-foreground">Search</button>
      </form>
      <div className="space-y-2 md:hidden">
        {invoices.map((invoice) => {
          const overdue = new Date(`${invoice.due_date.slice(0, 10)}T00:00:00`) < new Date(new Date().toISOString().slice(0, 10) + 'T00:00:00');
          const customerStatus = String(invoice.customer?.status || '').toLowerCase();
          const disconnected = customerStatus === 'expired';
          const suspended = customerStatus === 'suspended';
          const connectionLabel = disconnected ? 'Disconnected' : suspended ? 'Suspended' : 'Active';

          return (
            <article key={invoice.id} className="rounded-xl border bg-card p-3 shadow-sm">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate font-semibold">{invoice.customer?.full_name || 'Client record unavailable'}</p>
                  <p className="text-xs text-muted-foreground">{invoice.customer?.account_number || 'No account number'}</p>
                  <p className="truncate text-xs text-muted-foreground">{invoice.customer?.address || 'Address not recorded'}</p>
                </div>
                <p className="shrink-0 text-right text-lg font-bold">{peso(invoice.balance)}</p>
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px]">
                <span className={`rounded-full px-2 py-1 font-semibold ${overdue ? 'bg-rose-100 text-rose-700' : 'bg-amber-100 text-amber-700'}`}>
                  {overdue ? 'Overdue' : 'Due'} - {invoice.due_date.slice(0, 10)}
                </span>
                <span className={`rounded-full px-2 py-1 font-semibold ${disconnected ? 'bg-red-600 text-white' : suspended ? 'bg-amber-100 text-amber-800 ring-1 ring-amber-400' : 'bg-emerald-100 text-emerald-700'}`}>
                  {connectionLabel}
                </span>
              </div>
              <p className="mt-2 text-xs text-muted-foreground">
                {invoice.invoice_number}
                {Number(invoice.previous_balance || 0) > 0 ? ` - Previous balance ${peso(Number(invoice.previous_balance))}` : ''}
              </p>
              <div className="mt-3 grid grid-cols-2 gap-2">
                <button type="button" onClick={() => openPayment(invoice)} className="rounded-lg bg-primary px-2 py-2 text-xs font-semibold text-primary-foreground">Receive payment</button>
                <button type="button" onClick={() => { setAttemptTarget(invoice); setAttemptReason('not_around'); setAttemptVisitDate(''); }} className="rounded-lg border border-amber-500 px-2 py-2 text-xs font-semibold text-amber-700 hover:bg-amber-50" aria-label={`Record collection attempt for ${invoice.customer?.full_name || 'client'}`}>Attempt</button>
              </div>
            </article>
          );
        })}
        {!invoices.length && <div className="rounded-xl border bg-card p-6 text-center text-sm text-muted-foreground">No unpaid invoices are due today or overdue.</div>}
      </div>
      <section className="overflow-x-auto rounded-2xl border bg-card"><div className="border-b px-4 py-3"><h2 className="font-semibold">Due and overdue collections</h2><p className="text-xs text-muted-foreground">Only unpaid invoices due today or overdue are displayed. Future, paid, cancelled, and draft invoices are hidden.</p></div><table className="w-full text-sm"><thead className="bg-muted/40 text-left text-xs uppercase text-muted-foreground"><tr><th className="p-4">Client</th><th className="p-4">Address</th><th className="p-4">Due date</th><th className="p-4">Bill status</th><th className="p-4">Connection</th><th className="p-4 text-right">Balance</th><th className="p-4">Invoice</th><th className="p-4 text-right">Action</th></tr></thead><tbody>{invoices.map((invoice) => { const overdue = new Date(`${invoice.due_date.slice(0, 10)}T00:00:00`) < new Date(new Date().toISOString().slice(0, 10) + 'T00:00:00'); const customerStatus = String(invoice.customer?.status || '').toLowerCase(); const disconnected = customerStatus === 'expired'; const suspended = customerStatus === 'suspended'; const connectionLabel = disconnected ? 'Disconnected' : suspended ? 'Suspended' : 'Active'; return <tr className="border-t" key={invoice.id}><td className="p-4 font-medium">{invoice.customer?.full_name}<small className="block text-muted-foreground">{invoice.customer?.account_number}</small></td><td className="p-4">{invoice.customer?.address || 'To be updated'}</td><td className="p-4">{invoice.due_date.slice(0, 10)}</td><td className="p-4"><span className={`rounded-full px-2 py-1 text-xs font-semibold ${overdue ? 'bg-rose-100 text-rose-700' : 'bg-amber-100 text-amber-700'}`}>{overdue ? 'Overdue' : 'Due'}</span></td><td className="p-4"><span className={`rounded-full px-2 py-1 text-xs font-semibold ${disconnected ? 'bg-red-600 text-white' : suspended ? 'bg-amber-100 text-amber-800 ring-1 ring-amber-400' : 'bg-emerald-100 text-emerald-700'}`}>{connectionLabel}</span></td><td className="p-4 text-right font-semibold">{peso(invoice.balance)}</td><td className="p-4">{invoice.invoice_number}{Number(invoice.previous_balance || 0) > 0 && <small className="block text-amber-700">Previous balance: {peso(Number(invoice.previous_balance))}</small>}</td><td className="p-4 text-right"><div className="flex flex-wrap items-center justify-end gap-2"><button onClick={() => openPayment(invoice)} className="rounded-lg bg-primary px-3 py-1.5 text-primary-foreground">Receive payment</button><button type="button" onClick={() => { setAttemptTarget(invoice); setAttemptReason("not_around"); setAttemptVisitDate(""); }} className="rounded-lg border border-amber-500 px-2 py-1.5 text-amber-700 hover:bg-amber-50" title="Record collection attempt" aria-label={`Record collection attempt for ${invoice.customer?.full_name || "client"}`}>⚑</button></div></td></tr>; })}{!invoices.length && <tr><td className="p-10 text-center text-muted-foreground" colSpan={8}>No unpaid invoices are due today or overdue.</td></tr>}</tbody></table></section>
    </> : <><section className="grid gap-3 rounded-2xl border bg-card p-4 sm:grid-cols-2">
      <label className="text-sm font-medium">Month<div className="mt-1 flex gap-2"><input type="month" value={remittanceMonth} onChange={(event) => setRemittanceMonth(event.target.value)} className="min-w-0 flex-1 rounded-lg border bg-background px-3 py-2" /><button type="button" disabled={!remittanceMonth} onClick={() => setRemittanceMonth('')} className="rounded-lg border px-3 py-2 text-sm disabled:opacity-40">All months</button></div><span className="mt-1 block text-xs text-muted-foreground">Choose a month or show the complete remittance history.</span></label>
      <label className="text-sm font-medium">Sort by date<select value={remittanceDateOrder} onChange={(event) => setRemittanceDateOrder(event.target.value as 'newest' | 'oldest')} className="mt-1 w-full rounded-lg border bg-background px-3 py-2"><option value="newest">Newest to oldest</option><option value="oldest">Oldest to newest</option></select><span className="mt-1 block text-xs text-muted-foreground">Uses the remittance submission date and time.</span></label>
    </section><section className="space-y-3">{remittances.map((item) => {
      const totals = paymentTotals(item);
      const liquidated = Boolean(item.liquidated_at && item.liquidated_by);
      const matches = liquidated && Math.round((Number(item.cash_counted_amount || 0) - Number(item.cash_returned_amount || 0)) * 100) === Math.round(Number(totals.cash || 0) * 100);
      const fullyRefunded = Boolean(item.payments?.length) && (item.payments || []).every((payment) => Math.round((payment.refunds || []).reduce((sum, refund) => sum + Number(refund.amount), 0) * 100) >= Math.round(Number(payment.amount) * 100));
      return <article key={item.id} className="rounded-2xl border bg-card p-5">
        <div className="flex flex-col gap-4 md:flex-row md:justify-between"><div><h2 className="font-semibold">{item.collector?.name || 'Collector'} · {peso(item.declared_amount)}</h2><p className="mt-1 text-sm capitalize text-muted-foreground">{item.status} · submitted {dateTime(item.submitted_at)}</p><div className="mt-3 flex flex-wrap gap-3 text-xs text-muted-foreground"><span>Cash: {peso(totals.cash || 0)}</span><span>GCash: {peso(totals.mobile_money || 0)}</span><span>Bank: {peso(totals.bank_transfer || 0)}</span></div></div><div className="text-sm md:text-right"><p>Liquidated by <strong>{item.liquidator?.name || 'Awaiting cashier'}</strong></p><p className="text-xs text-muted-foreground">{dateTime(item.liquidated_at)}</p>{item.receiver && <><p className="mt-2">Received by <strong>{item.receiver.name}</strong></p><p className="text-xs text-muted-foreground">{dateTime(item.received_at)}</p></>}</div></div>
        <div className={`mt-4 rounded-xl p-3 text-sm ${matches ? 'bg-emerald-50 text-emerald-900' : 'bg-amber-50 text-amber-900'}`}><strong>Cash liquidation:</strong> {liquidated ? `${peso(Number(item.cash_counted_amount))} counted ${matches ? 'matches recorded cash.' : `does not match ${peso(totals.cash || 0)}.`}` : 'Awaiting administrator/cashier cash count.'}</div>
        {item.cash_breakdown && <div className="mt-3 flex flex-wrap gap-2 text-xs text-muted-foreground">{item.cash_breakdown.filter((line) => line.count > 0).map((line) => <span key={`${line.denomination}-${line.kind}`} className="rounded bg-muted px-2 py-1">Received: {line.count} × ₱{line.denomination} = {peso(line.amount)}</span>)}{item.cash_return_breakdown?.filter(line=>line.count>0).map(line=><span key={`return-${line.denomination}-${line.kind}`} className="rounded bg-blue-50 px-2 py-1 text-blue-800">Returned: {line.count} × ₱{line.denomination} = {peso(line.amount)}</span>)}</div>}
        <div className="mt-4 flex flex-wrap gap-2"><button onClick={() => setDetailsTarget(item)} className="rounded-lg border border-primary/30 bg-primary/5 px-4 py-2 text-sm font-semibold text-primary"><Eye className="mr-2 inline h-4 w-4" />View details ({item.payments?.length || 0})</button>{superAdmin && fullyRefunded && item.status === 'submitted' && !liquidated && <button disabled={busy} onClick={() => void cancelWrongSubmission(item)} className="rounded-lg border border-red-300 bg-red-50 px-4 py-2 text-sm font-semibold text-red-700 disabled:opacity-50">Delete wrong submission</button>}{item.status === 'submitted' && !liquidated && !fullyRefunded && <button onClick={() => { setLiquidationTarget(item); setCounts({}); }} className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground"><Calculator className="mr-2 inline h-4 w-4" />Liquidate cash</button>}{item.status === 'submitted' && liquidated && <button disabled={!matches} onClick={() => { setVerifyTarget(item); setReceivedAmount(String(item.declared_amount)); }} className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-50"><CheckCircle2 className="mr-2 inline h-4 w-4" />Validate received remittance</button>}</div>
      </article>;
    })}{!remittances.length && <section className="rounded-2xl border bg-card p-8 text-center text-muted-foreground">No remittances found for this month.</section>}</section></>}
    {paymentInvoice && <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"><div className="w-full max-w-md rounded-2xl bg-card shadow-2xl"><div className="flex justify-between border-b p-5"><div><h2 className="font-bold">Receive payment</h2><p className="text-sm text-muted-foreground">{paymentInvoice.customer?.full_name} · {paymentInvoice.invoice_number}</p></div><button onClick={closePayment}><X /></button></div><div className="space-y-4 p-5"><p className="rounded-xl bg-muted p-3 text-lg font-bold">Balance: {peso(paymentInvoice.balance)}</p><div className="grid grid-cols-4 gap-2"><button onClick={() => { setPaymentMethod('cash'); setCheckout(null); setQrPayment(null); setQrCode(''); }} className={`rounded-xl border p-3 ${paymentMethod === 'cash' ? 'border-primary bg-primary/10' : ''}`}><Banknote className="mx-auto" />Cash</button><button onClick={() => setPaymentMethod('mobile_money')} className={`rounded-xl border p-3 ${paymentMethod === 'mobile_money' ? 'border-primary bg-primary/10' : ''}`}><Smartphone className="mx-auto" />GCash / QR Ph</button><button onClick={() => { setPaymentMethod('bank_transfer'); setCheckout(null); setQrPayment(null); setQrCode(''); }} className={`rounded-xl border p-3 ${paymentMethod === 'bank_transfer' ? 'border-primary bg-primary/10' : ''}`}><Landmark className="mx-auto" />Bank</button><button onClick={() => { setPaymentMethod('check'); setCheckout(null); setQrPayment(null); setQrCode(''); }} className={`rounded-xl border p-3 ${paymentMethod === 'check' ? 'border-primary bg-primary/10' : ''}`}><CheckCircle2 className="mx-auto" />Check</button></div>{paymentMethod === 'mobile_money' ? <section className="space-y-4 rounded-xl border border-emerald-200 bg-emerald-50/50 p-4 text-center"><div><h3 className="font-semibold text-emerald-950">PayMongo QR Ph</h3><p className="mt-1 text-xs text-emerald-900">Dynamic QR tied to {paymentInvoice.customer?.account_number} and this invoice. Payment is recorded only after PayMongo confirmation.</p></div>{qrCode && <img src={qrCode} alt="PayMongo QR Ph payment code" className="mx-auto h-56 w-56 rounded-xl bg-white p-2" />}{qrPayment && <><p className="text-xs text-muted-foreground">Reference: {qrPayment.reference_number}</p><button disabled={busy} onClick={() => void reconcileGcashCheckout()} className="w-full rounded-xl border border-emerald-600 px-4 py-3 font-semibold text-emerald-800">Check QR Ph payment status</button></>}{checkout && <><p className="text-xs text-muted-foreground">Online checkout reference: {checkout.reference_number}</p><a href={checkout.checkout_url} target="_blank" rel="noreferrer" className="flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-3 font-semibold text-white"><ExternalLink className="h-4 w-4" />Open online GCash checkout</a><button disabled={busy} onClick={() => void reconcileGcashCheckout()} className="w-full rounded-xl border border-emerald-600 px-4 py-3 font-semibold text-emerald-800">Check checkout status</button></>}{!qrPayment && !checkout && <div className="grid gap-2"><button disabled={busy} onClick={() => void startQrPhPayment()} className="w-full rounded-xl bg-emerald-600 px-4 py-3 font-semibold text-white disabled:opacity-50">{busy ? 'Generating PayMongo QR…' : 'Generate PayMongo QR Ph'}</button><button disabled={busy} onClick={() => void startGcashCheckout()} className="w-full rounded-xl border border-emerald-600 px-4 py-3 font-semibold text-emerald-800">Open online GCash checkout</button></div>}</section> : <><label className="block text-sm">Amount received<input type="number" min="0.01" value={paymentAmount} onChange={(event) => setPaymentAmount(event.target.value)} className="mt-1 w-full rounded-lg border p-2" /><span className="mt-1 block text-xs text-muted-foreground">Other open invoices are paid oldest-first. Excess above PHP 1 becomes advance credit after all invoices are settled.</span></label>{paymentMethod === 'bank_transfer' && <label className="block text-sm">Bank reference<input value={reference} onChange={(event) => setReference(event.target.value)} className="mt-1 w-full rounded-lg border p-2" /></label>}{paymentMethod === 'check' && <label className="block text-sm">Check number<input required value={checkNumber} onChange={(event) => setCheckNumber(event.target.value)} placeholder="Enter check number" className="mt-1 w-full rounded-lg border p-2" /></label>}<button disabled={busy} onClick={() => void recordPayment()} className="w-full rounded-xl bg-primary px-4 py-3 font-semibold text-primary-foreground">Confirm payment</button></>}</div></div></div>}
    {liquidationTarget && <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"><div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl bg-card shadow-2xl"><div className="flex justify-between border-b p-5"><div><h2 className="flex items-center gap-2 text-lg font-bold"><Calculator className="text-primary" />Cash liquidation</h2><p className="mt-1 text-sm text-muted-foreground">Count the physical cash received from {liquidationTarget.collector?.name || 'the collector'}.</p></div><button onClick={() => setLiquidationTarget(null)}><X /></button></div><div className="space-y-4 p-5"><div className="grid grid-cols-2 gap-3"><div className="rounded-xl bg-muted p-3"><p className="text-xs text-muted-foreground">Recorded cash</p><p className="text-xl font-bold">{peso(cashExpected)}</p></div><div className={`rounded-xl p-3 ${cashCounted >= cashExpected ? 'bg-emerald-50 text-emerald-900' : 'bg-amber-50 text-amber-900'}`}><p className="text-xs">Cash counted</p><p className="text-xl font-bold">{peso(cashCounted)}</p><p className="text-xs">{cashMatches ? 'Amounts match' : cashCounted > cashExpected ? `Excess: ${peso(cashCounted - cashExpected)} — accepted as cash overage` : `Shortage: ${peso(cashExpected - cashCounted)}`}</p></div></div><table className="w-full text-sm"><thead className="text-left text-xs uppercase text-muted-foreground"><tr><th className="pb-2">No. of pcs</th><th className="pb-2">Denomination</th><th className="pb-2 text-right">Amount</th></tr></thead><tbody>{DENOMINATIONS.map(({ denomination, kind }) => { const key = denominationKey(denomination, kind); return <tr className="border-t" key={key}><td className="py-2"><input min="0" type="number" value={counts[key] || ''} onChange={(event) => setCounts((current) => ({ ...current, [key]: Math.max(0, Number(event.target.value) || 0) }))} className="w-28 rounded-lg border bg-background px-3 py-2" /></td><td className="py-2 font-medium">₱{denomination.toLocaleString('en-PH')} {kind}</td><td className="py-2 text-right font-semibold">{peso(denomination * Number(counts[key] || 0))}</td></tr>; })}</tbody></table>{cashShortage && <div className="space-y-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-amber-950"><p className="font-bold">Short remittance requires a documented reason</p><label className="block text-sm">Reason<select value={shortageReason} onChange={(event) => setShortageReason(event.target.value)} className="mt-1 w-full rounded-lg border bg-white p-2 text-gray-950"><option value="">Select reason</option><option value="travel_expense_gas">Travel Expense — Gas</option><option value="customer_invoice_discount">Approved customer invoice discount</option></select></label><label className="block text-sm">{shortageReason === 'customer_invoice_discount' ? 'Discounted invoice number / approval reference' : 'Official receipt number/reference'}<input value={expenseReceiptReference} onChange={(event) => setExpenseReceiptReference(event.target.value)} className="mt-1 w-full rounded-lg border bg-white p-2 text-gray-950" /></label><label className="block text-sm">{shortageReason === 'customer_invoice_discount' ? 'Discount approval image or PDF (optional)' : 'Official gas receipt image or PDF (optional)'}<input type="file" accept="image/jpeg,image/png,application/pdf" onChange={(event) => setExpenseReceipt(event.target.files?.[0] || null)} className="mt-1 block w-full text-sm" /></label><p className="text-xs">{shortageReason === 'customer_invoice_discount' ? 'The shortage will be recorded under Daily Operations → Customer Discounts.' : 'The shortage will be recorded under Daily Operations → Travel Expenses.'}</p></div>}<button disabled={busy || !liquidationReady} onClick={() => void liquidate()} className="w-full rounded-xl bg-primary px-4 py-3 font-semibold text-primary-foreground disabled:opacity-50"><Calculator className="mr-2 inline h-4 w-4" />{busy ? 'Saving…' : 'Confirm cash liquidation'}</button></div></div></div>}
    {verifyTarget && <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"><div className="w-full max-w-md rounded-2xl bg-card shadow-2xl"><div className="flex justify-between border-b p-5"><div><h2 className="font-bold">Validate remittance</h2><p className="text-sm text-muted-foreground">Cash has been liquidated. Record the total remittance received.</p></div><button onClick={() => setVerifyTarget(null)}><X /></button></div><div className="space-y-4 p-5"><p className="rounded-xl bg-emerald-50 p-3 text-lg font-bold text-emerald-900">Declared total: {peso(verifyTarget.declared_amount)}</p><label className="block text-sm">Amount received<input type="number" min="0" step="0.01" value={receivedAmount} onChange={(event) => setReceivedAmount(event.target.value)} className="mt-1 w-full rounded-lg border p-2" /></label><button disabled={busy} onClick={() => void validate()} className="w-full rounded-xl bg-primary px-4 py-3 font-semibold text-primary-foreground"><CheckCircle2 className="mr-2 inline h-4 w-4" />Validate received remittance</button></div></div></div>}
    {paymentInvoice && paymentMethod === 'cash' && cashStep === 'signature' && <aside className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4"><section className="w-full max-w-md rounded-2xl border border-primary/30 bg-card p-5 shadow-2xl"><div className="flex items-start justify-between gap-3"><div><p className="text-xs font-semibold uppercase tracking-wide text-primary">Step 2 of 2 · Security confirmation</p><h3 className="mt-1 text-lg font-semibold">Cash payment signature</h3><p className="mt-1 text-xs text-muted-foreground">The first client signature becomes the protected reference on their profile. Future client signatures require at least a 50% match.</p></div><span className={`rounded-full px-2 py-1 text-xs ${signaturePresent ? 'bg-emerald-100 text-emerald-900' : 'bg-amber-100 text-amber-900'}`}>{signaturePresent ? 'Captured' : 'Required'}</span></div><label className="mt-4 flex cursor-pointer items-center gap-2 rounded-lg bg-muted/60 p-3 text-sm"><input type="checkbox" checked={familySigner} onChange={(event) => setFamilySigner(event.target.checked)} />Client is unavailable; authorized person signs</label>{familySigner && <label className="mt-3 block text-sm">Authorized person’s name <span className="text-muted-foreground">(optional)</span><input value={familySignerName} onChange={(event) => setFamilySignerName(event.target.value)} placeholder="Optional name" className="mt-1 w-full rounded-lg border bg-background p-2" /></label>}<div className="mt-4 rounded-lg border bg-white"><canvas ref={signatureCanvas} width={640} height={240} onPointerDown={startSignature} onPointerMove={drawSignature} onPointerUp={endSignature} onPointerLeave={endSignature} className="h-36 w-full touch-none cursor-crosshair" aria-label="Signature pad" /></div><div className="mt-3 flex items-center justify-between"><button type="button" onClick={() => setCashStep('details')} className="text-sm font-medium text-muted-foreground">Back to payment details</button><button type="button" onClick={clearSignature} className="text-sm font-medium text-primary">Clear signature</button></div><button disabled={busy || !signaturePresent} onClick={() => void recordPayment()} className="mt-4 w-full rounded-xl bg-primary px-4 py-3 font-semibold text-primary-foreground disabled:opacity-50">Confirm cash payment</button></section></aside>}
    {liquidationTarget && cashExcess && !showExcessDialog && <button type="button" onClick={() => setShowExcessDialog(true)} className="fixed right-6 top-40 z-[60] rounded-lg border border-blue-300 bg-blue-600 px-3 py-2 text-xs font-semibold text-white shadow-lg hover:bg-blue-700 sm:right-[calc(50%_-_20rem)]">Handle cash change</button>}
    {liquidationTarget && cashExcess && showExcessDialog && <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/60 p-4"><aside className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-2xl border border-blue-300 bg-card p-5 shadow-2xl"><div className="flex items-start justify-between gap-3"><div><h3 className="font-bold text-foreground">Cash change options</h3><p className="mt-1 text-xs text-muted-foreground">Cash received {peso(cashCounted)} · remittance {peso(cashExpected)}.</p></div><button type="button" onClick={() => setShowExcessDialog(false)} aria-label="Close cash change options"><X className="h-5 w-5" /></button></div><div className="mt-4 grid gap-2"><button type="button" onClick={()=>setExcessAction('return_change')} className={`rounded-lg border p-3 text-left text-sm font-semibold ${excessAction==='return_change'?'border-blue-600 bg-blue-50 text-blue-900':'border-border'}`}>Return change with denominations</button><button type="button" onClick={()=>{setExcessAction('accept_overage');setReturnCounts({})}} className={`rounded-lg border p-3 text-left text-sm font-semibold ${excessAction==='accept_overage'?'border-emerald-600 bg-emerald-50 text-emerald-900':'border-border'}`}>Accept excess as audited cash overage</button></div>{excessAction==='return_change'&&<><div className="mt-3 grid grid-cols-2 gap-2">{DENOMINATIONS.map(({denomination,kind})=>{const key=denominationKey(denomination,kind);return <label key={key} className="text-xs font-semibold text-foreground">₱{denomination.toLocaleString('en-PH')} {kind}<input min="0" type="number" value={returnCounts[key]||''} onChange={event=>setReturnCounts(current=>({...current,[key]:Math.max(0,Math.trunc(Number(event.target.value)||0))}))} className="mt-1 w-full rounded-lg border bg-background p-2"/></label>})}</div><div className="mt-3 rounded-lg bg-blue-50 p-3 text-sm text-blue-950"><p>Return: <b>{peso(cashReturned)}</b></p><p>Office retains: <b>{peso(cashRetained)}</b></p><p className={cashMatches?'text-emerald-700':'text-amber-700'}>{cashMatches?'Ready: retained cash matches remittance.':`Return ${peso(Math.max(0,cashCounted-cashExpected))} in total.`}</p></div></>}{excessAction==='accept_overage'&&<p className="mt-3 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-900">The {peso(cashCounted-cashExpected)} excess will be added to Cash as a separate Remittance Cash Overage attributed to the liquidating staff member.</p>}<button type="button" onClick={() => setShowExcessDialog(false)} disabled={!excessAction || (excessAction === 'return_change' && !cashMatches)} className="mt-4 w-full rounded-xl bg-primary px-4 py-2.5 font-semibold text-primary-foreground disabled:opacity-50">Use this cash handling</button></aside></div>}
  {paymentInvoice && paymentMethod === 'bank_transfer' && <div className="fixed left-1/2 top-[calc(50%-18px)] z-[70] w-[calc(min(100vw-2rem,26rem)-2rem)] max-w-md -translate-x-1/2 rounded-lg border border-primary/40 bg-card p-2 shadow-lg"><label className="text-xs font-semibold text-muted-foreground">Bank<select value={bankName} onChange={(event) => setBankName(event.target.value as 'BPI' | 'Landbank')} className="mt-1 w-full rounded-lg border bg-background px-3 py-2 text-sm"><option>BPI</option><option>Landbank</option></select></label></div>}
  {attemptTarget && <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/60 p-4"><div className="w-full max-w-md rounded-2xl bg-card p-5 shadow-2xl"><h2 className="text-lg font-bold">Collection attempt</h2><p className="mt-1 text-sm text-muted-foreground">{attemptTarget.customer?.full_name} · {attemptTarget.invoice_number}</p><label className="mt-4 block text-sm font-medium">Result<select value={attemptReason} onChange={event => setAttemptReason(event.target.value)} className="mt-1 w-full rounded-lg border bg-background p-2"><option value="not_around">Client is not around</option><option value="no_money">No money available</option><option value="refused">Refused to pay</option></select></label><label className="mt-3 block text-sm font-medium">Next visit date<input type="date" value={attemptVisitDate} onChange={event => setAttemptVisitDate(event.target.value)} className="mt-1 w-full rounded-lg border bg-background p-2" /></label><div className="mt-5 flex justify-end gap-2"><button type="button" onClick={() => setAttemptTarget(null)} className="rounded-lg border px-4 py-2">Cancel</button><button type="button" onClick={saveAttempt} className="rounded-lg bg-primary px-4 py-2 font-semibold text-primary-foreground">Save attempt</button></div></div></div>}
    {collector && <><button type="button" onClick={() => setShowAttemptPicker(true)} className="fixed bottom-5 right-5 z-40 rounded-lg border border-amber-400 bg-amber-500 px-3 py-2 text-sm font-semibold text-white shadow-lg hover:bg-amber-600" aria-label="Record collection attempt">⚑ Attempt</button>{showAttemptPicker && <div className="fixed inset-0 z-[75] flex items-end justify-end bg-black/40 p-4 sm:items-center sm:justify-center"><div className="max-h-[80vh] w-full max-w-lg overflow-y-auto rounded-2xl bg-card p-5 shadow-2xl"><div className="flex items-start justify-between gap-3"><div><h2 className="text-lg font-bold">Record collection attempt</h2><p className="mt-1 text-sm text-muted-foreground">Choose the client you visited. The attempt is saved locally on this device and appears on the matching attempt card.</p></div><button type="button" onClick={() => setShowAttemptPicker(false)} aria-label="Close attempt list"><X /></button></div><div className="mt-4 space-y-2">{invoices.map((invoice) => <button type="button" key={invoice.id} onClick={() => { setAttemptTarget(invoice); setAttemptReason('not_around'); setAttemptVisitDate(''); setShowAttemptPicker(false); }} className="w-full rounded-xl border p-3 text-left hover:border-amber-500 hover:bg-amber-50"><p className="font-semibold">{invoice.customer?.full_name || 'Client'}</p><p className="text-xs text-muted-foreground">{invoice.customer?.account_number || ''} · {invoice.invoice_number} · {peso(invoice.balance)}</p></button>)}{!invoices.length && <p className="rounded-xl bg-muted p-4 text-sm text-muted-foreground">No current collection clients are loaded. Search or clear the dashboard filter first.</p>}</div></div></div>}</>}
    <style>{`button.fixed.bottom-5.right-5.z-40[aria-label="Record collection attempt"] { display: none !important; } button[title="Record collection attempt"] { font-size: 0; min-width: 4.75rem; } button[title="Record collection attempt"]::after { content: "Attempt"; font-size: 0.75rem; } @media (max-width: 767px) { main > section.overflow-x-auto > table { display: none; } }`}</style>
  </main></DashboardLayout>;
}

function RemittanceDetailsModal({ remittance, onClose }: { remittance: Remittance; onClose: () => void }) {
  const payments = remittance.payments || [];
  const total = payments.reduce((sum, payment) => sum + Number(payment.amount), 0);
  const refunded = payments.reduce((sum, payment) => sum + (payment.refunds || []).reduce((refundSum, refund) => refundSum + Number(refund.amount), 0), 0);
  const netRetained = total - refunded;

  return <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-3 sm:p-4" role="dialog" aria-modal="true" aria-label="Remittance collection details">
    <div className="max-h-[92vh] w-full max-w-5xl overflow-hidden rounded-2xl border bg-card shadow-2xl">
      <div className="flex items-start justify-between gap-4 border-b p-4 sm:p-5"><div><h2 className="flex items-center gap-2 text-lg font-bold"><Eye className="text-primary" />Remittance details</h2><p className="mt-1 text-sm text-muted-foreground">{remittance.collector?.name || 'Collector'} · {peso(remittance.declared_amount)} · {payments.length} collected client{payments.length === 1 ? '' : 's'}</p></div><button onClick={onClose} aria-label="Close remittance details" className="rounded-lg p-1 hover:bg-muted"><X /></button></div>
      <div className="max-h-[calc(92vh-88px)] overflow-auto p-4 sm:p-5">
        <div className="mb-4 grid gap-3 sm:grid-cols-3"><div className="rounded-xl bg-muted p-3"><p className="text-xs text-muted-foreground">Submitted</p><p className="mt-1 font-semibold">{dateTime(remittance.submitted_at)}</p></div><div className="rounded-xl bg-muted p-3"><p className="text-xs text-muted-foreground">Liquidated</p><p className="mt-1 font-semibold">{dateTime(remittance.liquidated_at)}</p><p className="text-xs text-muted-foreground">{remittance.liquidator?.name || 'Not yet liquidated'}</p></div><div className="rounded-xl bg-muted p-3"><p className="text-xs text-muted-foreground">Status</p><p className="mt-1 font-semibold capitalize">{remittance.status}</p></div></div>
        <div className="overflow-x-auto rounded-xl border"><table className="min-w-[850px] w-full text-sm"><thead className="bg-muted/60 text-left text-xs uppercase text-muted-foreground"><tr><th className="p-3">Client</th><th className="p-3">Address</th><th className="p-3">Payment</th><th className="p-3">Invoice allocation</th><th className="p-3">Collected</th><th className="p-3 text-right">Amount</th></tr></thead><tbody>
          {payments.map((payment) => <tr key={payment.payment_number} className="border-t align-top"><td className="p-3 font-medium">{payment.customer?.full_name || 'Customer record unavailable'}<small className="block text-muted-foreground">{payment.customer?.account_number || 'No account number'}</small></td><td className="max-w-[220px] p-3 text-muted-foreground">{payment.customer?.address || 'Address not recorded'}</td><td className="p-3"><span className="capitalize">{payment.payment_method.replace('_', ' ')}</span><small className="block text-muted-foreground">{payment.payment_number}</small>{payment.reference && <small className="block text-muted-foreground">Ref: {payment.reference}</small>}</td><td className="p-3">{payment.allocations?.length ? payment.allocations.map((allocation, index) => <span key={`${payment.payment_number}-${allocation.invoice?.invoice_number || index}`} className="block">{allocation.invoice?.invoice_number || 'Invoice unavailable'} · {peso(allocation.amount)}</span>) : (payment.invoice?.invoice_number || 'Not linked')}</td><td className="whitespace-nowrap p-3">{dateTime(payment.payment_date)}</td><td className="p-3 text-right font-bold">{peso(payment.amount)}</td></tr>)}
          {!payments.length && <tr><td colSpan={6} className="p-10 text-center text-muted-foreground">No payments are attached to this remittance.</td></tr>}
        </tbody><tfoot><tr className="border-t bg-muted/40 font-bold"><td colSpan={5} className="p-3 text-right">Gross originally collected</td><td className="p-3 text-right">{peso(total)}</td></tr>{refunded>0&&<><tr className="border-t bg-red-50 font-bold text-red-700 dark:bg-red-950/30 dark:text-red-300"><td colSpan={5} className="p-3 text-right">Cash refunded</td><td className="p-3 text-right">−{peso(refunded)}</td></tr><tr className="border-t bg-emerald-50 font-bold text-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-300"><td colSpan={5} className="p-3 text-right">Net cash retained</td><td className="p-3 text-right">{peso(netRetained)}</td></tr></>}</tfoot></table></div>
      </div>
    </div>
  </div>;
}
