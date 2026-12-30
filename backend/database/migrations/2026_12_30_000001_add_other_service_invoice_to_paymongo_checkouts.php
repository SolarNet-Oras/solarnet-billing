<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration {
    public function up(): void
    {
        Schema::table('paymongo_checkouts', function (Blueprint $table): void {
            $table->uuid('other_service_invoice_id')->nullable()->index();
            $table->foreign('other_service_invoice_id')
                ->references('id')
                ->on('other_service_invoices')
                ->nullOnDelete();
        });
    }

    public function down(): void
    {
        Schema::table('paymongo_checkouts', function (Blueprint $table): void {
            $table->dropForeign(['other_service_invoice_id']);
            $table->dropColumn('other_service_invoice_id');
        });
    }
};
