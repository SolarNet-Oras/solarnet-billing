<?php

use App\Http\Controllers\Api\V1\AiController;
use App\Http\Controllers\Api\V1\AutomationController;
use App\Http\Controllers\Api\V1\AuthController;
use App\Http\Controllers\Api\V1\CustomerController;
use App\Http\Controllers\Api\V1\CustomerRegistrationImportController;
use App\Http\Controllers\Api\V1\CustomerUpdateImportController;
use App\Http\Controllers\Api\V1\ClientMigrationController;
use App\Http\Controllers\Api\V1\CustomerPortalController;
use App\Http\Controllers\Api\V1\CustomerAssistantController;
use App\Http\Controllers\Api\V1\CustomerReferralRewardController;
use App\Http\Controllers\Api\V1\CustomerTroubleshootingController;
use App\Http\Controllers\Api\V1\DashboardController;
use App\Http\Controllers\Api\V1\HsgqOltController;
use App\Http\Controllers\Api\V1\OltSnmpController;
use App\Http\Controllers\Api\V1\HistoricalCleanupController;
use App\Http\Controllers\Api\V1\InvoiceController;
use App\Http\Controllers\Api\V1\OtherServiceInvoiceController;
use App\Http\Controllers\Api\V1\IpIntelligenceController;
use App\Http\Controllers\Api\V1\OnuRemoteAccessController;
use App\Http\Controllers\Api\V1\FinancialEntryController;
use App\Http\Controllers\Api\V1\MoneyFlowLogController;
use App\Http\Controllers\Api\V1\FinancialMonitoringController;
use App\Http\Controllers\Api\V1\FacebookAutomationController;
use App\Http\Controllers\Api\V1\OperationsMapController;
use App\Http\Controllers\Api\V1\PaymentController;
use App\Http\Controllers\Api\V1\PaymentTransferController;
use App\Http\Controllers\Api\V1\PublicInvoicePaymentController;
use App\Http\Controllers\Api\V1\PublicOtherServiceController;
use App\Http\Controllers\Api\V1\ReportController;
use App\Http\Controllers\Api\V1\RemittanceController;
use App\Http\Controllers\Api\V1\CollectionPlannerController;
use App\Http\Controllers\Api\V1\RoleController;
use App\Http\Controllers\Api\V1\RouterController;
use App\Http\Controllers\Api\V1\RadiusIpOeController;
use App\Http\Controllers\Api\V1\ServicePlanController;
use App\Http\Controllers\Api\V1\SettingsController;
use App\Http\Controllers\Api\V1\SmsAdvisoryController;
use App\Http\Controllers\Api\V1\TicketController;
use App\Http\Controllers\Api\V1\UnregisteredLeaseController;
use App\Http\Controllers\Api\V1\UserController;
use App\Http\Controllers\Api\V1\WireguardController;
use App\Http\Controllers\Api\V1\EmployeeDeviceController;
use App\Http\Controllers\Api\V1\StaffAttendanceController;
use App\Http\Controllers\Api\V1\StaffLeaveController;
use App\Http\Controllers\Api\V1\SaasDomainController;
use App\Http\Controllers\Api\V1\SaasTenantAuthController;
use App\Http\Controllers\Api\V1\SaasTenantStaffController;
use App\Http\Controllers\Api\V1\SaasTenantSubscriptionController;
use App\Http\Controllers\Api\V1\SaasTenantCashoutController;
use App\Http\Controllers\Api\V1\SaasTenantApplicationController;
use App\Http\Controllers\Api\V1\SaasPlatformAuthController;
use App\Http\Controllers\Api\V1\SaasPlatformController;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Route;

// Health check endpoint
Route::get('/health', function () {
    return response()->json([
        'status' => 'ok',
        'message' => 'ISP Billing API is running',
        'version' => '1.0.0',
        'timestamp' => now()->toIso8601String(),
    ]);
});

// V1 API Routes
Route::prefix('v1')->group(function () {
    Route::get('/saas/domain-context', [SaasDomainController::class, 'context'])->middleware('throttle:60,1');
    Route::post('/saas/auth/login', [SaasTenantAuthController::class, 'login'])->middleware('throttle:5,1');
    Route::post('/saas/auth/forgot-password', [SaasTenantStaffController::class, 'requestPasswordReset'])->middleware('throttle:3,1');
    Route::post('/saas/auth/reset-password', [SaasTenantStaffController::class, 'resetPassword'])->middleware('throttle:5,1');
    Route::post('/saas/auth/staff-access-request', [SaasTenantStaffController::class, 'storeRequest'])->middleware('throttle:3,1');
    Route::get('/saas/auth/me', [SaasTenantAuthController::class, 'me'])
        ->middleware(['auth:api', 'saas.tenant', 'throttle:60,1']);
    Route::middleware(['auth:api', 'saas.tenant'])->prefix('saas/tenant')->group(function () {
        Route::get('/subscription', [SaasTenantSubscriptionController::class, 'show']);
        Route::post('/subscription/checkout', [SaasTenantSubscriptionController::class, 'checkout'])->middleware('throttle:5,1');
        Route::post('/subscription/qrph', [SaasTenantSubscriptionController::class, 'qrPh'])->middleware('throttle:5,1');
        Route::get('/cashout-requests', [SaasTenantCashoutController::class, 'index']);
        Route::post('/cashout-requests', [SaasTenantCashoutController::class, 'store'])->middleware('throttle:5,1');
        Route::put('/cashout-settings', [SaasTenantCashoutController::class, 'updateSettings'])->middleware('throttle:10,1');
        Route::get('/staff-access-requests', [SaasTenantStaffController::class, 'index']);
        Route::post('/staff-access-requests/{accessRequest}/review', [SaasTenantStaffController::class, 'review'])->middleware('throttle:10,1');
        Route::get('/staff-members', [SaasTenantStaffController::class, 'members']);
        Route::patch('/staff-members/{membership}/role', [SaasTenantStaffController::class, 'updateMemberRole'])->middleware('throttle:10,1');
        Route::delete('/staff-members/{membership}', [SaasTenantStaffController::class, 'removeMember'])->middleware('throttle:10,1');
    });
    Route::get('/saas/applications/plans', [SaasTenantApplicationController::class, 'plans'])->middleware('throttle:60,1');
    Route::post('/saas/applications', [SaasTenantApplicationController::class, 'store'])->middleware('throttle:5,1');
    Route::post('/saas/applications/verify', [SaasTenantApplicationController::class, 'verify'])->middleware('throttle:10,1');
    Route::post('/saas/platform/auth/login', [SaasPlatformAuthController::class, 'login'])->middleware('throttle:5,1');
    Route::middleware(['auth:api', 'saas.platform'])->prefix('saas/platform')->group(function () {
        Route::get('/auth/me', [SaasPlatformAuthController::class, 'me'])->middleware('throttle:60,1');
        Route::get('/overview', [SaasPlatformController::class, 'overview'])->middleware('throttle:60,1');
        Route::post('/tenants/preview', [SaasPlatformController::class, 'previewTenant'])->middleware('throttle:20,1');
        Route::post('/tenants', [SaasPlatformController::class, 'storeTenant'])->middleware('throttle:5,1');
        Route::patch('/tenants/{tenant}/status', [SaasPlatformController::class, 'updateTenantStatus'])->middleware('throttle:10,1');
        Route::patch('/plans/{plan}', [SaasPlatformController::class, 'updatePlan'])->middleware('throttle:10,1');
        Route::post('/applications/{application}/approve', [SaasPlatformController::class, 'approveApplication'])->middleware('throttle:5,1');
        Route::post('/applications/{application}/reject', [SaasPlatformController::class, 'rejectApplication'])->middleware('throttle:5,1');
        Route::delete('/applications/{application}', [SaasPlatformController::class, 'deleteApplication'])->middleware('throttle:5,1');
        Route::post('/cashout-requests/{cashout}/mark-sent', [SaasPlatformController::class, 'markCashoutSent'])->middleware('throttle:10,1');
    });
    // Public routes
    Route::get('/status', function () {
        return response()->json([
            'message' => 'API v1 is operational',
            'laravel_version' => app()->version(),
        ]);
    });
    // Public only because browsers fetch manifests without an API token.
    // It contains branding and a staff login start URL, never staff data.
    Route::get('/admin-app/manifest.webmanifest', [SettingsController::class, 'publicAdminManifest']);
    Route::get('/attendance-app/manifest.webmanifest', [SettingsController::class, 'publicAttendanceManifest']);
    // The dedicated attendance device does not hold a Super Administrator
    // session. Every punch is still authenticated with the employee's own
    // password and aggressively rate-limited.
    Route::get('/staff-attendance/kiosk', [StaffAttendanceController::class, 'kiosk'])->middleware('throttle:60,1');
    Route::post('/staff-attendance/kiosk/punch', [StaffAttendanceController::class, 'kioskPunch'])->middleware('throttle:10,1');

    // Meta calls these endpoints directly. Signature validation is mandatory
    // for events; staff OAuth remains bound to a short-lived server-side state.
    Route::get('integrations/facebook/webhook', [FacebookAutomationController::class, 'verifyWebhook']);
    Route::post('integrations/facebook/webhook', [FacebookAutomationController::class, 'receiveWebhook']);
    Route::get('integrations/facebook/callback', [FacebookAutomationController::class, 'oauthCallback']);
    Route::post('employee-device-agent/enroll', [EmployeeDeviceController::class, 'enroll'])->middleware('throttle:10,1');
    Route::post('employee-device-agent/heartbeat', [EmployeeDeviceController::class, 'heartbeat'])->middleware('throttle:120,1');
    Route::post('employee-device-agent/command-result', [EmployeeDeviceController::class, 'commandResult'])->middleware('throttle:120,1');

    // Authentication routes (public)
    Route::prefix('auth')->group(function () {
        // Staff accounts are created by an administrator; customer self-service
        // signup lives under the customer-portal routes below.
        Route::post('/login', [AuthController::class, 'login'])->middleware('throttle:5,1');
        Route::get('/signup/roles', [AuthController::class, 'signupRoles'])->middleware('throttle:30,1');
        Route::post('/signup', [AuthController::class, 'signup'])->middleware('throttle:3,1');
        Route::post('/forgot-password', [AuthController::class, 'forgotPassword'])->middleware('throttle:3,1');
        Route::post('/reset-password', [AuthController::class, 'resetPassword'])->middleware('throttle:5,1');
        
        // Protected auth routes
        Route::middleware(['auth:api', 'active.staff'])->group(function () {
            Route::post('/logout', [AuthController::class, 'logout']);
            Route::post('/refresh', [AuthController::class, 'refresh']);
            Route::get('/me', [AuthController::class, 'me']);
            Route::post('/profile/photo', [AuthController::class, 'uploadProfilePhoto'])->middleware('throttle:10,1');
            Route::delete('/profile/photo', [AuthController::class, 'removeProfilePhoto'])->middleware('throttle:10,1');
        });

        Route::middleware(['auth:api', 'role:admin|super_admin'])->group(function () {
            Route::post('/register', [AuthController::class, 'register']);
        });
    });

    // Protected routes (require authentication)
    Route::middleware(['auth:api', 'active.staff', 'tenant.operational'])->group(function () {
        Route::middleware('role:super_admin')->group(function () {
            Route::get('onu-remote-sessions', [OnuRemoteAccessController::class, 'index']);
            Route::post('onu-remote-sessions', [OnuRemoteAccessController::class, 'store'])->middleware('throttle:10,1');
            Route::delete('onu-remote-sessions/{onuRemoteSession}', [OnuRemoteAccessController::class, 'destroy'])->middleware('throttle:20,1');
            Route::post('ip-intelligence/lookup', [IpIntelligenceController::class, 'lookup'])->middleware('throttle:30,1');
        });
        Route::middleware('role:super_admin|tenant_admin')->group(function () {
            Route::get('staff-attendance', [StaffAttendanceController::class, 'index']);
            Route::get('staff-attendance/payroll/{payrollId}', [StaffAttendanceController::class, 'payrollPayslip']);
            Route::post('staff-attendance/payroll/{payrollId}/release', [StaffAttendanceController::class, 'releasePayroll'])->middleware('throttle:10,1');
            Route::put('staff-attendance/{user}/compensation', [StaffAttendanceController::class, 'updateCompensation']);
            Route::put('staff-attendance/{user}/pin', [StaffAttendanceController::class, 'updateAttendancePin'])->middleware('throttle:10,1');
            Route::get('staff-attendance/records/{attendance}/photo/{type}', [StaffAttendanceController::class, 'photo'])->whereIn('type', ['clock-in','clock-out'])->middleware('throttle:60,1');
            Route::patch('staff-attendance/records/{attendanceId}/overtime', [StaffAttendanceController::class, 'reviewOvertime'])->middleware('throttle:30,1');
            Route::post('staff-attendance/manual', [StaffAttendanceController::class, 'storeManualAttendance'])->middleware('throttle:30,1');
            Route::get('staff-attendance/{user}/reference-photo', [StaffAttendanceController::class, 'referencePhoto'])->middleware('throttle:60,1');
            Route::delete('staff-attendance/{user}/reference-photo', [StaffAttendanceController::class, 'resetReferencePhoto'])->middleware('throttle:10,1');
            Route::post('staff-attendance/{user}/reference-photo', [StaffAttendanceController::class, 'updateReferencePhoto'])->middleware('throttle:10,1');
            Route::patch('staff-leave/{leave}/review', [StaffLeaveController::class, 'review']);
        });
        Route::get('staff-leave', [StaffLeaveController::class, 'index']);
        Route::post('staff-leave', [StaffLeaveController::class, 'store'])->middleware('throttle:10,1');
        // Dashboard routes
        Route::get('dashboard/metrics', [DashboardController::class, 'metrics'])->middleware('permission:view-dashboard');
        Route::get('dashboard/client-monitor', [DashboardController::class, 'clientMonitor'])->middleware('permission:view-dashboard');
        Route::get('dashboard/quick-stats', [DashboardController::class, 'quickStats'])->middleware('permission:view-dashboard');
        Route::get('dashboard/technician', [DashboardController::class, 'technicianWorkspace'])->middleware('role:technician');
        Route::post('dashboard/technician/tickets/seen', [DashboardController::class, 'markTechnicianTicketsSeen'])->middleware('role:technician');
        Route::get('dashboard/technician-monitor', [DashboardController::class, 'technicianMonitor'])->middleware('role:technician');
        Route::post('dashboard/technician/register-client', [UnregisteredLeaseController::class, 'technicianRegister'])->middleware('role:technician');
        
        // Staff-user administration is reserved for the Super Administrator.
        // Keep this separate from customer portal-account support, which office
        // administrators may still need for a customer password reset.
        Route::middleware('role:super_admin')->group(function () {
            Route::get('users/signup-requests', [UserController::class, 'signupRequests']);
            Route::post('users/{user}/signup-review', [UserController::class, 'reviewSignup'])->middleware('throttle:20,1');
            Route::apiResource('users', UserController::class);
            Route::post('users/{user}/roles', [UserController::class, 'assignRoles']);
            Route::get('employee-devices', [EmployeeDeviceController::class, 'index']);
            Route::get('employee-devices/agent/windows', [EmployeeDeviceController::class, 'downloadWindowsAgent'])->middleware('throttle:10,1');
            Route::post('employee-devices/enrollment', [EmployeeDeviceController::class, 'createEnrollment'])->middleware('throttle:10,1');
            Route::post('employee-devices/{device}/revoke', [EmployeeDeviceController::class, 'revoke']);
            Route::post('employee-devices/{device}/commands', [EmployeeDeviceController::class, 'requestCommand'])->middleware('throttle:30,1');
        });
        Route::middleware(['role:admin|super_admin'])->group(function () {
            Route::get('customer-portal-accounts', [CustomerController::class, 'portalAccounts']);
            Route::post('customer-portal-accounts/{id}/reset-password', [CustomerController::class, 'resetPortalPassword']);
            Route::get('customer-profile-change-requests', [CustomerController::class, 'profileChangeRequests']);
            Route::post('customer-profile-change-requests/{id}/approve', [CustomerController::class, 'approveProfileChangeRequest']);
            Route::post('customer-profile-change-requests/{id}/reject', [CustomerController::class, 'rejectProfileChangeRequest']);
        });
        Route::get('super-admin/client-migrations/template', [ClientMigrationController::class, 'template'])->middleware('role:super_admin');
        Route::post('super-admin/client-migrations/preview', [ClientMigrationController::class, 'preview'])->middleware('role:super_admin');
        Route::patch('super-admin/client-migrations/customers/{customer}', [ClientMigrationController::class, 'updateExisting'])->middleware('role:super_admin');
        Route::middleware('role:super_admin')->prefix('super-admin/historical-cleanup')->group(function () {
            Route::get('audits', [HistoricalCleanupController::class, 'index']);
            Route::post('authorize', [HistoricalCleanupController::class, 'authorizeAccess'])->middleware('throttle:6,1');
            Route::post('preview', [HistoricalCleanupController::class, 'preview'])->middleware('throttle:6,1');
            Route::post('execute', [HistoricalCleanupController::class, 'execute'])->middleware('throttle:6,1');
        });
        
        // Role routes (admin only)
        Route::middleware(['role:admin|super_admin'])->group(function () {
            Route::apiResource('roles', RoleController::class);
            Route::post('roles/{role}/permissions', [RoleController::class, 'syncPermissions']);
            Route::get('permissions', [RoleController::class, 'permissions']);
        });
        
        // Customer routes (require permission)
        Route::get('customers-statistics', [CustomerController::class, 'statistics'])->middleware('permission:view-customers');
        // Keep fixed and action-specific customer routes before the generic
        // /customers/{customer} resource route. Laravel otherwise treats a
        // word such as "bulk-setup" as a customer id and rejects POST before
        // it can reach the intended action.
        Route::post('customers/bulk-sync-queues', [CustomerController::class, 'bulkSyncQueues'])->middleware('permission:edit-customers');
        Route::post('customers/bulk-setup', [CustomerController::class, 'bulkSetup'])->middleware('permission:edit-customers');
        Route::post('customers/update-import/preview', [CustomerUpdateImportController::class, 'preview'])->middleware('permission:edit-customers');
        Route::post('customers/update-import/apply', [CustomerUpdateImportController::class, 'apply'])->middleware('permission:edit-customers');
        Route::post('customers/registration-import/preview', [CustomerRegistrationImportController::class, 'preview'])->middleware('permission:create-customers');
        Route::post('customers/registration-import/apply', [CustomerRegistrationImportController::class, 'apply'])->middleware('permission:create-customers');
        Route::post('customers/bulk-delete', [CustomerController::class, 'bulkDestroy'])->middleware('permission:delete-customers');
        Route::get('customers/pdf', [CustomerController::class, 'downloadListPdf'])->middleware('permission:view-customers');
        Route::get('customers/{id}/cash-signature', [CustomerController::class, 'cashSignature'])->middleware('role:super_admin|admin');
        Route::delete('customers/{id}/cash-signature', [CustomerController::class, 'resetCashSignature'])->middleware('role:super_admin|admin');
        Route::post('customers/{id}/sync-queue', [CustomerController::class, 'syncQueue'])->middleware('permission:edit-customers');
        Route::post('customers/{id}/sync-network', [CustomerController::class, 'syncNetwork'])->middleware('permission:edit-customers');
        Route::post('customers/{id}/suspend', [CustomerController::class, 'suspend'])->middleware('permission:edit-customers');
        Route::post('customers/{id}/restore', [CustomerController::class, 'restore'])->middleware('permission:edit-customers');
        Route::post('customers/{id}/release-mac', [CustomerController::class, 'releaseMac'])->middleware('permission:edit-customers');
        // Customer primary keys are UUIDs. This makes the resource route
        // unable to swallow fixed paths such as /customers/pdf even if an
        // old route cache is ever rebuilt with a different route order.
        Route::pattern('customer', '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}');
        Route::apiResource('customers', CustomerController::class)->only(['index', 'show'])->middleware('permission:view-customers');
        Route::apiResource('customers', CustomerController::class)->only(['store'])->middleware('permission:create-customers');
        Route::apiResource('customers', CustomerController::class)->only(['update'])->middleware('permission:edit-customers');
        Route::apiResource('customers', CustomerController::class)->only(['destroy'])->middleware('permission:delete-customers');

        // Policy staging is admin-only. It intentionally exposes no RADIUS
        // secret and no RouterOS write endpoint.
        Route::middleware('role:super_admin|admin')->prefix('radius')->group(function () {
            Route::get('status', [RadiusIpOeController::class, 'status']);
            Route::get('test-candidates', [RadiusIpOeController::class, 'testCandidates']);
            Route::get('router-candidates', [RadiusIpOeController::class, 'routerCandidates']);
            Route::get('subscribers', [RadiusIpOeController::class, 'index']);
            Route::get('subscribers/{customerId}', [RadiusIpOeController::class, 'show']);
            Route::post('subscribers/{customerId}/sync', [RadiusIpOeController::class, 'sync']);
            Route::post('subscribers/{customerId}/test', [RadiusIpOeController::class, 'test']);
            Route::post('stage-all', [RadiusIpOeController::class, 'stageAll']);
            Route::get('nas-clients', [RadiusIpOeController::class, 'nasClients']);
            Route::post('nas-clients', [RadiusIpOeController::class, 'storeNasClient']);
            Route::put('nas-clients/{id}', [RadiusIpOeController::class, 'updateNasClient']);
            Route::post('nas-clients/{id}/sync', [RadiusIpOeController::class, 'syncNasClient']);
        });
        Route::middleware('role:super_admin')->prefix('wireguard')->group(function () {
            Route::get('/', [WireguardController::class, 'index']);
            Route::post('peers', [WireguardController::class, 'store']);
            Route::put('peers/{peer}', [WireguardController::class, 'update']);
            Route::delete('peers/{peer}', [WireguardController::class, 'destroy']);
            Route::get('peers/{peer}/scripts', [WireguardController::class, 'scripts']);
            Route::post('peers/{peer}/inspect', [WireguardController::class, 'inspect'])->middleware('throttle:12,1');
            Route::post('peers/{peer}/test', [WireguardController::class, 'test'])->middleware('throttle:8,1');
        });
        // Router routes (MikroTik) - require permission
        Route::apiResource('routers', RouterController::class)->only(['index', 'show'])->middleware('permission:view-routers');
        Route::apiResource('routers', RouterController::class)->only(['store'])->middleware('permission:create-routers');
        Route::apiResource('routers', RouterController::class)->only(['update'])->middleware('permission:edit-routers');
        Route::apiResource('routers', RouterController::class)->only(['destroy'])->middleware('permission:delete-routers');
        Route::middleware(['permission:manage-routers'])->group(function () {
            Route::post('routers/{id}/test-connection', [RouterController::class, 'testConnection']);
            Route::get('routers/{id}/monitoring', [RouterController::class, 'monitoring']);
            Route::get('routers/{id}/security-baseline', [RouterController::class, 'securityBaseline'])->middleware('role:super_admin|admin');
            Route::post('routers/{id}/threat-scan', [RouterController::class, 'scanThreatFeed']);
            Route::get('routers/{id}/threat-observations', [RouterController::class, 'threatObservations']);
            Route::post('routers/{id}/sync', [RouterController::class, 'sync']);
            Route::post('routers/{id}/billing-access/install', [RouterController::class, 'installBillingAccess']);
            Route::get('routers/{id}/billing-access', [RouterController::class, 'billingAccessStatus']);
            Route::get('routers/{id}/billing-access/audit', [RouterController::class, 'billingAccessAudit']);
            Route::delete('routers/{id}/billing-access', [RouterController::class, 'removeBillingAccess']);
            Route::post('routers/{id}/console/script', [RouterController::class, 'runConsoleScript']);
            Route::post('routers/{id}/console/ping', [RouterController::class, 'consolePing']);
            Route::get('routers/{id}/setup-script', [RouterController::class, 'generateSetupScript']);
            Route::post('routers/preview-script', [RouterController::class, 'previewSetupScript']);
            Route::get('routers/scripts/queue-management', [RouterController::class, 'getQueueScript']);
        });

        // OLT monitoring is separate from MikroTik router credentials. It is
        // intentionally read-only standard SNMP polling; no cloud login,
        // ONU provisioning, reboot, or OLT configuration command is exposed.
        Route::middleware(['permission:view-routers'])->group(function () {
            Route::get('olts', [OltSnmpController::class, 'index']);
            Route::get('olts/{id}/monitoring', [OltSnmpController::class, 'monitoring']);
        });
        Route::middleware(['permission:create-routers'])->group(function () {
            Route::post('olts', [OltSnmpController::class, 'store']);
        });
        Route::middleware(['permission:edit-routers'])->group(function () {
            Route::put('olts/{id}', [OltSnmpController::class, 'update']);
        });
        Route::middleware(['permission:delete-routers'])->group(function () {
            Route::delete('olts/{id}', [OltSnmpController::class, 'destroy']);
        });
        Route::post('olts/{id}/test', [OltSnmpController::class, 'test'])->middleware('permission:manage-routers');
        Route::post('olts/{id}/interfaces/refresh', [OltSnmpController::class, 'refreshInterfaces'])->middleware('permission:manage-routers');
        Route::post('routers/{id}/threat-observations/{observation}/review', [RouterController::class, 'reviewThreatObservation'])->middleware('role:super_admin|admin');
        Route::middleware('role:super_admin|admin')->group(function () {
            // Guarded internal DNS branding. Discovery, planning, backup,
            // approval, apply, verification, and rollback are intentionally
            // separate; no other router configuration is part of this flow.
            Route::post('routers/dns-branding/scan-all', [RouterController::class, 'dnsBrandingScanAll']);
            Route::post('routers/{id}/dns-branding/discover', [RouterController::class, 'dnsBrandingDiscover']);
            Route::post('routers/{id}/dns-branding/preview', [RouterController::class, 'dnsBrandingPreview']);
            Route::post('routers/{id}/dns-branding/backup', [RouterController::class, 'dnsBrandingBackup']);
            Route::post('routers/{id}/dns-branding/test', [RouterController::class, 'dnsBrandingTest']);
            Route::post('routers/{id}/dns-branding/apply', [RouterController::class, 'dnsBrandingApply']);
            Route::post('routers/{id}/dns-branding/rollback', [RouterController::class, 'dnsBrandingRollback']);
            Route::post('routers/{id}/provisioning/discover', [RouterController::class, 'provisioningDiscover']);
            Route::post('routers/{id}/provisioning/preview', [RouterController::class, 'provisioningPreview']);
            Route::post('routers/{id}/provisioning/apply', [RouterController::class, 'provisioningApply']);
            Route::get('routers/{id}/qos/status', [RouterController::class, 'qosStatus']);
            Route::get('routers/{id}/qos/config', [RouterController::class, 'qosConfig']);
            Route::get('routers/{id}/qos/clients', [RouterController::class, 'qosClients']);
            Route::post('routers/{id}/qos/preview', [RouterController::class, 'qosPreview']);
            Route::post('routers/{id}/qos/safe/preview', [RouterController::class, 'qosSafePreview']);
            Route::post('routers/{id}/qos/safe/start-test', [RouterController::class, 'qosSafeStartTest']);
            Route::post('routers/{id}/qos/safe/apply', [RouterController::class, 'qosSafeApply']);
            Route::get('routers/{id}/qos/metrics', [RouterController::class, 'qosMetrics']);
            Route::post('routers/{id}/qos/test', [RouterController::class, 'qosTest']);
            Route::post('routers/{id}/qos/apply', [RouterController::class, 'qosApply']);
            Route::post('routers/{id}/qos/rollback', [RouterController::class, 'qosRollback']);
            Route::post('routers/{id}/qos/disable', [RouterController::class, 'qosDisable']);
        });
        Route::get('system/network-info', [RouterController::class, 'networkInfo'])->middleware('permission:view-routers');
        Route::post('routers/{id}/sync-dhcp', [RouterController::class, 'syncDhcpLeases'])->middleware('permission:sync-dhcp');
        Route::get('routers/{id}/unmatched-leases', [RouterController::class, 'getUnmatchedLeases'])->middleware('permission:view-dhcp');

        // Unregistered DHCP leases (converts leases into customers)
        Route::prefix('unregistered-leases')->group(function () {
            Route::post('sync-all',                 [UnregisteredLeaseController::class, 'syncAll'])->middleware('permission:sync-dhcp');
            Route::get('static-commented',          [UnregisteredLeaseController::class, 'staticCommented'])->middleware('permission:view-dhcp');
            Route::get('dynamic',                   [UnregisteredLeaseController::class, 'dynamic'])->middleware('permission:view-dhcp');
            Route::get('customer-link-candidates',  [UnregisteredLeaseController::class, 'customerLinkCandidates'])->middleware('permission:create-customers|manage-dhcp');
            Route::post('{id}/quick-register',      [UnregisteredLeaseController::class, 'quickRegister'])->middleware('permission:create-customers|manage-dhcp');
            Route::delete('{id}/inactive',          [UnregisteredLeaseController::class, 'destroyInactive'])->middleware('permission:manage-dhcp');
        });

        // AI Assistant (floating chat). Keep it available on every employee
        // dashboard, including Collector and Technician. Individual tools
        // still enforce their own read/write permissions, and the customer
        // role is intentionally excluded from this staff API.
        Route::prefix('ai')->middleware('role:super_admin|admin|cashier|office_admin|collector|technician|noc|accounting|viewer')->group(function () {
            Route::post('chat',                              [AiController::class, 'chat']);
            Route::get('conversations',                      [AiController::class, 'listConversations']);
            Route::get('conversations/{id}/messages',        [AiController::class, 'messages']);
            Route::delete('conversations/{id}',              [AiController::class, 'destroyConversation']);
        });

        // Facebook Page Messenger inbox. Office staff can review and reply;
        // connection setup, auto-replies, and opt-in marketing stay admin-only.
        Route::prefix('facebook-automation')->middleware('role:super_admin|admin|office_admin')->group(function () {
            Route::get('status', [FacebookAutomationController::class, 'status']);
            Route::get('conversations', [FacebookAutomationController::class, 'conversations']);
            Route::get('conversations/{conversation}/messages', [FacebookAutomationController::class, 'messages']);
            Route::post('conversations/{conversation}/reply', [FacebookAutomationController::class, 'reply']);
            Route::post('conversations/{conversation}/ai-draft', [FacebookAutomationController::class, 'aiDraft']);
            Route::patch('conversations/{conversation}', [FacebookAutomationController::class, 'updateConversation'])->middleware('role:super_admin|admin');

            Route::middleware('role:super_admin|admin')->group(function () {
                Route::get('connect-url', [FacebookAutomationController::class, 'connectUrl']);
                Route::get('page-candidates', [FacebookAutomationController::class, 'pageCandidates']);
                Route::post('connect-page', [FacebookAutomationController::class, 'connectPage']);
                Route::delete('connections/{connection}', [FacebookAutomationController::class, 'deactivateConnection']);
                Route::post('connections/{connection}/subscribe-webhook', [FacebookAutomationController::class, 'subscribeConnection']);
                Route::put('settings', [FacebookAutomationController::class, 'updateAutomationSettings']);
                Route::get('campaigns', [FacebookAutomationController::class, 'campaigns']);
                Route::post('campaigns', [FacebookAutomationController::class, 'createCampaign']);
                Route::post('campaigns/{campaign}/send', [FacebookAutomationController::class, 'sendCampaign']);
                Route::get('posts', [FacebookAutomationController::class, 'posts']);
                // Keep this outside posts/{post}; fixed endpoints must never
                // be interpreted as a Facebook post model identifier.
                Route::get('marketing-suggestions', [FacebookAutomationController::class, 'postSuggestions'])->middleware('throttle:6,1');
                Route::post('posts/generate', [FacebookAutomationController::class, 'generatePost']);
                Route::post('posts', [FacebookAutomationController::class, 'createPost']);
                Route::post('posts/image-upload', [FacebookAutomationController::class, 'uploadPostImage']);
                Route::post('posts/image-generate', [FacebookAutomationController::class, 'generatePostImage'])->middleware('throttle:2,1');
                Route::get('posts/{post}/image', [FacebookAutomationController::class, 'postImage']);
                Route::post('posts/{post}/retry', [FacebookAutomationController::class, 'retryPost']);
                Route::post('posts/{post}/publish', [FacebookAutomationController::class, 'publishPost']);
                Route::delete('posts/{post}', [FacebookAutomationController::class, 'destroyPost']);
            });
        });

        // General settings (super_admin or view-settings/edit-settings permissions)
        Route::get('settings',  [SettingsController::class, 'index'])->middleware('permission:view-settings');
        Route::put('settings',  [SettingsController::class, 'update'])->middleware('permission:edit-settings');
        Route::post('settings/company-logo', [SettingsController::class, 'uploadCompanyLogo'])->middleware('permission:edit-settings');
        Route::delete('settings/company-logo', [SettingsController::class, 'removeCompanyLogo'])->middleware('permission:edit-settings');

        // Scheduled Automations (view logs = view-settings, manual trigger = super_admin only)
        Route::prefix('automation')->group(function () {
            Route::get('jobs',      [AutomationController::class, 'jobs'])->middleware('permission:view-settings');
            Route::get('logs',      [AutomationController::class, 'index'])->middleware('permission:view-settings');
            Route::post('run/{job}',[AutomationController::class, 'run'])->middleware('role:super_admin');
        });
        
        // Service Plans routes (require permission)
        Route::get('service-plan-options', [ServicePlanController::class, 'options'])->middleware('permission:view-service-plans');
        Route::apiResource('service-plans', ServicePlanController::class)->only(['index', 'show'])->middleware('permission:view-service-plans');
        Route::apiResource('service-plans', ServicePlanController::class)->only(['store'])->middleware('permission:create-service-plans');
        Route::apiResource('service-plans', ServicePlanController::class)->only(['update'])->middleware('permission:edit-service-plans');
        Route::apiResource('service-plans', ServicePlanController::class)->only(['destroy'])->middleware('permission:delete-service-plans');
        
        // Invoice routes (require permission)
        Route::middleware(['permission:view-invoices'])->group(function () {
            Route::get('invoices', [InvoiceController::class, 'index']);
            Route::get('invoices-statistics', [InvoiceController::class, 'statistics']);
            Route::get('invoices-open-print', [InvoiceController::class, 'openForPrint']);
            Route::get('invoices/{id}', [InvoiceController::class, 'show']);
        });
        Route::get('invoices/{id}/pdf', [InvoiceController::class, 'downloadPdf'])->middleware('permission:download-invoices');
        Route::post('invoices', [InvoiceController::class, 'store'])->middleware('permission:create-invoices');
        Route::post('invoices/generate-recurring', [InvoiceController::class, 'generateRecurring'])->middleware('permission:create-invoices');
        Route::put('invoices/{id}', [InvoiceController::class, 'update'])->middleware('permission:edit-invoices');
        Route::post('invoices/{id}/mark-sent', [InvoiceController::class, 'markAsSent'])->middleware('permission:edit-invoices');
        Route::delete('invoices/{id}', [InvoiceController::class, 'destroy'])->middleware('permission:delete-invoices');
        Route::post('invoices/{id}/payments', [InvoiceController::class, 'recordPayment'])->middleware('permission:create-payments');
        Route::middleware('role:super_admin|admin|office_admin')->prefix('other-services')->group(function () {
            Route::get('statements', [OtherServiceInvoiceController::class, 'index']);
            Route::post('statements', [OtherServiceInvoiceController::class, 'store']);
            Route::post('statements/{id}/payments', [OtherServiceInvoiceController::class, 'recordPayment']);
            Route::post('statements/{id}/resend', [OtherServiceInvoiceController::class, 'resend']);
            Route::post('statements/{id}/liquidate-cash', [OtherServiceInvoiceController::class, 'liquidateCash']);
        });
        
        // Payment routes (require permission)
        Route::middleware(['permission:view-payments'])->group(function () {
            Route::get('payments', [PaymentController::class, 'index']);
            Route::get('payments-statistics', [PaymentController::class, 'statistics']);
        Route::get('payments/{id}', [PaymentController::class, 'show']);
        Route::post('payments/{id}/refund', [PaymentController::class, 'refund'])->middleware('role:super_admin');
        });
        Route::post('payments/advance', [PaymentController::class, 'recordAdvance'])->middleware('permission:create-payments');
        Route::post('payments/advance/qr-ph', [PaymentController::class, 'startAdvanceQrPh'])->middleware('permission:create-payments');
        Route::post('payments/advance/qr-ph/{checkoutId}/attach', [PaymentController::class, 'attachAdvanceQrPh'])->middleware('permission:create-payments');
        Route::post('payments/advance/qr-ph/{checkoutId}/reconcile', [PaymentController::class, 'reconcileAdvanceQrPh'])->middleware('permission:create-payments');
        // Collector workspace: only due invoices and collection/remittance actions.
        Route::middleware(['role:collector'])->prefix('collector')->group(function () {
            Route::get('dashboard', [RemittanceController::class, 'collectorDashboard']);
            Route::get('smart-dashboard', [CollectionPlannerController::class, 'dashboard']);
            Route::post('plans/generate', [CollectionPlannerController::class, 'generate']);
            Route::post('plans/stops/{stopId}/arrive', [CollectionPlannerController::class, 'arrive']);
            Route::post('plans/stops/{stopId}/skip', [CollectionPlannerController::class, 'skip']);
            Route::post('plans/stops/{stopId}/defer-location-update', [CollectionPlannerController::class, 'deferLocationUpdate']);
            Route::post('plans/stops/{stopId}/registration-evidence', [CollectionPlannerController::class, 'captureRegistrationEvidence']);
            Route::post('plans/invoices/{id}/collect', [RemittanceController::class, 'collectFromSmartPlanner']);
            Route::post('plans/invoices/{id}/gcash-checkout', [RemittanceController::class, 'startSmartPlannerGcashCheckout']);
            Route::post('plans/invoices/{id}/qr-ph', [RemittanceController::class, 'startSmartPlannerQrPhPayment']);
            Route::get('registration-evidence/{evidenceId}/photo', [CollectionPlannerController::class, 'registrationEvidencePhoto']);
            Route::post('visits/{visitId}/complete', [CollectionPlannerController::class, 'complete']);
            Route::get('visits/{visitId}/photo', [CollectionPlannerController::class, 'visitPhoto']);
            Route::get('locations', [RemittanceController::class, 'collectorLocations']);
            Route::get('clients', [RemittanceController::class, 'collectorClients']);
            Route::post('clients/{id}/mac-evidence', [RemittanceController::class, 'submitMacEvidence']);
            Route::put('clients/{id}/location', [RemittanceController::class, 'updateCollectorLocation'])->middleware('fresh.field.location');
            Route::post('clients/{id}/plan-change-request', [RemittanceController::class, 'requestCollectorPlanChange']);
            Route::post('clients/{id}/early-invoice', [RemittanceController::class, 'createCollectorEarlyInvoice']);
            // Ordinary invoice collection must remain available for address-only
            // clients. Smart Planner captures arrival/proof through its own
            // visit endpoints and retains those separate location safeguards.
            Route::post('invoices/{id}/collect', [RemittanceController::class, 'collect']);
            Route::post('invoices/{id}/gcash-checkout', [RemittanceController::class, 'startGcashCheckout']);
            Route::post('invoices/{id}/gcash-checkouts/{checkoutId}/reconcile', [RemittanceController::class, 'reconcileGcashCheckout']);
            Route::post('invoices/{id}/qr-ph', [RemittanceController::class, 'startQrPhPayment']);
            Route::post('invoices/{id}/qr-ph/{checkoutId}/attach', [RemittanceController::class, 'attachQrPhPayment']);
            Route::post('invoices/{id}/qr-ph/{checkoutId}/reconcile', [RemittanceController::class, 'reconcileQrPhPayment']);
            Route::post('remittances', [RemittanceController::class, 'submit']);
        });
        Route::middleware(['role:super_admin|admin|office_admin'])->prefix('collection-monitoring')->group(function () {
            Route::get('/', [CollectionPlannerController::class, 'adminIndex']);
            Route::post('assignments', [CollectionPlannerController::class, 'assign']);
            Route::post('territories', [CollectionPlannerController::class, 'storeTerritory']);
            Route::put('collectors/{collectorId}/daily-client-quota', [CollectionPlannerController::class, 'updateCollectorQuota']);
            Route::put('territories/{territoryId}', [CollectionPlannerController::class, 'updateTerritory']);
            Route::put('customers/{customerId}/preferences', [CollectionPlannerController::class, 'updatePreference']);
            Route::put('settings', [CollectionPlannerController::class, 'updateSettings']);
            Route::get('visits/{visitId}/photo', [CollectionPlannerController::class, 'visitPhoto']);
            Route::get('registration-evidence/{evidenceId}/photo', [CollectionPlannerController::class, 'registrationEvidencePhoto']);
            Route::put('registration-evidence/{evidenceId}/review', [CollectionPlannerController::class, 'reviewRegistrationEvidence']);
            Route::put('registration-evidence/{evidenceId}/return', [CollectionPlannerController::class, 'returnRegistrationEvidence']);
        });
        // Office staff verify what a collector declares against cash, bank, or GCash received.
        Route::middleware(['role:super_admin|admin|cashier|office_admin'])->prefix('remittances')->group(function () {
            Route::get('/', [RemittanceController::class, 'index']);
            Route::post('{id}/liquidate', [RemittanceController::class, 'liquidate']);
            Route::post('{id}/receive', [RemittanceController::class, 'receive']);
            Route::delete('{id}', [RemittanceController::class, 'cancelWrongSubmission'])->middleware('role:super_admin');
        });
        Route::get('financial-entries', [FinancialEntryController::class, 'index'])->middleware('permission:view-payments');
        Route::get('money-flow-logs', [MoneyFlowLogController::class, 'index'])->middleware('permission:view-payments');
        Route::post('payment-transfers', [PaymentTransferController::class, 'store'])->middleware('role:super_admin|admin|office_admin');
        Route::post('financial-entries/cash-count', [FinancialEntryController::class, 'storeCashCount'])->middleware('permission:create-payments');
        Route::get('transaction-definitions', [FinancialEntryController::class, 'definitions'])->middleware('permission:view-payments');
        Route::get('financial-entries/cash-advance-employees', [FinancialEntryController::class, 'cashAdvanceEmployees'])->middleware('permission:view-payments');
        Route::post('financial-entries', [FinancialEntryController::class, 'store'])->middleware('permission:create-payments');
        Route::post('financial-entries/cash-top-up', [FinancialEntryController::class, 'cashTopUp'])->middleware('role:super_admin');
        Route::post('transaction-definitions', [FinancialEntryController::class, 'createDefinition'])->middleware('permission:edit-settings');
        Route::delete('transaction-definitions/{transactionDefinition}', [FinancialEntryController::class, 'deactivateDefinition'])->middleware('permission:edit-settings');

        // Read-only operational finance monitoring. Sidebar visibility is not
        // relied on for access control; the endpoint is role-gated as well.
        Route::get('financial-monitoring', [FinancialMonitoringController::class, 'index'])
            ->middleware('role:super_admin|admin|cashier|accounting');
        Route::get('financial-monitoring/report', [FinancialMonitoringController::class, 'report'])
            ->middleware('role:super_admin|admin|cashier|accounting');
        Route::post('financial-monitoring/paymongo-outflows/{id}/complete-internal-transfer', [FinancialMonitoringController::class, 'completePaymongoInternalTransfer'])
            ->middleware('role:super_admin|admin|cashier|accounting');
        Route::post('financial-monitoring/paymongo-outflows/{id}/classify', [FinancialMonitoringController::class, 'classifyPaymongoOutflow'])
            ->middleware('role:super_admin|admin|cashier|accounting');
        Route::post('financial-monitoring/archived-customers/{id}/restore', [FinancialMonitoringController::class, 'restoreArchivedCustomer'])
            ->middleware('role:super_admin');

        Route::middleware('role:super_admin|admin|office_admin')->prefix('sms-advisories')->group(function () {
            Route::get('/', [SmsAdvisoryController::class, 'index']);
            Route::get('options', [SmsAdvisoryController::class, 'options']);
            Route::post('compose', [SmsAdvisoryController::class, 'compose'])->middleware('throttle:6,1');
            Route::post('preview', [SmsAdvisoryController::class, 'preview'])->middleware('throttle:20,1');
            Route::post('send', [SmsAdvisoryController::class, 'send'])->middleware('throttle:3,10');
            Route::post('{campaign}/force-dispatch', [SmsAdvisoryController::class, 'forceDispatch'])->middleware('throttle:3,10');
        });

        // Operations Map reads saved GPS points and the latest stored DHCP
        // lease state only. Asset writes are geographic field references and
        // never alter MikroTik, OLT, DHCP, queues, or billing.
        Route::get('operations-map', [OperationsMapController::class, 'index'])
            ->middleware('role:super_admin|admin|office_admin|technician|collector|noc');
        Route::put('operations-map/my-live-location', [OperationsMapController::class, 'updateMyLocation'])
            ->middleware(['role:collector|technician', 'throttle:30,1']);
        Route::middleware('role:super_admin|admin|technician|noc')->group(function () {
            Route::post('operations-map/assets', [OperationsMapController::class, 'store']);
            Route::put('operations-map/assets/{operationsMapAsset}', [OperationsMapController::class, 'update']);
            Route::delete('operations-map/assets/{operationsMapAsset}', [OperationsMapController::class, 'destroy']);
        });
        
        // Ticket routes (require permission)
        Route::middleware(['permission:view-tickets'])->group(function () {
            Route::get('tickets', [TicketController::class, 'index']);
            Route::get('tickets-statistics', [TicketController::class, 'statistics']);
            Route::get('tickets/{id}', [TicketController::class, 'show']);
        });
        Route::post('tickets/{id}/seen', [TicketController::class, 'markSeen'])->middleware('role:technician');
        Route::post('tickets', [TicketController::class, 'store'])->middleware('permission:create-tickets');
        Route::put('tickets/{id}', [TicketController::class, 'update'])->middleware('permission:edit-tickets');
        Route::delete('tickets/{id}', [TicketController::class, 'destroy'])->middleware('permission:delete-tickets');
        Route::post('tickets/{id}/assign', [TicketController::class, 'assign'])->middleware('permission:assign-tickets');
        Route::post('tickets/{id}/claim-installation', [TicketController::class, 'claimInstallation'])->middleware('role:technician');
        Route::post('tickets/{id}/claim-referral-installation', [TicketController::class, 'claimReferralInstallation'])->middleware('role:technician');
        Route::post('tickets/{id}/submit-installation', [TicketController::class, 'submitInstallation'])->middleware(['role:technician', 'fresh.field.location']);
        Route::post('tickets/{id}/repair/mark-in', [TicketController::class, 'markRepairIn'])->middleware(['role:technician', 'fresh.field.location']);
        Route::post('tickets/{id}/repair/resolve', [TicketController::class, 'resolveRepair'])->middleware(['role:technician', 'fresh.field.location']);
        Route::post('tickets/{id}/repair/close', [TicketController::class, 'closeRepair'])->middleware(['role:technician', 'fresh.field.location']);
        Route::post('tickets/{id}/installation/correct-mac', [TicketController::class, 'correctInstallationMac'])->middleware('role:super_admin|admin');
        Route::post('tickets/{id}/installation/approve', [TicketController::class, 'approveInstallation'])->middleware('role:super_admin|admin');
        Route::post('tickets/{id}/installation/return', [TicketController::class, 'returnInstallation'])->middleware('role:super_admin|admin');
        Route::post('tickets/{id}/comments', [TicketController::class, 'addComment'])->middleware('permission:edit-tickets');
        Route::patch('tickets/{id}/status', [TicketController::class, 'updateStatus'])->middleware('permission:edit-tickets|close-tickets');
        Route::post('customer-referrals/{referral}/cash-payout', [CustomerReferralRewardController::class, 'payCash'])
            ->middleware('role:super_admin|admin|cashier|office_admin');
        
        // Report routes (require permission)
        Route::middleware(['permission:view-reports'])->group(function () {
            Route::get('reports/activity', [ReportController::class, 'activityLog']);
            Route::get('reports/logs', [ReportController::class, 'operationsLog']);
            Route::get('reports/revenue', [ReportController::class, 'revenue']);
            Route::get('reports/customer-growth', [ReportController::class, 'customerGrowth']);
            Route::get('reports/payment-methods', [ReportController::class, 'paymentMethods']);
            Route::get('reports/service-plans', [ReportController::class, 'servicePlanPopularity']);
            Route::get('reports/tickets', [ReportController::class, 'ticketsOverview']);
        });
        
        // Legacy HSGQ API routes remain for compatibility. The Network Devices
        // UI uses the OLT SNMP routes above and no longer embeds cloud login.
        Route::middleware(['permission:view-routers'])->group(function () {
            Route::get('hsgq-olt', [HsgqOltController::class, 'index']);
            Route::get('hsgq-olt/{oltId}/onts', [HsgqOltController::class, 'getOnts']);
            Route::get('hsgq-olt/{oltId}/onts/{ontId}/statistics', [HsgqOltController::class, 'getOntStatistics']);
        });
        Route::middleware(['permission:manage-routers'])->group(function () {
            Route::post('hsgq-olt/{oltId}/discover', [HsgqOltController::class, 'discoverOnts']);
            Route::post('hsgq-olt/{oltId}/onts/{ontId}/authorize', [HsgqOltController::class, 'authorizeOnt']);
            Route::post('hsgq-olt/{oltId}/onts/{ontId}/reboot', [HsgqOltController::class, 'rebootOnt']);
        });
    });

    // Customer Portal Routes (separate auth)
    Route::prefix('customer-portal')->group(function () {
        // Public customer login + self-signup
        Route::post('login',  [CustomerPortalController::class, 'login'])->middleware('throttle:5,1');
        Route::post('signup', [CustomerPortalController::class, 'signup'])->middleware('throttle:3,1');
        Route::get('payment-reminder/{customerId}', [CustomerPortalController::class, 'paymentReminder']);
        Route::post('payment-reminder/resolve', [CustomerPortalController::class, 'resolvePaymentReminder']);
        Route::post('paymongo/webhook', [CustomerPortalController::class, 'paymongoWebhook']);
        // Public list of active plans (for the signup page dropdown)
        Route::get('service-plans', [ServicePlanController::class, 'publicIndex']);
        Route::get('branding', [SettingsController::class, 'publicBranding']);
        Route::get('manifest.webmanifest', [SettingsController::class, 'publicManifest']);

        // Email payment links are HMAC-signed, invoice-scoped and intentionally
        // expose no customer dashboard or reusable portal session.
Route::prefix('pay/{token}')->middleware('throttle:30,1')->group(function () {
            Route::get('/', [PublicInvoicePaymentController::class, 'show']);
            Route::post('gcash', [PublicInvoicePaymentController::class, 'gcash']);
            Route::post('gcash/reconcile', [PublicInvoicePaymentController::class, 'reconcileGcash']);
            Route::post('qr-ph', [PublicInvoicePaymentController::class, 'qrPh']);
            Route::post('qr-ph/{checkoutId}/attach', [PublicInvoicePaymentController::class, 'attach']);
            Route::post('qr-ph/{checkoutId}/reconcile', [PublicInvoicePaymentController::class, 'reconcileQrPh']);
            Route::post('online-banking', [PublicInvoicePaymentController::class, 'directOnlineBanking']);
            Route::post('online-banking/{checkoutId}/reconcile', [PublicInvoicePaymentController::class, 'reconcileDirectOnlineBanking']);
        });

        // Protected customer routes
        Route::middleware('api')->group(function () {
            Route::get('dashboard', [CustomerPortalController::class, 'dashboard']);
            Route::post('assistant/chat', [CustomerAssistantController::class, 'chat'])->middleware('throttle:30,1');
            Route::post('assistant/contact', [CustomerAssistantController::class, 'updateContact'])->middleware('throttle:5,1');
            Route::post('assistant/plan-request', [CustomerAssistantController::class, 'requestPlan'])->middleware('throttle:5,1');
            Route::get('referrals', [CustomerPortalController::class, 'referrals']);
            Route::post('referrals', [CustomerPortalController::class, 'submitReferral'])->middleware('throttle:5,1');
            Route::post('referrals/{id}/reward-choice', [CustomerPortalController::class, 'chooseReferralReward'])->middleware('throttle:5,1');
            Route::get('invoices', [CustomerPortalController::class, 'invoices']);
            Route::get('invoices/{id}', [CustomerPortalController::class, 'invoice']);
            Route::get('payments', [CustomerPortalController::class, 'payments']);
            Route::post('invoices/{id}/gcash-checkout', [CustomerPortalController::class, 'startGcashCheckout']);
            Route::post('gcash-checkouts/{id}/reconcile', [CustomerPortalController::class, 'reconcileGcashCheckout']);
            Route::post('gcash-checkouts/reconcile-latest', [CustomerPortalController::class, 'reconcileLatestGcashCheckout']);
            Route::post('invoices/{id}/qr-ph', [CustomerPortalController::class, 'startQrPhPayment']);
            Route::post('qr-ph/{id}/attach', [CustomerPortalController::class, 'attachQrPhPayment']);
            Route::post('qr-ph/{id}/reconcile', [CustomerPortalController::class, 'reconcileQrPhPayment']);
            Route::put('profile', [CustomerPortalController::class, 'updateProfile']);
            Route::post('location-capture/start', [CustomerPortalController::class, 'startLocationCapture'])->middleware('throttle:customer-location');
            Route::post('location-capture/capture', [CustomerPortalController::class, 'captureLocation'])->middleware('throttle:customer-location');
            Route::post('location-capture/confirm', [CustomerPortalController::class, 'confirmLocationCapture'])->middleware('throttle:customer-location');
            Route::get('profile-change-requests', [CustomerPortalController::class, 'profileChangeRequests']);
            Route::post('profile-change-requests', [CustomerPortalController::class, 'submitProfileChangeRequest']);
            Route::put('password', [CustomerPortalController::class, 'changePassword']);
            Route::get('push-notifications/status', [CustomerPortalController::class, 'pushNotificationStatus']);
            Route::post('push-notifications/subscribe', [CustomerPortalController::class, 'subscribePushNotifications'])->middleware('throttle:6,1');
            Route::delete('push-notifications/subscribe', [CustomerPortalController::class, 'unsubscribePushNotifications'])->middleware('throttle:6,1');
            Route::post('push-notifications/{notificationId}/clicked', [CustomerPortalController::class, 'markPushNotificationClicked'])->middleware('throttle:30,1');
            Route::post('troubleshooting/sessions', [CustomerTroubleshootingController::class, 'start'])->middleware('throttle:10,1');
            Route::post('troubleshooting/sessions/{id}/messages', [CustomerTroubleshootingController::class, 'message'])->middleware('throttle:30,1');
            Route::post('troubleshooting/sessions/{id}/escalate', [CustomerTroubleshootingController::class, 'escalate'])->middleware('throttle:5,1');
        });
    });
});

// Public, statement-scoped other-services payment links use the same /api/v1
// namespace as the rest of the SPA API. No customer login is required.
Route::prefix('v1')->group(function (): void {
    Route::get('public/other-services/{id}', [PublicOtherServiceController::class, 'show'])->middleware('throttle:30,1');
    Route::post('public/other-services/{id}/qr-ph', [PublicOtherServiceController::class, 'qrPh'])->middleware('throttle:10,1');
    Route::post('public/other-services/{id}/qr-ph/{checkoutId}/reconcile', [PublicOtherServiceController::class, 'reconcileQrPh'])->middleware('throttle:30,1');
});
