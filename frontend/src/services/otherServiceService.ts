import api from './api';
export const otherServiceService = {
  list: async () => (await api.get('/other-services/statements')).data,
  create: async (data: { customer_id: string; description: string; unit_price: number; quantity: number; service_month: string }) => (await api.post('/other-services/statements', data)).data,
  resend: async (id: string) => (await api.post(`/other-services/statements/${id}/resend`)).data,
  recordCashPayment: async (id: string, amount: number) => (await api.post(`/other-services/statements/${id}/payments`, { amount, payment_method: 'cash' })).data,
  liquidateCash: async (id: string) => (await api.post(`/other-services/statements/${id}/liquidate-cash`)).data,
};
