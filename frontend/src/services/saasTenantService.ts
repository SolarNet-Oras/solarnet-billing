import axios from 'axios';

const api=axios.create({baseURL:'/api/v1/saas',timeout:30000,headers:{Accept:'application/json','Content-Type':'application/json'}});
export const SAAS_TENANT_TOKEN_KEY='saas_tenant_token';
export const SAAS_TENANT_REMEMBERED_TOKEN_KEY='solarnet-saas-remembered-token';
export const isTenantMobileOfflineEligibleRole=(role:unknown):boolean=>[
  'tenant_collector',
  'tenant_technician',
  'tenant_collector_technician',
].includes(String(role||''));
const tenantToken=(): string | null => {
  try {
    return sessionStorage.getItem(SAAS_TENANT_TOKEN_KEY)
      || localStorage.getItem(SAAS_TENANT_REMEMBERED_TOKEN_KEY);
  } catch {
    return null;
  }
};
export type TenantPlan={id:string;code:string;name:string;description?:string;amount:string;trial_days:number;grace_days:number};
export type TenantSubscriptionSummary={tenant:{id:string;name:string;slug:string};administrator:{role:string;is_owner:boolean};subscription:{id:string;status:string;payment_status?:string|null;trial_starts_at?:string|null;trial_ends_at?:string|null;current_period_ends_at?:string|null;next_payment_due_at?:string|null};plan:TenantPlan&{currency:string;billing_interval:string};trial_days_remaining:number;can_pay:boolean;payments:Array<{id:string;amount:string;currency:string;status:string;provider_reference?:string|null;verified_at?:string|null;created_at:string}>};
export const saasError=(error:unknown)=>axios.isAxiosError(error)?String(error.response?.data?.message||Object.values(error.response?.data?.errors||{}).flat()[0]||error.message):'Unexpected request error.';
export default{
  async plans():Promise<TenantPlan[]>{return (await api.get('/applications/plans')).data.data;},
  async register(payload:Record<string,unknown>){return (await api.post('/applications',payload)).data;},
  async verify(token:string){return (await api.post('/applications/verify',{token})).data;},
  async login(tenant:string,email:string,password:string,remember=false){const response=await api.post('/auth/login',{tenant,email,password});sessionStorage.setItem(SAAS_TENANT_TOKEN_KEY,response.data.access_token);if(remember&&isTenantMobileOfflineEligibleRole(response.data?.membership?.membership_role))localStorage.setItem(SAAS_TENANT_REMEMBERED_TOKEN_KEY,response.data.access_token);else localStorage.removeItem(SAAS_TENANT_REMEMBERED_TOKEN_KEY);return response.data;},
  async forgotPassword(tenant:string,email:string){return (await api.post('/auth/forgot-password',{tenant,email})).data;},
  async resetPassword(payload:Record<string,unknown>){return (await api.post('/auth/reset-password',payload)).data;},
  async requestStaffAccess(payload:Record<string,unknown>){return (await api.post('/auth/staff-access-request',payload)).data;},
  async staffRequests(){const token=tenantToken();return (await api.get('/tenant/staff-access-requests',{headers:{Authorization:`Bearer ${token}`}})).data.data;},
  async reviewStaffRequest(id:string,decision:'approve'|'reject'){const token=tenantToken();return (await api.post(`/tenant/staff-access-requests/${id}/review`,{decision},{headers:{Authorization:`Bearer ${token}`}})).data;},
  async staffMembers(){const token=tenantToken();return (await api.get('/tenant/staff-members',{headers:{Authorization:`Bearer ${token}`}})).data.data;},
  async updateStaffMemberRole(id:string,membership_role:string){const token=tenantToken();return (await api.patch(`/tenant/staff-members/${id}/role`,{membership_role},{headers:{Authorization:`Bearer ${token}`}})).data;},
  async removeStaffMember(id:string){const token=tenantToken();return (await api.delete(`/tenant/staff-members/${id}`,{headers:{Authorization:`Bearer ${token}`}})).data;},
  async subscription():Promise<TenantSubscriptionSummary>{const token=tenantToken();return (await api.get('/tenant/subscription',{headers:{Authorization:`Bearer ${token}`}})).data.data;},
  async startSubscriptionCheckout():Promise<{checkout_url:string;reference:string}>{const token=tenantToken();return (await api.post('/tenant/subscription/checkout',{}, {headers:{Authorization:`Bearer ${token}`}})).data.data;},
  async startSubscriptionQrPh():Promise<{payment_id:string;reference:string;amount:number;currency:string;qr_image_url:string;expires_at:string}>{const token=tenantToken();return (await api.post('/tenant/subscription/qrph',{}, {headers:{Authorization:`Bearer ${token}`}})).data.data;},
  async cashouts(){const token=tenantToken();return (await api.get('/tenant/cashout-requests',{headers:{Authorization:`Bearer ${token}`}})).data.data;},
  async requestCashout(payload:{amount:number;gcash_name:string;gcash_number:string}){const token=tenantToken();return (await api.post('/tenant/cashout-requests',payload,{headers:{Authorization:`Bearer ${token}`}})).data;},
  async updateCashoutSettings(payload:{gcash_name:string;gcash_number:string;bpi_enabled:boolean;landbank_enabled:boolean}){const token=tenantToken();return (await api.put('/tenant/cashout-settings',payload,{headers:{Authorization:`Bearer ${token}`}})).data;},
  async me(){const token=tenantToken();return (await api.get('/auth/me',{headers:{Authorization:`Bearer ${token}`}})).data;},
  getToken: tenantToken,
  logout(){sessionStorage.removeItem(SAAS_TENANT_TOKEN_KEY);localStorage.removeItem(SAAS_TENANT_REMEMBERED_TOKEN_KEY);},
};
