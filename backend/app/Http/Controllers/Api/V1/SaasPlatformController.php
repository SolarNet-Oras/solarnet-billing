<?php

namespace App\Http\Controllers\Api\V1;

use App\Http\Controllers\Controller;
use App\Models\SaasSubscriptionPlan;
use App\Models\SaasTenantApplication;
use App\Models\Tenant;
use App\Models\TenantSubscriptionEvent;
use App\Models\TenantSubscriptionPayment;
use App\Models\TenantCashoutRequest;
use App\Models\FinancialEntry;
use App\Support\CurrentTenant;
use App\Models\User;
use App\Services\SaasTenantOnboardingService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Str;
use Illuminate\Validation\Rule;

class SaasPlatformController extends Controller
{
    public function __construct(private readonly SaasTenantOnboardingService $onboarding) {}

    public function overview(): JsonResponse
    {
        $tenants = Tenant::query()->with([
            'subscription.plan:id,code,name,amount,currency,billing_interval,trial_days,grace_days',
            'memberships' => fn ($query) => $query->where('is_owner', true)->with('user:id,name,email'),
        ])->withCount('memberships')->orderByDesc('is_primary')->orderBy('name')->get()
            ->map(fn (Tenant $tenant) => [
                'id' => $tenant->id, 'slug' => $tenant->slug, 'name' => $tenant->name,
                'status' => $tenant->status, 'is_primary' => $tenant->is_primary,
                'subscription_exempt' => $tenant->subscription_exempt,
                'memberships_count' => $tenant->memberships_count,
                'owner' => $tenant->memberships->first()?->user?->only(['id', 'name', 'email']),
                'subscription' => $tenant->subscription ? [
                    'id' => $tenant->subscription->id, 'status' => $tenant->subscription->status,
                    'payment_status' => $tenant->subscription->payment_status,
                    'trial_ends_at' => $tenant->subscription->trial_ends_at,
                    'current_period_ends_at' => $tenant->subscription->current_period_ends_at,
                    'next_payment_due_at' => $tenant->subscription->next_payment_due_at,
                    'plan' => $tenant->subscription->plan,
                ] : null,
            ]);

        return response()->json(['data' => [
            'summary' => [
                'tenants' => $tenants->count(), 'active' => $tenants->where('status', 'active')->count(),
                'trialing' => $tenants->filter(fn ($tenant) => data_get($tenant, 'subscription.status') === 'trialing')->count(),
                'suspended' => $tenants->where('status', 'suspended')->count(),
            ],
            'tenants' => $tenants,
            'plans' => SaasSubscriptionPlan::query()->orderBy('amount')->get(),
            'recent_payments' => TenantSubscriptionPayment::query()->with('tenant:id,slug,name')->latest()->limit(25)->get()
                ->map(fn ($payment) => [
                    'id' => $payment->id, 'tenant' => $payment->tenant?->only(['id', 'slug', 'name']),
                    'amount' => $payment->amount, 'currency' => $payment->currency, 'status' => $payment->status,
                    'provider' => $payment->provider, 'provider_reference' => $payment->provider_reference,
                    'verified_at' => $payment->verified_at, 'created_at' => $payment->created_at,
                ]),
            'cashout_requests' => TenantCashoutRequest::query()->with(['tenant:id,slug,name','requester:id,name,email'])->latest()->limit(100)->get(),
            'applications' => SaasTenantApplication::query()
                ->with(['plan:id,code,name,amount,trial_days,grace_days', 'reviewer:id,name,email'])
                ->latest()->limit(100)->get()
                ->map(fn (SaasTenantApplication $application) => [
                    'id' => $application->id,
                    'company_name' => $application->company_name,
                    'tenant_slug' => $application->tenant_slug,
                    'owner_name' => $application->owner_name,
                    'owner_email' => $application->owner_email,
                    'owner_phone' => $application->owner_phone,
                    'business_address' => $application->business_address,
                    'business_registration_number' => $application->business_registration_number,
                    'status' => $application->status,
                    'email_verified_at' => $application->email_verified_at,
                    'submitted_at' => $application->submitted_at,
                    'reviewed_at' => $application->reviewed_at,
                    'review_notes' => $application->review_notes,
                    'plan' => $application->plan,
                    'reviewer' => $application->reviewer?->only(['id', 'name', 'email']),
                ]),
        ]]);
    }

    public function previewTenant(Request $request): JsonResponse
    {
        $data = $this->tenantInput($request, false);
        return response()->json(['data' => $this->onboarding->preview($data['slug'], $data['name'], $data['owner_email'], $data['plan'])]);
    }

    public function storeTenant(Request $request): JsonResponse
    {
        $data = $this->tenantInput($request, true);
        $slug = Str::slug($data['slug']);
        abort_unless(hash_equals('CREATE TENANT '.Str::upper($slug), $data['confirmation']), 422, 'The tenant confirmation phrase is incorrect.');

        return response()->json([
            'message' => 'Tenant onboarded with an owner and trial subscription.',
            'data' => $this->onboarding->execute(
                $slug,
                $data['name'],
                $data['owner_email'],
                $data['plan'],
                'saas_platform_admin',
                $request->user('api')?->id,
            ),
        ], 201);
    }

    public function updatePlan(Request $request, SaasSubscriptionPlan $plan): JsonResponse
    {
        $data = $request->validate([
            'name' => ['required', 'string', 'max:255'],
            'amount' => ['required', 'numeric', 'min:1', 'max:999999.99'],
            'trial_days' => ['required', 'integer', 'min:0', 'max:365'],
            'grace_days' => ['required', 'integer', 'min:0', 'max:90'],
            'is_active' => ['required', 'boolean'],
            'confirmation' => ['required', 'string', 'max:200'],
        ]);
        $confirmation = 'UPDATE SAAS PLAN '.Str::upper($plan->code);
        abort_unless(hash_equals($confirmation, $data['confirmation']), 422, 'The plan confirmation phrase is incorrect.');

        $plan->update([
            'name' => trim($data['name']),
            'description' => sprintf(
                '%d-day free trial, then PHP %s monthly with a %d-day grace period.',
                $data['trial_days'],
                number_format((float) $data['amount'], 2, '.', ','),
                $data['grace_days'],
            ),
            'amount' => round((float) $data['amount'], 2),
            'trial_days' => $data['trial_days'],
            'grace_days' => $data['grace_days'],
            'is_active' => $data['is_active'],
        ]);

        return response()->json([
            'message' => 'Subscription plan updated. Existing subscription periods and payments were not changed.',
            'data' => $plan->fresh(),
        ]);
    }

    public function approveApplication(Request $request, SaasTenantApplication $application): JsonResponse
    {
        abort_unless($application->status === 'pending_approval' && $application->email_verified_at, 422, 'Only an email-verified pending application can be approved.');
        $data = $request->validate(['confirmation' => ['required', 'string', 'max:200']]);
        $confirmation = 'APPROVE ISP APPLICATION '.Str::upper($application->id);
        abort_unless(hash_equals($confirmation, $data['confirmation']), 422, 'The application approval phrase is incorrect.');

        $result = DB::transaction(function () use ($request, $application): array {
            $locked = SaasTenantApplication::query()->whereKey($application->id)->lockForUpdate()->firstOrFail();
            abort_unless($locked->status === 'pending_approval' && $locked->email_verified_at, 422, 'This application is no longer available for approval.');
            abort_if(User::withTrashed()->whereRaw('LOWER(email) = ?', [Str::lower($locked->owner_email)])->exists(), 422, 'The owner email already belongs to an account.');

            $owner = User::create([
                'name' => $locked->owner_name,
                'email' => Str::lower($locked->owner_email),
                'phone' => $locked->owner_phone,
                'password' => $locked->password_hash,
                'is_active' => true,
            ]);
            $owner->forceFill(['email_verified_at' => $locked->email_verified_at])->save();
            $onboarding = $this->onboarding->execute(
                $locked->tenant_slug,
                $locked->company_name,
                $locked->owner_email,
                $locked->plan()->value('code'),
                'approved_self_service_application',
                $request->user('api')?->id,
            );
            $locked->update([
                'status' => 'approved',
                'reviewed_by' => $request->user('api')?->id,
                'reviewed_at' => now(),
                'review_notes' => 'Approved by SolarNet platform administrator.',
                'approved_tenant_id' => data_get($onboarding, 'tenant.id'),
            ]);

            return $onboarding;
        }, 3);

        return response()->json(['message' => 'Application approved. The isolated tenant and trial are now active.', 'data' => $result]);
    }

    public function rejectApplication(Request $request, SaasTenantApplication $application): JsonResponse
    {
        abort_unless(in_array($application->status, ['awaiting_email_verification', 'pending_approval'], true), 422, 'This application can no longer be rejected.');
        $data = $request->validate([
            'reason' => ['required', 'string', 'min:5', 'max:2000'],
            'confirmation' => ['required', 'string', 'max:200'],
        ]);
        $confirmation = 'REJECT ISP APPLICATION '.Str::upper($application->id);
        abort_unless(hash_equals($confirmation, $data['confirmation']), 422, 'The application rejection phrase is incorrect.');
        $application->update([
            'status' => 'rejected',
            'reviewed_by' => $request->user('api')?->id,
            'reviewed_at' => now(),
            'review_notes' => trim($data['reason']),
            'verification_token_hash' => null,
            'verification_expires_at' => null,
        ]);

        return response()->json(['message' => 'Application rejected. No tenant, trial, or financial record was created.']);
    }

    public function deleteApplication(Request $request, SaasTenantApplication $application): JsonResponse
    {
        $data = $request->validate(['confirmation' => ['required', 'string', 'max:200']]);
        $confirmation = 'DELETE ISP APPLICATION '.Str::upper($application->id);
        abort_unless(hash_equals($confirmation, $data['confirmation']), 422, 'The application deletion phrase is incorrect.');

        $result = DB::transaction(function () use ($request, $application): array {
            $locked = SaasTenantApplication::query()->whereKey($application->id)->lockForUpdate()->firstOrFail();
            $audit = [
                'application_id' => $locked->id,
                'company_name' => $locked->company_name,
                'tenant_slug' => $locked->tenant_slug,
                'owner_email' => $locked->owner_email,
                'status' => $locked->status,
                'approved_tenant_id' => $locked->approved_tenant_id,
                'deleted_by' => $request->user('api')?->id,
            ];
            $approvedTenantPreserved = filled($locked->approved_tenant_id);
            $locked->delete();
            Log::notice('SaaS ISP application record deleted by platform administrator', $audit + [
                'approved_tenant_preserved' => $approvedTenantPreserved,
            ]);

            return ['approved_tenant_preserved' => $approvedTenantPreserved];
        }, 3);

        return response()->json([
            'message' => $result['approved_tenant_preserved']
                ? 'Application record deleted. Its approved tenant, owner, subscription, and financial records were preserved.'
                : 'Application record deleted. No tenant or financial record was changed.',
            'data' => $result,
        ]);
    }

    public function updateTenantStatus(Request $request, Tenant $tenant): JsonResponse
    {
        abort_if($tenant->is_primary || $tenant->subscription_exempt, 422, 'The protected SolarNet tenant cannot be changed here.');
        $data = $request->validate(['status' => ['required', Rule::in(['active', 'suspended'])], 'confirmation' => ['required', 'string']]);
        $confirmation = 'SET TENANT '.Str::upper($tenant->slug).' STATUS '.Str::upper($data['status']);
        abort_unless(hash_equals($confirmation, $data['confirmation']), 422, 'The tenant status confirmation phrase is incorrect.');

        DB::transaction(function () use ($request, $tenant, $data): void {
            $previous = $tenant->status;
            $tenant->update(['status' => $data['status']]);
            TenantSubscriptionEvent::create([
                'tenant_id' => $tenant->id, 'subscription_id' => $tenant->subscription?->id,
                'event_type' => 'tenant_status_changed', 'from_status' => $previous, 'to_status' => $data['status'],
                'actor_user_id' => $request->user('api')?->id, 'source' => 'saas_platform_admin',
                'context' => ['tenant_slug' => $tenant->slug], 'occurred_at' => now(),
            ]);
        }, 3);

        return response()->json(['message' => 'Tenant status updated.', 'data' => $tenant->fresh()]);
    }

    public function markCashoutSent(Request $request, TenantCashoutRequest $cashout): JsonResponse
    {
        abort_unless($cashout->status==='pending',422,'This cash-out request is no longer pending.');
        $data=$request->validate(['transfer_reference'=>'required|string|max:255','notes'=>'nullable|string|max:1000','confirmation'=>'required|string|max:255']);
        $phrase='MARK CASHOUT '.Str::upper($cashout->id).' SENT';
        abort_unless(hash_equals($phrase,$data['confirmation']),422,'The cash-out confirmation phrase is incorrect.');
        $primary=app(CurrentTenant::class)->get();
        DB::transaction(function()use($request,$cashout,$data,$primary):void{
            $locked=TenantCashoutRequest::whereKey($cashout->id)->lockForUpdate()->firstOrFail();
            abort_unless($locked->status==='pending',422,'This cash-out request is no longer pending.');
            $tenant=Tenant::findOrFail($locked->tenant_id);app(CurrentTenant::class)->set($tenant);
            try{
                $note=trim((string)($data['notes']??''));
                $note=trim(($note!==''?$note.' | ':'').'PayMongo cash-out to tenant GCash; transfer reference '.$data['transfer_reference'].'; cash-out request '.$locked->id.'.');
                FinancialEntry::create(['type'=>'expense','description'=>'PayMongo Cash Out','category'=>'PayMongo cash-out','amount'=>$locked->amount,'entry_date'=>now()->toDateString(),'payment_method'=>'gcash','effect_type'=>'transfer','source_wallet'=>'paymongo','destination_wallet'=>'gcash','external_recipient_name'=>$locked->gcash_name,'external_recipient_institution'=>'GCash','external_recipient_account_last4'=>substr($locked->gcash_number,-4),'provider_reference_number'=>$data['transfer_reference'],'reference'=>$locked->id,'notes'=>$note,'idempotency_key'=>'tenant-cashout:'.$locked->id,'recorded_by'=>$request->user('api')->id]);
            }
            finally{if($primary)app(CurrentTenant::class)->set($primary);else app(CurrentTenant::class)->clear();}
            $locked->update(['status'=>'sent','reviewed_by'=>$request->user('api')->id,'transfer_reference'=>$data['transfer_reference'],'review_notes'=>$data['notes']??null,'sent_at'=>now()]);
        },3);
        return response()->json(['message'=>'Cash-out marked sent. The tenant PayMongo-to-GCash transfer is now reflected in Daily Operations.']);
    }

    /** @return array{slug:string,name:string,owner_email:string,plan:string,confirmation?:string} */
    private function tenantInput(Request $request, bool $confirmation): array
    {
        return $request->validate([
            'slug' => ['required', 'string', 'max:100', 'regex:/^[a-zA-Z0-9-]+$/'],
            'name' => ['required', 'string', 'max:255'],
            'owner_email' => ['required', 'email', 'max:255'],
            'plan' => ['required', 'string', 'max:100'],
            'confirmation' => [$confirmation ? 'required' : 'nullable', 'string', 'max:200'],
        ]);
    }
}
