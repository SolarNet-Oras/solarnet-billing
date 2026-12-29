/**
 * API Type Definitions
 * 
 * Centralized type definitions for API requests and responses
 */

import type { AxiosError, AxiosResponse } from 'axios';

// ============================================================================
// Base Types
// ============================================================================

export interface ApiResponse<T = unknown> {
  data: T;
  message?: string;
  status: string;
}

export interface ApiError {
  message: string;
  errors?: Record<string, string[]>;
  status: number;
}

export interface PaginatedResponse<T> {
  data: T[];
  meta: {
    current_page: number;
    from: number;
    last_page: number;
    per_page: number;
    to: number;
    total: number;
  };
  links: {
    first: string;
    last: string;
    prev: string | null;
    next: string | null;
  };
}

// ============================================================================
// Authentication Types
// ============================================================================

export interface LoginRequest {
  email: string;
  portal_password_change_required?: boolean;
  password: string;
  remember?: boolean;
}

export interface LoginResponse {
  access_token: string;
  token_type: string;
  expires_in: number;
  user: User;
}

export interface RegisterRequest {
  name: string;
  email: string;
  password: string;
  password_confirmation: string;
}

export interface RegisterResponse {
  access_token: string;
  token_type: string;
  expires_in: number;
  user: User;
}

export interface RefreshTokenResponse {
  access_token: string;
  token_type: string;
  expires_in: number;
}

export interface PasswordResetRequest {
  email: string;
}

export interface PasswordResetResponse {
  message: string;
}

// ============================================================================
// User Types
// ============================================================================

export interface User {
  id: string;
  name: string;
  email: string;
  phone?: string | null;
  profile_photo_url?: string | null;
  email_verified_at: string | null;
  role?: string;
  roles?: Array<string | { id?: string; name: string; display_name?: string }>;
  permissions: string[];
  created_at: string;
  updated_at: string;
}

export interface UpdateUserRequest {
  name?: string;
  email?: string;
  password?: string;
  password_confirmation?: string;
}

// ============================================================================
// Customer Types (ISP Subscribers)
// ============================================================================

export interface Customer {
  id: string;
  account_number: string;
  full_name: string;
  address: string;
  gps_coordinates: {
    latitude: number;
    longitude: number;
  } | null;
  location_status?: 'not_captured' | 'pending' | 'captured' | 'confirmed';
  location_source?: 'customer_device' | 'installer_device' | null;
  location_accuracy_meters?: number | null;
  location_captured_at?: string | null;
  location_confirmed_at?: string | null;
  portal_password_change_required?: boolean;
  contact_number: string;
  email: string;
  installation_date: string;
  billing_cycle_day?: number | null;
  status: 'active' | 'suspended' | 'expired' | 'pending';
  router_id: string | null;
  service_plan_id: string | null;
  service_plan?: {
    id: string;
    name: string;
    download_speed: number;
    upload_speed: number;
    price: number;
  };
  monthly_fee: number;
  mac_address: string | null;
  ip_address: string | null;
  notes: string | null;
  referral_source?: {
    id: string;
    status: string;
    referrer_customer_id: string;
    referred_customer_id: string | null;
    referrer?: {
      id: string;
      full_name: string;
      account_number: string;
    } | null;
  } | null;
  created_at: string;
  updated_at: string;
}

export interface CreateCustomerRequest {
  account_number: string;
  full_name: string;
  address: string;
  gps_coordinates?: {
    latitude: number;
    longitude: number;
  };
  contact_number: string;
  email: string;
  installation_date: string;
  billing_cycle_day?: number;
  router_id?: string;
  service_plan_id: string;
  monthly_fee: number;
  mac_address?: string;
  ip_address?: string;
  notes?: string;
}

// ============================================================================
// Router Types (MikroTik)
// ============================================================================

export interface Router {
  id: string;
  name: string;
  ip_address: string;
  username: string;
  port: number;
  status: 'online' | 'offline' | 'error';
  router_os_version: string | null;
  cpu_usage: number | null;
  memory_usage: number | null;
  uptime: string | null;
  last_check: string | null;
  created_at: string;
  updated_at: string;
}

export interface CreateRouterRequest {
  name: string;
  ip_address: string;
  username: string;
  password: string;
  port?: number;
}

export interface TestRouterConnectionResponse {
  success: boolean;
  message: string;
  router_os_version?: string;
  uptime?: string;
}

// ============================================================================
// Service Plan Types
// ============================================================================

export interface ServicePlan {
  id: string;
  name: string;
  monthly_price: number;
  download_speed: number;
  upload_speed: number;
  burst_download: number | null;
  burst_upload: number | null;
  burst_time: number | null;
  data_limit: number | null;
  priority: number;
  status: 'active' | 'inactive';
  created_at: string;
  updated_at: string;
}

export interface CreateServicePlanRequest {
  name: string;
  monthly_price: number;
  download_speed: number;
  upload_speed: number;
  burst_download?: number;
  burst_upload?: number;
  burst_time?: number;
  data_limit?: number;
  priority?: number;
}

// ============================================================================
// DHCP Lease Types
// ============================================================================

export interface DhcpLease {
  id: string;
  ip_address: string;
  mac_address: string;
  hostname: string | null;
  router_id: string;
  customer_id: string | null;
  status: 'bound' | 'expired' | 'released';
  lease_time: string;
  vlan: string | null;
  created_at: string;
  updated_at: string;
}

// ============================================================================
// Ticket Types
// ============================================================================

export interface TicketComment {
  id: string;
  ticket_id: string;
  user_id: string | null;
  customer_id: string | null;
  user?: User;
  customer?: Customer;
  comment: string;
  is_internal: boolean;
  created_at: string;
  updated_at: string;
}

export interface Ticket {
  id: string;
  ticket_number: string;
  customer_id: string | null;
  referral_id?: string | null;
  referral?: {
    id: string;
    prospect_name: string;
    phone: string;
    email?: string | null;
    address: string;
    status: string;
    reward_choice?: 'cash' | 'billing_credit' | null;
    reward_amount: number;
    cash_paid_at?: string | null;
    cash_payout_reference?: string | null;
    cash_payer?: { id: string; name: string } | null;
    referrer?: {
      id: string;
      full_name: string;
      account_number: string;
    } | null;
  } | null;
  router_id?: string | null;
  router?: { id: string; name: string; location?: string | null } | null;
  sms_advisory_campaign?: { id: string; status: string; recipient_count: number; sent_count: number; failed_count: number; skipped_count: number } | null;
  scheduled_start_at?: string | null;
  scheduled_end_at?: string | null;
  assigned_to: string | null;
  customer?: Customer;
  client_notes?: string | null;
  assignedTo?: User;
  assigned_technician?: User;
  seen_by_current_user?: boolean;
  seen_by?: Array<{
    id: string;
    name: string;
    profile_photo_url?: string | null;
    seen_at?: string | null;
  }>;
  subject: string;
  description: string;
  status: 'open' | 'in_progress' | 'resolved' | 'closed';
  priority: 'low' | 'medium' | 'high' | 'urgent';
  category: 'technical' | 'billing' | 'general' | 'network_issue';
  ticket_type: 'repair' | 'installation' | 'other' | 'maintenance' | 'expansion';
  workflow_status: 'unclaimed' | 'claimed' | 'open' | 'in_progress' | 'resolved' | 'closed' | 'waiting_admin_approval' | 'returned_for_correction' | 'registered';
  claimed_at: string | null;
  started_at: string | null;
  resolution_notes: string | null;
  repair_details: Record<string, string> | null;
  installation_mac: string | null;
  installation_notes: string | null;
  installation_validation?: {
    can_approve: boolean;
    status: string;
    message: string;
    normalized_mac: string | null;
    match_count: number;
    lease: {
      id: string;
      ip_address: string | null;
      mac_address: string | null;
      hostname: string | null;
      comment: string | null;
      router_name: string | null;
      last_seen_at: string | null;
      is_unregistered: boolean;
      linked_to_application: boolean;
    } | null;
    existing_customer?: { id: string; account_number: string; full_name: string };
  };
  submitted_for_approval_at: string | null;
  approved_at: string | null;
  return_reason: string | null;
  returned_at: string | null;
  registered_at: string | null;
  resolved_at: string | null;
  closed_at: string | null;
  comments?: TicketComment[];
  histories?: TicketHistory[];
  created_at: string;
  updated_at: string;
}

export interface TicketHistory {
  id: string;
  ticket_id: string;
  user_id: string | null;
  user?: User | null;
  role: string | null;
  action: string;
  previous_status: string | null;
  new_status: string | null;
  notes: string | null;
  metadata: Record<string, unknown> | null;
  created_at: string;
}

export interface CreateTicketRequest {
  customer_id?: string;
  router_id?: string;
  subject: string;
  description: string;
  ticket_type?: 'repair' | 'installation' | 'other' | 'maintenance' | 'expansion';
  scheduled_start_at?: string;
  scheduled_end_at?: string;
  maintenance_sms_authorized?: boolean;
  maintenance_sms_confirmation?: string;
  priority?: 'low' | 'medium' | 'high' | 'urgent';
  category?: 'technical' | 'billing' | 'general' | 'network_issue';
}

export interface TicketStatistics {
  total: number;
  open: number;
  in_progress: number;
  resolved: number;
  closed: number;
  urgent: number;
  unassigned: number;
}

// ============================================================================
// Invoice & Payment Types
// ============================================================================

export interface InvoiceItem {
  id: string;
  invoice_id: string;
  description: string;
  quantity: number;
  unit_price: number;
  total: number;
  created_at: string;
  updated_at: string;
}

export interface Invoice {
  id: string;
  invoice_number: string;
  customer_id: string;
  customer?: Customer;
  issue_date: string;
  due_date: string;
  billing_period_start: string;
  billing_period_end: string;
  subtotal: number;
  tax: number;
  discount: number;
  total: number;
  paid_amount: number;
  balance: number;
  status: 'draft' | 'sent' | 'partial' | 'paid' | 'overdue' | 'cancelled';
  notes: string | null;
  sent_at: string | null;
  paid_at: string | null;
  items?: InvoiceItem[];
    payments?: Payment[];
    payment_history?: InvoicePaymentHistory[];
    invoice_activity?: InvoiceActivity[];
  payment_url?: string | null;
  created_at: string;
  updated_at: string;
}

export interface CreateInvoiceRequest {
  customer_id: string;
  billing_period_start: string;
  billing_period_end: string;
  due_days?: number;
  discount?: number;
  notes?: string;
  additional_items?: {
    description: string;
    quantity?: number;
    unit_price: number;
  }[];
}

export interface Payment {
  id: string;
  payment_number: string;
  invoice_id: string;
  customer_id: string;
  invoice?: Invoice;
  customer?: Customer;
  amount: number;
  cash_counted_amount?: number | null;
  cash_change_amount?: number | null;
  cash_change_advance_amount?: number | null;
  payment_method: 'cash' | 'paymongo' | 'bank_bpi' | 'bank_landbank' | 'bank_transfer' | 'check' | 'cheque' | 'credit_card' | 'debit_card' | 'mobile_money' | 'other';
  payment_date: string;
  transaction_id: string | null;
  reference: string | null;
  notes: string | null;
  paymongo_checkout?: { payment_intent_id?: string; paymongo_payment_id?: string; status?: string; reference_number?: string } | null;
  created_at: string;
  updated_at: string;
}

export interface RecordPaymentRequest {
  amount: number;
  payment_method: 'cash' | 'paymongo' | 'bank_bpi' | 'bank_landbank';
  payment_date?: string;
  transaction_id?: string;
  reference?: string;
  notes?: string;
  cash_breakdown?: Array<{ denomination: number; count: number }>;
  cash_change_breakdown?: Array<{ denomination: number; count: number }>;
  cash_change_to_advance?: boolean;
}

export interface InvoicePaymentHistory {
  id: string;
  payment_number: string;
  payment_method: Payment['payment_method'];
  payment_date: string | null;
  recorded_at: string | null;
  recorded_at_manila: string | null;
  amount: number;
  allocated_amount: number;
  refunded_amount: number;
  transacted_by: string;
  transaction_source: 'office' | 'collector' | 'online' | 'unknown';
}

export interface InvoiceActivity {
  type: 'discount' | 'cancellation';
  actor_name: string;
  occurred_at: string | null;
  occurred_at_manila: string | null;
  value?: number;
  reason?: string | null;
}

export interface InvoiceStatistics {
  total_invoices: number;
  total_amount: number;
  paid_amount: number;
  unpaid_amount: number;
  overdue_count: number;
  overdue_amount: number;
  status_breakdown: {
    status: string;
    count: number;
    total: number;
  }[];
}

export interface PaymentStatistics {
  total_payments: number;
  total_amount: number;
  method_breakdown: {
    payment_method: string;
    count: number;
    total: number;
  }[];
}

// ============================================================================
// Dashboard Metrics Types
// ============================================================================

export interface DashboardMetrics {
  active_subscribers: number;
  expired_subscribers: number;
  suspended_subscribers: number;
  online_users: number;
  offline_users: number;
  today_revenue: number;
  monthly_revenue: number;
  pending_tickets: number;
  router_status: {
    online: number;
    offline: number;
    error: number;
  };
}

// ============================================================================
// Axios Type Extensions
// ============================================================================

export type ApiAxiosResponse<T = unknown> = AxiosResponse<ApiResponse<T>>;
export type ApiAxiosError = AxiosError<ApiError>;
