import React from 'react';
import { Link } from 'react-router-dom';
import { otherServiceService } from '@/services/otherServiceService';
import customerService from '@/services/customerService';

const serviceOptions = ['Installation fee', 'Router/ONU', 'Labor/service call', 'Equipment rental', 'Pole Rental', 'Other service'];

export default function OtherServicesPage() {
  const now = new Date();
  const defaultMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const [customers, setCustomers] = React.useState<any[]>([]);
  const [rows, setRows] = React.useState<any[]>([]);
  const [form, setForm] = React.useState({ customer_id: '', description: '', unit_price: '', quantity: '1', service_month: defaultMonth });
  const [message, setMessage] = React.useState('');
  const total = (Number(form.unit_price) || 0) * (Number(form.quantity) || 0);
  const load = React.useCallback(async () => {
    const [c, s] = await Promise.all([customerService.getCustomers({ per_page: 500 }), otherServiceService.list()]);
    setCustomers((c as any).data || (c as any).customers || []);
    setRows(s.data?.data || s.data || []);
  }, []);
  React.useEffect(() => { void load(); }, [load]);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setMessage('');
    try {
      await otherServiceService.create({ ...form, unit_price: Number(form.unit_price), quantity: Number(form.quantity) });
      setMessage('Statement created and emailed when an email is available. Due date is the 30th of the selected month.');
      setForm({ ...form, description: '', unit_price: '', quantity: '1' }); void load();
    } catch (error: any) { setMessage(error?.response?.data?.message || 'Unable to create statement.'); }
  };
  const recordCash = async (row: any) => {
    const balance = Number(row.balance || 0);
    const value = window.prompt(`Cash received for ${row.invoice_number}`, balance.toFixed(2));
    if (value === null) return;
    const amount = Number(value);
    if (!Number.isFinite(amount) || amount <= 0 || amount > balance) {
      setMessage('Enter a cash amount from ₱0.01 up to the outstanding balance.');
      return;
    }
    try {
      await otherServiceService.recordCashPayment(row.id, amount);
      setMessage('Cash payment recorded. Liquidate it after the physical cash is received by the office.');
      await load();
    } catch (error: any) { setMessage(error?.response?.data?.message || 'Unable to record cash payment.'); }
  };
  const liquidateCash = async (row: any) => {
    try {
      await otherServiceService.liquidateCash(row.id);
      setMessage('Cash payment liquidated.');
      await load();
    } catch (error: any) { setMessage(error?.response?.data?.message || 'Unable to liquidate cash payment.'); }
  };
  return <main className="space-y-6 p-4 sm:p-6">
    <div className="flex flex-wrap items-start justify-between gap-3"><div><h1 className="text-2xl font-bold">Other Services</h1><p className="text-sm text-muted-foreground">Separate statements for non-internet services. Select the recurring service month; the due date is every 30th.</p></div><Link to="/dashboard" className="rounded-md border px-4 py-2 text-sm font-semibold hover:bg-muted">← Back to main page</Link></div>
    <form onSubmit={submit} className="grid gap-3 rounded-xl border bg-card p-4 md:grid-cols-2">
      <select required value={form.customer_id} onChange={e => setForm({ ...form, customer_id: e.target.value })} className="rounded-md border bg-background p-2"><option value="">Select customer</option>{customers.map(c => <option key={c.id} value={c.id}>{c.full_name} · {c.account_number}</option>)}</select>
      <select required value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} className="rounded-md border bg-background p-2"><option value="">Select service</option>{serviceOptions.map(item => <option key={item}>{item}</option>)}</select>
      {form.description === 'Other service' && <input required placeholder="Describe other service" onChange={e => setForm({ ...form, description: e.target.value })} className="rounded-md border bg-background p-2" />}
      <input required type="number" min="0.01" step="0.01" placeholder="Price per piece" value={form.unit_price} onChange={e => setForm({ ...form, unit_price: e.target.value })} className="rounded-md border bg-background p-2" />
      <input required type="number" min="1" placeholder="Quantity" value={form.quantity} onChange={e => setForm({ ...form, quantity: e.target.value })} className="rounded-md border bg-background p-2" />
      <input required type="month" value={form.service_month} onChange={e => setForm({ ...form, service_month: e.target.value })} className="rounded-md border bg-background p-2" />
      <div className="flex items-center justify-between rounded-md bg-muted p-2 font-semibold">Total: ₱{total.toFixed(2)}<button type="submit" className="rounded-md bg-primary px-4 py-2 text-primary-foreground">Add Other Service</button></div>
      {message && <p className="md:col-span-2 text-sm">{message}</p>}
    </form>
    <section className="rounded-xl border bg-card p-4"><h2 className="mb-3 font-semibold">Separate statements</h2><div className="overflow-auto"><table className="w-full text-sm"><thead><tr className="border-b text-left"><th className="p-2">Statement</th><th className="p-2">Customer</th><th className="p-2">Service month</th><th className="p-2">Description</th><th className="p-2">Total</th><th className="p-2">Status</th><th className="p-2">Action</th></tr></thead><tbody>{rows.map(r => <tr key={r.id} className="border-b align-top"><td className="p-2">{r.invoice_number}</td><td className="p-2">{r.customer?.full_name}</td><td className="p-2">{r.service_month}</td><td className="p-2">{r.description}</td><td className="p-2">₱{Number(r.total).toFixed(2)}<div className="text-xs text-muted-foreground">Balance ₱{Number(r.balance || 0).toFixed(2)}</div></td><td className="p-2"><span className="font-semibold uppercase">{r.status}</span>{r.payment_method && <div className="text-xs text-muted-foreground">{r.payment_method}</div>}{r.cash_liquidated && <div className="text-xs font-semibold text-emerald-700">Cash liquidated</div>}</td><td className="p-2"><div className="flex min-w-[170px] flex-wrap gap-1.5"><button onClick={() => void otherServiceService.resend(r.id).then(() => setMessage('Statement resent with Pay Now instructions.')).catch(() => setMessage('Unable to resend statement.'))} className="rounded-md border px-2 py-1 text-xs font-semibold">Resend email</button><a href={`/other-services/pay/${encodeURIComponent(r.id)}`} target="_blank" rel="noreferrer" className="rounded-md border border-emerald-600 px-2 py-1 text-xs font-semibold text-emerald-700">Open QR / Pay Now</a>{Number(r.balance || 0) > 0 && <button onClick={() => void recordCash(r)} className="rounded-md bg-primary px-2 py-1 text-xs font-semibold text-primary-foreground">Record cash</button>}{r.payment_method === 'cash' && r.status === 'paid' && !r.cash_liquidated && <button onClick={() => void liquidateCash(r)} className="rounded-md border border-amber-600 px-2 py-1 text-xs font-semibold text-amber-700">Liquidate cash</button>}</div></td></tr>)}</tbody></table></div></section>
  </main>;
}
