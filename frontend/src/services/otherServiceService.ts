import api from './api';
export const otherServiceService = {
  list: async () => (await api.get('/other-services/statements')).data,
  create: async (data: { customer_id: string; description: string; unit_price: number; quantity: number; due_date: string }) => (await api.post('/other-services/statements', data)).data,
};
