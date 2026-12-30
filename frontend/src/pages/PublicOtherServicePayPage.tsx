import React from 'react';
import { CheckCircle2, Loader2, Smartphone } from 'lucide-react';
import { useParams } from 'react-router-dom';
import api from '@/services/api';
import { formatPHP } from '@/lib/currency';

type Statement = {
  id: string;
  invoice_number: string;
  description: string;
  unit_price: number;
  quantity: number;
  total: number;
  paid_amount: number;
  balance: number;
  service_month?: string | null;
  due_date: string;
  status: string;
  payment_method?: string | null;
  paid_at?: string | null;
  cash_liquidated?: boolean;
};

type QrPayment = {
  checkout_id: string;
  qr_image_url?: string | null;
  invoice_number: string;
  amount: number;
  reference_number?: string;
  expires_at?: string | null;
};

const date = (value?: string | null): string => value
  ? new Intl.DateTimeFormat('en-PH', { timeZone: 'Asia/Manila', year: 'numeric', month: 'long', day: 'numeric' }).format(new Date(value))
  : '—';

export default function PublicOtherServicePayPage(): React.JSX.Element {
  const { id = '' } = useParams();
  const [statement, setStatement] = React.useState<Statement | null>(null);
  const [customer, setCustomer] = React.useState('');
  const [qr, setQr] = React.useState<QrPayment | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const [message, setMessage] = React.useState('');

  const load = React.useCallback(async () => {
    const response = await api.get(`/public/other-services/${encodeURIComponent(id)}`);
    setStatement(response.data.statement);
    setCustomer(response.data.customer || '');
  }, [id]);

  React.useEffect(() => {
    void load().catch((requestError: any) => setError(requestError.response?.data?.message || 'Statement not found.'));
  }, [load]);

  React.useEffect(() => {
    if (!qr) return undefined;
    const timer = window.setInterval(async () => {
      try {
        const response = await api.post(`/public/other-services/${encodeURIComponent(id)}/qr-ph/${qr.checkout_id}/reconcile`);
        if (response.data.paid) {
          setQr(null);
          setMessage('QRPh payment confirmed. This statement is now paid.');
          await load();
        }
      } catch {
        // PayMongo webhook reconciliation remains authoritative; keep polling.
      }
    }, 5000);
    return () => window.clearInterval(timer);
  }, [id, load, qr?.checkout_id]);

  const startQr = async () => {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const response = await api.post(`/public/other-services/${encodeURIComponent(id)}/qr-ph`);
      setQr(response.data.data);
    } catch (requestError: any) {
      setError(requestError.response?.data?.message || 'Could not prepare the QRPh payment.');
    } finally {
      setBusy(false);
    }
  };

  if (error && !statement) {
    return <main className="min-h-screen bg-slate-100 p-6"><div className="mx-auto max-w-lg rounded-2xl bg-white p-6 text-slate-900 shadow"><p className="font-bold text-red-700">{error}</p></div></main>;
  }

  if (!statement) {
    return <main className="grid min-h-screen place-items-center bg-slate-100 text-slate-700"><Loader2 className="h-8 w-8 animate-spin" /></main>;
  }

  const paid = Number(statement.balance) <= 0 || statement.status === 'paid';

  return <main className="min-h-screen bg-slate-100 p-4 text-slate-900 sm:p-8">
    <section className="mx-auto w-full max-w-lg rounded-3xl border border-slate-200 bg-white p-6 shadow-xl sm:p-8">
      <p className="text-xs font-black uppercase tracking-[0.16em] text-cyan-700">SolarNet Other Services</p>
      <h1 className="mt-2 text-2xl font-black">Statement of Account</h1>
      <div className="mt-5 rounded-2xl border border-slate-200 bg-slate-50 p-4">
        <p className="text-lg font-bold">{customer}</p>
        <p className="mt-1 text-sm text-slate-600">{statement.invoice_number}</p>
        <p className="mt-4 font-semibold">{statement.description}</p>
        <p className="mt-1 text-sm text-slate-600">Price per piece: {formatPHP(statement.unit_price)} · Quantity: {statement.quantity}</p>
        <p className="mt-1 text-sm text-slate-600">Due {date(statement.due_date)}</p>
        <div className="mt-4 border-t border-slate-200 pt-4"><p className="text-sm font-semibold text-slate-600">Amount to be paid</p><p className="mt-1 text-4xl font-black text-blue-800">{formatPHP(statement.balance)}</p></div>
      </div>
      {error && <p className="mt-4 rounded-xl bg-red-50 p-3 text-sm font-medium text-red-700">{error}</p>}
      {message && <p className="mt-4 flex gap-2 rounded-xl bg-emerald-50 p-3 text-sm font-medium text-emerald-800"><CheckCircle2 className="h-5 w-5 shrink-0" />{message}</p>}
      {paid ? <p className="mt-5 rounded-xl bg-emerald-50 p-4 text-center font-bold text-emerald-800">Paid{statement.paid_at ? ` on ${date(statement.paid_at)}` : ''}</p> : <button type="button" onClick={() => void startQr()} disabled={busy} className="mt-5 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-4 text-lg font-black text-white shadow-lg hover:bg-emerald-700 disabled:opacity-60"><Smartphone className="h-5 w-5" />{busy ? 'Preparing QRPh…' : 'Pay with QRPh'}</button>}
      <p className="mt-5 text-center text-xs leading-5 text-slate-500">Scan with GCash or any QRPh-enabled bank or e-wallet. The statement changes to paid only after PayMongo confirms the payment.</p>
    </section>
    {qr && <div className="fixed inset-0 z-50 grid place-items-center bg-slate-950/80 p-4"><section role="dialog" aria-modal="true" className="w-full max-w-sm rounded-2xl bg-white p-6 text-center text-slate-900 shadow-2xl"><h2 className="text-xl font-black">Scan QRPh to pay</h2><p className="mt-1 text-sm text-slate-600">{qr.invoice_number} · {formatPHP(qr.amount)}</p><img src={qr.qr_image_url || ''} alt={`QRPh payment for ${qr.invoice_number}`} className="mx-auto my-5 h-64 w-64 rounded-xl border border-slate-300 bg-white p-2" /><p className="text-sm font-semibold text-emerald-700">Waiting for PayMongo confirmation…</p><p className="mt-1 text-xs text-slate-500">Reference: {qr.reference_number || '—'}</p><button type="button" onClick={() => setQr(null)} className="mt-5 rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold">Close</button></section></div>}
  </main>;
}
