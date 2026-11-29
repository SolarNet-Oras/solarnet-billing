import React from 'react';
import { useParams } from 'react-router-dom';
import api from '@/services/api';
export default function PublicOtherServicePayPage() {
  const { id } = useParams(); const [data,setData] = React.useState<any>();
  React.useEffect(()=>{ void api.get(`/public/other-services/${id}`).then(r=>setData(r.data)).catch(()=>setData(null)); },[id]);
  if (!data) return <main className="min-h-screen bg-slate-100 p-6"><div className="mx-auto max-w-lg rounded-2xl bg-white p-6 shadow">Statement not found.</div></main>;
  const s=data.statement;
  return <main className="min-h-screen bg-slate-100 p-6"><div className="mx-auto max-w-lg rounded-2xl bg-white p-6 shadow"><p className="text-sm font-semibold text-slate-500">SolarNet Other Services Statement</p><h1 className="mt-2 text-2xl font-bold">{s.invoice_number}</h1><p className="mt-4 text-slate-600">Customer: {data.customer}</p><p className="mt-2">{s.description}</p><p className="mt-4 text-sm">Price per piece: ₱{Number(s.unit_price).toFixed(2)} · Quantity: {s.quantity}</p><p className="mt-5 text-3xl font-black">₱{Number(s.balance).toFixed(2)}</p><p className="text-sm text-slate-500">Amount to be paid · Due {s.due_date}</p><button className="mt-6 w-full rounded-xl bg-cyan-600 px-4 py-3 font-bold text-white">Pay now with PayMongo</button><p className="mt-3 text-center text-xs text-slate-500">Secure payment options will open after selecting Pay Now.</p></div></main>;
}
