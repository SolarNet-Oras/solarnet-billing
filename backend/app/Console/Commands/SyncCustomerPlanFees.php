<?php

namespace App\Console\Commands;

use App\Models\Customer;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;

/** Repair customer subscription fees from their selected service plan. */
class SyncCustomerPlanFees extends Command
{
    protected $signature = 'customers:sync-plan-fees
                            {--account=* : Limit the repair to one or more account numbers}
                            {--apply : Persist the previewed corrections}';

    protected $description = 'Preview or repair zero-fee customers with an active service plan';

    public function handle(): int
    {
        $accounts = collect($this->option('account'))
            ->map(fn ($account) => trim((string) $account))
            ->filter()
            ->values();

        $customers = Customer::query()
            ->with('servicePlan')
            ->whereNotNull('service_plan_id')
            ->where(function ($query): void {
                $query->whereNull('monthly_fee')->orWhere('monthly_fee', '<=', 0);
            })
            ->when($accounts->isNotEmpty(), fn ($query) => $query->whereIn('account_number', $accounts->all()))
            ->orderBy('account_number')
            ->get()
            ->filter(fn (Customer $customer): bool => $customer->servicePlan !== null
                && (float) $customer->servicePlan->price > 0
                && ! $customer->hasCompanyOwnedPlan());

        $rows = $customers->map(fn (Customer $customer): array => [
            $customer->account_number,
            $customer->full_name,
            $customer->servicePlan?->name,
            number_format((float) $customer->monthly_fee, 2),
            number_format((float) $customer->servicePlan?->price, 2),
        ])->values()->all();

        if ($rows !== []) {
            $this->table(['Account', 'Customer', 'Service plan', 'Current fee', 'Plan fee'], $rows);
        }

        if (! $this->option('apply')) {
            $this->warn("Preview only: {$customers->count()} customer fee(s) would be repaired. Re-run with --apply to save.");
            return self::SUCCESS;
        }

        $changed = 0;
        foreach ($customers as $customer) {
            DB::transaction(function () use ($customer, &$changed): void {
                $locked = Customer::query()->with('servicePlan')->lockForUpdate()->findOrFail($customer->id);
                $plan = $locked->servicePlan;
                if (! $plan || (float) $plan->price <= 0 || $locked->hasCompanyOwnedPlan()) {
                    return;
                }

                $oldFee = (float) $locked->monthly_fee;
                $newFee = (float) $plan->price;
                if (round($oldFee, 2) === round($newFee, 2)) {
                    return;
                }

                $locked->forceFill(['monthly_fee' => $newFee])->save();
                $changed++;
                Log::notice('Customer monthly fee synchronized from service plan', [
                    'customer_id' => $locked->id,
                    'account_number' => $locked->account_number,
                    'old_monthly_fee' => $oldFee,
                    'new_monthly_fee' => $newFee,
                    'service_plan_id' => $plan->id,
                ]);
            });
        }

        $this->info("Repaired {$changed} customer fee(s) from their service plan.");

        return self::SUCCESS;
    }
}
