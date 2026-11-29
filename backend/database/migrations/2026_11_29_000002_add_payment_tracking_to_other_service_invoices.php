<?php
use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration {
    public function up(): void
    {
        Schema::table('other_service_invoices', function (Blueprint $table) {
            $table->decimal('paid_amount', 12, 2)->default(0);
            $table->decimal('balance', 12, 2)->default(0);
            $table->string('payment_method')->nullable();
            $table->timestamp('paid_at')->nullable();
            $table->boolean('cash_liquidated')->default(false);
        });
    }
    public function down(): void
    {
        Schema::table('other_service_invoices', function (Blueprint $table) {
            $table->dropColumn(['paid_amount','balance','payment_method','paid_at','cash_liquidated']);
        });
    }
};
