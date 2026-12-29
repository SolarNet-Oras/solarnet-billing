import React, { useState, useEffect, useMemo, useRef } from 'react';
import { 
  FileText, 
  Plus, 
  Search, 
  Download, 
  Loader2,
  PhilippinePeso, 
  Send,
  Eye,
  Clock,
  CheckCircle,
  AlertCircle,
  XCircle,
  Smartphone,
  Printer,
  Ban,
  CalendarDays,
} from 'lucide-react';
import { DashboardLayout } from '@/components/layout/DashboardLayout';
import invoiceService, { type AdvanceQrPhPayment } from '../services/invoiceService';
import { attachPaymongoQrPh } from '../services/paymongoQrService';
import type { Invoice, Customer, Payment, InvoicePaymentHistory, InvoiceActivity } from '../types/api';
import { customerService } from '../services/customerService';
import { formatPHP } from '../lib/currency';
import { useAuth } from '../hooks/useAuth';
import { useLiveDataRefresh } from '../hooks/useLiveDataRefresh';
import api from '../services/api';

type ManualPaymentMethod = 'cash' | 'paymongo' | 'bank_bpi' | 'bank_landbank';
type ManualPaymentMethodOption = { value: ManualPaymentMethod; label: string };

const defaultManualPaymentMethods: ManualPaymentMethodOption[] = [
  { value: 'cash', label: 'Cash' },
  { value: 'paymongo', label: 'PayMongo' },
  { value: 'bank_bpi', label: 'BPI' },
  { value: 'bank_landbank', label: 'LandBank' },
];

const paymentMethodLabels: Record<string, string> = {
  cash: 'Cash',
  bank_transfer: 'Bank Transfer',
  bank_bpi: 'BPI',
  bank_landbank: 'LandBank',
  check: 'Check',
  cheque: 'Check',
  paymongo: 'PayMongo',
  mobile_money: 'GCash',
  credit_card: 'Credit Card',
  debit_card: 'Debit Card',
  other: 'Other',
};

const newPaymentAttemptId = () => `OFFICE-${typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`}`;
const escapePrintText = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' })[character] ?? character);

const localDateValue = (date: Date) => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

type InvoiceSummary = {
  scope: 'all' | 'due_date' | 'search';
  selected_due_date: string | null;
  due_today: number;
  selected_due: number | null;
  all: number;
  unpaid: number;
  paid: number;
  partial: number;
  cancelled: number;
  discounted: number;
};

const emptyInvoiceSummary: InvoiceSummary = {
  scope: 'all', selected_due_date: null, due_today: 0, selected_due: null,
  all: 0, unpaid: 0, paid: 0, partial: 0, cancelled: 0, discounted: 0,
};

const nextCustomerCycle = (customer: Customer, paymentDate: string) => {
  const from = new Date(`${paymentDate}T12:00:00`);
  const installationDay = customer.installation_date ? new Date(`${customer.installation_date}T12:00:00`).getDate() : 1;
  const cycleDay = customer.billing_cycle_day || installationDay;
  const candidate = new Date(from.getFullYear(), from.getMonth(), Math.min(cycleDay, new Date(from.getFullYear(), from.getMonth() + 1, 0).getDate()), 12);
  if (candidate <= from) {
    const nextMonth = new Date(from.getFullYear(), from.getMonth() + 1, 1, 12);
    candidate.setFullYear(nextMonth.getFullYear(), nextMonth.getMonth(), Math.min(cycleDay, new Date(nextMonth.getFullYear(), nextMonth.getMonth() + 1, 0).getDate()));
  }
  return localDateValue(candidate);
};

function InvoicePaymentMethod({ history }: { history: InvoicePaymentHistory[] }): React.JSX.Element {
  if (history.length === 0) return <span className="text-gray-400">Not paid</span>;
  const labels = [...new Set(history.map((payment) => paymentMethodLabels[payment.payment_method] ?? payment.payment_method))];
  return <span className="font-medium">{labels.join(', ')}</span>;
}

function InvoicePaymentDateTime({ history, activity = [], discount = 0, status }: { history: InvoicePaymentHistory[]; activity?: InvoiceActivity[]; discount?: number; status?: Invoice['status'] }): React.JSX.Element {
  const discounts = activity.filter((event) => event.type === 'discount');
  const cancellations = activity.filter((event) => event.type === 'cancellation');
  return <div className="space-y-2">{history.length === 0 && <span className="text-gray-400">Not paid</span>}{history.map((payment) => <div key={payment.id} className="whitespace-nowrap"><span className="font-medium text-gray-700">{payment.recorded_at_manila ?? 'Time unavailable'}</span><span className="block text-xs text-gray-500">{payment.payment_number}{payment.refunded_amount > 0 ? ` · Refunded ${formatPHP(payment.refunded_amount)}` : ''}</span><span className="block text-xs text-blue-700">Transacted by {payment.transacted_by}</span></div>)}{discount > 0 && (discounts.length ? discounts.map((event, index) => <div key={`discount-${index}`} className="text-xs text-amber-700">Discount {formatPHP(event.value ?? discount)} by {event.actor_name}<span className="block text-gray-500">{event.occurred_at_manila ?? 'Time unavailable'}</span></div>) : <div className="text-xs text-amber-700">Discount {formatPHP(discount)} · staff record unavailable</div>)}{status === 'cancelled' && (cancellations.length ? cancellations.map((event, index) => <div key={`cancel-${index}`} className="text-xs text-rose-700">Cancelled by {event.actor_name}<span className="block text-gray-500">{event.occurred_at_manila ?? 'Time unavailable'}</span></div>) : <div className="text-xs text-rose-700">Cancelled · staff record unavailable</div>)}</div>;
}

const InvoicesPage: React.FC = () => {
  const { user } = useAuth();
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [selectedDueDate, setSelectedDueDate] = useState(localDateValue(new Date()));
  const [invoiceSummary, setInvoiceSummary] = useState<InvoiceSummary>(emptyInvoiceSummary);
  const [sortBy, setSortBy] = useState<'newest' | 'oldest' | 'due_soon' | 'due_latest' | 'customer_az' | 'balance_high' | 'balance_low'>('newest');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [showViewModal, setShowViewModal] = useState(false);
  const [showPaymentModal, setShowPaymentModal] = useState(false);
  const [invoiceToCancel, setInvoiceToCancel] = useState<Invoice | null>(null);
  const [cancellationReason, setCancellationReason] = useState('');
  const [cancellationConfirmation, setCancellationConfirmation] = useState('');
  const [cancellingInvoice, setCancellingInvoice] = useState(false);
  const [isAdvancePayment, setIsAdvancePayment] = useState(false);
  const [advanceCustomerId, setAdvanceCustomerId] = useState('');
  const [advancePaymentMethod, setAdvancePaymentMethod] = useState<'cash' | 'qr_ph'>('cash');
  const [advanceQrPayment, setAdvanceQrPayment] = useState<AdvanceQrPhPayment | null>(null);
  const [selectedInvoice, setSelectedInvoice] = useState<Invoice | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [perPage, setPerPage] = useState(100);
  const [totalPages, setTotalPages] = useState(1);
  const [totalInvoices, setTotalInvoices] = useState(0);
  const [downloadingInvoiceId, setDownloadingInvoiceId] = useState<string | null>(null);
  const [printingOpenInvoices, setPrintingOpenInvoices] = useState(false);
  const [paymentSubmitting, setPaymentSubmitting] = useState(false);
  const [availablePaymentMethods, setAvailablePaymentMethods] = useState<ManualPaymentMethodOption[]>(defaultManualPaymentMethods);
  const paymentSubmissionInFlight = useRef(false);
  const invoiceRequestSequence = useRef(0);
  const paymentAttemptId = useRef(newPaymentAttemptId());
  const roleNames = [user?.role, ...(user?.roles || []).map((role) => typeof role === 'string' ? role : role.name)].filter(Boolean);
  const canCancelInvoices = roleNames.includes('super_admin')
    && user?.email?.trim().toLowerCase() === 'solarnet.connection@gmail.com';
  const canRefundPayments = roleNames.includes('super_admin');

  // Form states
  const [formData, setFormData] = useState({
    customer_id: '',
    billing_period_start: '',
    billing_period_end: '',
    discount: 0,
    notes: '',
    additional_items: [] as Array<{ description: string; quantity: number; unit_price: number }>,
  });

  const [paymentData, setPaymentData] = useState({
    amount: 0,
    payment_method: 'cash' as ManualPaymentMethod,
    payment_date: new Date().toISOString().split('T')[0],
    transaction_id: '',
    reference: '',
    notes: '',
    covered_cycle_date: '',
  });
  const [cashCounts, setCashCounts] = useState<Record<number, number>>({});
  const [cashReturnCounts, setCashReturnCounts] = useState<Record<number, number>>({});
  const [retainCashExcess, setRetainCashExcess] = useState(false);
  const cashBreakdown = useMemo(() => [1000, 500, 200, 100, 50, 20, 10, 5, 1].map((denomination) => ({ denomination, count: Number(cashCounts[denomination] || 0), amount: denomination * Number(cashCounts[denomination] || 0) })), [cashCounts]);
  const cashReturnBreakdown = useMemo(() => [1000, 500, 200, 100, 50, 20, 10, 5, 1].map((denomination) => ({ denomination, count: Number(cashReturnCounts[denomination] || 0), amount: denomination * Number(cashReturnCounts[denomination] || 0) })), [cashReturnCounts]);
  const cashCounted = useMemo(() => cashBreakdown.reduce((total, line) => total + line.amount, 0), [cashBreakdown]);
  const cashReturnCounted = useMemo(() => cashReturnBreakdown.reduce((total, line) => total + line.amount, 0), [cashReturnBreakdown]);
  const paymentAmount = Number(paymentData.amount || 0);
  const advanceAmountIsValid = !isAdvancePayment || paymentAmount > 0;
  const isCashPartialPayment = !isAdvancePayment && paymentData.payment_method === 'cash' && cashCounted > 0 && cashCounted < paymentAmount;
  const effectivePaymentAmount = isCashPartialPayment ? cashCounted : paymentAmount;
  const cashCoversPayment = Math.round(cashCounted * 100) >= Math.round(effectivePaymentAmount * 100);
  const cashChange = Math.max(0, Math.round((cashCounted - effectivePaymentAmount) * 100) / 100);
  const cashShortfall = Math.max(0, Math.round((effectivePaymentAmount - cashCounted) * 100) / 100);
  const automaticOnePesoExcess = !isAdvancePayment && paymentData.payment_method === 'cash' && cashChange === 1;
  const approvedExcessAllocation = !isAdvancePayment && paymentData.payment_method === 'cash' && cashChange > 1 && retainCashExcess;
  const retainedExcess = automaticOnePesoExcess || approvedExcessAllocation ? cashChange : 0;
  const changeToReturn = retainedExcess > 0 ? 0 : cashChange;
  const cashReturnMatches = changeToReturn === 0 || Math.round(cashReturnCounted * 100) === Math.round(changeToReturn * 100);
  const advanceCustomer = customers.find((customer) => customer.id === advanceCustomerId) ?? null;
  const advanceMonthlyRate = Number(advanceCustomer?.service_plan?.price ?? advanceCustomer?.monthly_fee ?? 0);
  const advanceCycleCount = advanceMonthlyRate > 0 && paymentAmount > 0 ? Math.ceil(paymentAmount / advanceMonthlyRate) : 0;
  const fullyCoveredCycles = advanceMonthlyRate > 0 ? Math.floor(paymentAmount / advanceMonthlyRate) : 0;
  const finalCycleRemainder = advanceMonthlyRate > 0 ? Math.round((paymentAmount % advanceMonthlyRate) * 100) / 100 : 0;

  useEffect(() => {
    const controller = new AbortController();
    void fetchInvoices(controller.signal);
    return () => controller.abort();
  }, [currentPage, statusFilter, perPage, sortBy, debouncedSearch, selectedDueDate]);

  useEffect(() => {
    fetchCustomers();
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(searchTerm.trim().replace(/\s+/g, ' '));
      setCurrentPage(1);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchTerm]);

  useEffect(() => {
    if (!isAdvancePayment || !advanceCustomer || !paymentData.payment_date) return;
    const automaticCycle = nextCustomerCycle(advanceCustomer, paymentData.payment_date);
    setPaymentData((current) => current.covered_cycle_date === automaticCycle
      ? current
      : { ...current, covered_cycle_date: automaticCycle });
  }, [isAdvancePayment, advanceCustomer, paymentData.payment_date]);

  const fetchInvoices = async (signal?: AbortSignal, silent = false) => {
    const requestSequence = ++invoiceRequestSequence.current;
    try {
      if (!silent) setLoading(true);
      const params: any = { page: currentPage, per_page: perPage, sort: sortBy };
      if (debouncedSearch) params.q = debouncedSearch;
      if (!debouncedSearch && selectedDueDate) params.due_date = selectedDueDate;
      
      if (statusFilter !== 'all') {
        if (statusFilter === 'unpaid') {
          params.unpaid = true;
        } else if (statusFilter === 'overdue') {
          params.overdue = true;
        } else {
          params.status = statusFilter;
        }
      }

      const response = await invoiceService.getInvoices(params, signal);
      if (signal?.aborted || requestSequence !== invoiceRequestSequence.current) return;
      setInvoices(response.data);
      const configuredMethods = (response as unknown as { payment_methods?: Array<{ value: string; label: string }> }).payment_methods;
      if (Array.isArray(configuredMethods)) {
        const methods = configuredMethods.filter((method): method is ManualPaymentMethodOption => (
          ['cash', 'paymongo', 'bank_bpi', 'bank_landbank'].includes(method.value)
          && typeof method.label === 'string'
        ));
        if (methods.length > 0) {
          setAvailablePaymentMethods(methods);
          setPaymentData((current) => methods.some((method) => method.value === current.payment_method)
            ? current
            : { ...current, payment_method: methods[0].value });
        }
      }
      const raw = response as unknown as { meta?: { last_page?: number; total?: number }; last_page?: number; total?: number };
      setTotalPages(raw.meta?.last_page ?? raw.last_page ?? 1);
      setTotalInvoices(raw.meta?.total ?? raw.total ?? response.data.length);
      const responseWithSummary = response as unknown as { summary?: InvoiceSummary };
      setInvoiceSummary(responseWithSummary.summary ?? emptyInvoiceSummary);
    } catch (error) {
      if (signal?.aborted || (error as { code?: string })?.code === 'ERR_CANCELED') return;
      console.error('Error fetching invoices:', error);
    } finally {
      if (!silent && !signal?.aborted && requestSequence === invoiceRequestSequence.current) setLoading(false);
    }
  };

  useLiveDataRefresh(
    () => fetchInvoices(undefined,true),
    { enabled: !showCreateModal && !showViewModal && !showPaymentModal && !paymentSubmitting },
  );

  const fetchCustomers = async () => {
    try {
      const allCustomers = await customerService.getAllCustomers();
      setCustomers(allCustomers);
    } catch (error) {
      console.error('Error fetching customers:', error);
    }
  };

  const handleCreateInvoice = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await invoiceService.createInvoice(formData);
      setShowCreateModal(false);
      fetchInvoices();
      resetForm();
    } catch (error) {
      console.error('Error creating invoice:', error);
    }
  };

  const handleRecordPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if ((!isAdvancePayment && !selectedInvoice) || (isAdvancePayment && !advanceCustomerId) || paymentSubmissionInFlight.current) return;

    if (isAdvancePayment && !advanceAmountIsValid) {
      window.alert('Enter a cash amount greater than ₱0.00 to create advance credit. A ₱0.00 payment cannot be recorded as customer credit.');
      return;
    }
    if (isAdvancePayment && advancePaymentMethod === 'qr_ph') {
      paymentSubmissionInFlight.current = true;
      setPaymentSubmitting(true);
      try {
        let payment = await invoiceService.startAdvanceQrPh({
          customer_id: advanceCustomerId,
          amount: paymentAmount,
          payment_date: paymentData.payment_date,
          covered_cycle_date: paymentData.covered_cycle_date,
        });
        if (!payment.qr_image_url) {
          const attached = await attachPaymongoQrPh({
            publicKey: payment.public_key,
            baseUrl: payment.base_url,
            paymentIntentId: payment.payment_intent_id,
            clientKey: payment.client_key,
          });
          payment = await invoiceService.attachAdvanceQrPh(payment.checkout_id, attached);
        }
        setAdvanceQrPayment(payment);
      } catch (error) {
        const message = (error as { response?: { data?: { message?: string } }; message?: string });
        window.alert(message.response?.data?.message ?? message.message ?? 'Unable to create the PayMongo QR Ph advance payment.');
      } finally {
        paymentSubmissionInFlight.current = false;
        setPaymentSubmitting(false);
      }
      return;
    }
    if (paymentData.payment_method === 'cash' && !cashCoversPayment) {
      window.alert('Cash received must cover the payment amount. Enter the bills received, then return the displayed change to the client.');
      return;
    }
    if (paymentData.payment_method === 'cash' && !cashReturnMatches) {
      window.alert(`Returned-change denominations must equal ${formatPHP(changeToReturn)}.`);
      return;
    }
    paymentSubmissionInFlight.current = true;
    setPaymentSubmitting(true);
    try {
      const requestData = {
        ...paymentData,
        amount: effectivePaymentAmount,
        transaction_id: paymentData.transaction_id.trim() || (!isAdvancePayment ? paymentAttemptId.current : undefined),
        ...(paymentData.payment_method === 'cash' ? {
          cash_breakdown: cashBreakdown.map(({ denomination, count }) => ({ denomination, count })),
          cash_change_breakdown: changeToReturn > 0 ? cashReturnBreakdown.map(({ denomination, count }) => ({ denomination, count })) : undefined,
          cash_change_to_advance: approvedExcessAllocation,
        } : {}),
      };
      if (isAdvancePayment) {
        await invoiceService.recordAdvancePayment({ ...requestData, customer_id: advanceCustomerId });
      } else {
        await invoiceService.recordPayment(selectedInvoice!.id, requestData);
      }
      setShowPaymentModal(false);
      setIsAdvancePayment(false);
      fetchInvoices();
      resetPaymentForm();
    } catch (error) {
      console.error('Error recording payment:', error);
      const message = (error as { response?: { data?: { message?: string; errors?: Record<string, string[]> } } }).response?.data;
      window.alert(message?.message ?? Object.values(message?.errors ?? {}).flat()[0] ?? 'Unable to record this payment.');
    } finally {
      paymentSubmissionInFlight.current = false;
      setPaymentSubmitting(false);
    }
  };

  const handleDownloadPdf = async (invoice: Invoice) => {
    setDownloadingInvoiceId(invoice.id);
    try {
      const blob = await invoiceService.downloadPdf(invoice.id);
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `billing-statement-${invoice.invoice_number}.pdf`;
      link.click();
      window.URL.revokeObjectURL(url);
    } catch (error) {
      console.error('Error downloading PDF:', error);
    } finally {
      setDownloadingInvoiceId(null);
    }
  };

  const reconcileAdvanceQrPayment = async (quiet = false) => {
    if (!advanceQrPayment) return;
    try {
      const result = await invoiceService.reconcileAdvanceQrPh(advanceQrPayment.checkout_id);
      if (result.paid) {
        if (!quiet) window.alert('Advance payment confirmed by PayMongo. Future billing invoice allocation has been recorded.');
        setShowPaymentModal(false);
        resetPaymentForm();
        await fetchInvoices();
      } else if (!quiet) {
        window.alert('Payment is still awaiting PayMongo confirmation. Scan and pay the QR, then check again.');
      }
    } catch (error) {
      if (!quiet) window.alert((error as { response?: { data?: { message?: string } } }).response?.data?.message ?? 'Unable to verify the QR Ph payment.');
    }
  };

  useEffect(() => {
    if (!advanceQrPayment) return;
    const timer = window.setInterval(() => { void reconcileAdvanceQrPayment(true); }, 5000);
    return () => window.clearInterval(timer);
  }, [advanceQrPayment]);

  const printOpenInvoices = async () => {
    const printWindow = window.open('', '_blank');
    if (!printWindow) {
      window.alert('Allow pop-ups for this site to print all open invoices.');
      return;
    }
    printWindow.opener = null;

    setPrintingOpenInvoices(true);
    printWindow.document.write('<p style="font-family:Arial,sans-serif;padding:24px">Preparing open invoices…</p>');

    try {
      const report = await invoiceService.getOpenInvoicesForPrint();
      const date = (value: string) => new Date(`${value.slice(0, 10)}T12:00:00`).toLocaleDateString('en-PH', { month: 'short', day: 'numeric', year: 'numeric' });
      const rows = report.data.map((invoice, index) => `<tr>
        <td>${index + 1}</td>
        <td>${escapePrintText(invoice.invoice_number)}</td>
        <td><strong>${escapePrintText(invoice.customer?.full_name ?? 'Unknown customer')}</strong><br><small>${escapePrintText(invoice.customer?.account_number ?? '')}</small></td>
        <td>${escapePrintText(invoice.customer?.address ?? '')}</td>
        <td>${date(invoice.issue_date)}</td>
        <td>${date(invoice.due_date)}</td>
        <td class="money">${escapePrintText(formatPHP(invoice.total))}</td>
        <td class="money">${escapePrintText(formatPHP(invoice.balance))}</td>
        <td>${(invoice.payment_history ?? []).map((payment) => `${escapePrintText(payment.recorded_at_manila ?? 'Time unavailable')}<br><small>${escapePrintText(payment.payment_number)} · By ${escapePrintText(payment.transacted_by)}</small>`).join('<br>') || 'Not paid'}</td>
        <td>${escapePrintText(invoice.status.toUpperCase())}</td>
      </tr>`).join('');
      const generatedAt = new Date(report.generated_at).toLocaleString('en-PH', { timeZone: 'Asia/Manila', dateStyle: 'medium', timeStyle: 'short' });

      printWindow.document.open();
      printWindow.document.write(`<!doctype html><html><head><title>SolarNet Open Invoices</title><style>
        @page{size:landscape;margin:10mm}*{box-sizing:border-box}body{font-family:Arial,sans-serif;color:#172033;margin:0}h1{margin:0 0 4px;font-size:20px}.meta{color:#526077;font-size:11px;margin-bottom:14px}.summary{display:flex;gap:24px;margin-bottom:14px;padding:10px 12px;background:#eef6ff;border:1px solid #cfe2ff;border-radius:6px;font-size:12px}.summary strong{font-size:15px}table{width:100%;border-collapse:collapse;font-size:9px}th,td{border:1px solid #cbd5e1;padding:5px;vertical-align:top}th{background:#e2e8f0;text-align:left;text-transform:uppercase;font-size:8px}.money{text-align:right;white-space:nowrap}small{color:#64748b}.empty{text-align:center;padding:30px;color:#64748b}.footer{margin-top:10px;font-size:9px;color:#64748b}@media print{button{display:none}}
      </style></head><body><h1>SolarNet Internet · Open Invoices</h1><div class="meta">Generated ${escapePrintText(generatedAt)} · Includes only invoices with an outstanding balance; paid and cancelled invoices are excluded.</div><div class="summary"><div>Open invoices<br><strong>${report.count}</strong></div><div>Total outstanding balance<br><strong>${escapePrintText(formatPHP(report.total_balance))}</strong></div></div><table><thead><tr><th>#</th><th>Invoice</th><th>Customer</th><th>Address</th><th>Issued</th><th>Due</th><th>Total</th><th>Balance</th><th>Payment date & time</th><th>Status</th></tr></thead><tbody>${rows || '<tr><td colspan="10" class="empty">No open invoices found.</td></tr>'}</tbody></table><div class="footer">SolarNet open-invoice receivables register</div><script>window.addEventListener('load',()=>{window.print()})<\/script></body></html>`);
      printWindow.document.close();
    } catch (error) {
      printWindow.close();
      console.error('Error preparing open-invoice print report:', error);
      window.alert('Could not prepare the open-invoice print report. Please try again.');
    } finally {
      setPrintingOpenInvoices(false);
    }
  };

  const handleMarkAsSent = async (invoiceId: string) => {
    try {
      await invoiceService.markAsSent(invoiceId);
      fetchInvoices();
    } catch (error) {
      console.error('Error marking as sent:', error);
    }
  };

  const handleCancelInvoice = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!invoiceToCancel || cancellingInvoice) return;

    setCancellingInvoice(true);
    try {
      await invoiceService.deleteInvoice(invoiceToCancel.id, {
        invoice_number: cancellationConfirmation.trim(),
        reason: cancellationReason.trim(),
      });
      setInvoiceToCancel(null);
      setCancellationConfirmation('');
      setCancellationReason('');
      await fetchInvoices();
    } catch (error: any) {
      window.alert(error?.response?.data?.message || 'Invoice cancellation failed. No record was changed.');
    } finally {
      setCancellingInvoice(false);
    }
  };

  const resetForm = () => {
    setFormData({
      customer_id: '',
      billing_period_start: '',
      billing_period_end: '',
      discount: 0,
      notes: '',
      additional_items: [],
    });
  };

  const resetPaymentForm = () => {
    paymentAttemptId.current = newPaymentAttemptId();
    setPaymentData({
      amount: 0,
      payment_method: 'cash',
      payment_date: new Date().toISOString().split('T')[0],
      transaction_id: '',
      reference: '',
      notes: '',
      covered_cycle_date: '',
    });
    setCashCounts({});
    setCashReturnCounts({});
    setRetainCashExcess(false);
    setIsAdvancePayment(false);
    setAdvanceCustomerId('');
    setAdvancePaymentMethod('cash');
    setAdvanceQrPayment(null);
    setSelectedInvoice(null);
  };

  const addAdditionalItem = () => {
    setFormData({
      ...formData,
      additional_items: [...formData.additional_items, { description: '', quantity: 1, unit_price: 0 }],
    });
  };

  const removeAdditionalItem = (index: number) => {
    setFormData({
      ...formData,
      additional_items: formData.additional_items.filter((_, i) => i !== index),
    });
  };

  const getStatusBadge = (status: string) => {
    const badges = {
      draft: { bg: 'bg-gray-100', text: 'text-gray-800', icon: FileText },
      sent: { bg: 'bg-blue-100', text: 'text-blue-800', icon: Send },
      partial: { bg: 'bg-yellow-100', text: 'text-yellow-800', icon: Clock },
      paid: { bg: 'bg-green-100', text: 'text-green-800', icon: CheckCircle },
      overdue: { bg: 'bg-red-100', text: 'text-red-800', icon: AlertCircle },
      discounted: { bg: 'bg-amber-100', text: 'text-amber-800', icon: PhilippinePeso },
      cancelled: { bg: 'bg-gray-100', text: 'text-gray-600', icon: XCircle },
    };

    const badge = badges[status as keyof typeof badges] || badges.draft;
    const Icon = badge.icon;

    return (
      <span className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium ${badge.bg} ${badge.text}`}>
        <Icon className="w-3 h-3" />
        {status.toUpperCase()}
      </span>
    );
  };

  const invoiceDisplayStatus = (invoice: Invoice): string => {
    if (invoice.status === 'cancelled') return 'cancelled';
    if (Number(invoice.discount) > 0) return 'discounted';
    return invoice.status;
  };

  const filteredInvoices = invoices;

  return (
    <DashboardLayout>
      <div className="rounded-2xl bg-white p-6 text-gray-900 shadow-sm">
      {/* Header */}
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-gray-900">Invoices</h1>
        <p className="text-sm text-gray-600 mt-1">Manage customer invoices and billing</p>
        <div className="relative mt-4 w-full max-w-2xl">
          {loading && searchTerm.trim()
            ? <Loader2 className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 animate-spin text-blue-600" aria-label="Searching invoices" />
            : <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />}
          <input
            type="search"
            placeholder="Search customer name, account number, or invoice number…"
            value={searchTerm}
            onChange={(event) => setSearchTerm(event.target.value)}
            className="w-full rounded-lg border border-gray-300 bg-white py-2.5 pl-10 pr-4 text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
            aria-label="Search invoices by customer name, account number, or invoice number"
          />
          {searchTerm.trim() && (
            <p className="mt-1 text-xs text-gray-500">
              Showing names containing “{searchTerm.trim()}” — for example, “Gina” also matches “Regina”.
            </p>
          )}
        </div>
      </div>

      <section className="mb-6 rounded-xl border border-slate-200 bg-slate-50 p-4" aria-label="Invoice calendar and status summary">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-900">
              <CalendarDays className="h-4 w-4 text-blue-600" /> Billing due-date calendar
            </h2>
            <p className="mt-1 text-xs text-slate-600">Select a due date to isolate its billing records. Status cards audit all permitted history; a search covers every month.</p>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <label className="text-xs font-medium text-slate-700">
              Due date
              <input
                type="date"
                value={selectedDueDate}
                disabled={Boolean(debouncedSearch)}
                onChange={(event) => { setSelectedDueDate(event.target.value); setCurrentPage(1); }}
                className="mt-1 block rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 disabled:cursor-not-allowed disabled:opacity-50"
              />
            </label>
            <button type="button" onClick={() => { setSelectedDueDate(localDateValue(new Date())); setCurrentPage(1); }} className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-sm font-medium text-blue-700 hover:bg-blue-100">Today</button>
            <button type="button" onClick={() => { setSelectedDueDate(''); setCurrentPage(1); }} className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100">All dates</button>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-6">
          {[
            { key: 'all', label: selectedDueDate && !debouncedSearch ? 'Open due on date' : 'All results', value: invoiceSummary.selected_due ?? invoiceSummary.all, color: 'border-blue-200 bg-blue-50 text-blue-900' },
            { key: 'unpaid', label: 'Unpaid', value: invoiceSummary.unpaid, color: 'border-rose-200 bg-rose-50 text-rose-900' },
            { key: 'paid', label: 'Paid', value: invoiceSummary.paid, color: 'border-emerald-200 bg-emerald-50 text-emerald-900' },
            { key: 'partial', label: 'Partial', value: invoiceSummary.partial, color: 'border-amber-200 bg-amber-50 text-amber-900' },
            { key: 'cancelled', label: 'Cancelled', value: invoiceSummary.cancelled, color: 'border-slate-300 bg-slate-100 text-slate-900' },
            { key: 'discounted', label: 'Discounted', value: invoiceSummary.discounted, color: 'border-violet-200 bg-violet-50 text-violet-900' },
          ].map((card) => (
            <button
              type="button"
              key={card.key}
              onClick={() => {
                setStatusFilter(card.key);
                if (card.key !== 'all' && !debouncedSearch) setSelectedDueDate('');
                setCurrentPage(1);
              }}
              className={`rounded-lg border p-3 text-left transition hover:-translate-y-0.5 hover:shadow-sm ${card.color} ${statusFilter === card.key ? 'ring-2 ring-blue-500 ring-offset-1' : ''}`}
            >
              <span className="block text-xs font-semibold uppercase tracking-wide opacity-75">{card.label}</span>
              <span className="mt-1 block text-2xl font-bold">{card.value}</span>
            </button>
          ))}
        </div>
        <p className="mt-3 text-xs font-medium text-slate-600">
          Due today: <span className="text-slate-950">{invoiceSummary.due_today}</span>
          {selectedDueDate && !debouncedSearch && selectedDueDate !== localDateValue(new Date()) ? ` | Open due on selected date: ${invoiceSummary.selected_due ?? 0}` : ''}
          {debouncedSearch ? ' | Calendar ignored while searching all billing history.' : ''}
        </p>
      </section>

      {/* Actions Bar */}
      <div className="mb-6 flex flex-col sm:flex-row justify-between gap-4">
        <div className="flex flex-wrap gap-3">
          <select
            value={statusFilter}
            onChange={(e) => { setStatusFilter(e.target.value); setCurrentPage(1); }}
            className="bg-white px-4 py-2 text-gray-900 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm"
          >
            <option value="all">All Status</option>
            <option value="draft">Draft</option>
            <option value="sent">Sent</option>
            <option value="partial">Partial</option>
            <option value="paid">Paid</option>
            <option value="discounted">Discounted</option>
            <option value="overdue">Overdue</option>
            <option value="unpaid">Unpaid</option>
            <option value="cancelled">Cancelled</option>
          </select>

          <select
            value={sortBy}
            onChange={(event) => { setSortBy(event.target.value as typeof sortBy); setCurrentPage(1); }}
            className="bg-white px-4 py-2 text-gray-900 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm"
            aria-label="Sort invoices"
          >
            <option value="newest">Newest invoices</option>
            <option value="oldest">Oldest invoices</option>
            <option value="due_soon">Due date: earliest</option>
            <option value="due_latest">Due date: latest</option>
            <option value="customer_az">Customer: A to Z</option>
            <option value="balance_high">Balance: highest</option>
            <option value="balance_low">Balance: lowest</option>
          </select>

          <label className="inline-flex items-center gap-2 whitespace-nowrap text-sm text-gray-600">
            Rows
            <select
              value={perPage}
              onChange={(event) => { setPerPage(Number(event.target.value)); setCurrentPage(1); }}
              className="bg-white px-3 py-2 text-gray-900 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm"
              aria-label="Invoices per page"
            >
              {[10, 25, 50, 100].map((size) => <option key={size} value={size}>{size}</option>)}
            </select>
          </label>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            onClick={() => void printOpenInvoices()}
            disabled={printingOpenInvoices}
            className="flex items-center gap-2 rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 transition-colors hover:bg-gray-50 disabled:opacity-50"
          >
            {printingOpenInvoices ? <Loader2 className="h-4 w-4 animate-spin" /> : <Printer className="h-4 w-4" />}
            {printingOpenInvoices ? 'Preparing…' : 'Print Open Invoices'}
          </button>
          <button
            onClick={() => {
              resetPaymentForm();
              setIsAdvancePayment(true);
              setShowPaymentModal(true);
            }}
            className="flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-emerald-700"
          >
            <PhilippinePeso className="h-4 w-4" />
            Record Advance Payment
          </button>
          <button
            onClick={() => setShowCreateModal(true)}
            className="bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded-lg flex items-center gap-2 text-sm font-medium transition-colors"
          >
            <Plus className="w-4 h-4" />
            Generate Advance Invoice
          </button>
        </div>
      </div>

      {/* Invoices Table */}
      <div className="overflow-hidden rounded-lg bg-white shadow">
        <div className="border-b border-blue-100 bg-blue-50 px-4 py-2 text-xs font-medium text-blue-900 lg:hidden">
          Swipe or scroll left and right to view every invoice field and action.
        </div>
        <div className="w-full overflow-x-auto overscroll-x-contain [touch-action:pan-x_pan-y] [scrollbar-gutter:stable]" role="region" aria-label="Scrollable invoice records" tabIndex={0}>
        <table className="min-w-[1280px] w-full">
          <thead className="bg-gray-50 border-b border-gray-200">
            <tr>
              <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                Invoice #
              </th>
              <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                Customer
              </th>
              <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                Issue Date
              </th>
              <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                Due Date
              </th>
              <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                Total
              </th>
              <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                Balance
              </th>
              <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                Payment Method
              </th>
              <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                Payment Date &amp; Time
              </th>
              <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                Status
              </th>
              <th className="px-6 py-3 text-right text-xs font-medium text-gray-500 uppercase tracking-wider">
                Actions
              </th>
            </tr>
          </thead>
          <tbody className="bg-white divide-y divide-gray-200">
            {loading ? (
              <tr>
                <td colSpan={10} className="px-6 py-12 text-center text-gray-500">
                  Loading invoices...
                </td>
              </tr>
            ) : filteredInvoices.length === 0 ? (
              <tr>
                <td colSpan={10} className="px-6 py-12 text-center text-gray-500">
                  {debouncedSearch ? 'No matching invoices found' : 'No invoices found'}
                </td>
              </tr>
            ) : (
              filteredInvoices.map((invoice) => (
                <tr key={invoice.id} className="transition-colors hover:bg-gray-50 dark:hover:bg-slate-800/90">
                  <td className="px-6 py-4 whitespace-nowrap text-sm font-medium text-gray-900">
                    {invoice.invoice_number}
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900">
                    {invoice.customer?.full_name || 'N/A'}
                    <span className="block text-xs text-gray-500">{invoice.customer?.account_number}</span>
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-500">
                    {new Date(invoice.issue_date).toLocaleDateString()}
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-500">
                    {new Date(invoice.due_date).toLocaleDateString()}
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap text-sm font-medium text-gray-900">
                    {formatPHP(invoice.total)}
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap text-sm font-medium text-gray-900">
                    {formatPHP(invoice.balance)}
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-700">
                    <InvoicePaymentMethod history={invoice.payment_history ?? []} />
                  </td>
                  <td className="px-6 py-4 text-sm text-gray-700">
                    <InvoicePaymentDateTime history={invoice.payment_history ?? []} activity={invoice.invoice_activity ?? []} discount={invoice.discount} status={invoice.status} />
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap">
                    {getStatusBadge(invoiceDisplayStatus(invoice))}
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap text-right text-sm font-medium">
                    <div className="flex justify-end gap-2">
                      <button
                        onClick={() => {
                          setSelectedInvoice(invoice);
                          setShowViewModal(true);
                        }}
                        className="text-blue-600 hover:text-blue-900 dark:text-cyan-400 dark:hover:text-cyan-200"
                        title="View Details"
                      >
                        <Eye className="w-4 h-4" />
                      </button>
                      <button
                        onClick={() => handleDownloadPdf(invoice)}
                        disabled={downloadingInvoiceId !== null}
                        className="text-green-600 hover:text-green-900 disabled:cursor-wait disabled:opacity-60 dark:text-emerald-400 dark:hover:text-emerald-200"
                        title={downloadingInvoiceId === invoice.id ? 'Downloading PDF…' : 'Download PDF'}
                      >
                        {downloadingInvoiceId === invoice.id
                          ? <Loader2 className="w-4 h-4 animate-spin" />
                          : <Download className="w-4 h-4" />}
                      </button>
                      {invoice.status === 'draft' && (
                        <button
                          onClick={() => handleMarkAsSent(invoice.id)}
                          className="text-purple-600 hover:text-purple-900 dark:text-violet-400 dark:hover:text-violet-200"
                          title="Mark as Sent"
                        >
                          <Send className="w-4 h-4" />
                        </button>
                      )}
                      {invoice.balance > 0 && invoice.status !== 'cancelled' && (
                        <a
                          href={invoice.payment_url || undefined}
                          target="_blank"
                          rel="noreferrer"
                          aria-disabled={!invoice.payment_url}
                          className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold ${invoice.payment_url ? 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100 dark:bg-emerald-950/40 dark:text-emerald-300' : 'pointer-events-none opacity-40'}`}
                          title="Open secure GCash or QR Ph payment"
                        >
                          <Smartphone className="h-4 w-4" /> GCash / QR Ph
                        </a>
                      )}
                      {invoice.balance > 0 && invoice.status !== 'cancelled' && (
                        <button
                          onClick={() => {
                            setSelectedInvoice(invoice);
                            paymentAttemptId.current = newPaymentAttemptId();
                            setPaymentData({ ...paymentData, amount: invoice.balance });
                            setShowPaymentModal(true);
                          }}
                          className="text-indigo-600 hover:text-indigo-900 dark:text-indigo-400 dark:hover:text-indigo-200"
                          title="Record Payment"
                        >
                          <PhilippinePeso className="w-4 h-4" />
                        </button>
                      )}
                      {canCancelInvoices && invoice.status !== 'cancelled' && Number(invoice.paid_amount) === 0 && (
                        <button
                          onClick={() => {
                            setInvoiceToCancel(invoice);
                            setCancellationConfirmation('');
                            setCancellationReason('');
                          }}
                          className="text-rose-600 hover:text-rose-900 dark:text-rose-400 dark:hover:text-rose-200"
                          title="Cancel invoice"
                        >
                          <Ban className="h-4 w-4" />
                        </button>
                      )}
                      {canRefundPayments && (invoice.payment_history ?? []).some((payment) => Number(payment.refunded_amount ?? 0) < Number(payment.amount ?? 0)) && (
                        <button
                          onClick={async () => {
                            const payment = (invoice.payment_history ?? []).find((item) => Number(item.refunded_amount ?? 0) < Number(item.amount ?? 0));
                            if (!payment) return;
                            const amount = Number(payment.amount) - Number(payment.refunded_amount ?? 0);
                            const reason = window.prompt('Refund reason (required):');
                            if (!reason?.trim()) return;
                            if (!window.confirm(`Refund ${formatPHP(amount)} for ${payment.payment_number}?`)) return;
                            try {
                              await api.post(`/payments/${payment.id}/refund`, { amount, reason: reason.trim() });
                              await fetchInvoices(undefined, true);
                            } catch (error) {
                              window.alert(error instanceof Error ? error.message : 'Refund failed.');
                            }
                          }}
                          className="text-orange-600 hover:text-orange-900 dark:text-orange-400 dark:hover:text-orange-200"
                          title="Refund payment"
                        >
                          <PhilippinePeso className="h-4 w-4" />
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
        </div>
      </div>

      {/* Pagination */}
      <div className="mt-6 flex flex-col items-center justify-between gap-3 sm:flex-row">
        <span className="text-sm text-gray-600">
          Showing {invoices.length === 0 ? 0 : ((currentPage - 1) * perPage) + 1}–{Math.min(currentPage * perPage, totalInvoices)} of {totalInvoices} invoices
        </span>
        {totalPages > 1 && (
        <div className="flex justify-center gap-2">
          <button
            onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
            disabled={currentPage === 1}
            className="px-4 py-2 border border-gray-300 rounded-lg disabled:opacity-50 disabled:cursor-not-allowed"
          >
            Previous
          </button>
          <span className="px-4 py-2 text-sm text-gray-700">
            Page {currentPage} of {totalPages}
          </span>
          <button
            onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
            disabled={currentPage === totalPages}
            className="px-4 py-2 border border-gray-300 rounded-lg disabled:opacity-50 disabled:cursor-not-allowed"
          >
            Next
          </button>
        </div>
        )}
      </div>

      {invoiceToCancel && canCancelInvoices && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <form onSubmit={(event) => void handleCancelInvoice(event)} className="w-full max-w-lg rounded-2xl bg-white p-6 text-gray-900 shadow-2xl">
            <h2 className="flex items-center gap-2 text-xl font-bold text-rose-700"><Ban className="h-5 w-5" />Cancel invoice</h2>
            <p className="mt-2 text-sm text-gray-600">This preserves the invoice and audit history but removes it from collectible billing. A cancelled accidental cycle will not block its correct replacement.</p>
            <div className="mt-4 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm">
              <strong>{invoiceToCancel.invoice_number}</strong><br />
              {invoiceToCancel.customer?.full_name} · {formatPHP(invoiceToCancel.balance)} balance
            </div>
            <label className="mt-4 block text-sm font-semibold">Type the exact invoice number
              <input required value={cancellationConfirmation} onChange={(event) => setCancellationConfirmation(event.target.value)} className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2" />
            </label>
            <label className="mt-4 block text-sm font-semibold">Cancellation reason
              <textarea required minLength={10} maxLength={500} value={cancellationReason} onChange={(event) => setCancellationReason(event.target.value)} rows={3} className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2" placeholder="Explain why this invoice was generated incorrectly" />
            </label>
            <div className="mt-5 flex justify-end gap-3">
              <button type="button" onClick={() => setInvoiceToCancel(null)} className="rounded-lg border border-gray-300 px-4 py-2 font-semibold">Keep invoice</button>
              <button disabled={cancellingInvoice || cancellationConfirmation.trim() !== invoiceToCancel.invoice_number || cancellationReason.trim().length < 10} className="rounded-lg bg-rose-600 px-4 py-2 font-semibold text-white disabled:opacity-50">
                {cancellingInvoice ? 'Cancelling…' : 'Cancel invoice'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Create Invoice Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white text-gray-900 rounded-lg shadow-xl w-full max-w-2xl max-h-[90vh] overflow-y-auto">
            <div className="p-6">
              <h2 className="text-xl font-bold text-gray-900 mb-4">Generate Advance Invoice</h2>
              <form onSubmit={handleCreateInvoice}>
                <div className="space-y-4">
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Customer</label>
                    <select
                      value={formData.customer_id}
                      onChange={(e) => setFormData({ ...formData, customer_id: e.target.value })}
                      className="w-full bg-white px-3 py-2 text-gray-900 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                      required
                    >
                      <option value="">Select a customer</option>
                      {customers.map((customer) => (
                        <option key={customer.id} value={customer.id}>
                          {customer.full_name} ({customer.account_number})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">Billing Period Start</label>
                      <input
                        type="date"
                        value={formData.billing_period_start}
                        onChange={(e) => setFormData({ ...formData, billing_period_start: e.target.value })}
                        className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                        required
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">Billing Period End</label>
                      <input
                        type="date"
                        value={formData.billing_period_end}
                        onChange={(e) => setFormData({ ...formData, billing_period_end: e.target.value })}
                        className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                        required
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-4">
                    <div className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-sm text-blue-950">
                      <span className="block text-xs font-semibold uppercase tracking-wide text-blue-700">Invoice due date</span>
                      {(() => {
                        const customer = customers.find((item) => item.id === formData.customer_id);
                        return customer?.billing_cycle_day
                          ? `Customer billing cycle: every day ${customer.billing_cycle_day} of the month. The server assigns the next valid cycle date automatically.`
                          : 'Select a customer with a configured billing cycle day.';
                      })()}
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">Discount (₱)</label>
                      <input
                        type="number"
                        step="0.01"
                        value={formData.discount}
                        onChange={(e) => setFormData({ ...formData, discount: parseFloat(e.target.value) })}
                        className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                        min="0"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Notes</label>
                    <textarea
                      value={formData.notes}
                      onChange={(e) => setFormData({ ...formData, notes: e.target.value })}
                      rows={2}
                      className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                  </div>

                  {/* Additional Items */}
                  <div>
                    <div className="flex justify-between items-center mb-2">
                      <label className="block text-sm font-medium text-gray-700">Additional Items</label>
                      <button
                        type="button"
                        onClick={addAdditionalItem}
                        className="text-sm text-blue-600 hover:text-blue-700"
                      >
                        + Add Item
                      </button>
                    </div>
                    {formData.additional_items.map((item, index) => (
                      <div key={index} className="grid grid-cols-12 gap-2 mb-2">
                        <input
                          type="text"
                          placeholder="Description"
                          value={item.description}
                          onChange={(e) => {
                            const newItems = [...formData.additional_items];
                            newItems[index].description = e.target.value;
                            setFormData({ ...formData, additional_items: newItems });
                          }}
                          className="col-span-6 px-3 py-2 border border-gray-300 rounded-lg text-sm"
                        />
                        <input
                          type="number"
                          placeholder="Qty"
                          value={item.quantity}
                          onChange={(e) => {
                            const newItems = [...formData.additional_items];
                            newItems[index].quantity = parseInt(e.target.value) || 1;
                            setFormData({ ...formData, additional_items: newItems });
                          }}
                          className="col-span-2 px-3 py-2 border border-gray-300 rounded-lg text-sm"
                          min="1"
                        />
                        <input
                          type="number"
                          placeholder="Price"
                          step="0.01"
                          value={item.unit_price}
                          onChange={(e) => {
                            const newItems = [...formData.additional_items];
                            newItems[index].unit_price = parseFloat(e.target.value) || 0;
                            setFormData({ ...formData, additional_items: newItems });
                          }}
                          className="col-span-3 px-3 py-2 border border-gray-300 rounded-lg text-sm"
                        />
                        <button
                          type="button"
                          onClick={() => removeAdditionalItem(index)}
                          className="col-span-1 text-red-600 hover:text-red-700"
                        >
                          <XCircle className="w-5 h-5" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="mt-6 flex justify-end gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      setShowCreateModal(false);
                      resetForm();
                    }}
                    className="px-4 py-2 border border-gray-300 rounded-lg text-gray-700 hover:bg-gray-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-800"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700"
                  >
                    Generate Advance Invoice
                  </button>
                </div>
              </form>
            </div>
          </div>
        </div>
      )}

      {/* Record Payment Modal */}
      {showPaymentModal && (selectedInvoice || isAdvancePayment) && (
        <div className="fixed inset-0 z-50 overflow-y-auto bg-black bg-opacity-50 p-3 sm:flex sm:items-center sm:justify-center sm:p-6">
          <div className="mx-auto w-full max-w-2xl overflow-hidden rounded-xl bg-white shadow-xl">
            <div className="max-h-[calc(100vh-1.5rem)] overflow-y-auto p-4 sm:max-h-[calc(100vh-3rem)] sm:p-6">
              <h2 className="text-xl font-bold text-gray-900 mb-4">{isAdvancePayment ? 'Record Advance Payment' : 'Record Payment'}</h2>
              <div className="mb-4 p-4 bg-blue-50 rounded-lg">
                {!isAdvancePayment && <div className="text-sm text-gray-600">Invoice: {selectedInvoice?.invoice_number}</div>}
                {!isAdvancePayment && <div className="text-sm text-gray-600">Customer: {selectedInvoice?.customer?.full_name}</div>}
                {isAdvancePayment && <div>
                  <label className="mb-1 block text-sm font-medium text-gray-700">Customer</label>
                  <select value={advanceCustomerId} onChange={(event) => setAdvanceCustomerId(event.target.value)} className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-gray-900 focus:outline-none focus:ring-2 focus:ring-emerald-500" required>
                    <option value="">Select a customer</option>
                    {customers.map((customer) => <option key={customer.id} value={customer.id}>{customer.full_name} ({customer.account_number})</option>)}
                  </select>
                </div>}
                <div className="text-lg font-bold text-gray-900 mt-2">
                  {isAdvancePayment ? 'Future monthly invoice(s) will be created and paid from this advance.' : `Balance Due: ${formatPHP(selectedInvoice!.balance)}`}
                </div>
                {isAdvancePayment && (
                  <p className="mt-2 text-sm text-emerald-800">
                    {advanceCustomer ? `${advanceCustomer.full_name}'s payment will be allocated to the selected future billing anniversary.` : 'Select a customer, amount, and optional future billing cycle.'}
                  </p>
                )}
              </div>
              <form onSubmit={handleRecordPayment}>
                <div className="space-y-4">
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">{isAdvancePayment ? 'Advance amount' : 'Amount'}</label>
                    <input
                      type="number"
                      step="0.01"
                      value={paymentData.amount}
                      onChange={(e) => setPaymentData({ ...paymentData, amount: parseFloat(e.target.value) })}
                      className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                      min="0.01"
                      placeholder="0.00"
                      required
                    />
                    {!isAdvancePayment && <p className="mt-1 text-xs text-gray-500">Partial payment is allowed. Enter any amount from ₱0.01 up to the customer’s outstanding balance; the unpaid remainder stays on the invoice.</p>}
                    {isAdvancePayment && <p className="mt-1 text-xs text-gray-500">The invoice can be ₱0.00; the payment itself must be greater than ₱0.00 to create advance credit.</p>}
                  </div>

                  {!isAdvancePayment && <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Payment Method</label>
                    <select
                      value={paymentData.payment_method}
                      onChange={(e) => setPaymentData({ ...paymentData, payment_method: e.target.value as ManualPaymentMethod })}
                      className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                      required
                    >
                      {availablePaymentMethods.map((method) => <option key={method.value} value={method.value}>{method.label}</option>)}
                    </select>
                  </div>}

                  {isAdvancePayment && <div>
                    <label className="mb-1 block text-sm font-medium text-gray-700">Advance payment method</label>
                    <select
                      value={advancePaymentMethod}
                      onChange={(event) => {
                        setAdvancePaymentMethod(event.target.value as 'cash' | 'qr_ph');
                        setAdvanceQrPayment(null);
                      }}
                      className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-gray-900 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                    >
                      <option value="cash">Cash</option>
                      <option value="qr_ph">PayMongo QR Ph</option>
                    </select>
                    <p className="mt-1 text-xs text-gray-500">QR Ph records the advance only after PayMongo confirms the payment. Closing an unpaid QR does not create payment or credit.</p>
                  </div>}

                  {isAdvancePayment && <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Future billing cycle due date</label>
                    <input type="date" value={paymentData.covered_cycle_date} readOnly className="w-full cursor-not-allowed rounded-lg border border-gray-300 bg-gray-100 px-3 py-2 text-gray-900" />
                    <p className="mt-1 text-xs text-gray-500">Automatically calculated from the customer’s due day and payment date.</p>
                    {advanceCustomer && advanceMonthlyRate > 0 && paymentAmount > 0 && <div className="mt-2 rounded-lg border border-emerald-200 bg-white p-3 text-sm text-emerald-950">
                      <b>{advanceCycleCount} billing month{advanceCycleCount === 1 ? '' : 's'} created</b>
                      <p className="mt-1 text-xs">Monthly charge: {formatPHP(advanceMonthlyRate)} · Fully paid months: {fullyCoveredCycles}{finalCycleRemainder > 0 ? ` · Final month receives ${formatPHP(finalCycleRemainder)} and remains partially paid.` : ''}</p>
                    </div>}
                  </div>}

                  {paymentData.payment_method === 'cash' && (!isAdvancePayment || advancePaymentMethod === 'cash') && <section className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 sm:p-4">
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between"><div><h3 className="font-semibold text-emerald-950">Cash received and change</h3><p className="mt-1 text-xs leading-5 text-emerald-800">Count the bills given by the client. You can return excess cash or, with the client’s approval, save it as advance credit for a future bill.</p></div><div className={`self-start rounded-lg px-3 py-2 text-left text-sm sm:text-right ${cashCoversPayment ? 'bg-emerald-600 text-white' : 'bg-amber-100 text-amber-900'}`}><p className="text-xs">Cash received</p><b>{formatPHP(cashCounted)}</b></div></div>
                    <div className="mt-4 rounded-lg border border-emerald-200 bg-white/70 p-2 sm:p-3"><div className="grid grid-cols-[4.5rem_minmax(6rem,1fr)_minmax(5.5rem,1fr)] gap-x-2 gap-y-2 text-sm sm:grid-cols-[minmax(6rem,1fr)_minmax(8rem,1fr)_minmax(8rem,1fr)] sm:gap-x-3"><span className="font-semibold text-emerald-900">Pieces</span><span className="font-semibold text-emerald-900">Denomination</span><span className="text-right font-semibold text-emerald-900">Amount</span>{cashBreakdown.map((line) => <React.Fragment key={line.denomination}><input min="0" inputMode="numeric" type="number" value={cashCounts[line.denomination] || ''} onChange={(event) => setCashCounts((current) => ({ ...current, [line.denomination]: Math.max(0, Number(event.target.value) || 0) }))} className="min-w-0 rounded border border-emerald-200 bg-white px-2 py-2 text-base" /><span className="self-center font-medium">₱{line.denomination.toLocaleString('en-PH')}</span><span className="self-center text-right font-semibold">{formatPHP(line.amount)}</span></React.Fragment>)}</div></div>
                    <div className="mt-4 grid grid-cols-1 gap-3 text-sm sm:grid-cols-2"><div className="rounded-lg bg-white/75 p-3"><p className="text-xs text-emerald-800">{isCashPartialPayment ? 'Partial payment to record' : 'Payment amount'}</p><b className="text-emerald-950">{formatPHP(effectivePaymentAmount)}</b>{isCashPartialPayment && <p className="mt-1 text-xs text-amber-700">Remaining after payment: {formatPHP(Math.max(0, Number(selectedInvoice.balance) - effectivePaymentAmount))}</p>}</div><div className={`rounded-lg p-3 ${cashChange > 0 ? 'bg-amber-100 text-amber-950' : 'bg-white/75 text-emerald-950'}`}><p className="text-xs">Change to return</p><b>{formatPHP(changeToReturn)}</b></div></div>
                    {!isAdvancePayment && cashChange > 1 && <label className="mt-4 flex cursor-pointer items-start gap-3 rounded-lg border border-sky-200 bg-sky-50 p-3 text-sm text-sky-950"><input type="checkbox" checked={retainCashExcess} onChange={(event) => { setRetainCashExcess(event.target.checked); setCashReturnCounts({}); }} className="mt-0.5 h-4 w-4 rounded border-sky-400" /><span><b>Apply the {formatPHP(cashChange)} excess to this customer</b><span className="mt-1 block text-xs leading-5">Only select this with the customer’s approval. It pays other open invoices oldest-first; any remaining amount becomes advance credit.</span></span></label>}
                    {automaticOnePesoExcess && <div className="mt-4 rounded-lg bg-sky-100 p-3 text-sm text-sky-950"><p className="font-semibold">Automatic ₱1 excess allocation</p><p className="mt-1 text-xs leading-5">The ₱1 excess is retained and applied to another open invoice or customer advance credit.</p></div>}
                    {changeToReturn > 0 && <div className="mt-4 rounded-lg border border-amber-300 bg-amber-50 p-3"><div className="flex items-center justify-between gap-3"><div><p className="font-semibold text-amber-950">Cash change denominations</p><p className="mt-1 text-xs text-amber-800">Count exactly {formatPHP(changeToReturn)} being returned to the customer.</p></div><b className={cashReturnMatches ? 'text-emerald-700' : 'text-amber-900'}>{formatPHP(cashReturnCounted)}</b></div><div className="mt-3 grid grid-cols-[4.5rem_minmax(6rem,1fr)_minmax(5.5rem,1fr)] gap-x-2 gap-y-2 text-sm"><span className="font-semibold text-amber-900">Pieces</span><span className="font-semibold text-amber-900">Denomination</span><span className="text-right font-semibold text-amber-900">Amount</span>{cashReturnBreakdown.map((line) => <React.Fragment key={`return-${line.denomination}`}><input min="0" inputMode="numeric" type="number" value={cashReturnCounts[line.denomination] || ''} onChange={(event) => setCashReturnCounts((current) => ({ ...current, [line.denomination]: Math.max(0, Number(event.target.value) || 0) }))} className="min-w-0 rounded border border-amber-200 bg-white px-2 py-2 text-base" /><span className="self-center font-medium">₱{line.denomination.toLocaleString('en-PH')}</span><span className="self-center text-right font-semibold">{formatPHP(line.amount)}</span></React.Fragment>)}</div>{!cashReturnMatches && <p className="mt-2 text-xs font-semibold text-rose-700">Returned denominations must equal {formatPHP(changeToReturn)}.</p>}</div>}
                    <p className={`mt-3 text-xs font-medium ${cashCoversPayment && cashReturnMatches ? 'text-emerald-700' : 'text-amber-800'}`}>{isCashPartialPayment ? `${formatPHP(effectivePaymentAmount)} will be recorded as a partial payment. The remaining balance stays collectible.` : cashCoversPayment ? (retainedExcess > 0 ? `${formatPHP(retainedExcess)} will be retained and allocated to the customer.` : cashChange > 0 ? `Return ${formatPHP(changeToReturn)} change to the client and record its denominations.` : 'Exact cash received. You may record this payment.') : `Need ${formatPHP(cashShortfall)} more cash to cover the payment.`}</p>
                  </section>}

                  {isAdvancePayment && advancePaymentMethod === 'qr_ph' && advanceQrPayment?.qr_image_url && <section className="rounded-xl border border-blue-200 bg-blue-50 p-4 text-center">
                    <h3 className="font-semibold text-blue-950">Scan with any QR Ph-supported banking or e-wallet app</h3>
                    <img src={advanceQrPayment.qr_image_url} alt="PayMongo QR Ph advance payment" className="mx-auto mt-3 w-full max-w-[280px] rounded-lg bg-white p-2" />
                    <p className="mt-3 font-bold text-blue-950">{formatPHP(advanceQrPayment.amount)}</p>
                    <p className="mt-1 text-xs text-blue-800">Reference: {advanceQrPayment.reference_number}</p>
                    <button type="button" onClick={() => void reconcileAdvanceQrPayment(false)} className="mt-3 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700">Check payment confirmation</button>
                  </section>}

                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Payment Date</label>
                    <input
                      type="date"
                      value={paymentData.payment_date}
                      onChange={(e) => setPaymentData({ ...paymentData, payment_date: e.target.value })}
                      className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                      required
                    />
                  </div>

                  {!isAdvancePayment && <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Transaction ID (Optional)</label>
                    <input
                      type="text"
                      value={paymentData.transaction_id}
                      onChange={(e) => setPaymentData({ ...paymentData, transaction_id: e.target.value })}
                      className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                  </div>}

                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Reference (Optional)</label>
                    <input
                      type="text"
                      value={paymentData.reference}
                      onChange={(e) => setPaymentData({ ...paymentData, reference: e.target.value })}
                      className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Notes (Optional)</label>
                    <textarea
                      value={paymentData.notes}
                      onChange={(e) => setPaymentData({ ...paymentData, notes: e.target.value })}
                      rows={2}
                      className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                  </div>
                </div>

                <div className="mt-6 flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
                  <button
                    type="button"
                    disabled={paymentSubmitting}
                    onClick={() => {
                      setShowPaymentModal(false);
                      resetPaymentForm();
                    }}
                    className="w-full rounded-lg border border-gray-300 px-4 py-2 text-gray-700 hover:bg-gray-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-800 sm:w-auto"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={paymentSubmitting || (isAdvancePayment && !advanceCustomerId) || (paymentData.payment_method === 'cash' && (!isAdvancePayment || advancePaymentMethod === 'cash') && (!cashCoversPayment || !cashReturnMatches)) || !advanceAmountIsValid || (isAdvancePayment && advancePaymentMethod === 'qr_ph' && Boolean(advanceQrPayment))}
                    aria-busy={paymentSubmitting}
                    data-manual-loading="true"
                    className="inline-flex w-full items-center justify-center rounded-lg bg-blue-600 px-4 py-2 text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50 sm:w-auto"
                  >
                    {paymentSubmitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                    {paymentSubmitting ? 'Processing…' : isAdvancePayment ? (advancePaymentMethod === 'qr_ph' ? (advanceQrPayment ? 'QR awaiting payment' : 'Generate PayMongo QR Ph') : 'Create and pay future invoice') : isCashPartialPayment ? `Record ${formatPHP(effectivePaymentAmount)} partial payment` : 'Record Payment'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        </div>
      )}

      {/* View Invoice Details Modal - Simplified */}
      {showViewModal && selectedInvoice && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-lg shadow-xl w-full max-w-2xl max-h-[90vh] overflow-y-auto">
            <div className="p-6">
              <div className="flex justify-between items-start mb-4">
                <div>
                  <h2 className="text-2xl font-bold text-gray-900">{selectedInvoice.invoice_number}</h2>
                  <p className="text-sm text-gray-600 mt-1">Invoice Details</p>
                </div>
                <button
                  onClick={() => setShowViewModal(false)}
                  className="text-gray-400 hover:text-gray-600"
                >
                  <XCircle className="w-6 h-6" />
                </button>
              </div>

              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="text-sm font-medium text-gray-600">Customer</label>
                    <p className="text-sm text-gray-900">{selectedInvoice.customer?.full_name}</p>
                  </div>
                  <div>
                    <label className="text-sm font-medium text-gray-600">Status</label>
                    <div className="mt-1">{getStatusBadge(selectedInvoice.status)}</div>
                  </div>
                  <div>
                    <label className="text-sm font-medium text-gray-600">Issue Date</label>
                    <p className="text-sm text-gray-900">{new Date(selectedInvoice.issue_date).toLocaleDateString()}</p>
                  </div>
                  <div>
                    <label className="text-sm font-medium text-gray-600">Due Date</label>
                    <p className="text-sm text-gray-900">{new Date(selectedInvoice.due_date).toLocaleDateString()}</p>
                  </div>
                  <div className="col-span-2">
                    <label className="text-sm font-medium text-gray-600">Payment Date &amp; Time</label>
                    <div className="mt-1 text-sm text-gray-900"><InvoicePaymentDateTime history={selectedInvoice.payment_history ?? []} activity={selectedInvoice.invoice_activity ?? []} discount={selectedInvoice.discount} status={selectedInvoice.status} /></div>
                  </div>
                </div>

                <div className="border-t pt-4">
                  <h3 className="font-medium text-gray-900 mb-2">Amount Summary <span className="text-xs font-normal text-gray-500">(VAT-inclusive)</span></h3>
                  <div className="space-y-2 text-sm">
                    <div className="flex justify-between">
                      <span className="text-gray-600">VATable Sale:</span>
                      <span className="text-gray-900">{formatPHP(selectedInvoice.subtotal)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-gray-600">VAT (8%):</span>
                      <span className="text-gray-900">{formatPHP(selectedInvoice.tax)}</span>
                    </div>
                    {selectedInvoice.discount > 0 && (
                      <div className="flex justify-between">
                        <span className="text-gray-600">Discount:</span>
                        <span className="text-gray-900">-{formatPHP(selectedInvoice.discount)}</span>
                      </div>
                    )}
                    <div className="flex justify-between font-bold text-base border-t pt-2">
                      <span>Total:</span>
                      <span>{formatPHP(selectedInvoice.total)}</span>
                    </div>
                    {selectedInvoice.paid_amount > 0 && (
                      <>
                        <div className="flex justify-between">
                          <span className="text-gray-600">Paid:</span>
                          <span className="text-green-600">-{formatPHP(selectedInvoice.paid_amount)}</span>
                        </div>
                        <div className="flex justify-between font-bold text-base text-blue-600">
                          <span>Balance Due:</span>
                          <span>{formatPHP(selectedInvoice.balance)}</span>
                        </div>
                      </>
                    )}
                  </div>
                </div>

                {selectedInvoice.notes && (
                  <div className="border-t pt-4">
                    <label className="text-sm font-medium text-gray-600">Notes</label>
                    <p className="text-sm text-gray-900 mt-1">{selectedInvoice.notes}</p>
                  </div>
                )}
              </div>

              <div className="mt-6 flex justify-end gap-3">
                <button
                  onClick={() => handleDownloadPdf(selectedInvoice)}
                  disabled={downloadingInvoiceId !== null}
                  className="px-4 py-2 bg-green-600 text-white rounded-lg hover:bg-green-700 flex items-center gap-2 disabled:cursor-wait disabled:opacity-70"
                >
                  {downloadingInvoiceId === selectedInvoice.id
                    ? <Loader2 className="w-4 h-4 animate-spin" />
                    : <Download className="w-4 h-4" />}
                  {downloadingInvoiceId === selectedInvoice.id ? 'Downloading…' : 'Download PDF'}
                </button>
                <button
                  onClick={() => setShowViewModal(false)}
                  className="px-4 py-2 border border-gray-300 rounded-lg text-gray-700 hover:bg-gray-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
    </DashboardLayout>
  );
};

export default InvoicesPage;
