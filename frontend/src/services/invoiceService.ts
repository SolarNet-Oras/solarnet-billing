import api from './api';
import type {
  Invoice,
  CreateInvoiceRequest,
  RecordPaymentRequest,
  Payment,
  InvoiceStatistics,
  PaginatedResponse,
} from '../types/api';

export type AdvanceQrPhPayment = {
  checkout_id: string;
  payment_intent_id: string;
  client_key: string;
  public_key: string;
  base_url?: string;
  qr_image_url?: string | null;
  reference_number: string;
  customer_name: string;
  amount: number;
  status: string;
  expires_at?: string | null;
};

export const invoiceService = {
  /**
   * Get all invoices with optional filters
   */
  getInvoices: async (params?: {
    customer_id?: string;
    status?: string;
    from_date?: string;
    to_date?: string;
    due_date?: string;
    overdue?: boolean;
    unpaid?: boolean;
    q?: string;
    sort?: 'newest' | 'oldest' | 'due_soon' | 'due_latest' | 'customer_az' | 'balance_high' | 'balance_low';
    page?: number;
    per_page?: number;
  }, signal?: AbortSignal): Promise<PaginatedResponse<Invoice> & {
    summary?: Record<string, unknown>;
    payment_methods?: Array<{ value: 'cash' | 'paymongo' | 'bank_bpi' | 'bank_landbank'; label: string }>;
  }> => {
    const response = await api.get('/invoices', { params, signal });
    return response.data;
  },

  /**
   * Get a single invoice by ID
   */
  getInvoice: async (id: string): Promise<Invoice> => {
    const response = await api.get(`/invoices/${id}`);
    return response.data;
  },

  /**
   * Create/Generate a new invoice
   */
  createInvoice: async (data: CreateInvoiceRequest): Promise<{ message: string; invoice: Invoice }> => {
    const response = await api.post('/invoices', data);
    return response.data;
  },

  /**
   * Update invoice details
   */
  updateInvoice: async (
    id: string,
    data: {
      status?: string;
      due_date?: string;
      discount?: number;
      notes?: string;
    }
  ): Promise<{ message: string; invoice: Invoice }> => {
    const response = await api.put(`/invoices/${id}`, data);
    return response.data;
  },

  /**
   * Delete/Cancel an invoice
   */
  deleteInvoice: async (id: string, data: { invoice_number: string; reason: string }): Promise<{ message: string; invoice: Invoice }> => {
    const response = await api.delete(`/invoices/${id}`, { data });
    return response.data;
  },

  /**
   * Mark invoice as sent
   */
  markAsSent: async (id: string): Promise<{ message: string; invoice: Invoice }> => {
    const response = await api.post(`/invoices/${id}/mark-sent`);
    return response.data;
  },

  /**
   * Record a payment for an invoice
   */
  recordPayment: async (
    invoiceId: string,
    data: RecordPaymentRequest
  ): Promise<{ message: string; payment: Payment; invoice: Invoice }> => {
    const response = await api.post(`/invoices/${invoiceId}/payments`, data);
    return response.data;
  },

  getOpenInvoicesForPrint: async (): Promise<{
    generated_at: string;
    count: number;
    total_balance: number;
    data: Invoice[];
  }> => {
    const response = await api.get('/invoices-open-print');
    return response.data;
  },

  recordAdvancePayment: async (
    data: RecordPaymentRequest & { customer_id: string }
  ): Promise<{ message: string; payment: Payment }> => {
    const response = await api.post('/payments/advance', data);
    return response.data;
  },

  startAdvanceQrPh: async (data: { customer_id: string; amount: number; payment_date: string; covered_cycle_date: string }): Promise<AdvanceQrPhPayment> => {
    const response = await api.post('/payments/advance/qr-ph', data);
    return response.data.payment;
  },

  attachAdvanceQrPh: async (checkoutId: string, data: { payment_method_id: string; qr_image_url: string }): Promise<AdvanceQrPhPayment> => {
    const response = await api.post(`/payments/advance/qr-ph/${checkoutId}/attach`, data);
    return response.data.payment;
  },

  reconcileAdvanceQrPh: async (checkoutId: string): Promise<{ paid: boolean; payment_status: string }> => {
    const response = await api.post(`/payments/advance/qr-ph/${checkoutId}/reconcile`);
    return response.data;
  },

  /**
   * Download invoice PDF
   */
  downloadPdf: async (id: string): Promise<Blob> => {
    const response = await api.get(`/invoices/${id}/pdf`, {
      responseType: 'blob',
    });
    return response.data;
  },

  /**
   * Generate recurring invoices for all active customers
   */
  generateRecurring: async (billingDate?: string): Promise<{
    message: string;
    results: {
      total: number;
      generated: number;
      skipped: number;
      errors: any[];
    };
  }> => {
    const response = await api.post('/invoices/generate-recurring', {
      billing_date: billingDate,
    });
    return response.data;
  },

  /**
   * Get invoice statistics
   */
  getStatistics: async (params?: {
    from_date?: string;
    to_date?: string;
  }): Promise<InvoiceStatistics> => {
    const response = await api.get('/invoices-statistics', { params });
    return response.data;
  },
};

export default invoiceService;
