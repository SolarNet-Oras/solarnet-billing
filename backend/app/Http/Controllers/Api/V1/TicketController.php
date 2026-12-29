<?php

namespace App\Http\Controllers\Api\V1;

use App\Http\Controllers\Controller;
use App\Models\Ticket;
use App\Models\TicketView;
use App\Services\TicketService;
use App\Services\NetworkWorkTicketService;
use App\Services\TicketWorkflowService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Validator;

class TicketController extends Controller
{
    public function __construct(protected TicketService $ticketService, protected TicketWorkflowService $workflow, protected NetworkWorkTicketService $networkWork) {}

    public function index(Request $request): JsonResponse
    {
        $query = Ticket::with(['customer.servicePlan', 'customer.referralSource.referrer:id,full_name,account_number', 'referral.referrer:id,full_name,account_number', 'referral.cashPayer:id,name', 'router:id,name,location', 'smsAdvisoryCampaign:id,status,recipient_count,sent_count,failed_count,skipped_count', 'assignedTechnician', 'views.user:id,name,profile_photo_path', 'comments', 'histories.user']);
        if ($request->filled('status')) $query->where('workflow_status', $request->status);
        if ($request->filled('ticket_type')) $query->where('ticket_type', $request->ticket_type);
        if ($request->filled('priority')) $query->where('priority', $request->priority);
        if ($request->filled('category')) $query->where('category', $request->category);
        if ($request->filled('assigned_to')) $query->where('assigned_to', $request->assigned_to);
        if ($request->boolean('unassigned')) $query->whereNull('assigned_to');
        if ($request->filled('search')) {
            $search = '%'.mb_strtolower(trim($request->string('search')->toString())).'%';
            $query->where(function ($builder) use ($search): void {
                $builder->whereRaw('LOWER(ticket_number) LIKE ?', [$search])
                    ->orWhereRaw('LOWER(subject) LIKE ?', [$search])
                    ->orWhereHas('customer', fn ($customer) => $customer
                        ->whereRaw('LOWER(full_name) LIKE ?', [$search])
                        ->orWhereRaw('LOWER(account_number) LIKE ?', [$search]))
                    ->orWhereHas('referral', fn ($referral) => $referral
                        ->whereRaw('LOWER(prospect_name) LIKE ?', [$search])
                        ->orWhereRaw('LOWER(phone) LIKE ?', [$search])
                        ->orWhereHas('referrer', fn ($referrer) => $referrer
                            ->whereRaw('LOWER(full_name) LIKE ?', [$search])
                            ->orWhereRaw('LOWER(account_number) LIKE ?', [$search])));
            });
        }
        $tickets = $query->latest()->paginate(min((int) $request->get('per_page', 15), 100));
        $seenTicketIds = TicketView::query()
            ->where('user_id', $request->user()->id)
            ->whereIn('ticket_id', $tickets->getCollection()->pluck('id'))
            ->pluck('ticket_id')
            ->all();
        $tickets->getCollection()->each(function (Ticket $ticket): void {
            $ticket->setAttribute('client_notes', $ticket->customer?->notes);
            if ($ticket->ticket_type === 'installation' && $ticket->workflow_status === 'waiting_admin_approval') {
                $ticket->setAttribute('installation_validation', $this->workflow->installationValidation($ticket));
            }
        });
        $tickets->getCollection()->each(function (Ticket $ticket) use ($seenTicketIds): void {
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

        return response()->json($tickets);
    }

    public function show(Request $request, string $id): JsonResponse
    {
        $ticket = Ticket::with(['customer.servicePlan', 'customer.referralSource.referrer:id,full_name,account_number', 'referral.referrer:id,full_name,account_number', 'referral.cashPayer:id,name', 'router:id,name,location', 'smsAdvisoryCampaign', 'assignedTechnician', 'views.user:id,name,profile_photo_path', 'comments.user', 'comments.customer', 'histories.user'])->findOrFail($id);
        $ticket->setAttribute('client_notes', $ticket->customer?->notes);
        if ($ticket->ticket_type === 'installation' && $ticket->workflow_status === 'waiting_admin_approval') {
            $ticket->setAttribute('installation_validation', $this->workflow->installationValidation($ticket));
        }
        $ticket->setAttribute('seen_by_current_user', TicketView::query()
            ->where('ticket_id', $ticket->id)
            ->where('user_id', $request->user()->id)
            ->exists());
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
        return response()->json($ticket);
    }

    public function markSeen(Request $request, string $id): JsonResponse
    {
        $ticket = Ticket::findOrFail($id);
        abort_unless($ticket->assigned_to === null || $ticket->assigned_to === $request->user()->id, 403, 'Only available or assigned tickets can be marked seen.');

        $view = TicketView::updateOrCreate(
            ['ticket_id' => $ticket->id, 'user_id' => $request->user()->id],
            ['seen_at' => now()],
        );

        return response()->json([
            'message' => 'Ticket marked as seen.',
            'seen_at' => $view->seen_at?->toIso8601String(),
        ]);
    }

    public function store(Request $request): JsonResponse
    {
        $validator = Validator::make($request->all(), [
            'customer_id' => 'nullable|uuid|exists:customers,id', 'subject' => 'required|string|max:255',
            'description' => 'required|string', 'priority' => 'nullable|in:low,medium,high,urgent',
            'category' => 'nullable|in:technical,billing,general,network_issue',
            'ticket_type' => 'nullable|in:repair,installation,other,maintenance,expansion',
            'router_id' => 'nullable|uuid|exists:routers,id',
            'scheduled_start_at' => 'nullable|date',
            'scheduled_end_at' => 'nullable|date|after:scheduled_start_at',
            'maintenance_sms_authorized' => 'exclude_unless:ticket_type,maintenance|required|accepted',
            'maintenance_sms_confirmation' => 'exclude_unless:ticket_type,maintenance|required|string|in:NOTIFY ROUTER CUSTOMERS',
        ]);
        if ($validator->fails()) return response()->json(['message' => 'Validation failed', 'errors' => $validator->errors()], 422);
        $data = $validator->validated();
        $networkWide = in_array($data['ticket_type'] ?? null, ['maintenance', 'expansion'], true);
        if ($networkWide) {
            abort_unless($request->user()?->hasAnyRole(['super_admin', 'admin']), 403, 'Only an Administrator or Super Administrator can create network-wide tickets.');
            if (blank($data['scheduled_start_at'] ?? null)) {
                return response()->json(['message' => 'Select a scheduled start for this network-wide ticket.'], 422);
            }
            if ($data['ticket_type'] === 'maintenance' && blank($data['router_id'] ?? null)) {
                return response()->json(['message' => 'Select the affected router for this maintenance ticket.'], 422);
            }
            if ($data['ticket_type'] === 'maintenance' && (! $request->boolean('maintenance_sms_authorized') || ($data['maintenance_sms_confirmation'] ?? '') !== 'NOTIFY ROUTER CUSTOMERS')) {
                return response()->json(['message' => 'Confirm the maintenance SMS advisory before creating this ticket.'], 422);
            }
            $ticket = $this->networkWork->create($data, $request->user());
            $count = $ticket->smsAdvisoryCampaign?->recipient_count ?? 0;
            return response()->json(['message' => $data['ticket_type'] === 'maintenance' ? "Maintenance ticket created. The advisory is queued for {$count} verified customer number(s) on {$ticket->router->name}." : 'Network expansion ticket created.', 'ticket' => $ticket], 201);
        }
        if (blank($data['customer_id'] ?? null)) return response()->json(['message' => 'Select a customer before creating this ticket.'], 422);
        return response()->json(['message' => 'Ticket created successfully', 'ticket' => $this->ticketService->createTicket($data)], 201);
    }

    public function destroy(Request $request, string $id): JsonResponse
    {
        $data = $request->validate([
            'confirmation_ticket_number' => ['required', 'string', 'max:32'],
        ]);
        $ticket = Ticket::findOrFail($id);
        if (! hash_equals($ticket->ticket_number, trim($data['confirmation_ticket_number']))) {
            return response()->json(['message' => 'Ticket-number confirmation did not match. Nothing was deleted.'], 422);
        }

        $ticketNumber = $ticket->ticket_number;
        Log::notice('Support ticket deleted by authorized user', [
            'ticket_id' => $ticket->id,
            'ticket_number' => $ticketNumber,
            'customer_id' => $ticket->customer_id,
            'workflow_status' => $ticket->workflow_status,
            'deleted_by' => $request->user()?->id,
        ]);
        $ticket->delete();

        return response()->json([
            'message' => "Ticket {$ticketNumber} and its ticket-only comments/history were deleted. The customer and all billing/network records were preserved.",
        ]);
    }

    public function assign(Request $request, string $id): JsonResponse
    {
        $data = $request->validate(['user_id' => 'required|uuid|exists:users,id']);
        return response()->json(['message' => 'Ticket assigned successfully', 'ticket' => $this->ticketService->assignTicket(Ticket::findOrFail($id), $data['user_id'])]);
    }

    public function claimInstallation(Request $request, string $id): JsonResponse
    {
        return response()->json(['message' => 'Installation application claimed.', 'ticket' => $this->workflow->claimInstallation(Ticket::findOrFail($id), $request->user())]);
    }

    public function claimReferralInstallation(Request $request, string $id): JsonResponse
    {
        $data = $request->validate(['service_plan_id' => ['required', 'uuid', 'exists:service_plans,id']]);

        return response()->json([
            'message' => 'Referral converted to a pending installation application and assigned to you.',
            'ticket' => $this->workflow->claimReferralInstallation(Ticket::findOrFail($id), $request->user(), $data['service_plan_id']),
        ]);
    }

    public function submitInstallation(Request $request, string $id): JsonResponse
    {
        $data = $request->validate(['mac_address' => ['required', 'string', 'max:32'], 'notes' => ['required', 'string', 'max:2000']]);
        return response()->json(['message' => 'Installation submitted for administrator review.', 'ticket' => $this->workflow->submitInstallation(Ticket::findOrFail($id), $request->user(), $data)]);
    }

    public function markRepairIn(Request $request, string $id): JsonResponse
    {
        return response()->json(['message' => 'Repair marked in and is now in progress.', 'ticket' => $this->workflow->markRepairIn(Ticket::findOrFail($id), $request->user())]);
    }

    public function resolveRepair(Request $request, string $id): JsonResponse
    {
        $data = $request->validate([
            'resolution_notes' => ['required', 'string', 'min:5', 'max:4000'],
            'findings' => ['nullable', 'string', 'max:2000'], 'actions_performed' => ['nullable', 'string', 'max:2000'],
            'equipment_replaced' => ['nullable', 'string', 'max:2000'], 'materials_used' => ['nullable', 'string', 'max:2000'],
        ]);
        return response()->json(['message' => 'Repair resolved.', 'ticket' => $this->workflow->resolveRepair(Ticket::findOrFail($id), $request->user(), $data)]);
    }

    public function closeRepair(Request $request, string $id): JsonResponse
    {
        $data = $request->validate(['notes' => ['nullable', 'string', 'max:2000']]);
        return response()->json(['message' => 'Repair ticket closed.', 'ticket' => $this->workflow->closeRepair(Ticket::findOrFail($id), $request->user(), $data['notes'] ?? null)]);
    }

    public function approveInstallation(Request $request, string $id): JsonResponse
    {
        $data = $this->workflow->approveInstallation(Ticket::findOrFail($id), $request->user());
        $mikrotik = $data['mikrotik_sync'] ?? null;

        return response()->json([
            'message' => ($mikrotik['success'] ?? false)
                ? 'Installation approved, customer registered, and MikroTik lease/queue synchronized.'
                : 'Installation approved and customer registered, but MikroTik synchronization needs attention: ' . ($mikrotik['message'] ?? 'unknown error'),
            'data' => $data,
        ]);
    }

    public function correctInstallationMac(Request $request, string $id): JsonResponse
    {
        $data = $request->validate([
            'mac_address' => ['required', 'string', 'max:32'],
            'reason' => ['required', 'string', 'min:5', 'max:2000'],
        ]);

        $ticket = $this->workflow->correctInstallationMac(
            Ticket::findOrFail($id),
            $request->user(),
            $data['mac_address'],
            $data['reason'],
        );
        $ticket->setAttribute('client_notes', $ticket->customer?->notes);
        $ticket->setAttribute('installation_validation', $this->workflow->installationValidation($ticket));

        return response()->json([
            'message' => 'Pending installation MAC corrected. Registration remains blocked until the corrected MAC has one safe current DHCP lease match.',
            'ticket' => $ticket,
        ]);
    }

    public function returnInstallation(Request $request, string $id): JsonResponse
    {
        $data = $request->validate(['reason' => ['required', 'string', 'min:5', 'max:2000']]);
        return response()->json(['message' => 'Installation returned to technician for correction.', 'ticket' => $this->workflow->returnInstallation(Ticket::findOrFail($id), $request->user(), $data['reason'])]);
    }

    public function addComment(Request $request, string $id): JsonResponse
    {
        $data = $request->validate(['comment' => 'required|string', 'is_internal' => 'nullable|boolean']);
        $ticket = Ticket::findOrFail($id);
        $comment = $this->ticketService->addComment($ticket, ['comment' => $data['comment'], 'is_internal' => $request->boolean('is_internal'), 'user_id' => $request->user()->id]);
        return response()->json(['message' => 'Comment added successfully', 'comment' => $comment->load(['user', 'customer']), 'ticket' => $ticket->fresh(['customer', 'assignedTechnician', 'comments', 'histories.user'])], 201);
    }

    public function updateStatus(Request $request, string $id): JsonResponse
    {
        $data = $request->validate(['status' => 'required|in:open,in_progress,resolved,closed']);
        $ticket = Ticket::findOrFail($id);
        if (in_array($ticket->ticket_type, ['repair', 'installation'], true)) return response()->json(['message' => 'Use the validated workflow action for repair or installation tickets.'], 422);
        return response()->json(['message' => 'Ticket status updated successfully', 'ticket' => $this->ticketService->updateStatus($ticket, $data['status'])]);
    }

    public function statistics(): JsonResponse
    {
        return response()->json([
            'total' => Ticket::count(), 'open' => Ticket::where('status', 'open')->count(),
            'in_progress' => Ticket::where('status', 'in_progress')->count(), 'resolved' => Ticket::where('status', 'resolved')->count(),
            'closed' => Ticket::where('status', 'closed')->count(),
            'urgent' => Ticket::where('priority', 'urgent')->whereNotIn('status', ['resolved', 'closed'])->count(),
            'unassigned' => Ticket::whereNull('assigned_to')->whereNotIn('status', ['resolved', 'closed'])->count(),
        ]);
    }
}
