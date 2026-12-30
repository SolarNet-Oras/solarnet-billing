<?php

namespace App\Http\Controllers\Api\V1;

use App\Http\Controllers\Controller;
use App\Models\OtherServiceInvoice;
use App\Models\PaymongoCheckout;
use App\Models\Tenant;
use App\Services\PaymongoService;
use App\Support\CurrentTenant;
use Illuminate\Http\JsonResponse;

/** Public, statement-scoped payment actions. No customer login is required. */
class PublicOtherServiceController extends Controller
{
    public function show(string $id): JsonResponse
    {
        $statement = $this->resolve($id);

        return response()->json([
            'statement' => $statement->only([
                'id', 'invoice_number', 'description', 'unit_price', 'quantity',
                'total', 'paid_amount', 'balance', 'service_month', 'due_date',
                'status', 'payment_method', 'paid_at', 'cash_liquidated',
            ]),
            'customer' => $statement->customer?->full_name,
        ]);
    }

    public function qrPh(string $id, PaymongoService $paymongo): JsonResponse
    {
        $statement = $this->resolve($id);

        try {
            return response()->json(['data' => $paymongo->createOtherServiceQrPhPayment($statement)]);
        } catch (\RuntimeException $exception) {
            return response()->json(['message' => $exception->getMessage()], 422);
        }
    }

    public function reconcileQrPh(string $id, string $checkoutId, PaymongoService $paymongo): JsonResponse
    {
        $statement = $this->resolve($id);
        $checkout = PaymongoCheckout::query()
            ->where('other_service_invoice_id', $statement->id)
            ->whereKey($checkoutId)
            ->firstOrFail();

        $paid = $paymongo->reconcileQrPhPayment((string) $checkout->payment_intent_id);

        return response()->json([
            'paid' => $paid,
            'payment_status' => $checkout->fresh()->status,
            'statement' => $statement->fresh()->only(['status', 'paid_amount', 'balance', 'paid_at']),
        ]);
    }

    private function resolve(string $id): OtherServiceInvoice
    {
        // Public payment links are UUID-scoped, but the normal tenant global
        // scope cannot resolve a tenant before authentication. Resolve the
        // statement's tenant first, then continue with the ordinary scope.
        $statement = OtherServiceInvoice::withoutGlobalScope('tenant')->findOrFail($id);
        $tenant = Tenant::query()
            ->whereKey($statement->tenant_id)
            ->where('status', 'active')
            ->first();
        abort_unless($tenant, 404, 'This statement is unavailable.');

        app(CurrentTenant::class)->set($tenant);

        return $statement->fresh('customer');
    }
}
