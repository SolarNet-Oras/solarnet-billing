<?php

namespace App\Http\Controllers\Api\V1;

use App\Http\Controllers\Controller;
use App\Models\Customer;
use App\Models\AutomationLog;
use App\Models\DhcpLease;
use App\Models\Invoice;
use App\Models\Payment;
use App\Models\Router;
use App\Models\ServicePlan;
use App\Models\Ticket;
use App\Models\TicketView;
use App\Models\User;
use App\Services\MikrotikService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Cache;

class DashboardController extends Controller
{
    /** Technicians can reference all client locations; only their tickets are assigned work. */
    public function technicianWorkspace(Request $request): JsonResponse
    {
        $technicianId = $request->user()->id;
        $clients = Customer::query()
            ->whereNotNull('gps_coordinates')
            ->orderBy('full_name')
            ->get(['id', 'account_number', 'full_name', 'address', 'status', 'gps_coordinates']);
        $tickets = Ticket::with([
            'customer:id,account_number,full_name,address,notes,gps_coordinates,service_plan_id',
            'customer.servicePlan:id,name,download_speed,upload_speed,price',
            'referral:id,referrer_customer_id,prospect_name,phone,email,address,status,reward_choice,reward_amount',
            'referral.referrer:id,full_name,account_number',
            'assignedTechnician:id,name,email,profile_photo_path',
            'views.user:id,name,profile_photo_path',
            'histories.user:id,name,email',
        ])
            ->where(function ($query) use ($technicianId) {
                $query->where('assigned_to', $technicianId)
                    ->orWhere(function ($available) {
                        $available->whereNull('assigned_to')
                            ->whereIn('workflow_status', ['unclaimed', 'open'])
                            ->where(function ($visibleWork) {
                                $visibleWork->whereIn('ticket_type', ['installation', 'repair'])
                                    ->orWhereNotNull('referral_id');
                            });
                    });
            })
            ->latest('updated_at')
            ->get([
                'id', 'ticket_number', 'customer_id', 'referral_id', 'assigned_to', 'subject', 'description',
                'status', 'priority', 'category', 'ticket_type', 'workflow_status',
                'claimed_at', 'started_at', 'resolution_notes', 'repair_details',
                'installation_mac', 'installation_notes', 'submitted_for_approval_at',
                'approved_at', 'return_reason', 'returned_at', 'registered_at',
                'resolved_at', 'closed_at', 'created_at', 'updated_at',
            ]);
        $tickets->each(function (Ticket $ticket): void {
            // Keep signup notes available as a stable top-level field for field clients.
            $ticket->setAttribute('client_notes', $ticket->customer?->notes);
        });
        $seenTicketIds = TicketView::query()
            ->where('user_id', $technicianId)
            ->whereIn('ticket_id', $tickets->pluck('id'))
            ->pluck('ticket_id')
            ->all();
        $tickets->each(function (Ticket $ticket) use ($seenTicketIds): void {
            $ticket->setAttribute('seen_by_current_user', in_array($ticket->id, $seenTicketIds, true));
            $ticket->setAttribute('seen_by', $ticket->views
                ->sortByDesc('seen_at')
                ->map(fn (TicketView $view): array => [
                    'id' => $view->user?->id,
                    'name' => $view->user?->name,
                    'profile_photo_url' => $view->user?->profile_photo_url,
                    'seen_at' => $view->seen_at?->toIso8601String(),
                ])
                ->filter(fn (array $viewer): bool => filled($viewer['id']))
                ->values()
                ->all());
        });

        $servicePlans = ServicePlan::query()
            ->where('is_active', true)
            ->whereRaw("LOWER(name) NOT LIKE '%company owned%'")
            ->orderBy('price')
            ->get(['id', 'name', 'download_speed', 'upload_speed', 'price']);

        $pendingRegistrations = Customer::query()
            ->where('status', 'pending')
            ->whereIn('mac_binding_status', ['waiting_for_match', 'waiting_for_ip_match'])
            ->with('servicePlan:id,name,download_speed,upload_speed,price')
            ->latest('created_at')
            ->get([
                'id', 'account_number', 'full_name', 'address', 'contact_number',
                'email', 'mac_address', 'ip_address', 'installation_date', 'service_plan_id',
                'mac_binding_status', 'created_at',
            ]);

        return response()->json([
            'clients' => $clients,
            'tickets' => $tickets,
            'service_plans' => $servicePlans,
            'pending_registrations' => $pendingRegistrations,
        ]);
    }

    /**
     * Record that the technician opened the My Tickets workspace.
     *
     * The dashboard lists both tickets assigned to the technician and work
     * that is still available to claim. Marking the whole active list here
     * keeps the card click as the audit event and lets administrators see the
     * technician's profile in the ticket's Seen by history without requiring
     * a separate request for every row.
     */
    public function markTechnicianTicketsSeen(Request $request): JsonResponse
    {
        $technicianId = $request->user()->id;
        $now = now();
        $tickets = Ticket::query()
            ->where(function ($query) use ($technicianId): void {
                $query->where('assigned_to', $technicianId)
                    ->orWhere(function ($available): void {
                        $available->whereNull('assigned_to')
                            ->whereIn('workflow_status', ['unclaimed', 'open'])
                            ->where(function ($visibleWork): void {
                                $visibleWork->whereIn('ticket_type', ['installation', 'repair'])
                                    ->orWhereNotNull('referral_id');
                            });
                    });
            })
            ->whereNotIn('workflow_status', ['closed', 'registered'])
            ->get(['id']);

        foreach ($tickets as $ticket) {
            TicketView::updateOrCreate(
                ['ticket_id' => $ticket->id, 'user_id' => $technicianId],
                ['seen_at' => $now],
            );
        }

        return response()->json([
            'message' => 'Technician ticket workspace marked as seen.',
            'count' => $tickets->count(),
            'seen_at' => $now->toIso8601String(),
        ]);
    }

    public function technicianMonitor(Request $request): JsonResponse
    {
        return response()->json(['data' => $this->registeredCustomerMonitor(), 'refreshed_at' => now()->toIso8601String()])
            ->header('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    }
    /**
     * Get dashboard metrics — all values come from real DB queries.
     */
    public function metrics(Request $request): JsonResponse
    {
        $manilaNow   = Carbon::now('Asia/Manila');
        $today       = $manilaNow->copy()->startOfDay();
        $monthStart  = $manilaNow->copy()->startOfMonth();
        $monthEnd    = $manilaNow->copy()->endOfMonth();
        $prevMonth   = $manilaNow->copy()->subMonthNoOverflow();
        $prevMonthS  = $prevMonth->copy()->startOfMonth();
        $prevMonthE  = $prevMonth->copy()->endOfMonth();

        // ---- Subscribers ----
        $subscriberTotals = Customer::query()->selectRaw(
            'COUNT(*) AS total_count,
             SUM(CASE WHEN status = ? THEN 1 ELSE 0 END) AS active_count,
             SUM(CASE WHEN status = ? THEN 1 ELSE 0 END) AS suspended_count,
             SUM(CASE WHEN status = ? THEN 1 ELSE 0 END) AS expired_count,
             SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS current_month_count,
             SUM(CASE WHEN created_at BETWEEN ? AND ? THEN 1 ELSE 0 END) AS previous_month_count',
            ['active', 'suspended', 'expired', $monthStart, $prevMonthS, $prevMonthE]
        )->first();
        // Disconnected customers remain in history, but are excluded from the
        // operational client count shown on the dashboard.
        $totalSubs = (int) (($subscriberTotals->active_count ?? 0) + ($subscriberTotals->suspended_count ?? 0));
        $activeSubs = (int) ($subscriberTotals->active_count ?? 0);
        $suspended = (int) ($subscriberTotals->suspended_count ?? 0);
        $expiredSubs = (int) ($subscriberTotals->expired_count ?? 0);

        // Growth vs previous month
        $subsThisMonth = (int) ($subscriberTotals->current_month_count ?? 0);
        $subsLastMonth = (int) ($subscriberTotals->previous_month_count ?? 0);
        $subsChangePct = $this->percentChange($subsLastMonth, $subsThisMonth);

        // ---- Revenue (from Payments) ----
        $todayRevenue   = (float) Payment::whereDate('payment_date', $today)->sum('amount');
        $monthRevenue   = (float) Payment::where('payment_date', '>=', $monthStart)->sum('amount');
        $prevMonthRev   = (float) Payment::whereBetween('payment_date', [$prevMonthS, $prevMonthE])->sum('amount');
        $revChangePct   = $this->percentChange($prevMonthRev, $monthRevenue);

        // ---- Invoices ----
        // Billing cards describe this Manila calendar month only. Customer
        // population and service-status cards above remain all-time/current.
        $invoiceTotals = Invoice::query()
            ->whereHas('customer', fn ($query) => $query->where('status', '!=', 'expired'))
            ->whereBetween('issue_date', [$monthStart->toDateString(), $monthEnd->toDateString()])
            ->selectRaw(
            'SUM(CASE WHEN status IN (?, ?) AND balance > 0 THEN 1 ELSE 0 END) AS pending_count,
             SUM(CASE WHEN due_date <= ? AND balance > 0 AND status IN (?, ?, ?) THEN 1 ELSE 0 END) AS overdue_count,
             SUM(CASE WHEN status = ? THEN 1 ELSE 0 END) AS paid_count,
             SUM(CASE WHEN status = ? THEN 1 ELSE 0 END) AS partial_count,
             SUM(CASE WHEN status IN (?, ?) AND balance > 0 THEN 1 ELSE 0 END) AS unpaid_count,
             SUM(CASE WHEN status NOT IN (?, ?) THEN total ELSE 0 END) AS billed_total,
             SUM(CASE WHEN status NOT IN (?, ?) THEN paid_amount ELSE 0 END) AS paid_total,
             SUM(CASE WHEN status = ? THEN paid_amount ELSE 0 END) AS partial_paid_total,
             SUM(CASE WHEN status NOT IN (?, ?) AND balance > 0 THEN balance ELSE 0 END) AS collectible_total',
            ['sent', 'partial', $today, 'sent', 'partial', 'overdue', 'paid', 'partial', 'sent', 'overdue', 'draft', 'cancelled', 'draft', 'cancelled', 'partial', 'draft', 'cancelled']
        )->first();
        $pendingPayments = (int) ($invoiceTotals->pending_count ?? 0);
        $overdueInvoices = (int) ($invoiceTotals->overdue_count ?? 0);
        $paidInvoices = (int) ($invoiceTotals->paid_count ?? 0);
        $partialInvoices = (int) ($invoiceTotals->partial_count ?? 0);
        $unpaidInvoices = (int) ($invoiceTotals->unpaid_count ?? 0);
        $totalBilled = (float) ($invoiceTotals->billed_total ?? 0);
        $totalPaid = (float) ($invoiceTotals->paid_total ?? 0);
        $partialPaid = (float) ($invoiceTotals->partial_paid_total ?? 0);
        $collectible = (float) ($invoiceTotals->collectible_total ?? 0);
        // Keep disconnected balances visible for review, but do not mix them
        // into the normal operating collectible total. The previous-month
        // comparison follows the same rule so it never treats disconnected
        // accounts as active collection work.
        $disconnectedCollectible = (float) Invoice::query()
            ->whereHas('customer', fn ($query) => $query->where('status', 'expired'))
            ->whereBetween('issue_date', [$monthStart->toDateString(), $monthEnd->toDateString()])
            ->whereNotIn('status', ['draft', 'cancelled'])
            ->where('balance', '>', 0)
            ->sum('balance');
        $previousCollectible = (float) Invoice::query()
            ->whereHas('customer', fn ($query) => $query->where('status', '!=', 'expired'))
            ->whereBetween('issue_date', [$prevMonthS->toDateString(), $prevMonthE->toDateString()])
            ->whereNotIn('status', ['draft', 'cancelled'])
            ->where('balance', '>', 0)
            ->sum('balance');
        // The overall operating view intentionally spans every completed
        // billing period through today. Disconnected customers are kept in
        // their own historical balance card and never inflate active
        // collection work. The all-period rate is collected / (collected +
        // collectible), matching the collection-rate definition used by the
        // dashboard cards rather than the current-month billed ratio.
        $overallInvoiceTotals = Invoice::query()
            ->whereHas('customer', fn ($query) => $query->where('status', '!=', 'expired'))
            ->whereDate('issue_date', '<=', $today->toDateString())
            ->whereNotIn('status', ['draft', 'cancelled'])
            ->selectRaw(
                'COALESCE(SUM(paid_amount), 0) AS paid_total,
                 COALESCE(SUM(CASE WHEN balance > 0 THEN balance ELSE 0 END), 0) AS collectible_total'
            )
            ->first();
        $overallPaid = (float) ($overallInvoiceTotals->paid_total ?? 0);
        $overallCollectible = (float) ($overallInvoiceTotals->collectible_total ?? 0);
        $overallCollectionBase = $overallPaid + $overallCollectible;
        $overallCollectionRate = $overallCollectionBase > 0
            ? round(($overallPaid / $overallCollectionBase) * 100, 1)
            : 0.0;
        $collectionRate  = $totalBilled > 0 ? round(($totalPaid / $totalBilled) * 100, 1) : 0.0;
        $collectorContribution = $totalPaid > 0
            ? round(((float) Payment::where('collector_id', optional($request->user())->id)
                ->where('payment_date', '>=', $monthStart)->sum('amount') / $totalPaid) * 100, 1)
            : 0.0;

        // ---- Tickets ----
        $ticketTotals = Ticket::query()->selectRaw(
            'SUM(CASE WHEN status = ? THEN 1 ELSE 0 END) AS open_count,
             SUM(CASE WHEN status = ? THEN 1 ELSE 0 END) AS pending_count,
             SUM(CASE WHEN DATE(resolved_at) = ? THEN 1 ELSE 0 END) AS resolved_today_count',
            ['open', 'pending', $today->toDateString()]
        )->first();
        $openTickets = (int) ($ticketTotals->open_count ?? 0);
        $pendingTickets = (int) ($ticketTotals->pending_count ?? 0);
        $resolvedToday = (int) ($ticketTotals->resolved_today_count ?? 0);

        // ---- Routers ----
        $routerTotals = Router::query()->selectRaw(
            'COUNT(*) AS total_count,
             SUM(CASE WHEN connection_status = ? THEN 1 ELSE 0 END) AS online_count,
             SUM(CASE WHEN connection_status = ? THEN 1 ELSE 0 END) AS offline_count,
             SUM(CASE WHEN connection_status = ? THEN 1 ELSE 0 END) AS error_count',
            ['online', 'offline', 'error']
        )->first();
        $routerOnline = (int) ($routerTotals->online_count ?? 0);
        $routerOffline = (int) ($routerTotals->offline_count ?? 0);
        $routerError = (int) ($routerTotals->error_count ?? 0);
        $routerTotal = (int) ($routerTotals->total_count ?? 0);

        // ---- Users / connectivity ----
        $usersOnline = User::whereNotNull('last_login_at')
            ->where('last_login_at', '>=', Carbon::now()->subMinutes(15))
            ->count();

        // Online subscribers = active DHCP leases (best available proxy)
        $onlineUsers = $this->activeDhcpLeaseCount();

        return response()->json([
            'status' => 'success',
            'data' => [
                // Subscribers
                'total_subscribers'      => $totalSubs,
                'active_subscribers'     => $activeSubs,
                'suspended_subscribers'  => $suspended,
                'expired_subscribers'    => $expiredSubs,
                'subscribers_change_pct' => $subsChangePct,

                // Connectivity
                'online_users'   => $onlineUsers,
                'offline_users'  => max(0, $activeSubs - $onlineUsers),

                // Financials
                'today_revenue'         => round($todayRevenue, 2),
                'monthly_revenue'       => round($monthRevenue, 2),
                'revenue_change_pct'    => $revChangePct,
                'pending_payments'      => $pendingPayments,
                'due_today'             => (int) Invoice::query()->whereDate('due_date', $today)->where('balance', '>', 0)->whereIn('status', ['sent', 'partial', 'overdue'])->count(),
                'overdue_invoices'      => $overdueInvoices,
                'paid_invoices'         => $paidInvoices,
                'partial_invoices'      => $partialInvoices,
                'unpaid_invoices'       => $unpaidInvoices,
                'total_billed'          => round($totalBilled, 2),
                'total_paid'            => round($totalPaid, 2),
                'partial_paid'          => round($partialPaid, 2),
                'collectible'           => round($collectible, 2),
                'disconnected_collectible' => round($disconnectedCollectible, 2),
                'previous_collectible' => round($previousCollectible, 2),
                'overall_collectible' => round($overallCollectible, 2),
                'overall_collection_rate' => $overallCollectionRate,
                'total_collected'       => round($totalPaid, 2),
                'total_need_to_collect' => round($collectible, 2),
                'collection_target_percentage' => ($activeSubs + $suspended) > 0
                    ? round(($activeSubs / ($activeSubs + $suspended)) * 100, 1)
                    : 0,
                'collection_rate'       => $collectionRate,
                'collector_contribution_percentage' => $collectorContribution,
                'billing_period'        => [
                    'month' => $monthStart->format('Y-m'),
                    'label' => $monthStart->format('F Y'),
                    'start' => $monthStart->toDateString(),
                    'end' => $monthEnd->toDateString(),
                    'timezone' => 'Asia/Manila',
                ],

                // Tickets
                'open_tickets'    => $openTickets,
                'pending_tickets' => $pendingTickets,
                'resolved_today'  => $resolvedToday,

                // Routers
                'router_status' => [
                    'online'  => $routerOnline,
                    'offline' => $routerOffline,
                    'error'   => $routerError,
                    'total'   => $routerTotal,
                ],

                // System
                'total_users'   => User::count(),
                'active_users'  => User::where('is_active', true)->count(),
                'users_online'  => $usersOnline,

                // Recent activity (real rows only)
                'recent_signups' => User::orderBy('created_at', 'desc')
                    ->limit(5)->get(['id', 'name', 'email', 'created_at']),
                'recent_logins' => User::whereNotNull('last_login_at')
                    ->orderBy('last_login_at', 'desc')
                    ->limit(5)->get(['id', 'name', 'email', 'last_login_at']),
                'automation_activity' => AutomationLog::orderByDesc('created_at')
                    ->limit(6)
                    ->get(['id', 'job', 'status', 'summary', 'finished_at']),
                // Live DHCP/queue monitoring is intentionally loaded through
                // /dashboard/client-monitor. Keeping it out of this financial
                // response prevents slow RouterOS-related work from delaying
                // the billing overview cards.
                'client_monitor' => [],
            ],
            'timestamp' => now()->toIso8601String(),
        ]);
    }

    /**
     * Refresh and return only the compact client traffic monitor.
     *
     * This deliberately avoids recalculating the rest of the dashboard every
     * five seconds. A short backoff keeps a broken VPN/API link from being
     * retried by every browser refresh.
     */
    public function clientMonitor(MikrotikService $mikrotikService): JsonResponse
    {
        $routerIds = DhcpLease::query()
            ->where('is_matched', true)
            ->whereNotNull('customer_id')
            ->whereNotNull('router_id')
            ->presentOnRouter()
            ->active()
            ->distinct()
            ->pluck('router_id');

        Router::query()
            ->whereIn('id', $routerIds)
            ->where('is_active', true)
            ->where('connection_status', 'online')
            ->get()
            ->each(function (Router $router) use ($mikrotikService): void {
                $backoffKey = "router:queues:retry-after:{$router->id}";
                $lockKey = "router:queues:refresh-lock:{$router->id}";

                if (Cache::has($backoffKey) || !Cache::add($lockKey, true, now()->addSeconds(10))) {
                    return;
                }

                try {
                    $result = $mikrotikService->getQueues($router);
                    if ($result['success']) {
                        Cache::forget($backoffKey);
                    } else {
                        // Keep the most recent good queue counters visible while
                        // preventing repeated socket timeouts from overwhelming
                        // the dashboard or the router.
                        Cache::put($backoffKey, true, now()->addSeconds(30));
                    }
                } finally {
                    Cache::forget($lockKey);
                }
            });

        return response()->json([
            'status' => 'success',
            'data' => $this->registeredCustomerMonitor(),
            'refreshed_at' => now()->toIso8601String(),
        ])->header('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0')
          ->header('Pragma', 'no-cache');
    }

    /**
     * Build the dashboard monitor for every registered customer.
     *
     * Customers are never omitted merely because they are offline, have no
     * current DHCP lease, or have no current queue snapshot. Those cases are
     * represented explicitly so staff can tell an offline client from a
     * missing customer record.
     */
    protected function registeredCustomerMonitor(): array
    {
        $customers = Customer::query()
            ->where('status', '!=', 'pending')
            ->with([
                'servicePlan:id,name,download_speed,upload_speed',
                'router:id,name',
            ])
            ->orderBy('full_name')
            ->get(['id', 'full_name', 'status', 'service_plan_id', 'router_id']);

        if ($customers->isEmpty()) {
            return [];
        }

        // Multiple historic rows can exist per customer. Retain only the most
        // recently seen live lease from the latest successful router sync.
        $leasesByCustomer = DhcpLease::query()
            ->where('is_matched', true)
            ->whereIn('customer_id', $customers->pluck('id'))
            ->presentOnRouter()
            ->active()
            ->with('router:id,name')
            ->orderByDesc('last_seen_at')
            ->get()
            ->unique('customer_id')
            ->keyBy('customer_id');

        $queueSnapshots = [];
        $monitor = [];
        foreach ($customers as $customer) {
            /** @var DhcpLease|null $lease */
            $lease = $leasesByCustomer->get($customer->id);

            if (!$lease) {
                $monitor[] = [
                    'customer_id' => $customer->id,
                    'full_name' => $customer->full_name,
                    'customer_status' => $customer->status,
                    'ip_address' => null,
                    'lease_status' => 'No live DHCP lease',
                    'last_seen_at' => null,
                    'router_name' => $customer->router?->name,
                    'queue_name' => 'No live queue',
                    'queue_found' => false,
                    'queue_snapshot_at' => null,
                    'traffic' => [
                        'download_bps' => null,
                        'upload_bps' => null,
                        'download_bytes' => null,
                        'upload_bytes' => null,
                    ],
                    'service_plan' => $customer->servicePlan ? [
                        'name' => $customer->servicePlan->name,
                        'download_speed' => $customer->servicePlan->download_speed,
                        'upload_speed' => $customer->servicePlan->upload_speed,
                    ] : null,
                ];
                continue;
            }

            $routerId = (string) $lease->router_id;
            if (!array_key_exists($routerId, $queueSnapshots)) {
                $queueSnapshots[$routerId] = Cache::get("router:queues:{$routerId}", ['data' => [], 'captured_at' => null]);
            }
            $snapshot = $queueSnapshots[$routerId];
            $queue = $this->activeQueueForLease($snapshot['data'] ?? [], $lease->customer_id, $lease->ip_address);
            $queueName = $queue['name'] ?? ('customer-' . $lease->customer_id);
            $rate = $this->trafficPair($queue['rate'] ?? null);
            $bytes = $this->trafficPair($queue['bytes'] ?? null);
            $previousQueue = collect($snapshot['previous_data'] ?? [])->firstWhere('name', $queueName);
            $derivedRate = $this->counterRate(
                $bytes,
                $this->trafficPair($previousQueue['bytes'] ?? null),
                $snapshot['captured_at'] ?? null,
                $snapshot['previous_captured_at'] ?? null,
            );
            // Some RouterOS versions return 0/0 even while bytes increase.
            // Prefer its rate when non-zero; otherwise use the measured bytes
            // across the most recent two successful five-second polls.
            $displayRate = [
                ($rate[0] ?? 0) > 0 ? $rate[0] : $derivedRate[0],
                ($rate[1] ?? 0) > 0 ? $rate[1] : $derivedRate[1],
            ];
            $customerRate = $this->customerTrafficPair($displayRate);
            $customerBytes = $this->customerTrafficPair($bytes);

            $monitor[] = [
                'customer_id' => $customer->id,
                'full_name' => $customer->full_name,
                'customer_status' => $customer->status,
                'ip_address' => $lease->ip_address,
                'lease_status' => $lease->status,
                'last_seen_at' => $lease->last_seen_at?->toIso8601String(),
                'router_name' => $lease->router?->name,
                'queue_name' => $queueName,
                'queue_found' => $queue !== null,
                'queue_snapshot_at' => $snapshot['captured_at'] ?? null,
                'traffic' => [
                    // RouterOS may provide live rate; counters are retained
                    // even on RouterOS versions that omit that field. Simple
                    // Queue pairs are target upload/download, so expose them
                    // in the customer-facing download/upload order.
                    'download_bps' => $customerRate[0],
                    'upload_bps' => $customerRate[1],
                    'download_bytes' => $customerBytes[0],
                    'upload_bytes' => $customerBytes[1],
                ],
                'service_plan' => $customer->servicePlan ? [
                    'name' => $customer->servicePlan->name,
                    'download_speed' => $customer->servicePlan->download_speed,
                    'upload_speed' => $customer->servicePlan->upload_speed,
                ] : null,
            ];
        }

        return $monitor;
    }

    /**
     * A MikroTik DHCP lease rate-limit creates a dynamic `dhcp-ds<...>` simple
     * queue. When it coexists with our old `customer-...` queue, RouterOS
     * charges traffic to the dynamic queue and the old queue remains at 0/0.
     * Select by the lease target, preferring a queue that has live/cumulative
     * traffic, so the monitor shows the queue actually handling the service.
     */
    protected function activeQueueForLease(array $queues, string $customerId, ?string $ipAddress): ?array
    {
        $target = $ipAddress ? $ipAddress . '/32' : null;
        $candidates = collect($queues)->filter(function (array $queue) use ($customerId, $target): bool {
            return ($queue['name'] ?? null) === 'customer-' . $customerId
                || ($target && ($queue['target'] ?? null) === $target);
        });

        return $candidates->sortByDesc(function (array $queue): float {
            $rate = $this->trafficPair($queue['rate'] ?? null);
            $bytes = $this->trafficPair($queue['bytes'] ?? null);
            return (float) array_sum(array_map(static fn ($value) => (int) ($value ?? 0), $rate)) * 1000000000000.0
                + (float) array_sum(array_map(static fn ($value) => (int) ($value ?? 0), $bytes));
        })->first();
    }

    /** Parse RouterOS traffic pairs such as "12345/67890". */
    protected function trafficPair(?string $value): array
    {
        if (!$value || !str_contains($value, '/')) {
            return [null, null];
        }

        [$first, $second] = array_pad(explode('/', $value, 2), 2, null);
        return [
            is_numeric($first) ? (int) $first : null,
            is_numeric($second) ? (int) $second : null,
        ];
    }

    /** Convert a RouterOS target upload/download pair for customer-facing UI. */
    protected function customerTrafficPair(array $routerPair): array
    {
        return [$routerPair[1] ?? null, $routerPair[0] ?? null];
    }

    /** Derive bits/sec from monotonic RouterOS byte counters. */
    protected function counterRate(array $current, array $previous, ?string $currentAt, ?string $previousAt): array
    {
        if (!$currentAt || !$previousAt || in_array(null, $current, true) || in_array(null, $previous, true)) return [null, null];
        $seconds = Carbon::parse($previousAt)->diffInRealSeconds(Carbon::parse($currentAt));
        if ($seconds <= 0 || $seconds > 60) return [null, null];
        return array_map(static fn ($now, $before) => $now >= $before ? (int) round((($now - $before) * 8) / $seconds) : null, $current, $previous);
    }

    /**
     * Quick stats widgets — every value computed from live DB.
     */
    public function quickStats(): JsonResponse
    {
        $monthStart = Carbon::now()->startOfMonth();
        $prevStart  = Carbon::now()->subMonthNoOverflow()->startOfMonth();
        $prevEnd    = Carbon::now()->subMonthNoOverflow()->endOfMonth();

        $customersThisMonth = Customer::where('created_at', '>=', $monthStart)->count();
        $customersLastMonth = Customer::whereBetween('created_at', [$prevStart, $prevEnd])->count();
        $customerChange     = $this->percentChange($customersLastMonth, $customersThisMonth);

        $revenueThisMonth = (float) Payment::where('payment_date', '>=', $monthStart)->sum('amount');
        $revenueLastMonth = (float) Payment::whereBetween('payment_date', [$prevStart, $prevEnd])->sum('amount');
        $revenueChange    = $this->percentChange($revenueLastMonth, $revenueThisMonth);

        $activeSubs = Customer::where('status', 'active')->count();
        $activeSubsPrev = Customer::where('status', 'active')
            ->where('created_at', '<', $monthStart)->count();
        $activeSubsChange = $this->percentChange($activeSubsPrev, $activeSubs);

        $onlineRouters = Router::where('connection_status', 'online')->count();
        $totalRouters  = Router::count();
        $routerUptimePct = $totalRouters > 0
            ? round(($onlineRouters / $totalRouters) * 100, 1)
            : 0.0;

        $stats = [
            [
                'label' => 'Total Customers',
                'value' => Customer::count(),
                'change' => $this->formatChange($customerChange),
                'trend'  => $this->trend($customerChange),
                'icon'   => 'users',
            ],
            [
                'label' => 'Active Subscribers',
                'value' => $activeSubs,
                'change' => $this->formatChange($activeSubsChange),
                'trend'  => $this->trend($activeSubsChange),
                'icon'   => 'activity',
            ],
            [
                'label' => 'Monthly Revenue',
                'value' => '₱' . number_format($revenueThisMonth, 2),
                'change' => $this->formatChange($revenueChange),
                'trend'  => $this->trend($revenueChange),
                'icon'   => 'dollar',
            ],
            [
                'label' => 'Router Uptime',
                'value' => $routerUptimePct . '%',
                'change' => "$onlineRouters / $totalRouters online",
                'trend'  => $routerUptimePct >= 95 ? 'up' : ($routerUptimePct >= 80 ? 'stable' : 'down'),
                'icon'   => 'heart',
            ],
        ];

        return response()->json([
            'status' => 'success',
            'data' => $stats,
        ]);
    }

    /** ------------ helpers ------------ */

    /** Percent change from $prev to $curr. Returns null if not meaningful. */
    protected function percentChange(float $prev, float $curr): ?float
    {
        if ($prev == 0.0) {
            return $curr > 0 ? 100.0 : null;
        }
        return round((($curr - $prev) / $prev) * 100, 1);
    }

    protected function formatChange(?float $pct): string
    {
        if ($pct === null) return 'No prior data';
        $sign = $pct > 0 ? '+' : '';
        return "{$sign}{$pct}% vs last month";
    }

    protected function trend(?float $pct): string
    {
        if ($pct === null || abs($pct) < 0.1) return 'stable';
        return $pct > 0 ? 'up' : 'down';
    }

    /** Count DHCP leases seen in the last 5 minutes. Returns 0 if table missing. */
    protected function activeDhcpLeaseCount(): int
    {
        try {
            return \App\Models\DhcpLease::where('last_seen_at', '>=', now()->subMinutes(5))
                ->orWhere('status', 'active')
                ->count();
        } catch (\Throwable $e) {
            return 0;
        }
    }
}
