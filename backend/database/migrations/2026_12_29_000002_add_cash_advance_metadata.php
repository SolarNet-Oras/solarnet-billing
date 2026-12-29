<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Str;

return new class extends Migration
{
    public function up(): void
    {
        Schema::table('staff_cash_advances', function (Blueprint $table): void {
            $table->string('advance_type', 40)->nullable()->after('user_id');
            $table->string('payment_mode', 24)->nullable()->after('amount');
            $table->unsignedTinyInteger('term_months')->nullable()->after('payment_mode');
            $table->index(['advance_type', 'status']);
        });

        // Replace the generic C/A choice with explicit, auditable purposes.
        DB::table('transaction_definitions')
            ->where('type', 'C/A')
            ->where('description', 'Employee Cash Advance')
            ->update(['active' => false]);

        $sort = ((int) DB::table('transaction_definitions')->max('sort_order')) + 1;
        $methods = [
            'cash' => 'cash',
            'gcash' => 'gcash',
            'bank_bpi' => 'bpi',
            'bank_landbank' => 'landbank',
        ];

        foreach (['Employee Salary Advance', 'Purchase Advance', 'Partners Dividend Advance'] as $description) {
            foreach ($methods as $method => $wallet) {
                $exists = DB::table('transaction_definitions')
                    ->where('type', 'C/A')
                    ->where('description', $description)
                    ->where('payment_method', $method)
                    ->exists();

                if ($exists) {
                    continue;
                }

                DB::table('transaction_definitions')->insert([
                    'id' => (string) Str::uuid(),
                    'type' => 'C/A',
                    'description' => $description,
                    'payment_method' => $method,
                    'effect_type' => 'expense',
                    'source_wallet' => $wallet,
                    'destination_wallet' => null,
                    'active' => true,
                    'sort_order' => $sort++,
                    'created_at' => now(),
                    'updated_at' => now(),
                ]);
            }
        }
    }

    public function down(): void
    {
        DB::table('transaction_definitions')
            ->where('type', 'C/A')
            ->whereIn('description', ['Employee Salary Advance', 'Purchase Advance', 'Partners Dividend Advance'])
            ->delete();
        DB::table('transaction_definitions')
            ->where('type', 'C/A')
            ->where('description', 'Employee Cash Advance')
            ->update(['active' => true]);

        Schema::table('staff_cash_advances', function (Blueprint $table): void {
            $table->dropIndex('staff_cash_advances_advance_type_status_index');
            $table->dropColumn(['advance_type', 'payment_mode', 'term_months']);
        });
    }
};
